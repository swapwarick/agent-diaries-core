import { describe, expect, it } from "vitest";
import { StorageManager } from "../src/core/storage/StorageManager";
import { WorkflowCoordinator } from "../src/core/coordinator/WorkflowCoordinator";
import {
  DiaryRepository,
  MetricsRepository,
  ProviderRepository,
  TimelineRepository,
  TraceRepository,
  WorkflowRepository,
} from "../src/core/repositories";
import { EventBus } from "../src/core/events/EventBus";
import { WorkerRegistry } from "../src/core/workers/WorkerRegistry";

function createCoordinator(storage = new StorageManager()) {
  const eventBus = new EventBus();
  const workflowRepo = new WorkflowRepository(storage, eventBus);
  const coordinator = new WorkflowCoordinator(
    workflowRepo,
    new DiaryRepository(storage, eventBus),
    new TraceRepository(storage, eventBus),
    new TimelineRepository(storage),
    new MetricsRepository(storage),
    new ProviderRepository(eventBus),
    new WorkerRegistry(),
    eventBus,
  );
  return { coordinator, storage };
}

describe("resumable workflow execution", () => {
  it("skips completed steps and retries the failed step", async () => {
    const { coordinator } = createCoordinator();
    const workflow = await coordinator.submitWorkflow("resume-test");
    let firstStepRuns = 0;
    let secondStepRuns = 0;

    await expect(
      coordinator.executeWorkflowSteps(workflow.id, "worker-1", [
        {
          id: "first",
          run: async () => {
            firstStepRuns++;
            return "saved result";
          },
        },
        {
          id: "second",
          run: async (_input, previous) => {
            secondStepRuns++;
            expect(previous.first).toBe("saved result");
            throw new Error("temporary failure");
          },
        },
      ]),
    ).rejects.toThrow("temporary failure");

    const result = await coordinator.executeWorkflowSteps(
      workflow.id,
      "worker-2",
      [
        {
          id: "first",
          run: async () => {
            firstStepRuns++;
            return "unexpected rerun";
          },
        },
        {
          id: "second",
          run: async (_input, previous) => {
            secondStepRuns++;
            expect(previous.first).toBe("saved result");
            return "finished";
          },
        },
      ],
    );

    expect(firstStepRuns).toBe(1);
    expect(secondStepRuns).toBe(2);
    expect(result).toEqual({ first: "saved result", second: "finished" });
  });

  it("requires unique, non-empty step IDs", async () => {
    const { coordinator } = createCoordinator();
    const workflow = await coordinator.submitWorkflow("validation-test");
    await expect(
      coordinator.executeWorkflowSteps(workflow.id, "worker-1", [
        { id: "same", run: async () => 1 },
        { id: "same", run: async () => 2 },
      ]),
    ).rejects.toThrow('Duplicate workflow step id: "same".');
  });

  it("aborts a running workflow and leaves it cancelled", async () => {
    const { coordinator, storage } = createCoordinator();
    const remoteCanceller = createCoordinator(storage).coordinator;
    const workflow = await coordinator.submitWorkflow("cancel-test");
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const running = coordinator.executeWorkflow(
      workflow.id,
      "worker-1",
      (signal) => {
        markStarted?.();
        return new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")), {
            once: true,
          });
        });
      },
    );

    await started;
    await remoteCanceller.cancelWorkflow(workflow.id);
    await expect(running).rejects.toThrow("aborted");
    expect((await coordinator.getWorkflowStatus(workflow.id))?.state).toBe(
      "CANCELLED",
    );
  });
});
