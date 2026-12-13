// oxlint-disable effecttsgo/node-builtin-import -- P-256 signing and HTTP over zm's Unix socket have no Effect module.
/**
 * Z3 as a zm key approver (zm SPEC 16 "Key approvers"): one P-256 key per home, bound per
 * authority (by its receipt key) through a GitHub sign-in that authority runs, so the authority,
 * not Z3, says who the person is. The zm CLI has no door for pre-signed bytes: this uses its socket.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import {
  RELEASE_UNCHECKED,
  ZmDecideResult,
  ZmError,
  type ZmActiveKey,
  type ZmApproverStatus,
  type ZmDecideInput,
  type ZmKeyBinding,
} from "./schema.ts";

/** This machine as a person names it in a sentence: its hostname's first label. */
export const thisHost = () => NodeOS.hostname().split(".")[0] || "this machine";

const BIND_KEY_DOMAIN = "zm-bind-key/1\n";
const ANSWER_VERSION = "zm-answer/1";
// No ask has this id, so a signed answer for it reaches zm's approver check and then stops.
const PROBE_ASK = "0".repeat(26);
const SOCKET_TIMEOUT_MS = 15_000;
// zm forwards an answer to the project's authority with a 30 s call timeout: wait past that.
const ANSWER_TIMEOUT_MS = 35_000;
const ANSWER_TRIES = 3;
const ANSWER_BACKOFF_MS = 2_000;

/** One authority's hold on Z3's key: the approver it named, and whom the sign-in said. */
const StoredBinding = Schema.Struct({
  approver: Schema.String,
  /** The project slug it was bound through: Z3 routes the authority's reads by it. */
  project: Schema.String,
  /** `login`: a GitHub sign-in bound it; `pair`: the old code and phone confirm (a v1 file). */
  via: Schema.Literals(["login", "pair"]),
  account: Schema.optionalKey(Schema.String),
  login: Schema.optionalKey(Schema.String),
  machine: Schema.optionalKey(Schema.String),
  boundAt: Schema.String,
});
type StoredBinding = typeof StoredBinding.Type;

/** Store v2: one key per Z3 home, bound at each authority by its receipt key id. */
const StoredKey = Schema.Struct({
  v: Schema.Literal(2),
  fingerprint: Schema.String,
  publicKey: Schema.String,
  privateKey: Schema.String,
  /** Sent with a key sign-in for people to read; the authority trusts nothing in it. */
  install: Schema.String,
  created: Schema.String,
  bindings: Schema.Record(Schema.String, StoredBinding),
});
type StoredKey = typeof StoredKey.Type;

/** Store v1 (before key sign-in): one key paired for one project. Read as it is, never written. */
const StoredV1 = Schema.Struct({
  v: Schema.Literal(1),
  approver: Schema.String,
  project: Schema.String,
  receiptKey: Schema.String,
  fingerprint: Schema.String,
  publicKey: Schema.String,
  privateKey: Schema.String,
  pairedAt: Schema.String,
});

const decodeStored = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Union([StoredKey, StoredV1])),
);

const fromV1 = (v1: typeof StoredV1.Type): StoredKey => ({
  v: 2,
  fingerprint: v1.fingerprint,
  publicKey: v1.publicKey,
  privateKey: v1.privateKey,
  install: v1.fingerprint.replace(/^p256:/, ""),
  created: v1.pairedAt,
  bindings: {
    [v1.receiptKey]: {
      approver: v1.approver,
      project: v1.project,
      via: "pair",
      boundAt: v1.pairedAt,
    },
  },
});

/** A new P-256 key: the public half as base64 of its uncompressed X9.63 form, as zm reads it. */
export function makeApproverKey() {
  const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const raw = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x ?? "", "base64url"),
    Buffer.from(jwk.y ?? "", "base64url"),
  ]);
  return {
    publicKey: raw.toString("base64"),
    privateKey: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
  };
}

