import { PersistenceProvider } from "../core/storage/contracts";
import { createRequire } from "node:module";
import {
  WorkflowRecord,
  TraceRecord,
  TimelineEvent,
  MetricRecord,
  WorkflowCheckpoint,
} from "../shared/types";

const requireOptional = createRequire(
  typeof __filename !== "undefined"
    ? __filename
    : `${process.cwd()}/package.json`,
);

export interface PostgresQueryable {
  query(
    text: string,
    values?: unknown[],
  ): Promise<{
    rows: Array<Record<string, unknown>>;
    rowCount?: number | null;
  }>;
  end?(): Promise<void>;
}

export interface PostgresPersistenceProviderOptions {
  /** A pg Pool or compatible query client. Pass this to manage its lifecycle yourself. */
  pool?: PostgresQueryable;
  /** Creates an owned pg Pool when pool is omitted. Requires the optional `pg` peer dependency. */
  connectionString?: string;
  /** Prefix for the provider's tables. Defaults to `agent_diaries_v2`. */
  tableName?: string;
}

/** PostgreSQL persistence for workflows, traces, timeline events, and metrics. */
export class PostgresPersistenceProvider implements PersistenceProvider {
  private readonly pool: PostgresQueryable;
  private readonly ownsPool: boolean;
  private readonly tables: {
    workflows: string;
    traces: string;
    timeline: string;
    metrics: string;
    checkpoints: string;
  };
  private initializePromise?: Promise<void>;

