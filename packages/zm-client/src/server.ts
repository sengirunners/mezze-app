import * as Duration from "effect/Duration";
import * as Cache from "effect/Cache";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { HttpServerRequest } from "effect/http";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { joinAgents } from "./agents.ts";
import { askThreadsFor } from "./askThreads.ts";
import { reportRepliesFor } from "./reportReplies.ts";
import { cswapAccounts } from "./cswap.ts";
import {
  type CswapAutoHost,
  cswapAutoTarget,
  readCswapAutoSwitch,
  setCswapAutoSwitch,
} from "./cswapAuto.ts";
import {
  approverKeyPath,
  makeApprover,
  thisHost,
  withProject,
  zmAnswerDetail,
  zmSocketRequest,
} from "./approver.ts";
import { MAIN_CI_TTL, readMainCi } from "./ci.ts";
import {
  makeRankFileStore,
  rankRepos,
  readRank,
  type RankRun,
  type ZmRank,
  type ZmRankInput,
} from "./rank.ts";
import { endedSessionsBehindPolls, readBoxes, readMachines } from "./compute.ts";
import {
  accessRevokeArgs,
  pairMe,
  readAccess,
  type ZmAccessRevokeInput,
  type ZmPairMeInput,
} from "./access.ts";
import { readConnections } from "./connections.ts";
import {
  credentialScopes,
  ensureArgs,
  type ZmEnvironmentEnsureInput,
  ZmRemotes,
  ZmT3Environment,
  toZmEnvironment,
} from "./environments.ts";
import { readerFrom, sessionMachine } from "./decisions.ts";
import { readZmPresence, zmSocketPath } from "./sessions.ts";
import {
  hostShareArgs,
  joinedPools,
  makeShareGate,
  readHostDoctor,
  type ZmHostShareInput,
  ZmHostShareResult,
} from "./host.ts";
import { readIssueBoard } from "./issues.ts";
import { readWorkRollup } from "./workRollup.ts";
import type { ZmLaneFiled } from "./lanes.ts";
import { makeOwner } from "./owner.ts";
import { makePush } from "./push.ts";
import {
  conversationId,
  isOwnersMail,
  isPost,
  isZmAddress,
  mentionNames,
  reportHead,
  ROOM_LIMIT,
} from "./teamChat.ts";
import { ZM_WS_METHODS } from "./rpc.ts";
import {
  ZmWorkRecord,
  BdComment,
  BdIssue,
  BdIssueList,
  BdIssueRecord,
  CswapRawList,
  ZmAgentDecision,
  ZmAliases,
  ZmPeople,
  type ZmPerson,
  type ZmChooseInput,
  type ZmAskOutcomeInput,
  type ZmUndoDefaultInput,
  type ZmDecideInput,
  type ZmDecision,
  ZmDecisionList,
  ZmOwnerList,
  ZmError,
  ZmChannelList,
  ZmInbox,
  ZmMail,
  type ZmTeamMail,
  type ZmMailMarkReadInput,
  type ZmTeamChannel,
  type ZmTeamPostInput,
  type ZmSessionSendInput,
  type ZmAskWithdrawInput,
  ZmInflightOutput,
  type ZmIssueEditInput,
  type ZmIssuesInput,
  type ZmIssueTheme,
  ZmProjectList,
  ZmSessionList,
  type ZmIssueBoardInput,
} from "./schema.ts";
import {
  makeJudgements,
  makeReportJudgements,
  type JudgementStore,
  type ReportVerdict,
} from "./reportJudge.ts";
import { turnInput, type TurnVerdict } from "./turnJudge.ts";
import {
  listSecretKeys,
  sendSecret,
  type ZmRun,
  type ZmSecretKeyInput,
  type ZmSecretSendInput,
} from "./secretDrop.ts";

const ZM_TIMEOUT = "15 seconds";
const decodeReply = Schema.decodeEffect(Schema.fromJsonString(ZmMail));
const RANK_TTL = Duration.minutes(5);
const rankCaches = new Map<string, Cache.Cache<string, ZmRank, ZmError>>();
// The authority waits up to 25 s for the machine's next heartbeat (API.md, POST .../t3).
const ZM_T3_TIMEOUT = "40 seconds";
const decodeT3Environment = Schema.decodeEffect(Schema.fromJsonString(ZmT3Environment));
// Which projects this machine joined changes on zm join or leave; Compute polls every 10 s.
const REMOTES_TTL = "1 minute";
const STDERR_TAIL_CHARS = 400;
// A share pulls images and self-tests each size; a preview only plans.
const HOST_SHARE_TIMEOUT = "15 minutes";
const HOST_PREVIEW_TIMEOUT = "30 seconds";
// Work item bodies run to many kilobytes; the surface shows a preview and links to the item.
const DECISION_BODY_CHARS = 1_200;

const READ_MARKS_TIMEOUT = Duration.seconds(2);

const ReadMarksAnswer = Schema.Struct({
  marks: Schema.Array(Schema.Struct({ conv: Schema.String, upto_ms: Schema.Number })),
});
const decodeReadMarksAnswer = Schema.decodeUnknownOption(ReadMarksAnswer);

/** zm's marks per project and conversation, reduced to the latest per conversation; undefined when zm's answer is not marks. */
export const decodeReadMarks = (body: unknown): Record<string, number> | undefined => {
  const decoded = decodeReadMarksAnswer(body);
  if (decoded._tag === "None") return undefined;
  const marks = new Map<string, number>();
  for (const mark of decoded.value.marks) {
    if (mark.upto_ms > (marks.get(mark.conv) ?? -Infinity)) marks.set(mark.conv, mark.upto_ms);
  }
  return Object.fromEntries(marks);
};

export const zmBinary = () => process.env.ZM_BIN?.trim() || "zm";
const bdBinary = () => process.env.BD_BIN?.trim() || "bd";
export const ghBinary = () => process.env.GH_BIN?.trim() || "gh";
export const cswapBinary = () => process.env.CSWAP_BIN?.trim() || "cswap";

interface RunInput {
  readonly bin: string;
  readonly args: ReadonlyArray<string>;
  readonly stdin?: string;
  /** zm resolves the project from it when no --project is given. */
  readonly cwd?: string;
  /** How long to wait (default 15 seconds); a run target's acquire boots a VM. */
  readonly timeout?: Duration.Input;
  /** A nonzero exit that still printed a JSON object is an answer, not a failure (`zm host share`). */
  readonly keepJsonOnFailure?: boolean;
}

const GH_TIMEOUT = Duration.seconds(5);
const GH_CACHE = Duration.minutes(5);

const name = (bin: string) => bin.replace(/^.*\//, "");
const describe = (input: RunInput) =>
  `${name(input.bin)} ${input.args.find((arg) => !arg.startsWith("-")) ?? ""}`;

const spawnFailure = (bin: string) => (cause: PlatformError.PlatformError) =>
  cause.reason._tag === "NotFound"
    ? new ZmError({
        reason: "not_installed",
        message: `${name(bin)} is not installed on this machine (looked for "${bin}" on the server's PATH).`,
      })
    : new ZmError({
        reason: "command_failed",
        message: `Could not run ${name(bin)}: ${cause.message}`,
      });

/**
 * zm reads these to act as an agent session; a Z3 started from an agent's shell inherits them,
 * and its posts would then go out as that agent (zm files an agent's note to a person as a report).
 */
export const ZM_AS_PERSON_ENV = {
  extendEnv: true,
  env: {
    ZM_AS: undefined,
    ZM_SESSION: undefined,
    ZM_SCRATCH: undefined,
    ZM_TASK_DEPTH: undefined,
    CLAUDE_CODE_SESSION_ID: undefined,
    CODEX_THREAD_ID: undefined,
  },
} as const;

// A Z3 started from an agent's shell can inherit CLICOLOR_FORCE, and gh then colours JSON even into a pipe.
const PLAIN_OUTPUT_ENV = { CLICOLOR_FORCE: undefined, FORCE_COLOR: undefined, NO_COLOR: "1" };

/** Runs a zm (or bd) command on the server, as the person, and returns its output whatever the exit. */
export const runZmOutput = Effect.fn("zm.runOutput")(function* (input: RunInput) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const output = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(input.bin, [...input.args], {
          ...ZM_AS_PERSON_ENV,
          env: { ...ZM_AS_PERSON_ENV.env, ...PLAIN_OUTPUT_ENV },
          ...(input.cwd ? { cwd: input.cwd } : {}),
        }),
      );
      const writeStdin =
        input.stdin === undefined
          ? Effect.void
          : Stream.run(Stream.encodeText(Stream.make(input.stdin)), handle.stdin);
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          Stream.mkString(Stream.decodeText(handle.stdout)),
          Stream.mkString(Stream.decodeText(handle.stderr)),
          Effect.andThen(writeStdin, handle.exitCode),
        ],
        { concurrency: "unbounded" },
      );
      return { stdout, stderr, exitCode };
    }),
  ).pipe(
    Effect.mapError(spawnFailure(input.bin)),
    Effect.timeoutOrElse({
      duration: input.timeout ?? ZM_TIMEOUT,
      orElse: () =>
        Effect.fail(
          new ZmError({
            reason: "command_failed",
            message: `${describe(input)} did not answer within ${Duration.format(Duration.fromInputUnsafe(input.timeout ?? ZM_TIMEOUT))}.`,
          }),
        ),
    }),
  );
  return output;
});

