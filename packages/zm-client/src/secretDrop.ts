import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import type { ZmAsk, ZmProblem } from "./schema.ts";
import { ZmError } from "./schema.ts";

/**
 * A card whose action is `secret` hands a value to one machine as a sealed drop (zm SPEC 17.12):
 * its `on` choice goes only with the value typed on the card, never as a plain answer.
 */
export const SECRET_ACTION = "secret";

/** zm's grammar for a machine (`api.ValidName`) and a label (`secretdrop.ValidLabel`). */
const NAME = /^[a-z0-9][a-z0-9._-]{0,62}$/;

export interface SecretTarget {
  readonly on: string;
  readonly machine: string;
  readonly label: string;
  /** The job on that machine that uses it, when the ask names one; shown, not bound. */
  readonly job: string | undefined;
}

export const isSecretAsk = (ask: ZmAsk): boolean => ask.card?.action?.kind === SECRET_ACTION;

/** Where the card's value goes; undefined when it is no secret card or names no valid target. */
export function secretTarget(ask: ZmAsk): SecretTarget | undefined {
  const action = ask.card?.action;
  if (action?.kind !== SECRET_ACTION) return undefined;
  const machine = action.machine?.trim() ?? "";
  const label = action.label?.trim() ?? "";
  if (!NAME.test(machine) || !NAME.test(label) || !action.on.trim()) return undefined;
  return { on: action.on.trim(), machine, label, job: action.job?.trim() || undefined };
}

/** One entry of `zm secret keys --json`: a published key and what this machine's pins say of it. */
export const ZmSecretKey = Schema.Struct({
  project: Schema.String,
  machine: Schema.String,
  fingerprint: Schema.String,
  /** `active`, `replaced` or `revoked`. */
  state: Schema.String,
  /** `new` (never sent to: the first send trusts it), `pinned`, or `changed`. */
  pin: Schema.String,
});
export type ZmSecretKey = typeof ZmSecretKey.Type;

export const ZmSecretKeyInput = Schema.Struct({ project: Schema.String, machine: Schema.String });
export type ZmSecretKeyInput = typeof ZmSecretKeyInput.Type;

export const ZmSecretRefusal = Schema.Struct({
  /** `key-moved`: the listed key is not the one the card showed. */
  /** `unconfirmed`: a new key the owner didn't say they compared. `plain-route`: the value came over the network unencrypted. */
  reason: Schema.Literals([
    "no-key",
    "key-changed",
    "key-moved",
    "unconfirmed",
    "plain-route",
    "unavailable",
    "refused",
  ]),
  /** The listed key, for `key-changed` and `key-moved`. */
  fingerprint: Schema.optionalKey(Schema.String),
  /** zm's own words, for `refused`. */
  message: Schema.optionalKey(Schema.String),
  hint: Schema.optionalKey(Schema.String),
});
export type ZmSecretRefusal = typeof ZmSecretRefusal.Type;

export const ZmSecretKeyList = Schema.Struct({
  keys: Schema.Array(ZmSecretKey),
  /** Why zm listed none: unavailable, or its own refusal. */
  refusal: Schema.optionalKey(ZmSecretRefusal),
});
export type ZmSecretKeyList = typeof ZmSecretKeyList.Type;

export const ZmSecretSendInput = Schema.Struct({
  project: Schema.String,
  machine: Schema.String,
  label: Schema.String,
  /** The key the owner was shown; Z3 and then zm (`--expect-key`) refuse the send if another is listed. */
  fingerprint: Schema.String,
  /** The owner compared that key; required when this machine has never sent to it. */
  trustFirst: Schema.Boolean,
  /** Redacted on both ends, so no log, span or failure report prints it. */
  value: Schema.RedactedFromValue(Schema.String),
});
export type ZmSecretSendInput = typeof ZmSecretSendInput.Type;

/** What `zm secret send --json` answers: the drop's metadata, never its blob. */
export const ZmSecretDrop = Schema.Struct({
  id: Schema.String,
  project: Schema.String,
  label: Schema.String,
  to: Schema.String,
  fingerprint: Schema.String,
  expires: Schema.String,
});
export type ZmSecretDrop = typeof ZmSecretDrop.Type;

