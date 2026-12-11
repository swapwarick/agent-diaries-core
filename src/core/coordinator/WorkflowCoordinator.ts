import {
  WorkflowRepository,
  DiaryRepository,
  TraceRepository,
  TimelineRepository,
  MetricsRepository,
  ProviderRepository,
} from "../repositories";
import {
  WorkerRegistry,
  defaultWorkerRegistry,
} from "../workers/WorkerRegistry";
import { EventBus, defaultEventBus } from "../events/EventBus";
import { WorkflowRecord } from "../../shared/types";

/** One idempotently checkpointed unit in a resumable workflow. */
export interface WorkflowStep<TContext = unknown> {
  id: string;
  run: (
    context: TContext,
    previousResults: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ) => Promise<unknown>;
}

/**
 * Enterprise workflow coordinator orchestrating multi-agent workflow submissions, claims, execution, and state machine lifecycle transitions.
 *
 * @example
 * ```typescript
 * const coordinator = new WorkflowCoordinator(workflowRepo, diaryRepo, traceRepo, timelineRepo, metricsRepo, providerRepo);
 * const wf = await coordinator.submitWorkflow("Sync Data");
 * const result = await coordinator.executeWorkflow(wf.id, "worker-1", async () => {
 *   return { status: "OK" };
 * });
 * ```
 */
export class WorkflowCoordinator {
  private readonly runningControllers = new Map<string, AbortController>();
  /**
   * Constructs a new WorkflowCoordinator.
   */
  constructor(
    public readonly workflowRepo: WorkflowRepository,
    public readonly diaryRepo: DiaryRepository,
    public readonly traceRepo: TraceRepository,
    public readonly timelineRepo: TimelineRepository,
    public readonly metricsRepo: MetricsRepository,
    public readonly providerRepo: ProviderRepository,
    public readonly workerRegistry: WorkerRegistry = defaultWorkerRegistry,
    public readonly eventBus: EventBus = defaultEventBus,
  ) {}

  /**
   * Submits a workflow for execution, checking for signature deduplication.
   *
   * @param name Workflow name.
   * @param payload Optional workflow input payload.
   * @param options Signature and TTL options.
   * @returns WorkflowRecord instance.
   */
  async submitWorkflow(
    name: string,
    payload?: any,
    options?: { signature?: string; ttlMs?: number },
  ): Promise<WorkflowRecord> {
    if (options?.signature) {
      const reusable = await this.workflowRepo.findReusableWorkflow(
        options.signature,
      );
      if (reusable) {
        await this.timelineRepo.appendEvent({
          workflowId: reusable.id,
          type: "WORKFLOW_REUSED",
          payload: { signature: options.signature },
        });
        return reusable;
      }
    }

    const workflow = await this.workflowRepo.createWorkflow(
      name,
      payload,
      options,
    );

    await this.timelineRepo.appendEvent({
      workflowId: workflow.id,
      type: "WORKFLOW_CREATED",
      payload: { name, options },
    });

    await this.metricsRepo.recordMetric("workflow_created", 1, {
      name,
    });

    return workflow;
  }

  /**
   * Claims a workflow for execution by a worker node.
   *
   * @param workflowId Workflow ID to claim.
   * @param workerId Worker process ID.
   * @returns Promise resolving to `true` if claimed successfully, `false` otherwise.
   */
  async claimWorkflow(workflowId: string, workerId: string): Promise<boolean> {
    const claimed = await this.workflowRepo.claimWorkflow(workflowId, workerId);
    if (claimed) {
      await this.timelineRepo.appendEvent({
        workflowId,
        type: "WORKFLOW_CLAIMED",
        payload: { workerId },
      });
      await this.workerRegistry.heartbeat(workerId);
      await this.metricsRepo.recordMetric("workflow_claimed", 1, { workerId });
    }
    return claimed;
  }