/** zm's name for a key: p256: and the first 16 hex characters of its sha256. */
export const keyFingerprint = (publicKey: string) =>
  `p256:${NodeCrypto.createHash("sha256").update(Buffer.from(publicKey, "base64")).digest("hex").slice(0, 16)}`;

// ASN.1 ECDSA over SHA-256, what Go's ecdsa.VerifyASN1 checks.
const sign = (privateKey: string, message: Buffer | string) =>
  NodeCrypto.sign("sha256", Buffer.from(message), privateKey).toString("base64");

/**
 * The proof a key sign-in carries: the key signs that it binds at this authority for this project,
 * once (`nonce`), now (`time`, RFC 3339). `project` is the slug the start names on `?project=`.
 */
export const bindKeyProof = (
  privateKey: string,
  fields: {
    readonly receiptKey: string;
    readonly project: string;
    readonly publicKey: string;
    readonly nonce: string;
    readonly time: string;
  },
) =>
  sign(
    privateKey,
    `${BIND_KEY_DOMAIN}${fields.receiptKey}\n${fields.project}\n${fields.publicKey}\n${fields.nonce}\n${fields.time}`,
  );

interface AnswerFields {
  readonly daemon: string;
  readonly project: string;
  readonly ask: string;
  readonly cardSha256: string;
  readonly decision: string;
  readonly text?: string | undefined;
  /** `contact` on a held ask when the contact said it (zm's `as`); absent is `owner`. */
  readonly as?: "owner" | "contact" | undefined;
  /** A risk card's confirm word (zm lane Z2); sent only when the card asks for one. */
  readonly confirm?: string | undefined;
  /** RFC 3339; zm accepts it within 5 minutes of its clock. */
  readonly time: string;
}

/** The body of `POST /v0/asks/{id}/answer`: the exact JSON bytes and a signature over them. */
export function signAnswer(
  key: { readonly approver: string; readonly privateKey: string },
  fields: AnswerFields,
) {
  const payload = Buffer.from(
    JSON.stringify({
      v: ANSWER_VERSION,
      daemon: fields.daemon,
      project: fields.project,
      ask: fields.ask,
      card_sha256: fields.cardSha256,
      decision: fields.decision,
      ...(fields.text ? { text: fields.text } : {}),
      ...(fields.as ? { as: fields.as } : {}),
      ...(fields.confirm ? { confirm: fields.confirm } : {}),
      time: fields.time,
    }),
  );
  return {
    approver: key.approver,
    payload: payload.toString("base64"),
    sig: sign(key.privateKey, Buffer.concat([Buffer.from(`${ANSWER_VERSION}\n`), payload])),
  };
}

const zmSocketPath = () => {
  const home = process.env.ZM_HOME?.trim();
  return NodePath.join(
    home ? NodePath.resolve(home) : NodePath.join(NodeOS.homedir(), ".zm"),
    "zm.sock",
  );
};

const rfc3339Now = DateTime.now.pipe(
  Effect.map((now) => DateTime.formatIso(now).replace(/\.\d{3}Z$/, "Z")),
);

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const ZmErrorBody = Schema.Struct({
  error: Schema.Struct({
    code: Schema.optionalKey(Schema.String),
    message: Schema.String,
    hint: Schema.optionalKey(Schema.String),
    data: Schema.optionalKey(Schema.Unknown),
  }),
});

export interface SocketAnswer {
  readonly status: number;
  readonly body: unknown;
}