export const ZmSecretSendResult = Schema.Union([
  Schema.TaggedStruct("sent", { drop: ZmSecretDrop }),
  Schema.TaggedStruct("refused", { refusal: ZmSecretRefusal }),
]);
export type ZmSecretSendResult = typeof ZmSecretSendResult.Type;

export type SecretKeyView =
  | { readonly kind: "ready"; readonly fingerprint: string; readonly firstTrust: boolean }
  | { readonly kind: "refused"; readonly refusal: ZmSecretRefusal };

/** Whether a value can be sealed to `machine` now, from zm's listing and this machine's pins. */
export function secretKeyView(keys: ReadonlyArray<ZmSecretKey>, machine: string): SecretKeyView {
  const active = keys.filter((key) => key.machine === machine && key.state === "active");
  const key = active[0];
  if (key === undefined) return { kind: "refused", refusal: { reason: "no-key" } };
  if (active.length > 1) {
    return {
      kind: "refused",
      refusal: { reason: "refused", message: `${machine} is listed with more than one key.` },
    };
  }
  switch (key.pin) {
    case "pinned":
    case "new":
      return { kind: "ready", fingerprint: key.fingerprint, firstTrust: key.pin === "new" };
    case "changed":
      return { kind: "refused", refusal: { reason: "key-changed", fingerprint: key.fingerprint } };
    default:
      return {
        kind: "refused",
        refusal: {
          reason: "refused",
          message: `zm reports ${machine}'s key as "${key.pin}", which this Mezze doesn't know.`,
          hint: "Update Mezze, or send it with zm secret send on this machine.",
        },
      };
  }
}

/** A refusal in plain words, and the one next step. */
export function secretRefusalLine(
  refusal: ZmSecretRefusal,
  machine: string,
): { readonly line: string; readonly next: string | undefined } {
  switch (refusal.reason) {
    case "no-key":
      return {
        line: `${machine} has no key for secrets in this project yet, so nothing can be sealed to it.`,
        next: `On ${machine}, run zm secret keys publish, then open this card again.`,
      };
    case "key-changed":
      return {
        line: `${machine}'s key changed since this machine last sent it a secret, so Mezze won't send to it.`,
        next: `On ${machine}, run zm secret keys and compare its fingerprint${refusal.fingerprint ? ` with ${refusal.fingerprint}` : ""}. If they match, run zm secret trust${refusal.fingerprint ? ` ${refusal.fingerprint}` : ""} here.`,
      };
    case "key-moved":
      return {
        line: `${machine}'s key changed while this card was open, so nothing was sent.`,
        next: `Check again, and compare the new fingerprint with zm secret keys on ${machine}.`,
      };
    case "unconfirmed":
      return {
        line: `${machine}'s key is new here and wasn't confirmed, so nothing was sent.`,
        next: `Compare its fingerprint with zm secret keys on ${machine}, tick the box, and send again.`,
      };
    case "plain-route":
      return {
        line: "The secret reached Mezze over an unencrypted network connection, so zm didn't seal or send it.",
        next: "Send it from Mezze on this machine itself or over https. If that network isn't yours, change the secret first.",
      };
    case "unavailable":
      return {
        line: "The project's authority isn't answering, so the secret wasn't sent.",
        next: "Try again in a few minutes.",
      };
    case "refused":
      return {
        line: `zm didn't send it: ${refusal.message ?? "it refused."}`,
        next: refusal.hint,
      };
  }
}

/** The note the answer carries, so the asker knows which drop to pick up. Metadata only. */
export const secretAnswerNote = (drop: ZmSecretDrop, machine: string): string =>
  `Sent sealed as drop ${drop.id} (${drop.label}), waiting for ${machine} until ${drop.expires}. On ${machine}: zm secret pickup ${drop.id}`;

export const secretKeyArgs = (input: ZmSecretKeyInput): ReadonlyArray<string> => [
  "--json",
  "--project",
  input.project,
  "secret",
  "keys",
  "--to",
  `machine:${input.machine}`,
];

