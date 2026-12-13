// oxlint-disable effecttsgo/node-builtin-import -- hashes the checkout path into the lease slug.
/**
 * Runs commands on Crabbox leases (docs/zm/remote-runs.md), always through argv arrays. Every lease
 * this may hold stays in a ledger file until `crabbox stop` succeeds, so a crash or a failed stop
 * is retried at the next start: some providers bill machines Crabbox only powered off.
 */
import * as NodeCrypto from "node:crypto";

import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as ServerConfig from "../../config.ts";

/** How long a lease waits locally for reuse; crabbox's own idle timeout is longer, as a backstop. */
const IDLE_MINUTES = 10;
const CRABBOX_IDLE_TIMEOUT = "15m";
const WARMUP_TIMEOUT = Duration.minutes(15);
const STOP_TIMEOUT = Duration.minutes(5);
/** A ledger entry whose stop keeps failing is given up after this, with an error in the log. */
const LEDGER_GIVE_UP = Duration.days(1);
const OUTPUT_TAIL_CHARS = 20_000;
/** Kept longer than the returned tail so the final timing line is still in it. */
const SCAN_TAIL_CHARS = 64_000;
const ERROR_TAIL_CHARS = 2_000;
export const LEDGER_FILE = "zm-runner-leases.json";
/** Runs the agent's command, passed as `$2`, from the thread's subfolder, passed as `$1`. */
const IN_FOLDER = 'cd -- "./$1" && eval "$2"';
export const INSTALL_HINT =
  "crabbox is not installed. Install it with `brew install openclaw/tap/crabbox` (or see https://github.com/openclaw/crabbox), choose a provider with `crabbox providers recommend`, then try again.";

export class RemoteRunError extends Schema.TaggedError<RemoteRunError>()("RemoteRunError", {
  message: Schema.String,
}) {}

const fail = (message: string) => new RemoteRunError({ message });

/** The final `--timing-json` record of `crabbox run` and `crabbox warmup`; the fields this reads. */
const Timing = Schema.Struct({
  provider: Schema.String,
  leaseId: Schema.optional(Schema.String),
  slug: Schema.optional(Schema.String),
  exitCode: Schema.Number,
  errorKind: Schema.optional(Schema.String),
});
const decodeTiming = Schema.decodeUnknownOption(Schema.fromJsonString(Timing));

/** `ref` is a lease id, or the slug of a warmup that had not reported its id yet. */
const LedgerEntry = Schema.Struct({
  ref: Schema.String,
  provider: Schema.optional(Schema.String),
  at: Schema.Number,
});
type LedgerEntry = typeof LedgerEntry.Type;
const LedgerJson = fromJsonStringPretty(Schema.Array(LedgerEntry));
const decodeLedger = Schema.decodeUnknownEffect(LedgerJson);
const encodeLedger = Schema.encodeEffect(LedgerJson);

export interface RunInput {
  /** The thread's folder; crabbox syncs the git checkout around it. */
  readonly cwd: string;
  readonly command: string;
  readonly provider?: string | undefined;
  readonly machineClass?: string | undefined;
  readonly arch?: string | undefined;
  readonly maxMinutes: number;
  readonly keepWarm: boolean;
}

interface Held {
  readonly key: string;
  readonly id: string;
  readonly slug: string;
  readonly provider: string;
  busy: boolean;
  idle: Fiber.Fiber<void> | undefined;
}

const selection = (input: RunInput) => [
  ...(input.provider === undefined ? [] : ["--provider", input.provider]),
  ...(input.machineClass === undefined ? [] : ["--class", input.machineClass]),
  ...(input.arch === undefined ? [] : ["--arch", input.arch]),
];

/** The last output line when it is crabbox's timing record, and the output without it. */
const splitTiming = (text: string) => {
  const trimmed = text.replace(/\n$/, "");
  const start = trimmed.lastIndexOf("\n") + 1;
  const timing = decodeTiming(trimmed.slice(start));
  return Option.isSome(timing)
    ? { timing: timing.value, output: text.slice(0, start) }
    : { timing: undefined, output: text };
};

const tail = (text: string, chars: number) => text.trim().slice(-chars);