  constructor(options: PostgresPersistenceProviderOptions = {}) {
    let pool = options.pool;
    this.ownsPool = !pool && Boolean(options.connectionString);
    if (!pool && options.connectionString) {
      try {
        const { Pool } = requireOptional("pg");
        pool = new Pool({
          connectionString: options.connectionString,
        }) as PostgresQueryable;
      } catch (error) {
        throw new Error(
          "[PostgresPersistenceProvider] Install the optional `pg` peer dependency or pass a pool.",
          { cause: error },
        );
      }
    }
    if (!pool)
      throw new Error(
        "[PostgresPersistenceProvider] A pg Pool/client or connectionString is required.",
      );
    this.pool = pool;
    const base = options.tableName ?? "agent_diaries_v2";
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(base))
      throw new Error("[PostgresPersistenceProvider] Invalid tableName.");
    this.tables = {
      workflows: `${base}_workflows`,
      traces: `${base}_traces`,
      timeline: `${base}_timeline`,
      metrics: `${base}_metrics`,
      checkpoints: `${base}_checkpoints`,
    };
  }

  private async ready(): Promise<void> {
    this.initializePromise ??= (async () => {
      await this.pool.query(`
        CREATE TABLE IF NOT EXISTS ${this.tables.workflows} (id TEXT PRIMARY KEY, payload JSONB NOT NULL);
        CREATE INDEX IF NOT EXISTS ${this.tables.workflows}_signature_idx ON ${this.tables.workflows} ((payload->>'signature'));
        CREATE TABLE IF NOT EXISTS ${this.tables.traces} (id TEXT PRIMARY KEY, workflow_id TEXT, payload JSONB NOT NULL);
        CREATE INDEX IF NOT EXISTS ${this.tables.traces}_workflow_idx ON ${this.tables.traces} (workflow_id);
        CREATE TABLE IF NOT EXISTS ${this.tables.timeline} (id TEXT PRIMARY KEY, workflow_id TEXT, timestamp BIGINT NOT NULL, payload JSONB NOT NULL);
        CREATE INDEX IF NOT EXISTS ${this.tables.timeline}_workflow_time_idx ON ${this.tables.timeline} (workflow_id, timestamp);
        CREATE TABLE IF NOT EXISTS ${this.tables.metrics} (id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL, timestamp BIGINT NOT NULL, payload JSONB NOT NULL);
        CREATE INDEX IF NOT EXISTS ${this.tables.metrics}_name_time_idx ON ${this.tables.metrics} (name, timestamp);
        CREATE TABLE IF NOT EXISTS ${this.tables.checkpoints} (workflow_id TEXT NOT NULL, step_id TEXT NOT NULL, payload JSONB NOT NULL, PRIMARY KEY (workflow_id, step_id));
      `);
    })();
    await this.initializePromise;
  }

  private async upsert(
    table: string,
    id: string,
    payload: unknown,
    extraColumns = "",
    extraValues: unknown[] = [],
  ): Promise<void> {
    await this.ready();
    const columns = extraColumns ? `, ${extraColumns}` : "";
    const placeholders = extraValues
      .map((_, index) => `$${index + 3}`)
      .join(", ");
    const extras = placeholders ? `, ${placeholders}` : "";
    const updates = extraColumns
      .split(",")
      .map((column) => column.trim().split(/\s+/)[0])
      .filter(Boolean)
      .map((column) => `${column} = EXCLUDED.${column}`)
      .join(", ");
    await this.pool.query(
      `INSERT INTO ${table} (id, payload${columns}) VALUES ($1, $2::jsonb${extras}) ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload${updates ? `, ${updates}` : ""}`,
      [id, JSON.stringify(payload), ...extraValues],
    );
  }

  async saveWorkflow(workflow: WorkflowRecord): Promise<void> {
    await this.upsert(this.tables.workflows, workflow.id, workflow);
  }
  async getWorkflow(id: string): Promise<WorkflowRecord | null> {
    await this.ready();
    const result = await this.pool.query(
      `SELECT payload FROM ${this.tables.workflows} WHERE id = $1`,
      [id],
    );
    return (result.rows[0]?.payload as WorkflowRecord | undefined) ?? null;
  }
  async listWorkflows(
    filter?: Partial<WorkflowRecord>,
  ): Promise<WorkflowRecord[]> {
    await this.ready();
    const result = await this.pool.query(
      `SELECT payload FROM ${this.tables.workflows}`,
    );
    const records = result.rows.map((row) => row.payload as WorkflowRecord);
    if (!filter) return records;
    return records.filter((record) =>
      Object.entries(filter).every(
        ([key, value]) => record[key as keyof WorkflowRecord] === value,
      ),
    );
  }
  async deleteWorkflow(id: string): Promise<boolean> {
    await this.ready();
    const result = await this.pool.query(
      `DELETE FROM ${this.tables.workflows} WHERE id = $1`,
      [id],
    );
    return (result.rowCount ?? 0) > 0;
  }
  async saveWorkflowCheckpoint(checkpoint: WorkflowCheckpoint): Promise<void> {
    await this.ready();
    await this.pool.query(
      `INSERT INTO ${this.tables.checkpoints} (workflow_id, step_id, payload) VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (workflow_id, step_id) DO UPDATE SET payload = EXCLUDED.payload`,
      [checkpoint.workflowId, checkpoint.stepId, JSON.stringify(checkpoint)],
    );
  }
  async getWorkflowCheckpoint(
    workflowId: string,
    stepId: string,
  ): Promise<WorkflowCheckpoint | null> {
    await this.ready();
    const result = await this.pool.query(
      `SELECT payload FROM ${this.tables.checkpoints} WHERE workflow_id = $1 AND step_id = $2`,
      [workflowId, stepId],
    );
    return (result.rows[0]?.payload as WorkflowCheckpoint | undefined) ?? null;
  }
  async saveTrace(trace: TraceRecord): Promise<void> {
    await this.upsert(
      this.tables.traces,
      trace.traceId,
      trace,
      "workflow_id TEXT",
      [trace.workflowId ?? null],
    );
  }
  async getTrace(id: string): Promise<TraceRecord | null> {
    await this.ready();
    const result = await this.pool.query(
      `SELECT payload FROM ${this.tables.traces} WHERE id = $1`,
      [id],
    );
    return (result.rows[0]?.payload as TraceRecord | undefined) ?? null;
  }
  async loadWorkflowTrace(workflowId: string): Promise<TraceRecord[]> {
    await this.ready();
    const result = await this.pool.query(
      `SELECT payload FROM ${this.tables.traces} WHERE workflow_id = $1`,
      [workflowId],
    );
    return result.rows.map((row) => row.payload as TraceRecord);
  }
  async saveTimelineEvent(event: TimelineEvent): Promise<void> {
    await this.upsert(
      this.tables.timeline,
      event.id,
      event,
      "workflow_id TEXT, timestamp BIGINT",
      [event.workflowId ?? null, event.timestamp],
    );
  }
  async getTimeline(workflowId?: string): Promise<TimelineEvent[]> {
    await this.ready();
    const result = workflowId
      ? await this.pool.query(
          `SELECT payload FROM ${this.tables.timeline} WHERE workflow_id = $1 ORDER BY timestamp, id`,
          [workflowId],
        )
      : await this.pool.query(
          `SELECT payload FROM ${this.tables.timeline} ORDER BY timestamp, id`,
        );
    return result.rows.map((row) => row.payload as TimelineEvent);
  }
  async saveMetric(metric: MetricRecord): Promise<void> {
    await this.ready();
    await this.pool.query(
      `INSERT INTO ${this.tables.metrics} (name, timestamp, payload) VALUES ($1, $2, $3::jsonb)`,
      [metric.name, metric.timestamp, JSON.stringify(metric)],
    );
  }
  async getMetrics(): Promise<MetricRecord[]> {
    await this.ready();
    const result = await this.pool.query(
      `SELECT payload FROM ${this.tables.metrics} ORDER BY timestamp, id`,
    );
    return result.rows.map((row) => row.payload as MetricRecord);
  }

  /** Closes the internally-created pool. Externally supplied pools remain caller-owned. */
  async close(): Promise<void> {
    if (this.ownsPool) await this.pool.end?.();
  }
}