export const secretSendArgs = (input: {
  readonly project: string;
  readonly machine: string;
  readonly label: string;
  readonly fingerprint: string;
}): ReadonlyArray<string> => [
  "--json",
  "--project",
  input.project,
  "secret",
  "send",
  "--to",
  `machine:${input.machine}`,
  "--label",
  input.label,
  "--expect-key",
  input.fingerprint,
];

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * Whether reaching the environment that seals the value would carry it over the network in the
 * clear: zm seals on that environment's machine, so only loopback or TLS keep it off the wire.
 */
export function plainRoute(socketUrl: string): boolean {
  const url = URL.parse(socketUrl);
  if (url === null) return true;
  if (url.protocol === "wss:" || url.protocol === "https:") return false;
  const clear = url.protocol === "ws:" || url.protocol === "http:";
  return !(clear && LOOPBACK.has(url.hostname.toLowerCase()));
}

/**
 * Whether an RPC socket's peer is this machine. The server never terminates TLS itself; its
 * https routes (tailscale serve, the managed tunnel) reach it from loopback.
 */
export function loopbackPeer(address: string | undefined): boolean {
  if (address === undefined) return false;
  const v4 = address.startsWith("::ffff:") ? address.slice(7) : address;
  return v4 === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v4);
}

/** zm's `--json` refusal on stderr (`api.ErrorResponse`), one line. */
const ZmErrorLine = Schema.fromJsonString(
  Schema.Struct({
    error: Schema.Struct({
      code: Schema.String,
      message: Schema.String,
      hint: Schema.optionalKey(Schema.String),
    }),
  }),
);
const decodeErrorLine = Schema.decodeUnknownOption(ZmErrorLine);

const zmError = (stderr: string) => {
  const error = stderr
    .split("\n")
    .map((line) => decodeErrorLine(line.trim()))
    .findLast((decoded) => decoded._tag === "Some");
  return error?._tag === "Some" ? error.value.error : undefined;
};

/** A failed zm call as a refusal: by zm's exit code and error code, never its wording. */
export function zmRefusal(output: {
  readonly stderr: string;
  readonly exitCode: number;
}): ZmSecretRefusal {
  const zm = zmError(output.stderr);
  // zm exits 3 for unavailable (cmd/zm/main.go).
  if (output.exitCode === 3 || zm?.code === "unavailable") return { reason: "unavailable" };
  if (zm === undefined) return { reason: "refused", message: `zm exited ${output.exitCode}.` };
  return { reason: "refused", message: zm.message, ...(zm.hint ? { hint: zm.hint } : {}) };
}

/** Runs zm with these arguments (and `stdin`, when given) and returns its output, whatever the exit. */
export type ZmRun = (
  args: ReadonlyArray<string>,
  stdin?: string,
) => Effect.Effect<{ stdout: string; stderr: string; exitCode: number }, ZmError>;

const unreadable = (what: string) =>
  new ZmError({ reason: "unexpected_output", message: `zm printed ${what} Mezze cannot read.` });

// Go prints a nil list as null.
const decodeKeys = Schema.decodeEffect(
  Schema.fromJsonString(Schema.NullOr(Schema.Array(ZmSecretKey))),
);
const decodeDrop = Schema.decodeEffect(Schema.fromJsonString(ZmSecretDrop));

const refused = (refusal: ZmSecretRefusal): ZmSecretSendResult => ({ _tag: "refused", refusal });

/** `zm.secretKey`: the machine's listed keys in the project, with this machine's pins; a refusal when zm gave none. */
export const listSecretKeys = Effect.fn("zm.secretKey")(function* (
  input: ZmSecretKeyInput,
  run: ZmRun,
) {
  if (!NAME.test(input.machine) || !validProject(input.project)) {
    return {
      keys: [],
      refusal: { reason: "refused", message: "This card names no machine zm can send to." },
    } satisfies ZmSecretKeyList;
  }
  const output = yield* run(secretKeyArgs(input));
  if (output.exitCode !== 0)
    return { keys: [], refusal: zmRefusal(output) } satisfies ZmSecretKeyList;
  const keys = yield* decodeKeys(output.stdout.trim() || "null").pipe(
    Effect.mapError(() => unreadable("a key list")),
  );
  return { keys: keys ?? [] } satisfies ZmSecretKeyList;
});

