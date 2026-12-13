// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-timers -- a recorder CLI that runs outside Effect.
// Records a provider-zm replay fixture from a real zm daemon: sends what provider-zm sends for a
// T3 fixture's steps and records requests, answers and session events in arrival order.
// Run it against a throwaway daemon whose agents have hooks off; see docs/zm/provider-zm.md.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { zmCreateSessionBody } from "@t3tools/provider-zm/testing";

import {
  MESSAGE_STEERING_INITIAL_PROMPT,
  MESSAGE_STEERING_STEER_PROMPT,
  MULTI_TURN_FIRST_PROMPT,
  MULTI_TURN_SECOND_PROMPT,
  SIMPLE_PROMPT,
  TOOL_CALL_WRITE_PROMPT,
  TURN_INTERRUPT_PROMPT,
} from "../orchestration-v2/testkit/fixtures/shared.ts";
import { TOOL_CALL_DENIED_WRITE_PROMPT } from "../orchestration-v2/testkit/fixtures/tool_call_denied_write/input.ts";
import {
  ZM_ACCEPT_SESSION_PROMPT,
  ZM_QUESTION_ANSWER,
  ZM_QUESTION_PROMPT,
} from "./replayPrompts.ts";

interface ZmEvent {
  readonly seq: number;
  readonly type: string;
  readonly turn?: string;
  readonly status?: string;
  readonly request?: string;
  readonly [key: string]: unknown;
}

const arg = (name: string, fallback?: string) => {
  const index = process.argv.indexOf(`--${name}`);
  const value = index === -1 ? fallback : process.argv[index + 1];
  if (value === undefined) throw new Error(`--${name} is required`);
  return value;
};

const scenario = arg("scenario");
const zmHome = arg("zm-home");
const model = arg("model", "claude:haiku");
const socketPath = NodePath.join(zmHome, "zm.sock");
const here = NodePath.dirname(new URL(import.meta.url).pathname);
const out = arg("out", NodePath.join(here, "fixtures", scenario, "zm_transcript.ndjson"));

const entries: Array<Record<string, unknown>> = [];

function http(method: "GET" | "POST", path: string, body?: unknown) {
  return new Promise<{ status: number; json: unknown }>((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = NodeHttp.request(
      {
        socketPath,
        method,
        path,
        headers: payload
          ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }
          : {},
      },
      (res) => {
        const chunks: Array<Buffer> = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve({ status: res.statusCode ?? 0, json: text ? JSON.parse(text) : null });
        });
      },
    );
    req.on("error", reject);
    req.end(payload);
  });
}

const label = (path: string) => (path === "/v0/sessions" ? "create" : path.split("/").at(-1)!);

/** A recorded request: the request is written when sent, its answer when it arrives. */
async function send(path: string, body: unknown) {
  entries.push({
    type: "expect_outbound",
    label: label(path),
    frame: { method: "POST", path, body },
  });
  const { status, json } = await http("POST", path, body);
  const error = (json as { error?: { code?: string; message?: string } } | null)?.error;
  entries.push({
    type: "emit_inbound",
    label: `response:${label(path)}`,
    frame:
      status >= 400
        ? { error: { status, code: error?.code, message: error?.message ?? `status ${status}` } }
        : { response: json },
  });
  if (status >= 400) console.error(`zm refused ${path}: ${status} ${error?.message}`);
  return json as Record<string, unknown>;
}

const seen: Array<ZmEvent> = [];
const watchers: Array<{ test: (event: ZmEvent) => boolean; resolve: (event: ZmEvent) => void }> =
  [];
let polling = true;

async function poll(address: string) {
  let after = 0;
  while (polling) {
    const { json } = await http(
      "GET",
      `/v0/sessions/${encodeURIComponent(address)}/events?after=${after}&limit=1000&wait_s=2`,
    );
    const page = json as { events: Array<ZmEvent>; next: number; ended?: boolean };
    for (const event of page.events) {
      entries.push({ type: "emit_inbound", label: `event:${event.type}`, frame: { event } });
      seen.push(event);
      for (const watcher of watchers.slice())
        if (watcher.test(event)) {
          watchers.splice(watchers.indexOf(watcher), 1);
          watcher.resolve(event);
        }
    }
    after = page.next;
    if (page.ended) return;
  }
}

function waitFor(test: (event: ZmEvent) => boolean, timeoutMs = 180_000) {
  const earlier = seen.find(test);
  if (earlier) return Promise.resolve(earlier);
  return new Promise<ZmEvent>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`timed out waiting in ${scenario}`)),
      timeoutMs,
    );
    watchers.push({
      test,
      resolve: (event) => {
        clearTimeout(timer);
        resolve(event);
      },
    });
  });
}