/** Runs a zm (or bd) command on the server, as the person, and returns its stdout; nonzero exits fail. */
export const runZm = Effect.fn("zm.run")(function* (input: RunInput) {
  const output = yield* runZmOutput(input);
  const printedJson = input.keepJsonOnFailure === true && output.stdout.trimStart().startsWith("{");
  if (output.exitCode !== 0 && !printedJson) {
    const detail = output.stderr.trim().slice(-STDERR_TAIL_CHARS);
    return yield* new ZmError({
      reason: "command_failed",
      message: `${describe(input)} exited ${output.exitCode}${detail ? `: ${detail}` : "."}`,
    });
  }
  return output.stdout;
});

export const hubBinary = () => process.env.HUB_BIN?.trim() || "hub";

/**
 * Files a live lane's item in the project zm resolves from `cwd` (zm's bd door), then hands it to
 * the farm with `hub dispatch`. Filing stands when the farm is missing or refuses; the result says
 * which (docs/zm/live-lanes.md).
 */
export const fileLane = Effect.fn("zm.fileLane")(function* (
  input: { readonly title: string; readonly body: string; readonly cwd: string },
  bins: { readonly bd: string; readonly hub: string } = { bd: bdBinary(), hub: hubBinary() },
) {
  const issueId = (yield* runZm({
    bin: bins.bd,
    args: ["create", input.title, "--description", "-", "--silent"],
    stdin: input.body,
    cwd: input.cwd,
  })).trim();
  if (!issueId || /\s/.test(issueId)) {
    return yield* new ZmError({
      reason: "unexpected_output",
      message: "bd create did not print the new item's id.",
    });
  }
  return yield* runZm({
    bin: bins.hub,
    args: ["dispatch", issueId],
    cwd: input.cwd,
    timeout: "30 seconds",
  }).pipe(
    Effect.map((): ZmLaneFiled => ({ issueId, dispatched: true })),
    Effect.catch((error) =>
      Effect.succeed<ZmLaneFiled>({
        issueId,
        dispatched: false,
        note:
          error.reason === "not_installed"
            ? "Filed. No farm on this machine to start it."
            : `Filed, not started: ${error.message}`,
      }),
    ),
  );
});