const validProject = (project: string) => project.trim() !== "" && !project.startsWith("-");

/**
 * `zm.secretSend`: the value goes to `zm secret send` on stdin, which seals it in its own process
 * to the machine's pinned key, and only to the key the owner compared (`--expect-key`). Z3 reads
 * that key first, so its refusals need no zm wording, and the value never reaches zm for a key that
 * already moved.
 */
export const sendSecret = Effect.fn("zm.secretSend")(function* (
  input: ZmSecretSendInput,
  run: ZmRun,
  /** The RPC socket's peer address. */
  caller: string | undefined,
) {
  if (!loopbackPeer(caller)) return refused({ reason: "plain-route" });
  if (!NAME.test(input.machine) || !NAME.test(input.label) || !validProject(input.project)) {
    return refused({
      reason: "refused",
      message: "This card names no machine and label zm can send to.",
    });
  }
  if (Redacted.value(input.value) === "") {
    return refused({ reason: "refused", message: "Nothing was typed." });
  }
  const listed = yield* listSecretKeys(input, run);
  if (listed.refusal) return refused(listed.refusal);
  const view = secretKeyView(listed.keys, input.machine);
  if (view.kind === "refused") return refused(view.refusal);
  if (view.fingerprint !== input.fingerprint) {
    return refused({ reason: "key-moved", fingerprint: view.fingerprint });
  }
  if (view.firstTrust && !input.trustFirst) return refused({ reason: "unconfirmed" });
  const output = yield* run(secretSendArgs(input), Redacted.value(input.value));
  if (output.exitCode !== 0) {
    const refusal = zmRefusal(output);
    // zm refuses --expect-key with a plain `conflict`, as it does a changed pin or a full queue:
    // it is a moved key only when zm now lists another key than the one the owner compared.
    if (refusal.reason !== "refused" || zmError(output.stderr)?.code !== "conflict") {
      return refused(refusal);
    }
    const now = yield* listSecretKeys(input, run).pipe(Effect.orElseSucceed(() => undefined));
    const active = (now?.keys ?? []).filter(
      (key) => key.machine === input.machine && key.state === "active",
    );
    const relisted = active.length === 1 ? active[0]?.fingerprint : undefined;
    return refused(
      relisted === undefined || relisted === input.fingerprint
        ? refusal
        : { reason: "key-moved", fingerprint: relisted },
    );
  }
  const drop = yield* decodeDrop(output.stdout.trim()).pipe(
    Effect.mapError(() => unreadable("a drop")),
  );
  return { _tag: "sent", drop } satisfies ZmSecretSendResult;
});

export type SecretHandoffResult =
  | { readonly ok: true; readonly note: string }
  | { readonly ok: false; readonly problem: ZmProblem };

/**
 * The send behind a held secret answer, run when the hold ends: it hands the value on once and
 * lets go of it, whatever zm says. A retry after the drop went only sends the answer again; after
 * a refusal the person types the value again.
 */
export function secretHandoff(
  value: string,
  machine: string,
  sendDrop: (
    value: Redacted.Redacted<string>,
  ) => Promise<ZmSecretSendResult | { readonly failure: string }>,
): () => Promise<SecretHandoffResult> {
  let held: string | null = value;
  let note: string | undefined;
  return async () => {
    if (note !== undefined) return { ok: true, note };
    if (held === null) return { ok: false, problem: { message: TYPE_AGAIN } };
    const typed = Redacted.make(held);
    held = null;
    const result = await sendDrop(typed);
    if ("failure" in result) {
      return {
        ok: false,
        problem: { message: `Mezze couldn't send the secret: ${result.failure}` },
      };
    }
    if (result._tag === "refused") {
      const { line, next } = secretRefusalLine(result.refusal, machine);
      return { ok: false, problem: { message: next ? `${line} ${next}` : line } };
    }
    note = secretAnswerNote(result.drop, machine);
    return { ok: true, note };
  };
}

const TYPE_AGAIN = "The secret wasn't sent. Type it again to send it.";
