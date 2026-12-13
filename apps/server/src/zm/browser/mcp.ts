/** MCP tools for Z3's browser: a tab's problems, and a UX walk's evidence while it records. */
import {
  OrchestratorMcpFailure,
  PreviewAutomationError,
  type PreviewAutomationStatus,
  PreviewTabId,
} from "@t3tools/contracts";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../../config.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as PreviewAutomationBroker from "../../mcp/PreviewAutomationBroker.ts";
import * as Problems from "./problems.ts";
import { WALK_RECORDS_DIR, readWalkEvidence } from "./walkEvidence.ts";

const BrowserProblemsTool = Tool.make("zm_browser_problems", {
  description:
    "Only what went wrong in a preview tab, oldest first: console errors and warnings, uncaught exceptions, and failed or 4xx/5xx requests. Pass `since` (an ISO time, or `cursor` from your last call) for only newer ones. `more=true` means call again with `cursor`.",
  parameters: Schema.Struct({
    tabId: Schema.optional(PreviewTabId),
    since: Schema.optional(Schema.String),
  }),
  success: Schema.Struct({
    tabId: PreviewTabId,
    problems: Schema.Array(
      Schema.Struct({
        at: Schema.String,
        kind: Schema.Literals(["error", "warning", "exception", "request"]),
        text: Schema.String,
      }),
    ),
    cursor: Schema.String,
    more: Schema.Boolean,
    lost: Schema.optional(Schema.Literal(true)),
  }),
  failure: Schema.Union([PreviewAutomationError, OrchestratorMcpFailure]),
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    PreviewAutomationBroker.PreviewAutomationBroker,
  ],
})
  .annotate(Tool.Title, "Get browser problems")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const WalkEvidenceTool = Tool.make("zm_walk_evidence", {
  description:
    "Live evidence from the UX walk the user records in Mezze's browser: what they did and what broke, as it happens. Returns the walk's new actions.jsonl rows since `cursor` (omit it for the first call) and the cursor for the next call. Rows have `ev` and `t` (epoch ms): console (warnings and errors), pageerror, http and write (failed reads, and writes with status and bodies), nav, click, change, and note (`shot` and `full` are screenshot paths; a later note row with edit: true adds the user's words). Reads the walk recorded in this thread's browser.",
  parameters: Schema.Struct({
    cursor: Schema.optional(Schema.String),
  }),
  success: Schema.Struct({
    walk: Schema.NullOr(
      Schema.Struct({
        walkId: Schema.String,
        folder: Schema.String,
        startedAt: Schema.String,
        recording: Schema.Boolean,
        endedAt: Schema.optional(Schema.String),
      }),
    ),
    rows: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
    cursor: Schema.String,
    more: Schema.Boolean,
    note: Schema.String,
  }),
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ServerConfig.ServerConfig,
    FileSystem.FileSystem,
    Path.Path,
  ],
})
  .annotate(Tool.Title, "Read the UX walk's live evidence")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ZmBrowserToolkit = Toolkit.make(BrowserProblemsTool, WalkEvidenceTool);

const NOT_HERE =
  "No walk has recorded in this thread's browser since Mezze started. Walks record in the Mezze desktop app; only an environment running in that app can read their evidence, so a remote environment cannot.";
const RECORDING =
  "Recording. Call again with `cursor` for new rows. The video, transcript and brief exist only after the walk stops and Worm's engine prepares the folder.";
const STOPPED =
  "The walk has stopped. Mezze then has Worm's engine prepare the folder; when it finishes, the video, transcript and brief are there (start with index.md).";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

export const layer = McpToolAccess.toLayer(ZmBrowserToolkit, {
  zm_browser_problems: McpToolAccess.readsAsCaller(({ tabId, since }) =>
    Effect.gen(function* () {
      const after = since === undefined ? undefined : Date.parse(since);
      if (after !== undefined && Number.isNaN(after)) {
        return yield* invalid("`since` must be an ISO time or a `cursor` this tool returned.");
      }
      const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview");
      const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
      // Status resolves the agent's current tab and checks an explicit one belongs to the thread.
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "status",
        input: {},
        updateCurrentTab: false,
        ...(tabId === undefined ? {} : { tabId }),
      });
      if (status.tabId === null) {
        return yield* invalid("No preview tab is open in this thread. Call preview_open first.");
      }
      const read = Problems.read(scope.thread.threadId, status.tabId, after);
      if (read === undefined) {
        return yield* invalid(
          "This tab's browser does not report problems. Use preview_snapshot's consoleEntries and networkEntries.",
        );
      }
      return { tabId: status.tabId, ...read };
    }),
  ),
  zm_walk_evidence: McpToolAccess.reads(({ cursor }) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const evidence = yield* readWalkEvidence({
        recordsDir: path.join(config.stateDir, WALK_RECORDS_DIR),
        threadId: scope.thread?.threadId,
        cursor,
      });
      const note =
        evidence.walk === null ? NOT_HERE : evidence.walk.recording ? RECORDING : STOPPED;
      return { ...evidence, note };
    }),
  ),
});