export const make = Effect.fn("zm.RemoteRuns.make")(function* (options?: {
  /** The crabbox executable; tests pass a fake. */
  readonly crabbox?: string;
}) {
  const crabbox = options?.crabbox ?? "crabbox";
  const config = yield* ServerConfig.ServerConfig;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scope = yield* Effect.scope;
  const lock = yield* Semaphore.make(1);
  const ledgerLock = yield* Semaphore.make(1);
  const held: Array<Held> = [];
  const logsDir = path.join(config.stateDir, "zm-runner-logs");
  const ledgerPath = path.join(config.stateDir, LEDGER_FILE);

  const spawnError =
    (command: string) =>
    (error: PlatformError.PlatformError): RemoteRunError =>
      command === crabbox && error.reason._tag === "NotFound"
        ? fail(INSTALL_HINT)
        : fail(`${command}: ${error.message}`);

  /**
   * Runs a command, streaming its interleaved output to `onOutput`, and returns its exit code.
   * Output stays with the caller, so it survives a timeout.
   */
  const spawn = Effect.fn("zm.RemoteRuns.spawn")(
    function* (
      command: string,
      args: ReadonlyArray<string>,
      cwd: string,
      onOutput: (chunk: Uint8Array) => Effect.Effect<void, PlatformError.PlatformError>,
    ) {
      const child = yield* spawner.spawn(
        ChildProcess.make(command, args, { cwd, forceKillAfter: "5 seconds" }),
      );
      yield* child.all.pipe(Stream.runForEach(onOutput));
      return Number(yield* child.exitCode);
    },
    (self, command) => self.pipe(Effect.scoped, Effect.mapError(spawnError(command))),
  );

  const exec = Effect.fn("zm.RemoteRuns.exec")(function* (
    command: string,
    args: ReadonlyArray<string>,
    cwd: string,
  ) {
    const decoder = new TextDecoder();
    let out = "";
    const code = yield* spawn(command, args, cwd, (chunk) =>
      Effect.sync(() => void (out += decoder.decode(chunk, { stream: true }))),
    );
    if (code !== 0) return yield* fail(`${command} ${args[0]} exited ${code}: ${tail(out, 1000)}`);
    return out;
  });

  // The ledger mirrors every lease this may still hold; a missing or unreadable file is empty.
  let ledger: Array<LedgerEntry> = yield* fs.readFileString(ledgerPath).pipe(
    Effect.flatMap(decodeLedger),
    Effect.map((entries) => [...entries]),
    Effect.orElseSucceed((): Array<LedgerEntry> => []),
  );
  const saveLedger = ledgerLock.withPermit(
    Effect.gen(function* () {
      const text = yield* encodeLedger(ledger);
      yield* fs.makeDirectory(config.stateDir, { recursive: true });
      yield* fs.writeFileString(`${ledgerPath}.tmp`, text);
      yield* fs.rename(`${ledgerPath}.tmp`, ledgerPath);
    }).pipe(Effect.ignoreCause({ log: true })),
  );
  const remember = (entry: LedgerEntry, replacing?: string) =>
    Effect.suspend(() => {
      ledger = [...ledger.filter(({ ref }) => ref !== entry.ref && ref !== replacing), entry];
      return saveLedger;
    });
  const forgetRef = (ref: string) =>
    Effect.suspend(() => {
      ledger = ledger.filter((entry) => entry.ref !== ref);
      return saveLedger;
    });

  /** Stops a lease; only a stop that succeeds takes it out of the ledger. */
  const stopRef = Effect.fn("zm.RemoteRuns.stop")(function* (
    ref: string,
    provider: string | undefined,
  ) {
    const stopped = yield* exec(
      crabbox,
      ["stop", ...(provider === undefined ? [] : ["--provider", provider]), "--id", ref],
      config.cwd,
    ).pipe(
      Effect.timeoutOrElse({
        duration: STOP_TIMEOUT,
        orElse: () => Effect.fail(fail(`crabbox stop ${ref} timed out.`)),
      }),
      Effect.as(true),
      Effect.catch((error) =>
        Effect.logError(`Could not stop crabbox lease ${ref}; retrying at next start`, error).pipe(
          Effect.as(false),
        ),
      ),
    );
    if (stopped) yield* forgetRef(ref);
  });

  /** Takes a lease out of the pool. Call under `lock`, then stop it outside the lock. */
  const unpool = (entry: Held) => {
    const index = held.indexOf(entry);
    if (index !== -1) held.splice(index, 1);
  };

  // Leases a crash or a failed stop left behind; the server need not wait for them.
  const now = yield* Clock.currentTimeMillis;
  const recovered = yield* Effect.forEach(
    [...ledger],
    (entry) =>
      Effect.gen(function* () {
        yield* stopRef(entry.ref, entry.provider);
        if (
          ledger.some(({ ref }) => ref === entry.ref) &&
          now - entry.at > Duration.toMillis(LEDGER_GIVE_UP)
        ) {
          yield* Effect.logError(
            `Giving up on crabbox lease ${entry.ref}: stop it by hand (crabbox stop --id ${entry.ref}).`,
          );
          yield* forgetRef(entry.ref);
        }
      }),
    { discard: true, concurrency: "unbounded" },
  ).pipe(Effect.forkIn(scope));

  yield* Effect.addFinalizer(() =>
    Effect.forEach(held.splice(0), (entry) => stopRef(entry.id, entry.provider), {
      discard: true,
      concurrency: "unbounded",
    }),
  );

  const warmup = Effect.fn("zm.RemoteRuns.warmup")(function* (
    input: RunInput,
    top: string,
    key: string,
  ) {
    const startedAt = yield* Clock.currentTimeMillis;
    const hash = NodeCrypto.createHash("sha256").update(top).digest("hex").slice(0, 8);
    const slug = `z3-${hash}-${startedAt.toString(36)}`;
    yield* remember({ ref: slug, at: startedAt });
    const decoder = new TextDecoder();
    let out = "";
    const exit = yield* spawn(
      crabbox,
      [
        "warmup",
        ...selection(input),
        "--slug",
        slug,
        "--keep",
        "--idle-timeout",
        CRABBOX_IDLE_TIMEOUT,
        "--timing-json",
      ],
      top,
      (chunk) => Effect.sync(() => void (out += decoder.decode(chunk, { stream: true }))),
    ).pipe(
      Effect.timeoutOrElse({
        duration: WARMUP_TIMEOUT,
        orElse: () => Effect.fail(fail("crabbox warmup timed out.")),
      }),
      Effect.exit,
    );
    const { timing } = splitTiming(out);
    // A coordinator prints its own `leased` line first, without `provider=`; trust the record.
    const id = timing?.leaseId ?? /^leased (cbx_\S+)/m.exec(out)?.[1];
    const ok = exit._tag === "Success" && exit.value === 0 && timing?.leaseId !== undefined;
    if (!ok || timing === undefined || timing.leaseId === undefined) {
      // Whatever got leased is stopped: by id when crabbox reported one, else by our slug.
      if (id !== undefined) {
        yield* remember({ ref: id, provider: timing?.provider, at: startedAt }, slug);
      }
      yield* stopRef(id ?? slug, timing?.provider);
      if (exit._tag === "Failure") return yield* Effect.failCause(exit.cause);
      return yield* fail(
        `crabbox warmup failed (exit ${exit.value}): ${tail(out, ERROR_TAIL_CHARS)}`,
      );
    }
    yield* remember({ ref: timing.leaseId, provider: timing.provider, at: startedAt }, slug);
    const entry: Held = {
      key,
      id: timing.leaseId,
      slug: timing.slug ?? slug,
      provider: timing.provider,
      busy: true,
      idle: undefined,
    };
    yield* lock.withPermit(Effect.sync(() => held.push(entry)));
    return entry;
  });

  const takeWarm = (key: string) =>
    lock.withPermit(
      Effect.gen(function* () {
        const found = held.find((entry) => !entry.busy && entry.key === key);
        if (found === undefined) return undefined;
        found.busy = true;
        if (found.idle) yield* Fiber.interrupt(found.idle);
        found.idle = undefined;
        return found;
      }),
    );

  const release = Effect.fn("zm.RemoteRuns.release")(function* (entry: Held, keep: boolean) {
    if (!keep) {
      yield* lock.withPermit(Effect.sync(() => unpool(entry)));
      return yield* stopRef(entry.id, entry.provider);
    }
    const idleThenStop = Effect.sleep(Duration.minutes(IDLE_MINUTES)).pipe(
      Effect.andThen(
        lock.withPermit(
          Effect.sync(() => {
            if (entry.busy) return false;
            entry.idle = undefined;
            unpool(entry);
            return true;
          }),
        ),
      ),
      Effect.flatMap((idle) => (idle ? stopRef(entry.id, entry.provider) : Effect.void)),
    );
    yield* lock.withPermit(
      Effect.gen(function* () {
        entry.busy = false;
        entry.idle = yield* Effect.forkIn(idleThenStop, scope);
      }),
    );
  });

  const runOn = Effect.fn("zm.RemoteRuns.runOn")(function* (
    entry: Held,
    input: RunInput,
    prefix: string,
  ) {
    const startedAt = yield* Clock.currentTimeMillis;
    const logPath = path.join(logsDir, `${startedAt}-${entry.id}.log`);
    let scan = "";
    let truncated = false;
    const decoder = new TextDecoder();
    yield* fs.makeDirectory(logsDir, { recursive: true }).pipe(Effect.mapError(spawnError("log")));
    const outcome = yield* Effect.gen(function* () {
      const log = yield* fs.open(logPath, { flag: "w" }).pipe(Effect.mapError(spawnError("log")));
      return yield* spawn(
        crabbox,
        [
          "run",
          "--id",
          entry.id,
          "--provider",
          entry.provider,
          "--timing-json",
          "--",
          "sh",
          "-c",
          IN_FOLDER,
          "remote_run",
          prefix || ".",
          input.command,
        ],
        input.cwd,
        (chunk) =>
          Effect.sync(() => {
            scan += decoder.decode(chunk, { stream: true });
            if (scan.length > SCAN_TAIL_CHARS) {
              scan = scan.slice(-SCAN_TAIL_CHARS);
              truncated = true;
            }
          }).pipe(Effect.andThen(log.write(chunk))),
      );
    }).pipe(
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: Duration.minutes(input.maxMinutes),
        orElse: () =>
          Effect.fail(
            fail(
              `The command ran past ${input.maxMinutes} minutes; see ${logPath}. Last output:\n${tail(scan, ERROR_TAIL_CHARS)}`,
            ),
          ),
      }),
    );
    const { timing, output } = splitTiming(scan);
    // Only the command's own exit is a result; crabbox's failures (exit 1-7, an expired lease) are not.
    if (
      timing === undefined ||
      (timing.errorKind !== undefined &&
        timing.errorKind !== "" &&
        timing.errorKind !== "command-exit")
    ) {
      return yield* fail(
        `crabbox run failed (exit ${outcome}${timing?.errorKind ? `, ${timing.errorKind}` : ""}), not the command; see ${logPath}. Last output:\n${tail(output, ERROR_TAIL_CHARS)}`,
      );
    }
    return {
      exitCode: timing.exitCode,
      output: output.slice(-OUTPUT_TAIL_CHARS),
      outputTruncated: truncated || output.length > OUTPUT_TAIL_CHARS,
      logPath,
    };
  });

  const run = Effect.fn("zm.RemoteRuns.run")(function* (input: RunInput) {
    const top = (yield* exec("git", ["rev-parse", "--show-toplevel"], input.cwd).pipe(
      Effect.mapError(() => fail(`${input.cwd} is not inside a git checkout.`)),
    )).trim();
    const prefix = (yield* exec("git", ["rev-parse", "--show-prefix"], input.cwd)).trim();
    const key = [top, input.provider ?? "", input.machineClass ?? "", input.arch ?? ""].join("\0");
    const warm = yield* takeWarm(key);
    const entry = warm ?? (yield* warmup(input, top, key));
    const result = yield* runOn(entry, input, prefix).pipe(
      // A failed or interrupted run may leave the lease busy, expired or broken: stop it.
      Effect.onExit((exit) => release(entry, exit._tag === "Success" && input.keepWarm)),
    );
    return {
      ...result,
      provider: entry.provider,
      leaseId: entry.id,
      slug: entry.slug,
      reusedLease: warm !== undefined,
      leaseEnded: !input.keepWarm,
    };
  });

  return { run, recovered: Fiber.join(recovered) };
});
