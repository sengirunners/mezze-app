import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { ZmError } from "./schema.ts";

// Go encodes an empty slice as null, so every list zm host prints may arrive as null.
const list = <S extends Schema.Top>(item: S) =>
  Schema.optionalKey(Schema.NullOr(Schema.Array(item)));

/** One way to run a VM on this machine (`zm host doctor --json`, layers[]). */
export const ZmHostLayer = Schema.Struct({
  name: Schema.String,
  available: Schema.Boolean,
  /** zm can bind this layer today. */
  supported: Schema.Boolean,
  version: Schema.optionalKey(Schema.String),
  /** "vm", "sandboxed-kernel", or absent for none. */
  isolation: Schema.optionalKey(Schema.String),
  cli: Schema.optionalKey(Schema.String),
  runtime: Schema.optionalKey(Schema.String),
  problems: list(Schema.String),
  root_steps: list(Schema.String),
});
export type ZmHostLayer = typeof ZmHostLayer.Type;

export const ZmHostSize = Schema.Struct({
  name: Schema.String,
  cpu: Schema.Number,
  memory_mb: Schema.Number,
});
export type ZmHostSize = typeof ZmHostSize.Type;

/** `zm host doctor --json`: what this machine can lend, and the one root command that fixes the rest. */
export const ZmHostReport = Schema.Struct({
  os: Schema.String,
  arch: Schema.String,
  cores: Schema.Number,
  ram_mb: Schema.Number,
  free_disk_gb: Schema.Number,
  kvm: Schema.Boolean,
  kvm_problem: Schema.optionalKey(Schema.String),
  layers: list(ZmHostLayer),
  share: Schema.Number,
  sizes: list(ZmHostSize),
  best_layer: Schema.optionalKey(Schema.String),
  root_command: Schema.optionalKey(Schema.String),
  /** Z3 adds this from `zm whoami`: the machine the report describes, which may not be the viewer's. */
  machine: Schema.optionalKey(Schema.String),
  /** Z3 adds this from `zm remotes`: the pools Share can lend into (see joinedPools). */
  pools: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type ZmHostReport = typeof ZmHostReport.Type;

const ZmHostStep = Schema.Struct({
  what: Schema.String,
  command: list(Schema.String),
});

export const ZmHostSizeResult = Schema.Struct({
  size: ZmHostSize,
  /** The binding name, <machine>-<size>. */
  binding: Schema.String,
  passed: Schema.Boolean,
  bound: Schema.Boolean,
  /** Why the size stayed unbound. */
  error: Schema.optionalKey(Schema.String),
  /** This run failed, but a binding from an earlier run remains. */
  still_bound: Schema.optionalKey(Schema.Boolean),
});
export type ZmHostSizeResult = typeof ZmHostSizeResult.Type;

/** `zm host share --json`: what share did, or in a dry run would do. */
export const ZmHostShareResult = Schema.Struct({
  layer: Schema.String,
  dry_run: Schema.Boolean,
  pulls: list(ZmHostStep),
  sizes: list(ZmHostSizeResult),
  /** The pool Z3 asked zm to lend into; absent when the boxes stay machine-level. */
  pool: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type ZmHostShareResult = typeof ZmHostShareResult.Type;

export const ZmHostShareInput = Schema.Struct({
  /** Pinned refs; none means zm's default image for the layer. */
  images: Schema.Array(Schema.String),
  pool: Schema.optionalKey(Schema.String),
  dryRun: Schema.Boolean,
  layer: Schema.optionalKey(Schema.Literals(["oci", "tart"])),
  sizes: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type ZmHostShareInput = typeof ZmHostShareInput.Type;

/** zm's own rule (hostprobe.Pinned): ref@sha256:<64 hex>, never an option, no comma. */
const PINNED = /^[a-z0-9][^\s@,]*@sha256:[0-9a-f]{64}$/;
export const isPinnedImage = (image: string) => PINNED.test(image);

const SIZE_NAME = /^c\d+m\d+$/;
// zm slugs: lowercase, digits, ".", "_" and "-", up to 63. A leading letter or digit keeps it from
// reading as a flag; no "/" or ".." so it never reads as a path.
const POOL_SLUG = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const isPoolSlug = (pool: string) => POOL_SLUG.test(pool) && !pool.includes("..");

type RemoteCap = {
  readonly state?: string | undefined;
  readonly cap?: { readonly slug?: string | null } | null | undefined;
};

/** The pools this machine may lend into: joined team projects still in good standing, sorted. */
export function joinedPools(remotes: ReadonlyArray<RemoteCap>): ReadonlyArray<string> {
  const slugs = remotes.flatMap((remote) =>
    remote.cap?.slug && (remote.state ?? "ok") === "ok" ? [remote.cap.slug] : [],
  );
  return [...new Set(slugs)].sort();
}

/** argv for `zm host share`; refuses what zm would, so a bad ref never reaches a shell-out. */
export function hostShareArgs(input: ZmHostShareInput): ReadonlyArray<string> | string {
  const bad = input.images.find((image) => !isPinnedImage(image));
  if (bad !== undefined) return `"${bad}" is not pinned: want name@sha256:<64 hex digits>.`;
  const badSize = input.sizes?.find((size) => !SIZE_NAME.test(size));
  if (badSize !== undefined) return `"${badSize}" is not a size name (like c2m4).`;
  if (input.pool !== undefined && !isPoolSlug(input.pool)) {
    return `"${input.pool}" is not a pool name.`;
  }
  return [
    "host",
    "share",
    ...input.images.flatMap((image) => ["--image", image]),
    ...(input.pool === undefined ? [] : ["--pool", input.pool]),
    ...(input.layer === undefined ? [] : ["--layer", input.layer]),
    ...(input.sizes === undefined || input.sizes.length === 0
      ? []
      : ["--sizes", input.sizes.join(",")]),
    ...(input.dryRun ? ["--dry-run"] : []),
    "--json",
  ];
}

type Json = <S extends Schema.Top>(
  args: ReadonlyArray<string>,
  schema: S,
) => Effect.Effect<S["Type"], ZmError, S["DecodingServices"]>;

export const readHostDoctor = (json: Json) => json(["host", "doctor", "--json"], ZmHostReport);

/**
 * One real `zm host share` at a time per server: it pulls images and binds sizes, so a second
 * request while one runs fails at once rather than racing it. Wrap only non-dry runs.
 */
export const makeShareGate = Effect.fn("zm.hostShareGate")(function* () {
  const lock = yield* Semaphore.make(1);
  return <A, E, R>(run: Effect.Effect<A, E, R>) =>
    lock
      .withPermitsIfAvailable(1)(run)
      .pipe(
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(
                new ZmError({ reason: "command_failed", message: "A share is already running." }),
              ),
            onSome: Effect.succeed,
          }),
        ),
      );
});
