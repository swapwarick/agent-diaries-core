import { randomUUID } from "crypto";
import { createRequire } from "node:module";
import { LockProvider } from "../core/storage/contracts";
import { PostgresQueryable } from "./PostgresPersistenceProvider";

const requireOptional = createRequire(
  typeof __filename !== "undefined"
    ? __filename
    : `${process.cwd()}/package.json`,
);

export interface PostgresLockProviderOptions {
  pool?: PostgresQueryable;
  connectionString?: string;
  locksTableName?: string;
  defaultTtlMs?: number;
  acquireTimeoutMs?: number;
  retryMinMs?: number;
  retryMaxMs?: number;
}

/** PostgreSQL-backed lease locks with atomic acquisition and token-checked release. */
export class PostgresLockProvider implements LockProvider {
  private readonly pool: PostgresQueryable;
  private readonly ownsPool: boolean;
  private readonly table: string;
  private readonly defaultTtlMs: number;
  private readonly acquireTimeoutMs: number;
  private readonly retryMinMs: number;
  private readonly retryMaxMs: number;
  private initializePromise?: Promise<void>;

  constructor(options: PostgresLockProviderOptions = {}) {
    let pool = options.pool;
    this.ownsPool = !pool && Boolean(options.connectionString);
    if (!pool && options.connectionString) {
      try {
        const { Pool } = requireOptional("pg");
        pool = new Pool({ connectionString: options.connectionString });
      } catch (error) {
        throw new Error(
          "[PostgresLockProvider] Install the optional `pg` peer dependency or pass a pool.",
          { cause: error },
        );
      }
    }
    if (!pool)
      throw new Error(
        "[PostgresLockProvider] A pg Pool/client or connectionString is required.",
      );
    this.pool = pool;
    this.table = options.locksTableName ?? "agent_diaries_v2_locks";
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(this.table))
      throw new Error("[PostgresLockProvider] Invalid locksTableName.");
    this.defaultTtlMs = options.defaultTtlMs ?? 30_000;
    this.acquireTimeoutMs = options.acquireTimeoutMs ?? 60_000;
    this.retryMinMs = options.retryMinMs ?? 10;
    this.retryMaxMs = options.retryMaxMs ?? 500;
  }

  private async ready(): Promise<void> {
    this.initializePromise ??= (async () => {
      await this.pool.query(
        `CREATE TABLE IF NOT EXISTS ${this.table} (key TEXT PRIMARY KEY, token TEXT NOT NULL, expires_at BIGINT NOT NULL)`,
      );
      await this.pool.query(
        `CREATE INDEX IF NOT EXISTS ${this.table}_expires_idx ON ${this.table} (expires_at)`,
      );
    })();
    await this.initializePromise;
  }

  async acquireLock(
    key: string,
    ttlMs = this.defaultTtlMs,
  ): Promise<string | null> {
    if (!Number.isFinite(ttlMs) || ttlMs <= 0)
      throw new RangeError(
        "[PostgresLockProvider] ttlMs must be a positive number.",
      );
    await this.ready();
    const token = randomUUID();
    const now = Date.now();
    const result = await this.pool.query(
      `INSERT INTO ${this.table} (key, token, expires_at) VALUES ($1, $2, $3)
       ON CONFLICT (key) DO UPDATE SET token = EXCLUDED.token, expires_at = EXCLUDED.expires_at
       WHERE ${this.table}.expires_at <= $4 RETURNING token`,
      [key, token, now + Math.ceil(ttlMs), now],
    );
    return result.rows.length ? token : null;
  }

  async releaseLock(key: string, lockToken: string): Promise<boolean> {
    await this.ready();
    const result = await this.pool.query(
      `DELETE FROM ${this.table} WHERE key = $1 AND token = $2`,
      [key, lockToken],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async renewLease(
    key: string,
    lockToken: string,
    ttlMs = this.defaultTtlMs,
  ): Promise<boolean> {
    if (!Number.isFinite(ttlMs) || ttlMs <= 0)
      throw new RangeError(
        "[PostgresLockProvider] ttlMs must be a positive number.",
      );
    await this.ready();
    const result = await this.pool.query(
      `UPDATE ${this.table} SET expires_at = $1 WHERE key = $2 AND token = $3 AND expires_at > $4`,
      [Date.now() + Math.ceil(ttlMs), key, lockToken, Date.now()],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async withLock<R>(key: string, fn: () => Promise<R>): Promise<R> {
    const startedAt = Date.now();
    let attempt = 0;
    let token: string | null = null;
    while (!(token = await this.acquireLock(key))) {
      if (Date.now() - startedAt >= this.acquireTimeoutMs)
        throw new Error(`[PostgresLockProvider] Lock timeout on key: ${key}`);
      const ceiling = Math.min(
        this.retryMaxMs,
        this.retryMinMs * 2 ** Math.min(attempt++, 16),
      );
      await new Promise((resolve) =>
        setTimeout(resolve, Math.random() * ceiling),
      );
    }

    let renewing = false;
    let leaseLost = false;
    const timer = setInterval(
      async () => {
        if (renewing || !token) return;
        renewing = true;
        try {
          if (!(await this.renewLease(key, token))) leaseLost = true;
        } catch {
          leaseLost = true;
        } finally {
          renewing = false;
        }
      },
      Math.max(250, Math.floor(this.defaultTtlMs / 3)),
    );

    try {
      const result = await fn();
      if (leaseLost)
        throw new Error(
          `[PostgresLockProvider] Lock lease was lost while executing key: ${key}`,
        );
      return result;
    } finally {
      clearInterval(timer);
      await this.releaseLock(key, token);
    }
  }

  /** Closes the internally-created pool. Externally supplied pools remain caller-owned. */
  async close(): Promise<void> {
    if (this.ownsPool) await this.pool.end?.();
  }
}