  /**
   * Executes a workflow function under a worker claim with automated metric and timeline recording.
   *
   * @param workflowId Workflow ID.
   * @param workerId Worker ID.
   * @param fn Async execution function returning workflow output.
   * @returns Output returned by fn.
   */
  async executeWorkflow<T>(
    workflowId: string,
    workerId: string,
    fn: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const claimed = await this.claimWorkflow(workflowId, workerId);
    if (!claimed) {
      throw new Error(`Failed to claim workflow "${workflowId}".`);
    }

    const startTime = Date.now();
    const controller = new AbortController();
    this.runningControllers.set(workflowId, controller);
    let checkingCancellation = false;
    const cancellationPoller = setInterval(async () => {
      if (checkingCancellation || controller.signal.aborted) return;
      checkingCancellation = true;
      try {
        const workflow = await this.workflowRepo.getWorkflow(workflowId);
        if (workflow?.state === "CANCELLED") controller.abort();
      } catch {
        // A transient read failure should not interrupt the active workflow.
      } finally {
        checkingCancellation = false;
      }
    }, 1_000);
    try {
      await this.timelineRepo.appendEvent({
        workflowId,
        type: "WORKFLOW_STARTED",
        payload: { workerId },
      });
      await this.eventBus.emit("WorkflowStarted", { workflowId });
      const result = await fn(controller.signal);
      if (controller.signal.aborted) {
        throw new Error(`Workflow "${workflowId}" was cancelled.`);
      }
      await this.workflowRepo.completeWorkflow(workflowId, result);

      const duration = Date.now() - startTime;
      await this.timelineRepo.appendEvent({
        workflowId,
        type: "WORKFLOW_COMPLETED",
        payload: { durationMs: duration },
      });
      await this.metricsRepo.recordMetric(
        "workflow_execution_duration_ms",
        duration,
      );

      return result;
    } catch (err: any) {
      const errorMessage = err?.message || String(err);
      if (!controller.signal.aborted) {
        await this.workflowRepo.failWorkflow(workflowId, errorMessage);
        await this.timelineRepo.appendEvent({
          workflowId,
          type: "WORKFLOW_FAILED",
          payload: { error: errorMessage },
        });
        await this.metricsRepo.recordMetric("workflow_failed", 1);
      }

      throw err;
    } finally {
      clearInterval(cancellationPoller);
      this.runningControllers.delete(workflowId);
    }
  }

  /**
   * Runs sequential workflow steps, persisting each successful output. If a workflow
   * is retried after failure, successful steps are skipped and their outputs supplied
   * to later steps. Step functions should still be idempotent around external effects.
   */
  async executeWorkflowSteps<TContext = unknown>(
    workflowId: string,
    workerId: string,
    steps: WorkflowStep<TContext>[],
    context?: TContext,
  ): Promise<Record<string, unknown>> {
    if (!steps.length)
      throw new Error("A resumable workflow requires at least one step.");
    const ids = new Set<string>();
    for (const step of steps) {
      if (!step.id?.trim() || typeof step.run !== "function")
        throw new Error("Every workflow step requires an id and run function.");
      if (ids.has(step.id))
        throw new Error(`Duplicate workflow step id: "${step.id}".`);
      ids.add(step.id);
    }

    return this.executeWorkflow(workflowId, workerId, async (signal) => {
      const results: Record<string, unknown> = {};
      for (const step of steps) {
        const checkpoint = await this.workflowRepo.getCheckpoint(
          workflowId,
          step.id,
        );
        if (checkpoint?.status === "completed") {
          results[step.id] = checkpoint.result;
          continue;
        }

        await this.timelineRepo.appendEvent({
          workflowId,
          type: "WORKFLOW_STEP_STARTED",
          payload: { stepId: step.id },
        });
        try {
          const result = await step.run(context as TContext, results, signal);
          await this.workflowRepo.saveCheckpoint({
            workflowId,
            stepId: step.id,
            status: "completed",
            result,
            updatedAt: Date.now(),
          });
          results[step.id] = result;
          await this.timelineRepo.appendEvent({
            workflowId,
            type: "WORKFLOW_STEP_COMPLETED",
            payload: { stepId: step.id },
          });
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          await this.workflowRepo.saveCheckpoint({
            workflowId,
            stepId: step.id,
            status: "failed",
            error: message,
            updatedAt: Date.now(),
          });
          await this.timelineRepo.appendEvent({
            workflowId,
            type: "WORKFLOW_STEP_FAILED",
            payload: { stepId: step.id, error: message },
          });
          throw error;
        }
      }
      return results;
    });
  }

  /** Gets workflow status by ID. */
  async getWorkflowStatus(workflowId: string): Promise<WorkflowRecord | null> {
    const list = await this.workflowRepo.listWorkflowHistory({
      id: workflowId,
    });
    return list.length > 0 ? list[0] : null;
  }

  /** Marks a workflow as cancelled and records the cancellation in its timeline. */
  async cancelWorkflow(workflowId: string): Promise<void> {
    this.runningControllers.get(workflowId)?.abort();
    await this.workflowRepo.cancelWorkflow(workflowId);
    await this.timelineRepo.appendEvent({
      workflowId,
      type: "WORKFLOW_CANCELLED",
    });
  }
}