// bd prints notices such as "Showing 9 of 2101" around its JSON.
const jsonPart = (stdout: string) => {
  const start = stdout.search(/[[{]/);
  return start === -1 ? stdout : stdout.slice(start);
};

/** Runs `zm <args>` on the server and decodes its stdout as JSON. */
export const runZmJson = Effect.fn("zm.runJson")(function* <S extends Schema.Top>(
  args: ReadonlyArray<string>,
  schema: S,
  bin: string = zmBinary(),
  timeout?: Duration.Input,
  keepJsonOnFailure?: boolean,
) {
  const stdout = yield* runZm({
    bin,
    args,
    ...(timeout === undefined ? {} : { timeout }),
    ...(keepJsonOnFailure === undefined ? {} : { keepJsonOnFailure }),
  });
  return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(jsonPart(stdout)).pipe(
    Effect.mapError(
      (cause) =>
        new ZmError({
          reason: "unexpected_output",
          message: `${name(bin)} ${args.join(" ")} printed JSON T3 cannot read: ${cause.message}`,
        }),
    ),
  );
});

const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max).trimEnd()}…`;

/** Keeps the wire small: a card replaces an ask's body, and work bodies become previews. */
export function trimDecision(decision: ZmDecision): ZmDecision {
  const { ask, work } = decision;
  if (ask?.body !== undefined) {
    const { body, ...rest } = ask;
    return {
      ...decision,
      ask: ask.card ? rest : { ...rest, body: clip(body, DECISION_BODY_CHARS) },
    };
  }
  if (work?.body !== undefined) {
    return { ...decision, work: { ...work, body: clip(work.body, DECISION_BODY_CHARS) } };
  }
  return decision;
}

// The surface lists summaries; a description is a preview, not the record.
const ISSUE_DESCRIPTION_CHARS = 400;
const ISSUE_LIST_LIMIT = "50";
const LABEL_LIST_LIMIT = "200";
// Per conversation, so a busy project never pushes a quiet chat with a teammate out.
const MAIL_LIMIT = ROOM_LIMIT;
// Most mail is agents talking to agents; scan far enough back to find the people.
const MAIL_SCAN_LIMIT = "1000";

const isPerson = (address: string) => address.startsWith("human:") || address === "owners";

/**
 * Team chat's conversations are people talking: a person's note to a teammate or to everyone, and
 * an agent's rare nudge (a kind the sender sets). It also feeds push, so agents' reports stay out
 * (they are the silent Updates feed, `teamUpdates`); decision receipts, asks and notices are
 * Decisions', and mail to agent sessions or to oneself is no one's chat.
 */
export function isTeamMail(mail: ZmMail): boolean {
  if (mail.to === undefined || !isPerson(mail.to)) return false;
  if (mail.kind === "nudge") return true;
  return (
    (mail.kind ?? "note") === "note" &&
    mail.from.startsWith("human:") &&
    mail.from !== mail.to &&
    !isDecisionTraffic(mail) &&
    !isBoxMachinery(mail)
  );
}

// A farm box mails under a person's identity (dev-05 is human:cyd-account): its results and refusals are
// machinery, not that person talking, wherever they were routed.
const BOX_MACHINERY =
  /^(farmer [\w.-]+: |Farm result:|FARM TASK FAILED|Task [\w.-]+\/\w+ finished )/;
const isBoxMachinery = (mail: ZmMail) => BOX_MACHINERY.test(mail.body);

// Asks and their answers go out under the owner's identity; they are Decisions' to show, not chat.
const DECISION_PREFIXES = ["OWNER DECISION", "withdrawn by "];
// A share of one into the room (`sharedToTeam`) is still only a record of a decision.
const SHARED = /^Shared from my Decisions \([^)]*\):\n\n/;
const isDecisionTraffic = (mail: ZmMail) => {
  const body = mail.body.replace(SHARED, "");
  return mail.needs === "human" || DECISION_PREFIXES.some((prefix) => body.startsWith(prefix));
};

/**
 * Decisions > Mail is mail a person must act on: it needs a human, or is a nudge, and zm delivered
 * it to one of the reader's names or to owners. Machines and the GitHub link count only when they
 * need a human. A for-you item (zm SPEC 9) always shows: only the reader's Got it settles it.
 * `recipient` is where zm delivered it; `to` is only what the sender wrote.
 */
export function isDecisionMail(mail: ZmMail, names: ReadonlyArray<string>): boolean {
  const delivered = mail.recipient ?? mail.to;
  if (delivered !== "owners" && !names.some((name) => delivered === `human:${name}`)) return false;
  if (mail.needs === "human" || mail.for_you !== undefined) return true;
  return (
    mail.kind === "nudge" && !mail.from.startsWith("machine:") && mail.from !== "human:zm-github"
  );
}

// The room shows a preview of each mail; expanding one reads it in full from `zm thread`.
const MAIL_PREVIEW_CHARS = 300;

/** argv for `zm mail` scans: the recent window, plus mail to everyone and to and from you. */
export function teamMailScans(me: string | undefined): ReadonlyArray<ReadonlyArray<string>> {
  const base = ["mail", "--json", "--limit", MAIL_SCAN_LIMIT];
  const scans = [base, [...base, "--to=owners"]];
  return me === undefined ? scans : [...scans, [...base, `--from=${me}`], [...base, `--to=${me}`]];
}

const PUSH_SCAN_LIMIT = "200";

/** argv for push's scans: recent mail to everyone and to each name the person goes by. */
export const pushMailScans = (names: ReadonlyArray<string>): ReadonlyArray<ReadonlyArray<string>> =>
  ["owners", ...names.map((name) => `human:${name}`)].map((to) => [
    "mail",
    "--json",
    "--limit",
    PUSH_SCAN_LIMIT,
    `--to=${to}`,
  ]);

/**
 * What push looks at: the Team chat room as the person's names see it, plus each for-you item
 * outside it (zm SPEC 9 news).
 */
export function pushRoom(
  scans: ReadonlyArray<ReadonlyArray<ZmMail>>,
  names: ReadonlyArray<string>,
): ZmMail[] {
  const room = roomOf(scans, undefined, readerOf(names));
  const inRoom = new Set(room.map((mail) => mail.id));
  const news = new Map<string, ZmMail>();
  for (const mail of scans.flat())
    if (mail.for_you !== undefined && !mail.from.startsWith("human:") && !inRoom.has(mail.id))
      news.set(mail.id, mail);
  return [...room, ...news.values()];
}

/** Who the reader is: the addresses mail reaches them at, and the names an @-mention uses. */
interface Reader {
  readonly addresses: ReadonlySet<string>;
  readonly names: ReadonlySet<string>;
}

const readerOf = (names: ReadonlyArray<string>): Reader => ({
  addresses: new Set(names.map((name) => `human:${name}`)),
  names: new Set(names.map((name) => name.toLowerCase())),
});

const meAsReader = (me: string | undefined): Reader =>
  readerOf(me?.startsWith("human:") ? [me.slice("human:".length)] : []);

/** What heads an Updates card: a report to everyone or to the reader, or a person's #agents post. */
const shownReport = (reader: Reader) => (mail: ZmMail) =>
  isPost(mail) ||
  (mail.kind === "report" &&
    (mail.to === "owners" || reader.addresses.has(mail.recipient ?? mail.to ?? "")));

/** A teammate's note to the reader or naming them: it reaches them even under a report. */
const forReader = (mail: ZmMail, reader: Reader) =>
  mail.from.startsWith("human:") &&
  (reader.addresses.has(mail.to ?? "") ||
    mentionNames(mail.body).some((name) => reader.names.has(name.toLowerCase())));

// A link the cut lands in stays whole (a worm share's token is its tail); a longer one is cut before.
const PREVIEW_LINK_CHARS = 512;

function previewBody(body: string): string {
  if (body.length <= MAIL_PREVIEW_CHARS) return body;
  const start = body.slice(0, MAIL_PREVIEW_CHARS).trimEnd().search(/\S+$/);
  const end = start + body.slice(start).search(/\s|$/);
  if (start === -1 || !/https?:\/\//.test(body.slice(start, end))) {
    return clip(body, MAIL_PREVIEW_CHARS);
  }
  if (end - start > PREVIEW_LINK_CHARS) return `${body.slice(0, start).trimEnd()}…`;
  if (body.slice(end).trim() === "") return body.trimEnd();
  return `${body.slice(0, end)} …`;
}

const preview = (mail: ZmTeamMail): ZmTeamMail => {
  const body = previewBody(mail.body);
  if (body === mail.body) return mail;
  return body === mail.body.trimEnd() ? { ...mail, body } : { ...mail, body, clipped: true };
};

/**
 * Your send to several people is one copy per person; the room shows it once (the first copy),
 * with who read theirs, and replies to any copy point at that one.
 */
function foldBatches(mail: ReadonlyArray<ZmMail>, me: string): ZmTeamMail[] {
  const batches = new Map<string, ZmMail[]>();
  for (const entry of mail)
    if (entry.from === me && entry.batch !== undefined)
      batches.set(entry.batch, [...(batches.get(entry.batch) ?? []), entry]);
  const keep = new Map<string, ZmTeamMail>();
  const alias = new Map<string, string>();
  for (const [batch, copies] of batches) {
    const first =
      copies.find((entry) => entry.id === batch) ??
      copies.reduce((left, right) => (right.id < left.id ? right : left));
    // zm records the taker under the address it delivered to.
    const read_by = copies
      .flatMap(({ acked_at: at, acked_by: who, recipient, to }) =>
        at !== undefined && who !== undefined && who === (recipient ?? to) ? [{ who, at }] : [],
      )
      .sort((left, right) => left.at.localeCompare(right.at));
    keep.set(first.id, { ...first, read_by });
    for (const entry of copies) if (entry !== first) alias.set(entry.id, first.id);
  }
  return mail.flatMap((entry): ZmTeamMail[] => {
    if (alias.has(entry.id)) return [];
    const kept = keep.get(entry.id) ?? entry;
    const parent = kept.reply_to === undefined ? undefined : alias.get(kept.reply_to);
    return [parent === undefined ? kept : { ...kept, reply_to: parent }];
  });
}

/** Merges the scans into the room: team mail only, each once, newest first, bodies previewed. */
export const teamRoom = (scans: ReadonlyArray<ReadonlyArray<ZmMail>>, me?: string): ZmTeamMail[] =>
  roomOf(scans, me, meAsReader(me));

function roomOf(
  scans: ReadonlyArray<ReadonlyArray<ZmMail>>,
  me: string | undefined,
  reader: Reader,
): ZmTeamMail[] {
  const all = scans.flat();
  const isShown = shownReport(reader);
  // A reply to an ask or its decision receipt is the decision's, whatever its words.
  const decisions = new Set(all.filter(isDecisionTraffic).map((mail) => mail.id));
  const everything = new Map(all.map((mail) => [mail.id, mail]));
  const byId = new Map<string, ZmMail>();
  for (const mail of all) {
    if (!isTeamMail(mail) || (mail.reply_to !== undefined && decisions.has(mail.reply_to)))
      continue;
    // A reply under a report Updates shows is Updates', even from a person's identity.
    if (reportHead(mail, everything, isShown) !== undefined && !forReader(mail, reader)) continue;
    if (me !== undefined && !isOwnersMail(mail) && mail.from !== me && mail.to !== me) continue;
    byId.set(mail.id, mail);
  }
  const perConversation = new Map<string, number>();
  const room = me === undefined ? [...byId.values()] : foldBatches([...byId.values()], me);
  return room
    .sort((left, right) => right.created.localeCompare(left.created))
    .filter((mail) => {
      const key = conversationId(mail, me);
      const count = (perConversation.get(key) ?? 0) + 1;
      perConversation.set(key, count);
      return count <= MAIL_LIMIT;
    })
    .map(preview);
}

/**
 * Updates: agents' reports to everyone on a project or delivered to the reader, and every scanned
 * mail under one of them in its reply chain, each once, newest first, capped and previewed like a
 * conversation. zm's reports box leaves out mail to owners, so the scans are the source.
 */
export function teamUpdates(
  scans: ReadonlyArray<ReadonlyArray<ZmMail>>,
  me: string | undefined,
): ZmTeamMail[] {
  const isReport = shownReport(meAsReader(me));
  const byId = new Map<string, ZmMail>();
  for (const mail of scans.flat()) byId.set(mail.id, mail);
  const agents: ZmMail[] = [];
  const zm: ZmMail[] = [];
  for (const mail of [...byId.values()].sort((left, right) =>
    right.created.localeCompare(left.created),
  )) {
    const head = reportHead(mail, byId, isReport);
    if (head === undefined) continue;
    // zm's own notices are capped apart, so a burst of them never pushes agents' reports out.
    (isZmAddress(byId.get(head)?.from) ? zm : agents).push(mail);
  }
  return [...agents.slice(0, MAIL_LIMIT), ...zm.slice(0, MAIL_LIMIT)]
    .sort((left, right) => right.created.localeCompare(left.created))
    .map(preview);
}

/** `human:` addresses that wrote to a person or to everyone in the scans; bots write elsewhere. */
export function teamPeople(scans: ReadonlyArray<ReadonlyArray<ZmMail>>): string[] {
  const people = new Set<string>();
  for (const mail of scans.flat()) {
    if (isTeamMail(mail) && mail.from.startsWith("human:") && mail.to !== undefined) {
      people.add(mail.from);
      if (mail.to !== "owners") people.add(mail.to);
    }
  }
  return [...people].sort();
}

const isChannelAddress = (to: unknown): boolean =>
  typeof to === "string" && to.startsWith("channel:");

const CHANNELS_TIMEOUT = Duration.seconds(3);
// Created channels change when people post; the room polls every 15 s and the badge hook reads it
// with Team chat closed, so one read serves several polls.
const CHANNELS_TTL = Duration.seconds(60);

/** argv for one created channel's posts and replies: only as many as the room keeps. */
export const channelScan = (project: string, name: string): ReadonlyArray<string> => [
  `--project=${project}`,
  "mail",
  "--json",
  "--limit",
  String(MAIL_LIMIT),
  `--to=channel:${name}`,
];

/**
 * Channels people created (never the archived ones: they take no posts), each with its newest
 * mail. One good answer serves `ttl`; a slow or failed read returns the last good answer (a
 * channel whose own scan failed keeps its last mail), or none before there is one, so it never
 * holds up the rest of the room.
 */
export const makeCreatedChannels = Effect.fn("zm.makeCreatedChannels")(function* (deps: {
  readonly projects: Effect.Effect<ZmProjectList, ZmError>;
  readonly channels: (slug: string) => Effect.Effect<typeof ZmChannelList.Type, ZmError>;
  readonly mail: (slug: string, name: string) => Effect.Effect<ZmInbox, ZmError>;
  readonly timeout: Duration.Input;
  readonly ttl: Duration.Input;
}) {
  const last = yield* Ref.make<
    { readonly at: number; readonly value: ReadonlyArray<ZmTeamChannel> } | undefined
  >(undefined);
  const ttl = Duration.toMillis(Duration.fromInputUnsafe(deps.ttl));
  const read = (before: ReadonlyArray<ZmTeamChannel>) =>
    deps.projects.pipe(
      Effect.flatMap((projects) =>
        Effect.forEach(
          projects,
          (project) =>
            deps.channels(project.slug).pipe(
              Effect.flatMap((list) =>
                Effect.forEach(
                  list.channels.filter(
                    (channel) => channel.default !== true && channel.archived === undefined,
                  ),
                  (channel) =>
                    deps.mail(project.slug, channel.name).pipe(
                      Effect.map((inbox): ZmTeamChannel => ({
                        project: project.slug,
                        name: channel.name,
                        ...(channel.purpose === undefined ? {} : { purpose: channel.purpose }),
                        mail: [...inbox.mail]
                          .sort((left, right) => right.created.localeCompare(left.created))
                          .map(preview),
                      })),
                      Effect.orElseSucceed(() =>
                        before.find(
                          (entry) => entry.project === project.slug && entry.name === channel.name,
                        ),
                      ),
                    ),
                  { concurrency: 4 },
                ),
              ),
              Effect.orElseSucceed(() => before.filter((entry) => entry.project === project.slug)),
            ),
          { concurrency: 4 },
        ),
      ),
      Effect.map((lists) => lists.flat().filter((entry) => entry !== undefined)),
    );
  return Effect.gen(function* () {
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const before = yield* Ref.get(last);
    if (before !== undefined && now - before.at < ttl) return before.value;
    return yield* read(before?.value ?? []).pipe(
      Effect.timeout(deps.timeout),
      Effect.tap((value) => Ref.set(last, { at: now, value })),
      Effect.orElseSucceed(() => before?.value ?? []),
    );
  });
});

export const teamPostArgs = (input: ZmTeamPostInput): ReadonlyArray<string> => [
  `--project=${input.project}`,
  "send",
  input.to === undefined ? "owners" : typeof input.to === "string" ? input.to : input.to.join(","),
  "-",
  ...(input.to === "all" ? ["--kind=announce"] : ["--needs=any"]),
  // A chat with teammates is theirs and yours alone (zm SPEC "Personal audience"); zm writes each
  // of several people their own copy.
  // A channel's post is the channel's: its readers are the project's, not the participants.
  ...(input.to === undefined || input.to === "all" || isChannelAddress(input.to)
    ? []
    : ["--audience=participants"]),
  ...(input.replyTo === undefined ? [] : [`--reply-to=${input.replyTo}`]),
];

export const sessionSendArgs = (input: ZmSessionSendInput): ReadonlyArray<string> => [
  `--project=${input.project}`,
  "send",
  input.address,
  "-",
];

export const mentionArgs = (
  project: string,
  name: string,
  workId: string,
): ReadonlyArray<string> => [
  `--project=${project}`,
  "send",
  `human:${name}`,
  "-",
  `--ref=${workId}`,
  "--needs=any",
];

const ZmWorkProject = Schema.Struct({ project: Schema.String });

const projectArgs = (project: string | undefined) =>
  project === undefined ? ["--all-projects"] : [`--project=${project}`];

/** bd argv for a list view; `blocked` and `epics` run per project, so they are not here. */
export function issueListArgs(input: ZmIssuesInput): ReadonlyArray<string> | null {
  switch (input.view) {
    case "ready":
      return ["ready", ...projectArgs(input.project), "--json", "--limit", ISSUE_LIST_LIMIT];
    case "closed":
      return [
        "list",
        ...projectArgs(input.project),
        "--status=closed",
        "--sort=closed",
        "--json",
        "--limit",
        ISSUE_LIST_LIMIT,
      ];
    case "children":
      return input.parent === undefined ? null : ["children", input.parent, "--json"];
    case "label":
      return input.label === undefined
        ? null
        : [
            "list",
            ...projectArgs(input.project),
            `--label=${input.label}`,
            "--json",
            "--limit",
            LABEL_LIST_LIMIT,
          ];
    default:
      return null;
  }
}

const EPICS_SQL = `SELECT e.id, e.title, e.status, e.priority, e.assignee, e.updated_at, COUNT(c.id) AS child_count, COALESCE(SUM(CASE WHEN c.status = 'closed' THEN 1 ELSE 0 END), 0) AS closed_children FROM issues e LEFT JOIN dependencies d ON d.depends_on_issue_id = e.id AND d.type = 'parent-child' LEFT JOIN issues c ON c.id = d.issue_id WHERE e.issue_type = 'epic' AND e.status != 'closed' GROUP BY e.id`;
const THEMES_SQL = `SELECT l.label AS label, COUNT(*) AS open FROM labels l JOIN issues i ON i.id = l.issue_id WHERE i.status != 'closed' GROUP BY l.label`;

// SQL rows carry nulls where bd's own JSON leaves a field out.
const EpicRow = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: Schema.String,
  priority: Schema.NullOr(Schema.Number),
  assignee: Schema.NullOr(Schema.String),
  updated_at: Schema.NullOr(Schema.String),
  child_count: Schema.Number,
  closed_children: Schema.Number,
});

const withoutNulls = <T extends object>(row: T) =>
  Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)) as {
    [K in keyof T]: Exclude<T[K], null>;
  };

const byPriority = (a: BdIssue, b: BdIssue) =>
  (a.priority ?? 9) - (b.priority ?? 9) || (b.updated_at ?? "").localeCompare(a.updated_at ?? "");

/** Label counts summed across projects, most-used first. */
export function mergeThemes(perProject: ReadonlyArray<ReadonlyArray<ZmIssueTheme>>) {
  const totals = new Map<string, number>();
  for (const theme of perProject.flat()) {
    totals.set(theme.label, (totals.get(theme.label) ?? 0) + theme.open);
  }
  return [...totals]
    .map(([label, open]) => ({ label, open }))
    .sort((a, b) => b.open - a.open || a.label.localeCompare(b.label));
}

/**
 * The writes one issue edit runs, in order. Values ride in `--flag=value` form so a title
 * starting with "-" stays a value; the description goes through stdin.
 */
export function issueEditCommands(input: ZmIssueEditInput): ReadonlyArray<RunInput> {
  const bd = (args: ReadonlyArray<string>, stdin?: string): RunInput =>
    stdin === undefined ? { bin: bdBinary(), args } : { bin: bdBinary(), args, stdin };
  switch (input.action) {
    case "update": {
      const args = [
        ...(input.title === undefined ? [] : [`--title=${input.title}`]),
        ...(input.status === undefined ? [] : [`--status=${input.status}`]),
        ...(input.priority === undefined ? [] : [`--priority=${input.priority}`]),
        ...(input.addLabels ?? []).map((label) => `--add-label=${label}`),
        ...(input.removeLabels ?? []).map((label) => `--remove-label=${label}`),
        ...(input.description === undefined ? [] : ["--stdin", "--allow-empty-description"]),
      ];
      return args.length === 0 ? [] : [bd(["update", input.id, ...args], input.description)];
    }
    case "claim":
      return [bd(["update", input.id, "--claim"])];
    case "release":
      return [
        { bin: zmBinary(), args: ["release", `bd:${input.id}`] },
        bd(["update", input.id, "--status=open", "--assignee="]),
      ];
    case "close":
      return [bd(["close", input.id, "--reason-file=-"], input.reason)];
    case "reopen":
      return [bd(["reopen", input.id])];
  }
}

const listSummary = (issue: BdIssue): BdIssue => {
  const { description: _description, ...rest } = issue;
  return rest;
};

const AGENT_DECISIONS_LIMIT = 30;
const AGENT_DECISION_CHARS = 1500;
const AGENT_DECISIONS_SQL = `SELECT c.issue_id, i.title, c.text, c.author, c.created_at FROM comments c LEFT JOIN issues i ON i.id = c.issue_id WHERE c.text LIKE 'AGENT DECISION%' ORDER BY c.created_at DESC LIMIT ${AGENT_DECISIONS_LIMIT}`;

/** The newest agent decisions across projects, each a short preview. */
export function latestAgentDecisions<T extends ZmAgentDecision>(rows: ReadonlyArray<T>) {
  return [...rows]
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, AGENT_DECISIONS_LIMIT)
    .map((row) => ({ ...row, text: clip(row.text, AGENT_DECISION_CHARS) }));
}

const notBdItem = (workId: string) =>
  new ZmError({
    reason: "command_failed",
    message: `${workId} is not a bd work item, so T3 cannot comment on it.`,
  });

/** A model's reading of a report's body (`undefined` when none answered), and where answers are kept. */
export interface ReportJudge {
  readonly judge: (body: string) => Effect.Effect<ReportVerdict>;
  readonly store: JudgementStore;
  /** Whose turn an approved, not done ask is (turnJudge.ts); without it no card says. */
  readonly judgeTurn?: ((input: string) => Effect.Effect<TurnVerdict | undefined>) | undefined;
}

// One judgement store per Z3 home: handlers are built for each connection, a report is judged once.
const judgementsByHome = new Map<string, ReturnType<typeof makeReportJudgements>>();

const sharedJudgements = Effect.fn("zm.sharedJudgements")(function* (
  home: string,
  { judge, store }: ReportJudge,
) {
  const existing = judgementsByHome.get(home);
  if (existing) return existing;
  const initial = yield* store.load;
  // Another connection may have built it while the store was read.
  const raced = judgementsByHome.get(home);
  if (raced) return raced;
  const made = makeReportJudgements({ judge, initial, save: store.save });
  judgementsByHome.set(home, made);
  return made;
});

// Turns are judged once per Z3 home and kept in memory: only asks approved and not done are judged,
// a handful at a time, so a restart pays for few looks again.
const turnsByHome = new Map<string, ReturnType<typeof makeTurnJudgements>>();
export const makeTurnJudgements = (
  judgeTurn: (input: string) => Effect.Effect<TurnVerdict | undefined>,
  initial?: ReadonlyArray<readonly [string, TurnVerdict]>,
) =>
  makeJudgements({
    judge: judgeTurn,
    keep: (verdict: TurnVerdict) => verdict,
    name: "turn judge",
    ...(initial ? { initial } : {}),
  });

const sharedTurns = (home: string, judgeTurn: Parameters<typeof makeTurnJudgements>[0]) => {
  const existing = turnsByHome.get(home);
  if (existing) return existing;
  const made = makeTurnJudgements(judgeTurn);
  turnsByHome.set(home, made);
  return made;
};

/**
 * Puts the judged turn on each decided ask zm still holds as approved, not done; the rest are
 * judged in the background and show on a later read.
 */
export const judgeTurns = Effect.fn("zm.judgeTurns")(function* (
  decisions: ReadonlyArray<ZmDecision>,
  turns: ReturnType<typeof makeTurnJudgements> | undefined,
) {
  if (turns === undefined) return decisions;
  const waiting = decisions.flatMap((entry) =>
    entry.ask && entry.ask.status !== "open" && entry.ask.action_state?.state === "approved"
      ? [entry.ask]
      : [],
  );
  if (waiting.length === 0) return decisions;
  const { judgements, start } = turns.read(
    waiting.map((ask) => ({ id: ask.id, body: turnInput(ask) })),
  );
  yield* Effect.forkDetach(start);
  const byId = new Map(waiting.map((ask, index) => [ask.id, judgements[index]]));
  return decisions.map((entry) => {
    const turn = entry.ask && byId.get(entry.ask.id);
    return turn === undefined || turn === "held" ? entry : { ...entry, turn };
  });
});

const PUSH_LOOK_EVERY = "30 seconds";
type Push = Effect.Success<ReturnType<typeof makePush>>;
// Handlers are built for each connection; one push store and watcher serve each Z3 home.
const pushByHome = new Map<string, Push>();

const sharedPush = Effect.fn("zm.sharedPush")(function* (options: Parameters<typeof makePush>[0]) {
  const existing = pushByHome.get(options.home);
  if (existing) return existing;
  const push = yield* makePush(options);
  pushByHome.set(options.home, push);
  yield* push
    .tick()
    .pipe(
      Effect.ignoreCause({ log: true }),
      Effect.repeat(Schedule.spaced(PUSH_LOOK_EVERY)),
      Effect.forkDetach,
    );
  return push;
});

/**
 * Puts each report's judged reading on it (`judged`), from what is already known; the reports not
 * yet judged are judged in the background and show on a later read. A reply keeps no reading.
 */
const judgeUpdates = Effect.fn("zm.judgeUpdates")(function* (
  updates: ReadonlyArray<ZmTeamMail>,
  scans: ReadonlyArray<ReadonlyArray<ZmMail>>,
  judgements: ReturnType<typeof makeReportJudgements> | undefined,
) {
  if (judgements === undefined) return updates;
  const bodies = new Map(scans.flat().map((mail) => [mail.id, mail.body]));
  const reports = updates.filter((mail) => mail.kind === "report");
  const { judgements: known, start } = judgements.read(
    reports.map((mail) => ({ id: mail.id, body: bodies.get(mail.id) ?? mail.body })),
  );
  yield* Effect.forkDetach(start);
  const byId = new Map(reports.map((mail, index) => [mail.id, known[index]]));
  return updates.map((mail) => {
    const judged = byId.get(mail.id);
    return judged === undefined ? mail : { ...mail, judged };
  });
});

/**
 * Handlers for `ZM_WS_RPCS`, spread into the server's WebSocket RPC handlers. `home` is the
 * server's base directory, where Z3's approver key lives.
 */
export const makeZmWsHandlers = Effect.fn("zm.makeWsHandlers")(function* (options: {
  readonly home: string;
  /** The calling T3 session's scopes; a credential for another environment never exceeds them. */
  readonly scopes?: ReadonlyArray<string>;
  /** Where cswap's auto-switch LaunchAgent lives; without it the toggle reads as unavailable. */
  readonly host?: CswapAutoHost;
  /** How long `zm.mail` waits for zm's read marks before leaving them out. */
  readonly readMarksTimeout?: Duration.Input;
  /** How long `zm.mail` waits for created channels, and how long a good answer is reused. */
  readonly channelsTimeout?: Duration.Input;
  readonly channelsTtl?: Duration.Input;
  /** Without it no report is judged. */
  readonly judgeReport?: ReportJudge | undefined;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const approver = yield* makeApprover(options.home);
  const owner = makeOwner(thisHost(), approver);
  const judgements =
    options.judgeReport === undefined
      ? undefined
      : yield* sharedJudgements(options.home, options.judgeReport);
  const turns =
    options.judgeReport?.judgeTurn === undefined
      ? undefined
      : sharedTurns(options.home, options.judgeReport.judgeTurn);
  const exclusiveShare = yield* makeShareGate();
  const provide = Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner);
  const json = <S extends Schema.Top>(args: ReadonlyArray<string>, schema: S) =>
    runZmJson(args, schema).pipe(provide);
  const share = (args: ReadonlyArray<string>, input: ZmHostShareInput) =>
    runZmJson(
      args,
      ZmHostShareResult,
      zmBinary(),
      input.dryRun ? HOST_PREVIEW_TIMEOUT : HOST_SHARE_TIMEOUT,
      true,
    );
  const write = (input: RunInput) => runZm(input).pipe(Effect.as({}), provide);
  // A send lists the key, publishes this machine's, signs and posts: more than one round trip.
  const secretRun: ZmRun = (args, stdin) =>
    runZmOutput({
      bin: zmBinary(),
      args,
      ...(stdin === undefined ? {} : { stdin }),
      timeout: "30 seconds",
    }).pipe(provide);
  // The /ws upgrade these handlers are built under; with none (not a socket) no secret is taken.
  const upgrade = yield* Effect.serviceOption(HttpServerRequest.HttpServerRequest);
  const caller =
    upgrade._tag === "Some" && upgrade.value.remoteAddress._tag === "Some"
      ? upgrade.value.remoteAddress.value
      : undefined;
  const fileSystem = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;
  const autoTarget = cswapAutoTarget(
    options.host ?? { platform: "linux", homeDirectory: "" },
    (args) => runZm({ bin: "launchctl", args }).pipe(provide),
  );
  // Two clients flipping the toggle at once would interleave enable, disable and bootout.
  const autoSwitchLock = yield* Semaphore.make(1);
  const withFiles = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
    effect.pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, pathService),
    );
  const bdJson = <S extends Schema.Top>(args: ReadonlyArray<string>, schema: S) =>
    runZmJson(args, schema, bdBinary()).pipe(provide);
  // One read of every project's VMs serves every client for a while: two zm commands a project.
  const boxes = yield* readBoxes(json).pipe(
    Effect.cachedWithTTL((exit) => (Exit.isSuccess(exit) ? "30 seconds" : 0)),
  );
  const ended = yield* endedSessionsBehindPolls(json);
  // One look at main's CI serves every client for a while; a failed look is retried next ask.
  const mainCi = yield* readMainCi(
    (args, schema, bin) => runZmJson(args, schema, bin).pipe(provide),
    ghBinary(),
  ).pipe(Effect.cachedWithTTL((exit) => (Exit.isSuccess(exit) ? MAIN_CI_TTL : 0)));
  // gh for months a project has already closed is read once and kept on disk; the current month
  // and week are re-read at most this often per checkout.
  const rankRun: RankRun = (bin, args, cwd) =>
    runZm({ bin, args, timeout: "60 seconds", ...(cwd === undefined ? {} : { cwd }) }).pipe(
      provide,
    );
  const rankStore = makeRankFileStore(
    fileSystem,
    approverKeyPath(options.home)?.replace(/approver\.json$/, "rank-weeks.json"),
  );
  // Shared by every connection to this server: two tabs, or a reload mid-read, wait on one read.
  const rank: Cache.Cache<string, ZmRank, ZmError> =
    rankCaches.get(options.home) ??
    (yield* Cache.makeWith<string, ZmRank, ZmError>(
      (cwd: string) =>
        rankRepos(rankRun, { zm: zmBinary(), git: "git" }, cwd).pipe(
          Effect.flatMap((repos) =>
            DateTime.now.pipe(
              Effect.flatMap((now) => readRank(rankRun, ghBinary(), repos, rankStore, now)),
            ),
          ),
        ),
      { capacity: 32, timeToLive: (exit) => (Exit.isSuccess(exit) ? RANK_TTL : Duration.zero) },
    ));
  rankCaches.set(options.home, rank);
  // Asked beside the mail scans, so it adds no wait: a daemon without the route (404), one that
  // is slow, or any other failure just leaves the marks out and the local ones stand.
  const readReadMarks = zmSocketRequest("GET", "/v0/mail/read-marks").pipe(
    Effect.map((answer) => (answer.status === 200 ? decodeReadMarks(answer.body) : undefined)),
    Effect.timeout(options.readMarksTimeout ?? READ_MARKS_TIMEOUT),
    Effect.orElseSucceed(() => undefined),
  );
  const slugs = (project: string | undefined) =>
    project === undefined
      ? json(["project", "ls", "--json"], ZmProjectList).pipe(
          Effect.map((projects) => projects.map((entry) => entry.slug)),
        )
      : Effect.succeed([project]);
  const createdChannels = yield* makeCreatedChannels({
    projects: json(["project", "ls", "--json"], ZmProjectList),
    channels: (slug) => json([`--project=${slug}`, "channel", "ls", "--json"], ZmChannelList),
    mail: (slug, name) => json(channelScan(slug, name), ZmInbox),
    timeout: options.channelsTimeout ?? CHANNELS_TIMEOUT,
    ttl: options.channelsTtl ?? CHANNELS_TTL,
  });
  /** Runs `query` in each project; one project without native issues does not sink the rest. */
  const perProject = <A>(
    project: string | undefined,
    query: (slug: string) => Effect.Effect<ReadonlyArray<A>, ZmError>,
  ) =>
    slugs(project).pipe(
      Effect.flatMap((list) =>
        Effect.forEach(
          list,
          (slug) =>
            project === undefined ? query(slug).pipe(Effect.orElseSucceed(() => [])) : query(slug),
          { concurrency: 4 },
        ),
      ),
    );
  const aliases = json(["identity", "alias", "ls", "--json"], ZmAliases).pipe(
    Effect.map((names) => [names.identity, ...names.aliases]),
  );
  // Read at most once a minute: the lists poll, and the directory is merged across authorities.
  const directoryRead = yield* json(["people", "--json"], ZmPeople).pipe(
    Effect.map((list) => list.people),
    Effect.cachedWithTTL((exit) => (Exit.isSuccess(exit) ? REMOTES_TTL : 0)),
  );
  // A zm without the people directory just has none: the reader then falls back to its aliases.
  const directory = directoryRead.pipe(Effect.orElseSucceed((): ReadonlyArray<ZmPerson> => []));
  // Who the reader is, read once for routing, push, alerts and label routing: the directory's own
  // row, with all of the person's names (an older zm without it keeps this machine's aliases, and
  // an older ask keeps naming by them). The local names come first: they are in that row.
  const readerView = Effect.all(
    {
      local: aliases.pipe(Effect.orElseSucceed((): ReadonlyArray<string> => [])),
      people: directory,
    },
    { concurrency: 2 },
  ).pipe(Effect.map(({ local, people }) => readerFrom(local, people)));
  const readerNames = readerView.pipe(Effect.map((view) => view.names));
  // The machine zm names itself by, for the Decisions header; an older zm just leaves it out.
  const machineName = yield* Effect.cachedWithTTL(
    json(["whoami", "--json"], Schema.Struct({ machine: Schema.String })).pipe(
      Effect.map((who): string | undefined => who.machine),
      Effect.orElseSucceed((): string | undefined => undefined),
    ),
    GH_CACHE,
  );
  const listDecisions = Effect.all(
    {
      list: json(["ask", "inbox", "--json"], ZmDecisionList),
      view: readerView,
      machine: machineName,
    },
    { concurrency: 3 },
  ).pipe(
    Effect.flatMap(({ list, view, machine }) =>
      judgeTurns(list.decisions, turns).pipe(
        Effect.map((decisions) => ({ list, decisions, view, machine })),
      ),
    ),
    Effect.map(({ list, decisions, view, machine }) => {
      const threadOf = askThreadsFor(options.home)?.threadOf;
      return {
        decisions: decisions.map((entry) => {
          const threadId = entry.ask && threadOf?.(entry.ask.id);
          return trimDecision(threadId ? { ...entry, thread_id: threadId } : entry);
        }),
        reader: view.names,
        ...(view.person ? { readerPerson: view.person } : {}),
        ...(view.people.length > 0 ? { people: view.people } : {}),
        ...(machine ? { machine } : {}),
        ...(list.skipped?.length ? { skipped: list.skipped } : {}),
        ...(list.behind?.length ? { behind: list.behind } : {}),
      };
    }),
  );
  // This Mac's own GitHub login, read here and only offered as a suggestion; it is never sent anywhere.
  const localGithub = yield* Effect.cachedWithTTL(
    runZm({
      bin: ghBinary(),
      args: ["api", "user", "--jq", ".login"],
      timeout: GH_TIMEOUT,
    }).pipe(
      provide,
      Effect.map((out): string | undefined => out.trim() || undefined),
      Effect.orElseSucceed((): string | undefined => undefined),
    ),
    GH_CACHE,
  );
  const ownerStatuses = Effect.fn("zm.ownerStatuses")(function* (projects: ReadonlyArray<string>) {
    const list: ZmOwnerList = yield* owner.statuses(projects);
    if (!list.projects.some((status) => status.github === null)) return list;
    // Only for an unlinked Mac, and cached: gh's login changes only on a re-login.
    const login = yield* localGithub;
    return login ? { ...list, localGithub: login } : list;
  });
  // An answer given here reaches the asking agent's thread now, not at the next look.
  const sendAnswers = <A, E, R>(answer: Effect.Effect<A, E, R>) =>
    answer.pipe(
      Effect.tap(() => {
        const askThreads = askThreadsFor(options.home);
        return askThreads === undefined
          ? Effect.void
          : askThreads.tick().pipe(Effect.ignoreCause({ log: true }), Effect.forkDetach);
      }),
    );
  // A reply to an ended agent's report goes on into its thread here; zm already stored it, so a
  // failure here never fails the reply.
  const toEndedAgent = (reportId: string, stdout: string) => {
    const replies = reportRepliesFor(options.home);
    if (replies === undefined) return Effect.void;
    return decodeReply(stdout.slice(stdout.indexOf("{"))).pipe(
      Effect.flatMap((reply) =>
        sessionMachine(reply.to ?? "") === undefined
          ? Effect.void
          : json(["thread", reportId, "--json"], ZmInbox).pipe(
              Effect.map((thread) => thread.mail.find((mail) => mail.id === reportId)),
              Effect.flatMap((report) =>
                report === undefined ? Effect.void : replies.send({ report, reply }),
              ),
            ),
      ),
      Effect.ignoreCause({ log: true }),
    );
  };
  // Team chat says whether a reply would resume an ended agent's thread.
  const withResume = (mail: ReadonlyArray<ZmTeamMail>) => {
    const replies = reportRepliesFor(options.home);
    if (replies === undefined) return Effect.succeed(mail);
    const senders = [...new Set(mail.map((entry) => entry.from))].filter(
      (from) => sessionMachine(from) !== undefined,
    );
    return machineName.pipe(
      Effect.flatMap((machine) =>
        Effect.forEach(
          senders,
          (from) =>
            replies.resume(from, machine).pipe(
              Effect.orElseSucceed(() => undefined),
              Effect.map((resume) => [from, resume] as const),
            ),
          { concurrency: 8 },
        ),
      ),
      Effect.map((pairs) => {
        const resumeOf = new Map(pairs);
        return mail.map((entry) => {
          const resume = resumeOf.get(entry.from);
          return resume === undefined ? entry : { ...entry, resume };
        });
      }),
    );
  };
  // Push reads only mail to the person and to everyone: where mentions, nudges and news land.
  const listMail = aliases.pipe(
    Effect.flatMap((names) =>
      Effect.forEach(pushMailScans(names), (args) => json(args, ZmInbox), {
        concurrency: 4,
      }).pipe(
        Effect.map((inboxes) => ({
          mail: pushRoom(
            inboxes.map((inbox) => inbox.mail),
            names,
          ),
          names,
        })),
      ),
    ),
  );
  const push = yield* sharedPush({ home: options.home, listDecisions, listMail });
  // Team chat's "you"; a zm without identities still shows the room, just without one.
  const identity = yield* Effect.cached(
    json(["identity", "alias", "ls", "--json"], ZmAliases).pipe(
      Effect.map((names): string | undefined => `human:${names.identity}`),
      Effect.orElseSucceed(() => undefined),
    ),
  );
  const remotes = yield* json(["remotes", "--json"], ZmRemotes).pipe(
    Effect.cachedWithTTL((exit) => (Exit.isSuccess(exit) ? REMOTES_TTL : 0)),
  );
  // The card names the pool, or offers a choice of pools, before Share runs.
  // and the machine it describes, which is not the viewer's when the panel shows another machine.
  const hostDoctor = Effect.gen(function* () {
    const report = yield* readHostDoctor(json);
    const pools = yield* remotes.pipe(
      Effect.map(joinedPools),
      Effect.orElseSucceed((): ReadonlyArray<string> | undefined => undefined),
    );
    const machine = yield* machineName;
    return {
      ...report,
      ...(pools === undefined ? {} : { pools }),
      ...(machine === undefined ? {} : { machine }),
    };
  });
  // The pool comes only from the caller, so a share lends to exactly the pool the card showed.
  const hostShare = Effect.fn("zm.hostShare")(function* (input: ZmHostShareInput) {
    const args = hostShareArgs(input);
    if (typeof args === "string") {
      return yield* new ZmError({ reason: "command_failed", message: args });
    }
    const run = share(args, input);
    const result = yield* input.dryRun ? run : exclusiveShare(run);
    return input.pool === undefined ? result : { ...result, pool: input.pool };
  }, provide);
  const ensureEnvironment = Effect.fn("zm.environmentEnsure")(function* (
    input: ZmEnvironmentEnsureInput,
  ) {
    const scopes = yield* credentialScopes(options.scopes ?? [], input.scopes);
    const stdout = yield* runZm({
      bin: zmBinary(),
      args: ensureArgs(input, scopes),
      timeout: ZM_T3_TIMEOUT,
    }).pipe(provide);
    const raw = yield* decodeT3Environment(jsonPart(stdout)).pipe(
      // The decode error would quote the output, and the output holds a credential.
      Effect.mapError(
        () =>
          // oxlint-disable-next-line t3code/require-error-cause -- ZmError goes to clients, and the cause would quote zm's raw output.
          new ZmError({
            reason: "unexpected_output",
            message: "zm t3 printed JSON this Mezze cannot read; update zm or Mezze.",
          }),
      ),
    );
    return toZmEnvironment(raw);
  });
  // A comment that @-mentions teammates reaches each in Team chat, linked to the item. The comment
  // stands either way; a name zm knows no person by is not a teammate.
  const mentionTeammates = Effect.fn("zm.mentionTeammates")(
    function* (input: { readonly workId: string; readonly body: string }) {
      const me = yield* identity;
      const names = mentionNames(input.body).filter((name) => `human:${name}` !== me);
      if (names.length === 0) return;
      const { project } = yield* json(["work", "show", input.workId, "--json"], ZmWorkProject);
      yield* Effect.forEach(
        names,
        (name) =>
          write({
            bin: zmBinary(),
            args: mentionArgs(project, name, input.workId),
            stdin: input.body,
          }).pipe(Effect.ignoreCause({ log: true })),
        { concurrency: 4, discard: true },
      );
    },
    Effect.ignoreCause({ log: true }),
  );
  return {
    [ZM_WS_METHODS.sessions]: (_input: {}) => json(["ls", "--json"], ZmSessionList),
    [ZM_WS_METHODS.projects]: (_input: {}) => json(["project", "ls", "--json"], ZmProjectList),
    [ZM_WS_METHODS.inbox]: (_input: {}) =>
      Effect.all(
        { inbox: json(["inbox", "--json"], ZmInbox), names: readerNames },
        { concurrency: 2 },
      ).pipe(
        Effect.map(({ inbox, names }) => ({
          ...inbox,
          mail: inbox.mail.filter((mail) => isDecisionMail(mail, names)),
        })),
      ),
    [ZM_WS_METHODS.decisions]: (_input: {}) => listDecisions,
    [ZM_WS_METHODS.secretKey]: (input: ZmSecretKeyInput) => listSecretKeys(input, secretRun),
    [ZM_WS_METHODS.secretSend]: (input: ZmSecretSendInput) => sendSecret(input, secretRun, caller),
    [ZM_WS_METHODS.agentDecisions]: (_input: {}) =>
      json(["project", "ls", "--json"], ZmProjectList).pipe(
        Effect.flatMap((projects) =>
          Effect.forEach(
            projects,
            (project) =>
              runZmJson(
                ["--project", project.slug, "sql", AGENT_DECISIONS_SQL, "--json"],
                Schema.Array(ZmAgentDecision),
                bdBinary(),
              ).pipe(
                provide,
                Effect.map((rows) => rows.map((row) => ({ ...row, project: project.slug }))),
                // A project without native issues has no comments table to read.
                Effect.orElseSucceed(() => []),
              ),
            { concurrency: 4 },
          ),
        ),
        Effect.map((perProject) => ({ decisions: latestAgentDecisions(perProject.flat()) })),
      ),
    [ZM_WS_METHODS.inflight]: (_input: {}) =>
      json(["inflight", "--json"], ZmInflightOutput).pipe(
        Effect.map((list) =>
          list.map((entry) =>
            entry.item.body === undefined
              ? entry
              : {
                  ...entry,
                  item: { ...entry.item, body: clip(entry.item.body, ISSUE_DESCRIPTION_CHARS) },
                },
          ),
        ),
      ),
    [ZM_WS_METHODS.issues]: (input: ZmIssuesInput) => {
      if (input.view === "blocked") {
        return perProject(input.project, (slug) =>
          bdJson([`--project=${slug}`, "blocked", "--json"], BdIssueList),
        ).pipe(Effect.map((lists) => lists.flat().map(listSummary).sort(byPriority)));
      }
      if (input.view === "epics") {
        return perProject(input.project, (slug) =>
          bdJson([`--project=${slug}`, "sql", EPICS_SQL, "--json"], Schema.Array(EpicRow)),
        ).pipe(Effect.map((lists) => lists.flat().map(withoutNulls).sort(byPriority)));
      }
      const args = issueListArgs(input);
      if (args === null) {
        return Effect.fail(
          new ZmError({ reason: "command_failed", message: `The ${input.view} view needs a key.` }),
        );
      }
      return bdJson(args, BdIssueList).pipe(Effect.map((list) => list.map(listSummary)));
    },
    [ZM_WS_METHODS.issueThemes]: (input: { readonly project?: string }) =>
      perProject(input.project, (slug) =>
        bdJson(
          [`--project=${slug}`, "sql", THEMES_SQL, "--json"],
          Schema.Array(Schema.Struct({ label: Schema.String, open: Schema.Number })),
        ),
      ).pipe(Effect.map(mergeThemes)),
    [ZM_WS_METHODS.workRead]: (input: { readonly project: string; readonly id: string }) =>
      json([`--project=${input.project}`, "work", "show", input.id, "--json"], ZmWorkRecord).pipe(
        Effect.filterOrFail(
          (item) => item.id === input.id,
          () =>
            new ZmError({
              reason: "command_failed",
              message: "The draft returned a different work item.",
            }),
        ),
      ),
    [ZM_WS_METHODS.issue]: (input: { readonly id: string }) =>
      Effect.all(
        {
          issue: bdJson(["show", input.id, "--json"], Schema.Array(BdIssueRecord)).pipe(
            Effect.flatMap((list) =>
              list[0]
                ? Effect.succeed(list[0])
                : Effect.fail(
                    new ZmError({ reason: "command_failed", message: `No issue ${input.id}.` }),
                  ),
            ),
          ),
          children: bdJson(["children", input.id, "--json"], BdIssueList).pipe(
            Effect.map((list) => list.map(listSummary).sort(byPriority)),
          ),
          comments: bdJson(["comments", input.id, "--json"], Schema.Array(BdComment)),
          holder: json(
            ["who", `bd:${input.id}`, "--json"],
            Schema.Struct({ lease: Schema.optionalKey(Schema.Struct({ holder: Schema.String })) }),
          ).pipe(
            Effect.map((who) => who.lease?.holder),
            Effect.orElseSucceed(() => undefined),
          ),
        },
        { concurrency: 4 },
      ).pipe(
        Effect.map(({ holder, ...detail }) =>
          holder === undefined ? detail : { ...detail, holder },
        ),
      ),
    [ZM_WS_METHODS.issueEdit]: (input: ZmIssueEditInput) =>
      Effect.forEach(issueEditCommands(input), write, { discard: true }).pipe(Effect.as({})),
    [ZM_WS_METHODS.mail]: (_input: {}) =>
      identity.pipe(
        Effect.flatMap((me) =>
          Effect.all(
            {
              inboxes: Effect.forEach(teamMailScans(me), (args) => json(args, ZmInbox), {
                concurrency: 4,
              }),
              marks: readReadMarks,
              channels: createdChannels,
            },
            { concurrency: 3 },
          ).pipe(
            Effect.flatMap(
              Effect.fnUntraced(function* ({ inboxes, marks, channels }) {
                const scans = inboxes.map((inbox) => inbox.mail);
                const mail = teamRoom(scans, me);
                const people = teamPeople(scans);
                const updates = yield* withResume(
                  yield* judgeUpdates(teamUpdates(scans, me), scans, judgements),
                );
                return {
                  mail,
                  ...(me === undefined ? {} : { me }),
                  people,
                  updates,
                  ...(marks === undefined ? {} : { marks }),
                  ...(channels.length === 0 ? {} : { channels }),
                };
              }),
            ),
          ),
        ),
      ),
    [ZM_WS_METHODS.thread]: (input: { readonly id: string }) =>
      json(["thread", input.id, "--json"], ZmInbox),
    [ZM_WS_METHODS.machines]: (_input: {}) =>
      readMachines(json, { presence: readZmPresence(zmSocketPath(undefined)), remotes, ended }),
    [ZM_WS_METHODS.boxes]: (_input: {}) => boxes,
    [ZM_WS_METHODS.environmentEnsure]: (input: ZmEnvironmentEnsureInput) =>
      ensureEnvironment(input),
    [ZM_WS_METHODS.mainCi]: (_input: {}) => mainCi,
    [ZM_WS_METHODS.rank]: (input: ZmRankInput) => Cache.get(rank, input.cwd),
    [ZM_WS_METHODS.hostDoctor]: (_input: {}) => hostDoctor,
    [ZM_WS_METHODS.hostShare]: hostShare,
    [ZM_WS_METHODS.connections]: (_input: {}) => readConnections(json),
    [ZM_WS_METHODS.access]: (_input: {}) => readAccess(json),
    [ZM_WS_METHODS.accessRevoke]: (input: ZmAccessRevokeInput) =>
      write({ bin: zmBinary(), args: accessRevokeArgs(input) }),
    [ZM_WS_METHODS.approverPairMe]: (input: ZmPairMeInput) => pairMe(json, input),
    [ZM_WS_METHODS.mailReply]: (input: { readonly id: string; readonly body: string }) =>
      runZm({ bin: zmBinary(), args: ["reply", "--json", input.id, "-"], stdin: input.body }).pipe(
        provide,
        Effect.flatMap((stdout) => toEndedAgent(input.id, stdout)),
        Effect.as({}),
      ),
    [ZM_WS_METHODS.teamPost]: (input: ZmTeamPostInput) =>
      write({ bin: zmBinary(), args: teamPostArgs(input), stdin: input.body }),
    // Got it: the person's own read of a for-you item (zm SPEC 9 "For you"). zm takes it only from the
    // person it is addressed to on its socket, never a session; there is no zm command for it.
    [ZM_WS_METHODS.mailGotIt]: (input: { readonly id: string }) =>
      zmSocketRequest("POST", `/v0/mail/${encodeURIComponent(input.id)}/got-it`, {}).pipe(
        Effect.flatMap((answer) =>
          answer.status >= 200 && answer.status < 300
            ? Effect.succeed({})
            : Effect.fail(
                new ZmError({ reason: "command_failed", message: zmAnswerDetail(answer) }),
              ),
        ),
      ),
    // Read marks: where the person has read each conversation, kept by zm so every device agrees.
    // Same socket rule as Got it; zm keeps the later of two marks, so a repeat or a stale one is harmless.
    [ZM_WS_METHODS.mailMarkRead]: (input: ZmMailMarkReadInput) =>
      zmSocketRequest("PUT", withProject("/v0/mail/read-marks", input.project), {
        marks: input.marks,
      }).pipe(
        Effect.flatMap((answer) =>
          answer.status >= 200 && answer.status < 300
            ? Effect.succeed({})
            : Effect.fail(
                new ZmError({ reason: "command_failed", message: zmAnswerDetail(answer) }),
              ),
        ),
      ),
    [ZM_WS_METHODS.mailAck]: (input: { readonly id: string }) =>
      write({ bin: zmBinary(), args: ["ack", input.id] }),
    [ZM_WS_METHODS.askWithdraw]: (input: ZmAskWithdrawInput) =>
      write({ bin: zmBinary(), args: [`--project=${input.project}`, "ask", "withdraw", input.id] }),
    [ZM_WS_METHODS.sessionStop]: (input: { readonly address: string }) =>
      write({ bin: zmBinary(), args: ["session", "stop", input.address] }),
    [ZM_WS_METHODS.sessionSend]: (input: ZmSessionSendInput) =>
      write({ bin: zmBinary(), args: sessionSendArgs(input), stdin: input.body }),
    [ZM_WS_METHODS.workComment]: (input: { readonly workId: string; readonly body: string }) =>
      input.workId.startsWith("bd:")
        ? write({
            bin: bdBinary(),
            args: ["comments", "add", input.workId.slice(3), "--file", "/dev/stdin"],
            stdin: input.body,
          }).pipe(Effect.tap(() => mentionTeammates(input)))
        : Effect.fail(notBdItem(input.workId)),
    [ZM_WS_METHODS.approver]: (_input: {}) => approver.status(),
    [ZM_WS_METHODS.approverForget]: (_input: {}) => approver.forget(),
    [ZM_WS_METHODS.decide]: (input: ZmDecideInput) => sendAnswers(approver.decide(input)),
    [ZM_WS_METHODS.owner]: (input: { readonly projects: ReadonlyArray<string> }) =>
      ownerStatuses(input.projects),
    [ZM_WS_METHODS.choose]: (input: ZmChooseInput) => sendAnswers(owner.choose(input)),
    [ZM_WS_METHODS.undoDefault]: (input: ZmUndoDefaultInput) =>
      sendAnswers(owner.undoDefault(input)),
    [ZM_WS_METHODS.askOutcome]: (input: ZmAskOutcomeInput) => owner.askOutcome(input),
    [ZM_WS_METHODS.githubStart]: (input: { readonly project: string }) =>
      owner.githubStart(input.project),
    [ZM_WS_METHODS.githubWait]: (input: { readonly login: string }) =>
      owner.githubWait(input.login),
    [ZM_WS_METHODS.pushRegister]: (input: {
      readonly token: string;
      readonly environmentId: string;
      readonly asks?: boolean;
    }) => push.register(input),
    [ZM_WS_METHODS.agents]: (_input: {}) =>
      Effect.all(
        {
          sessions: json(["ls", "--json"], ZmSessionList),
          inflight: json(["inflight", "--json"], ZmInflightOutput),
          projects: json(["project", "ls", "--json"], ZmProjectList),
          machine: json(["status", "--json"], Schema.Struct({ machine: Schema.String })).pipe(
            Effect.map((status) => status.machine),
            Effect.orElseSucceed(() => undefined),
          ),
        },
        { concurrency: 4 },
      ).pipe(
        Effect.map(({ machine, sessions, inflight, projects }) => {
          const agents = joinAgents({ sessions: sessions.sessions, inflight, projects });
          return machine === undefined ? { agents } : { machine, agents };
        }),
      ),
    [ZM_WS_METHODS.issueBoard]: (input: ZmIssueBoardInput) =>
      readIssueBoard(input, {
        projects: json(["project", "ls", "--json"], ZmProjectList),
        inflight: json(["inflight", "--json"], Schema.Unknown),
        sql: (slug, sql) => bdJson([`--project=${slug}`, "sql", sql, "--json"], Schema.Unknown),
      }),
    [ZM_WS_METHODS.workRollup]: readWorkRollup,
    [ZM_WS_METHODS.cswapAccounts]: (_input: {}) =>
      Effect.all(
        [
          runZmJson(["list", "--json"], CswapRawList, cswapBinary()).pipe(provide),
          // The toggle is extra: a launchctl hiccup must not hide the accounts.
          withFiles(readCswapAutoSwitch(autoTarget)).pipe(Effect.option),
        ],
        { concurrency: 2 },
      ).pipe(
        Effect.map(([raw, autoSwitch]) => {
          const list = cswapAccounts(raw);
          return autoSwitch._tag === "Some" ? { ...list, autoSwitch: autoSwitch.value } : list;
        }),
      ),
    [ZM_WS_METHODS.cswapSwitch]: (input: { readonly number: number }) =>
      write({ bin: cswapBinary(), args: ["switch", String(input.number)] }),
    [ZM_WS_METHODS.cswapAutoSwitchSet]: (input: { readonly enabled: boolean }) =>
      withFiles(setCswapAutoSwitch(autoTarget, input.enabled)).pipe(autoSwitchLock.withPermits(1)),
    [ZM_WS_METHODS.cswapRotationSet]: (input: {
      readonly number: number;
      readonly inRotation: boolean;
    }) =>
      write({
        bin: cswapBinary(),
        args: [input.inRotation ? "enable" : "disable", String(input.number)],
      }),
  };
});
