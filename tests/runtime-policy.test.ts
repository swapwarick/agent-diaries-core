import { describe, expect, it } from "vitest";
import { AgentRuntime, RuntimePolicyError } from "../src/runtime/AgentRuntime";
import { Agent } from "../src/agents/contracts";
import { SilentRuntimeLogger } from "../src/runtime/RuntimeLogger";

function agent(id: string, cost: number, execute: Agent["execute"]): Agent {
  return {
    metadata: {
      id,
      name: id,
      version: "1.0.0",
      category: "ai",
      capabilities: [],
    },
    execute,
    validate: () => ({ valid: true }),
    estimateCost: () => ({ estimatedUSD: cost }),
    estimateDuration: () => ({ estimatedMs: 1, confidence: "low" }),
    healthCheck: async () => ({ healthy: true }),
  };
}

describe("AgentRuntime execution policies", () => {
  it("rejects runs above the configured estimated cost limit", async () => {
    const runtime = new AgentRuntime({
      maxEstimatedCostPerRunUSD: 0.05,
      logger: new SilentRuntimeLogger(),
    });
    runtime.registerAgent(
      agent("expensive", 0.1, async () => ({
        success: true,
        durationMs: 0,
        agentId: "expensive",
      })),
    );
    await expect(runtime.run("expensive", {})).rejects.toBeInstanceOf(
      RuntimePolicyError,
    );
  });

  it("limits concurrent runs", async () => {
    const runtime = new AgentRuntime({
      maxConcurrentRuns: 1,
      logger: new SilentRuntimeLogger(),
    });
    let release: (() => void) | undefined;
    runtime.registerAgent(
      agent("slow", 0, async () => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return { success: true, durationMs: 0, agentId: "slow" };
      }),
    );
    const active = runtime.run("slow", {});
    await Promise.resolve();
    await expect(runtime.run("slow", {})).rejects.toBeInstanceOf(
      RuntimePolicyError,
    );
    release?.();
    await active;
  });
});