const TERMINAL = new Set(["completed", "interrupted", "cancelled", "failed"]);
const turnEnded = (turn: string) => (event: ZmEvent) =>
  event.type === "turn" && event.turn === turn && TERMINAL.has(event.status ?? "");
const turnStarted = (after: number) => (event: ZmEvent) =>
  event.type === "turn" && event.status === "running" && event.seq > after;
const lastSeq = () => seen.at(-1)?.seq ?? 0;

async function main() {
  const workspace = NodeFS.mkdtempSync(NodePath.join(zmHome, `ws-${scenario}-`));
  NodeChildProcess.execFileSync("git", ["init", "-q", workspace]);
  const session = await send("/v0/sessions", zmCreateSessionBody({ model, cwd: workspace }));
  const address = String(session.address);
  const route = (name: string) => `/v0/sessions/${encodeURIComponent(address)}/${name}`;
  const poller = poll(address);
  await waitFor((event) => event.type === "session" && event.status === "ready");

  const turn = async (text: string) => {
    const before = lastSeq();
    await send(route("turn"), { text });
    return (await waitFor(turnStarted(before))).turn!;
  };

  switch (scenario) {
    case "simple": {
      await waitFor(turnEnded(await turn(SIMPLE_PROMPT)));
      break;
    }
    case "multi_turn": {
      await waitFor(turnEnded(await turn(MULTI_TURN_FIRST_PROMPT)));
      await waitFor(turnEnded(await turn(MULTI_TURN_SECOND_PROMPT)));
      break;
    }
    case "message_steering": {
      const id = await turn(MESSAGE_STEERING_INITIAL_PROMPT);
      await send(route("turn"), { text: MESSAGE_STEERING_STEER_PROMPT, steer: true, turn: id });
      await waitFor(turnEnded(id));
      break;
    }
    case "turn_interrupt": {
      const id = await turn(TURN_INTERRUPT_PROMPT);
      await waitFor(
        (event) =>
          (event.type === "tool" && event.status === "running") ||
          (event.type === "approval" && event.status === "pending"),
      );
      await send(route("interrupt"), { turn: id });
      await waitFor(turnEnded(id));
      break;
    }
    case "tool_call_read_only_on_request":
    case "tool_call_denied_write": {
      const approve = scenario === "tool_call_read_only_on_request";
      const id = await turn(approve ? TOOL_CALL_WRITE_PROMPT : TOOL_CALL_DENIED_WRITE_PROMPT);
      const pending = await waitFor(
        (event) => event.type === "approval" && event.status === "pending",
      );
      await send(route("answer"), {
        request: pending.request,
        decision: approve ? "accept" : "decline",
      });
      await waitFor(turnEnded(id));
      break;
    }
    case "zm_question": {
      const id = await turn(ZM_QUESTION_PROMPT);
      const pending = await waitFor(
        (event) => event.type === "approval" && event.status === "pending",
      );
      await send(route("answer"), {
        request: pending.request,
        decision: "accept",
        answer: ZM_QUESTION_ANSWER,
      });
      await waitFor(turnEnded(id));
      break;
    }
    case "zm_accept_session": {
      const id = await turn(ZM_ACCEPT_SESSION_PROMPT);
      const pending = await waitFor(
        (event) => event.type === "approval" && event.status === "pending",
      );
      await send(route("answer"), { request: pending.request, decision: "accept_session" });
      await waitFor(turnEnded(id));
      break;
    }
    default:
      throw new Error(`unknown scenario ${scenario}`);
  }

  await waitFor((event) => event.type === "session" && event.status === "ready").catch(() => {});
  polling = false;
  await poller;
  // provider-zm stops the session when T3 closes it; replays leave that out.
  await http("POST", route("stop"), {});

  const health = (await http("GET", "/v0/health")).json as { version?: string };
  const runtime = seen.find((event) => event.type === "session" && event.version)?.version;
  const header = {
    type: "transcript_start",
    provider: "zm",
    protocol: "zm.sessions-rest",
    version: `zm ${health.version ?? "unknown"}; ${session.agent} ${runtime ?? "unknown"}`,
    scenario,
    metadata: { generatedBy: "record-zm-replay-fixture", model },
  };
  const real = NodeFS.realpathSync(workspace);
  const home = NodeOS.homedir();
  const scrub = (text: string) =>
    text
      .replaceAll(real, "<workspace>")
      .replaceAll(workspace, "<workspace>")
      .replaceAll(zmHome, "/home/user/.zm")
      .replaceAll(home, "/home/user")
      .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "user@example.com");
  NodeFS.mkdirSync(NodePath.dirname(out), { recursive: true });
  NodeFS.writeFileSync(
    out,
    [header, ...entries].map((entry) => scrub(JSON.stringify(entry))).join("\n") + "\n",
  );
  console.log(`${scenario}: ${entries.length} entries -> ${out}`);
}

await main();
