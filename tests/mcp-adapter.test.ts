import { describe, expect, it } from "vitest";
import { adaptMcpTools, McpClientLike } from "../src/adapters/mcp";

describe("MCP tool adapter", () => {
  it("maps MCP tool calls and validates required arguments", async () => {
    const calls: Array<{ name: string; arguments?: Record<string, unknown> }> =
      [];
    const client: McpClientLike = {
      async callTool(params) {
        calls.push(params);
        return { structuredContent: { ok: true } };
      },
    };
    const [tool] = adaptMcpTools(client, [
      {
        name: "lookup",
        inputSchema: { type: "object", required: ["query"] },
      },
    ]);

    expect(tool.validate({}).valid).toBe(false);
    const result = await tool.execute({ query: "agent diaries" }, {});

    expect(result).toMatchObject({ success: true, data: { ok: true } });
    expect(calls).toEqual([
      { name: "lookup", arguments: { query: "agent diaries" } },
    ]);
  });
});