/** One JSON request to this machine's zm daemon, as the zm CLI makes it. */
export const zmSocketRequest = Effect.fn("zm.socketRequest")(function* (
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
  // How long zm may stay silent before Z3 gives up. A long poll that asks zm to hold the request
  // (a body's wait_ms) must pass more than that hold, or every poll that waits fails as unreachable.
  timeoutMs: number = SOCKET_TIMEOUT_MS,
) {
  const socketPath = zmSocketPath();
  const payload =
    body === undefined
      ? undefined
      : yield* encodeJson(body).pipe(
          Effect.mapError(
            (cause) => new ZmError({ reason: "command_failed", message: cause.message }),
          ),
        );
  const answer = yield* Effect.callback<SocketAnswer, ZmError>((resume) => {
    const request = NodeHttp.request(
      {
        socketPath,
        path,
        method,
        timeout: timeoutMs,
        headers: {
          "Zm-Protocol": "zm/v0",
          ...(payload === undefined
            ? {}
            : { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }),
        },
      },
      (response) => {
        const chunks: Array<Buffer> = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let parsed: unknown = undefined;
          try {
            parsed = text ? JSON.parse(text) : undefined;
          } catch {
            parsed = text;
          }
          resume(Effect.succeed({ status: response.statusCode ?? 0, body: parsed }));
        });
      },
    );
    let timedOut = false;
    request.on("timeout", () => {
      timedOut = true;
      request.destroy(new Error("zm did not answer in time"));
    });
    request.on("error", (cause) =>
      resume(
        Effect.fail(
          new ZmError({
            reason: timedOut ? "timed_out" : "command_failed",
            message: `Could not reach zm's daemon at ${socketPath}: ${cause.message}`,
          }),
        ),
      ),
    );
    request.end(payload);
    return Effect.sync(() => request.destroy());
  });
  return answer;
});

/**
 * Posts an ask answer until zm records or refuses it. A timeout or an unreachable authority is
 * sent again (zm records the same answer once), so a slow forward never drops the owner's press.
 * `body` runs per try: a signed answer gets a fresh time each time.
 */
export const zmAnswerRequest = Effect.fn("zm.answerRequest")(function* <E>(
  path: string,
  body: Effect.Effect<unknown, E>,
  timing: { readonly timeoutMs: number; readonly backoffMs: number } = {
    timeoutMs: ANSWER_TIMEOUT_MS,
    backoffMs: ANSWER_BACKOFF_MS,
  },
) {
  for (let attempt = 1; ; attempt++) {
    const result = yield* zmSocketRequest("POST", path, yield* body, timing.timeoutMs).pipe(
      Effect.result,
    );
    const again =
      result._tag === "Failure"
        ? result.failure.reason === "timed_out"
        : result.success.status === 502 || result.success.status === 503;
    if (!again || attempt === ANSWER_TRIES) {
      if (result._tag === "Failure") return yield* result.failure;
      return result.success;
    }
    yield* Effect.sleep(timing.backoffMs * 2 ** (attempt - 1));
  }
});

const decodeErrorBody = Schema.decodeUnknownOption(ZmErrorBody);

/** zm's own words for a refusal: its message and hint, or the status when it sent none. */
export const zmAnswerDetail = (answer: SocketAnswer) => {
  const decoded = decodeErrorBody(answer.body);
  return decoded._tag === "Some"
    ? [decoded.value.error.message, decoded.value.error.hint].filter(Boolean).join(". ")
    : `zm answered ${answer.status}.`;
};

/** zm's structured detail on a refusal (`error.data`), undecoded. */
export const zmAnswerData = (answer: SocketAnswer): unknown => {
  const decoded = decodeErrorBody(answer.body);
  return decoded._tag === "Some" ? decoded.value.error.data : undefined;
};

const zmRefusal = (answer: SocketAnswer) =>
  new ZmError({ reason: "command_failed", message: zmAnswerDetail(answer) });

export const isNoRoute = (answer: SocketAnswer) => {
  const decoded = decodeErrorBody(answer.body);
  return (
    answer.status === 404 &&
    decoded._tag === "Some" &&
    decoded.value.error.message.startsWith("no route")
  );
};

export const withProject = (path: string, project: string) =>
  `${path}?project=${encodeURIComponent(project)}`;

const ReceiptKey = Schema.Struct({ key_id: Schema.String });
const decodeReceiptKey = Schema.decodeUnknownOption(ReceiptKey);
const ReleasedAsk = Schema.Struct({ released_unchecked: Schema.optionalKey(Schema.String) });

