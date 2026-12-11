import {
  Tool,
  ToolContext,
  ToolMetadata,
  ToolPermission,
  ToolResult,
} from "../tools/contracts";

/** Structural MCP client contract; compatible with clients exposing `callTool`. */
export interface McpClientLike {
  callTool(
    params: { name: string; arguments?: Record<string, unknown> },
    options?: { signal?: AbortSignal },
  ): Promise<{
    content?: unknown[];
    structuredContent?: unknown;
    isError?: boolean;
  }>;
}

export interface McpToolDefinition {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  permissions?: ToolPermission[];
}

/** Adapts one discovered MCP server tool to the Agent Diaries Tool contract. */
export class McpToolAdapter implements Tool<Record<string, unknown>, unknown> {
  readonly metadata: ToolMetadata;

  constructor(
    private readonly client: McpClientLike,
    definition: McpToolDefinition,
  ) {
    if (!definition.name?.trim())
      throw new Error("[McpToolAdapter] MCP tool name is required.");
    this.metadata = {
      name: `mcp:${definition.name}`,
      version: "1.0.0",
      description: definition.description ?? `MCP tool ${definition.name}`,
      capabilities: [`mcp:${definition.name}`],
      permissions: definition.permissions ?? [],
      category: "utility",
      tags: ["mcp"],
    };
    this.toolName = definition.name;
    this.inputSchema = definition.inputSchema;
  }

  private readonly toolName: string;
  private readonly inputSchema?: Record<string, unknown>;

  validate(input: Record<string, unknown>): {
    valid: boolean;
    errors?: string[];
  } {
    if (input === null || typeof input !== "object" || Array.isArray(input)) {
      return {
        valid: false,
        errors: ["MCP tool arguments must be an object."],
      };
    }
    const required = this.inputSchema?.required;
    if (Array.isArray(required)) {
      const missing = required.filter(
        (key): key is string => typeof key === "string" && !(key in input),
      );
      if (missing.length)
        return {
          valid: false,
          errors: [`Missing required argument(s): ${missing.join(", ")}`],
        };
    }
    return { valid: true };
  }

  async execute(
    input: Record<string, unknown>,
    context: ToolContext,
  ): Promise<ToolResult<unknown>> {
    const startedAt = Date.now();
    try {
      const response = await this.client.callTool(
        { name: this.toolName, arguments: input },
        { signal: context.signal },
      );
      if (response.isError) {
        return {
          success: false,
          error: `MCP tool "${this.toolName}" returned an error.`,
          data: response.content,
          durationMs: Date.now() - startedAt,
        };
      }
      return {
        success: true,
        data: response.structuredContent ?? response.content,
        durationMs: Date.now() - startedAt,
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        durationMs: Date.now() - startedAt,
      };
    }
  }
}

/** Wraps MCP tools returned by a server's list-tools request. */
export function adaptMcpTools(
  client: McpClientLike,
  definitions: McpToolDefinition[],
): McpToolAdapter[] {
  return definitions.map(
    (definition) => new McpToolAdapter(client, definition),
  );
}
