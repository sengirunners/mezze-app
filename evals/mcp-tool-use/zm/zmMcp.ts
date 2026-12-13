// oxlint-disable effecttsgo/node-builtin-import -- an eval script that runs zm's MCP server as a child process.
import * as NodeChildProcess from "node:child_process";
import * as Schema from "effect/Schema";

export const ZM_PREFIX = "mcp__zm__";

const InitializeResponse = Schema.Struct({
  result: Schema.Struct({ instructions: Schema.optional(Schema.String) }),
});
const ToolsListResponse = Schema.Struct({
  result: Schema.Struct({
    tools: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        description: Schema.optional(Schema.String),
        inputSchema: Schema.Unknown,
      }),
    ),
  }),
});

const decodeInitialize = Schema.decodeUnknownSync(InitializeResponse);
const decodeToolsList = Schema.decodeUnknownSync(ToolsListResponse);

export interface ZmMcp {
  readonly tools: ReadonlyArray<{
    readonly name: string;
    readonly description: string;
    readonly input_schema: unknown;
  }>;
  /** The system prompt section Claude Code builds from zm's server instructions. */
  readonly instructions: string;
}

/**
 * zm's MCP server as Claude Code sees it in Z3, from this machine's `zm mcp` (or `ZM_BIN`), so
 * cases test zm's current text. zm lives in its own repo, so there is no source to import.
 */
export const readZmMcp = (): ZmMcp => {
  const requests = [
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "mcp-tool-use-eval", version: "0" },
      },
    },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
  ];
  // zm registers the calling agent's session when these are set; the eval is not one.
  const { CLAUDE_CODE_SESSION_ID: _claude, CODEX_THREAD_ID: _codex, ...env } = process.env;
  const output = NodeChildProcess.execFileSync(process.env.ZM_BIN ?? "zm", ["mcp"], {
    input: requests.map((request) => JSON.stringify(request)).join("\n") + "\n",
    env,
    encoding: "utf8",
    timeout: 15_000,
  });
  const [initialize, list] = output
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as unknown);
  const { instructions } = decodeInitialize(initialize).result;
  return {
    tools: decodeToolsList(list).result.tools.map((tool) => ({
      name: `${ZM_PREFIX}${tool.name}`,
      description: tool.description ?? "",
      input_schema: tool.inputSchema,
    })),
    instructions: instructions
      ? `# MCP Server Instructions\n\nThe following MCP servers have provided instructions for how to use their tools and resources:\n\n## zm\n${instructions}`
      : "",
  };
};