/** zm's approver row for a key (`GET /v0/approvals/key`); the login fields come from key sign-in. */
const KeyRow = Schema.Struct({
  state: Schema.String,
  via: Schema.optionalKey(Schema.String),
  account: Schema.optionalKey(Schema.String),
  login: Schema.optionalKey(Schema.String),
  machine: Schema.optionalKey(Schema.String),
  ended: Schema.optionalKey(Schema.String),
  ended_why: Schema.optionalKey(Schema.String),
  replaced_by: Schema.optionalKey(Schema.String),
});
const decodeKeyRow = Schema.decodeUnknownOption(KeyRow);

/** `GET /v0/approvers/self`: the person's own approvers at that authority. */
const SelfApprovers = Schema.Struct({
  approvers: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      state: Schema.String,
      key: Schema.optionalKey(Schema.String),
      machine: Schema.optionalKey(Schema.String),
      login: Schema.optionalKey(Schema.String),
      paired: Schema.optionalKey(Schema.String),
    }),
  ),
});
const decodeSelfApprovers = Schema.decodeUnknownOption(SelfApprovers);

/** A key login's outcome (the kit's `api.KeyBinding`): account, login and machine are the authority's. */
export const KeyBound = Schema.Struct({
  approver: Schema.String,
  fingerprint: Schema.String,
  state: Schema.String,
  receipt_key: Schema.String,
  account: Schema.optionalKey(Schema.String),
  login: Schema.optionalKey(Schema.String),
  machine: Schema.optionalKey(Schema.String),
});
export type KeyBound = typeof KeyBound.Type;

const decodeAnswer =
  <S extends Schema.Top>(schema: S, what: string) =>
  (answer: SocketAnswer) =>
    Schema.decodeUnknownEffect(schema)(answer.body).pipe(
      Effect.mapError(
        (cause) =>
          new ZmError({
            reason: "unexpected_output",
            message: `zm's ${what} answer is not what T3 reads: ${cause.message}`,
          }),
      ),
    );

/**
 * The approver key's file. The home is Z3's (`~/.mezze`, or a worktree's `.t3` in dev); T3 Code's
 * own `~/.t3` never holds a Z3 key.
 */
export const approverKeyPath = (home: string) => {
  const resolved = NodePath.resolve(home);
  return resolved === NodePath.join(NodeOS.homedir(), ".t3")
    ? undefined
    : NodePath.join(resolved, "zm", "approver.json");
};

const noKeyHome = new ZmError({
  reason: "command_failed",
  message:
    "This server's home is T3 Code's ~/.t3; only Mezze (home ~/.mezze) holds a zm approver key.",
});

/** The body of a key sign-in (`POST /v0/login/github/start`, purpose `key`). */
export interface KeyLoginStart {
  readonly receiptKey: string;
  readonly body: {
    readonly purpose: "key";
    readonly key: string;
    readonly device: string;
    readonly install: string;
    readonly nonce: string;
    readonly time: string;
    readonly proof: string;
  };
}

