import { describe, expect, it } from "vitest";
import { ToolExecutor } from "../src/tools/ToolExecutor";
import { Tool, ToolContext } from "../src/tools/contracts";

describe("tool idempotency keys", () => {
  it("keeps the same key across retries", async () => {
    const keys: string[] = [];
    let calls = 0;
    const tool: Tool = {
      metadata: {
        name: "retrying-tool",
        version: "1.0.0",
        description: "test tool",
        capabilities: [],
        permissions: [],
      },
      async execute(_input: unknown, context: ToolContext) {
        keys.push(context.idempotencyKey!);
        calls++;
        if (calls === 1) throw new Error("retry");
        return { success: true, durationMs: 0 };
      },
    };

    const result = await new ToolExecutor().run(
      tool,
      {},
      {},
      { maxRetries: 1, retryDelayMs: 0 },
    );

    expect(result.success).toBe(true);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });
});