/** Z3's key: its bindings and their state, key sign-in, deciding and forgetting, against one file. */
export const makeApprover = Effect.fn("zm.makeApprover")(function* (home: string) {
  const fs = yield* FileSystem.FileSystem;
  const keyPath = approverKeyPath(home);
  // Making the key and saving a binding read, change and write the one file.
  const fileLock = yield* Semaphore.make(1);
  const fileError = (cause: { readonly message: string }) =>
    new ZmError({
      reason: "command_failed",
      message: `Mezze's approver key file: ${cause.message}`,
    });

  const load = Effect.fn("zm.approver.load")(function* () {
    if (keyPath === undefined) return undefined;
    if (!(yield* fs.exists(keyPath))) return undefined;
    const stored = yield* decodeStored(yield* fs.readFileString(keyPath));
    return stored.v === 1 ? fromV1(stored) : stored;
  }, Effect.mapError(fileError));

  // Written beside and renamed, so the key file is 0600 from its first byte.
  const save = Effect.fn("zm.approver.save")(function* (path: string, stored: StoredKey) {
    const temp = `${path}.${process.pid}.tmp`;
    yield* fs.makeDirectory(NodePath.dirname(path), { recursive: true, mode: 0o700 });
    yield* fs.writeFileString(temp, `${yield* encodeJson(stored)}\n`, { mode: 0o600 });
    yield* fs.rename(temp, path);
  }, Effect.mapError(fileError));

  // Fallback for zm without GET /v0/approvals/key: zm answers the same 403 for every key it does
  // not accept and looks up the ask only after accepting one, so an answer to an ask that does
  // not exist says which the key is. Drop once this Mac and the authority run zm PR 305.
  const probe = Effect.fn("zm.approver.probe")(function* (
    stored: StoredKey,
    receiptKey: string,
    binding: StoredBinding,
  ) {
    const answer = yield* zmSocketRequest(
      "POST",
      withProject(`/v0/asks/${PROBE_ASK}/answer`, binding.project),
      signAnswer(
        { approver: binding.approver, privateKey: stored.privateKey },
        {
          daemon: receiptKey,
          project: "",
          ask: PROBE_ASK,
          cardSha256: "",
          decision: "a",
          time: yield* rfc3339Now,
        },
      ),
    );
    if (answer.status === 404) return { state: "active" } as const;
    if (answer.status === 403) return { state: "missing" } as const;
    return yield* zmRefusal(answer);
  });

  // The authority's row for this key (zm PR 305), read through the member proxy.
  const keyRow = Effect.fn("zm.approver.keyRow")(function* (
    stored: StoredKey,
    receiptKey: string,
    binding: StoredBinding,
  ) {
    const answer = yield* zmSocketRequest(
      "GET",
      `${withProject("/v0/approvals/key", binding.project)}&key=${encodeURIComponent(stored.fingerprint)}`,
    );
    if (isNoRoute(answer)) return yield* probe(stored, receiptKey, binding);
    // The authority has no approver for this key (removed, or never bound there).
    if (answer.status === 404) return { state: "missing" } as const;
    if (answer.status !== 200) return yield* zmRefusal(answer);
    const row = decodeKeyRow(answer.body);
    if (row._tag === "None") return yield* zmRefusal(answer);
    const { state, ended, ended_why, replaced_by, via, account, login, machine } = row.value;
    return {
      state:
        state === "active" && !ended
          ? ("active" as const)
          : ended || state === "removed"
            ? ("ended" as const)
            : ("unconfirmed" as const),
      ...(via === "login" || via === "pair" ? { via } : {}),
      ...(account ? { account } : {}),
      ...(login ? { login } : {}),
      ...(machine ? { machine } : {}),
      ...(ended ? { ended } : {}),
      ...(ended_why ? { endedWhy: ended_why } : {}),
      ...(replaced_by ? { replacedBy: replaced_by } : {}),
    };
  });

  // Every key that answers as the person at that authority: more than one is worth seeing.
  const activeKeys = Effect.fn("zm.approver.activeKeys")(function* (project: string) {
    const answer = yield* zmSocketRequest("GET", withProject("/v0/approvers/self", project));
    if (answer.status !== 200) return undefined;
    const decoded = decodeSelfApprovers(answer.body);
    if (decoded._tag === "None") return undefined;
    return decoded.value.approvers
      .filter((row) => row.state === "active" && row.key)
      .map((row): ZmActiveKey => ({
        approver: row.name,
        fingerprint: row.key!,
        ...(row.machine ? { machine: row.machine } : {}),
        ...(row.login ? { login: row.login } : {}),
        ...(row.paired ? { bound: row.paired } : {}),
      }));
  });

  const describe = Effect.fn("zm.approver.describe")(function* (
    stored: StoredKey,
    receiptKey: string,
    binding: StoredBinding,
  ) {
    const [row, keys] = yield* Effect.all(
      [
        // One authority that can't be read leaves the others readable, and says so for its own.
        keyRow(stored, receiptKey, binding).pipe(
          Effect.catch((cause) =>
            Effect.succeed({ state: "unknown" as const, readError: cause.message }),
          ),
        ),
        activeKeys(binding.project).pipe(Effect.orElseSucceed(() => undefined)),
      ],
      { concurrency: 2 },
    );
    return {
      receiptKey,
      project: binding.project,
      approver: binding.approver,
      via: binding.via,
      ...(binding.account ? { account: binding.account } : {}),
      ...(binding.login ? { login: binding.login } : {}),
      ...(binding.machine ? { machine: binding.machine } : {}),
      boundAt: binding.boundAt,
      ...row,
      ...(keys ? { activeKeys: keys } : {}),
    } satisfies ZmKeyBinding;
  });

  const status = Effect.fn("zm.approver.status")(function* () {
    const stored = yield* load();
    if (stored === undefined) return { state: "unpaired", bindings: [] } as ZmApproverStatus;
    const bindings = yield* Effect.forEach(
      Object.entries(stored.bindings),
      ([receiptKey, binding]) => describe(stored, receiptKey, binding),
      { concurrency: 4 },
    );
    // The top-level fields name one binding, for clients from before bindings: the newest active.
    const lead =
      bindings
        .filter((binding) => binding.state === "active")
        .sort((a, b) => b.boundAt.localeCompare(a.boundAt))[0] ??
      bindings.find((binding) => binding.state === "unconfirmed");
    return {
      state: lead === undefined ? "unpaired" : lead.state === "active" ? "active" : "unconfirmed",
      fingerprint: stored.fingerprint,
      ...(lead
        ? { approver: lead.approver, project: lead.project, receiptKey: lead.receiptKey }
        : {}),
      bindings,
    } as ZmApproverStatus;
  });

  // Z3's one key, made on first use and never replaced.
  const ensureKey = fileLock.withPermits(1)(
    Effect.gen(function* () {
      if (keyPath === undefined) return yield* noKeyHome;
      const existing = yield* load();
      if (existing !== undefined) return existing;
      const key = makeApproverKey();
      const stored: StoredKey = {
        v: 2,
        fingerprint: keyFingerprint(key.publicKey),
        publicKey: key.publicKey,
        privateKey: key.privateKey,
        install: NodeCrypto.randomUUID(),
        created: yield* rfc3339Now,
        bindings: {},
      };
      yield* save(keyPath, stored);
      return stored;
    }),
  );

  /**
   * A key sign-in's start for `project`: the authority's receipt key, and the signed body.
   * Undefined when this machine's zm has no receipt key route, so no key sign-in either.
   */
  const keyLogin = Effect.fn("zm.approver.keyLogin")(function* (project: string) {
    const receipt = yield* zmSocketRequest("GET", withProject("/v0/receipts/key", project));
    if (isNoRoute(receipt)) return undefined;
    if (receipt.status !== 200) return yield* zmRefusal(receipt);
    const stored = yield* ensureKey;
    const { key_id } = yield* decodeAnswer(ReceiptKey, "receipt key")(receipt);
    const nonce = NodeCrypto.randomBytes(16).toString("base64url");
    const time = yield* rfc3339Now;
    return {
      receiptKey: key_id,
      body: {
        purpose: "key",
        key: stored.publicKey,
        device: `Mezze on ${NodeOS.hostname().replace(/\.local$/, "")}`,
        install: stored.install,
        nonce,
        time,
        proof: bindKeyProof(stored.privateKey, {
          receiptKey: key_id,
          project,
          publicKey: stored.publicKey,
          nonce,
          time,
        }),
      },
    } satisfies KeyLoginStart;
  });

  /**
   * Keeps what a finished key sign-in bound. A completed bind always replaces that authority's
   * binding; the key itself is never replaced.
   */
  const bound = (project: string, receiptKey: string, outcome: KeyBound) =>
    fileLock.withPermits(1)(
      Effect.gen(function* () {
        if (keyPath === undefined) return yield* noKeyHome;
        // The binding is kept only for the authority the proof was signed for.
        if (outcome.receipt_key !== receiptKey) {
          return yield* new ZmError({
            reason: "unexpected_output",
            message: `zm bound the key at ${outcome.receipt_key}, not ${receiptKey}, where Mezze signed in.`,
          });
        }
        const stored = yield* load();
        if (stored === undefined || stored.fingerprint !== outcome.fingerprint) {
          return yield* new ZmError({
            reason: "unexpected_output",
            message: `zm bound key ${outcome.fingerprint}, which is not Mezze's key.`,
          });
        }
        const binding: StoredBinding = {
          approver: outcome.approver,
          project,
          via: "login",
          ...(outcome.account ? { account: outcome.account } : {}),
          ...(outcome.login ? { login: outcome.login } : {}),
          ...(outcome.machine ? { machine: outcome.machine } : {}),
          boundAt: yield* rfc3339Now,
        };
        yield* save(keyPath, {
          ...stored,
          bindings: { ...stored.bindings, [outcome.receipt_key]: binding },
        });
        return binding;
      }),
    );

  const decide = Effect.fn("zm.approver.decide")(function* (input: ZmDecideInput) {
    const stored = yield* load();
    const binding = stored?.bindings[input.receiptKey];
    if (stored === undefined || binding === undefined) {
      return yield* new ZmError({
        reason: "command_failed",
        message: "Mezze's key isn't signed in at this project's zm. Sign in with GitHub first.",
      });
    }
    const answer = yield* zmAnswerRequest(
      withProject(`/v0/asks/${encodeURIComponent(input.id)}/answer`, input.project),
      Effect.map(rfc3339Now, (time) =>
        signAnswer(
          { approver: binding.approver, privateKey: stored.privateKey },
          {
            daemon: input.receiptKey,
            project: input.projectId,
            ask: input.id.toUpperCase(),
            cardSha256: input.cardSha256,
            decision: input.decision,
            text: input.text,
            as: input.as,
            confirm: input.confirm,
            time,
          },
        ),
      ),
    );
    if (answer.status !== 200) return yield* zmRefusal(answer);
    // A release decides nothing: zm answers with the ask, naming who released it.
    if (input.decision === RELEASE_UNCHECKED) {
      const released = yield* decodeAnswer(ReleasedAsk, "release")(answer);
      return {
        decision: RELEASE_UNCHECKED,
        approver: released.released_unchecked ?? binding.approver,
      };
    }
    return yield* decodeAnswer(ZmDecideResult, "decision")(answer);
  });

  const forget = () =>
    fileLock.withPermits(1)(
      Effect.gen(function* () {
        if (keyPath === undefined) return {};
        yield* fs.remove(keyPath, { force: true }).pipe(Effect.mapError(fileError));
        return {};
      }),
    );

  /** False in T3 Code's own home, where no key is kept and sign-in only links GitHub. */
  const holdsKey = keyPath !== undefined;

  /**
   * Z3's key name at `project`'s authority, when that authority's receipt key is `receiptKey`:
   * an ask from one authority naming another's receipt key gets none.
   */
  const keyNameAt = Effect.fn("zm.approver.keyNameAt")(function* (
    project: string,
    receiptKey: string,
  ) {
    const receipt = yield* zmSocketRequest("GET", withProject("/v0/receipts/key", project));
    const decoded = receipt.status === 200 ? decodeReceiptKey(receipt.body) : undefined;
    if (decoded === undefined || decoded._tag === "None") {
      return yield* new ZmError({
        reason: "command_failed",
        message: `Mezze can't confirm its key with ${project}'s zm right now (${zmAnswerDetail(receipt)}). Try again in a minute.`,
      });
    }
    if (decoded.value.key_id !== receiptKey) return undefined;
    return (yield* load())?.bindings[receiptKey]?.approver;
  });

  return { status, keyLogin, bound, decide, forget, holdsKey, keyNameAt };
});

export type Approver = Effect.Success<ReturnType<typeof makeApprover>>;
