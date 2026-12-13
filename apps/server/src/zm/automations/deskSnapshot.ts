/**
 * A desk page as one static HTML file (zm-7amz.5.20). zm renders it: `zm desks snapshot` owns the
 * layout, the sharing rule and the 1 MiB limit, so Z3 only runs it and passes the page on.
 */
import { isDeskSlug } from "@t3tools/zm-client/deskPage";
import { ZmError } from "@t3tools/zm-client/schema";
import { runZm, zmBinary } from "@t3tools/zm-client/server";
import * as Effect from "effect/Effect";

/** zm keeps a page under 1,000,000 bytes; a longer answer is not a page. */
const SNAPSHOT_MAX_BYTES = 1_100_000;

/**
 * `zm desks snapshot`, with the project as `--project=…` and the desk after `--`, so neither can
 * be read as a flag. `out` is a file, or `-` for the page on stdout.
 */
export const deskSnapshotArgs = (input: {
  readonly project: string;
  readonly desk: string;
  readonly out: string;
}): ReadonlyArray<string> => [
  "desks",
  "snapshot",
  `--project=${input.project}`,
  `--out=${input.out}`,
  "--",
  input.desk,
];

const refuse = (message: string) => new ZmError({ reason: "command_failed", message });

const TOO_OLD = "This zm is too old to freeze a desk page: update zm, then run this again.";

/** What `zm desks snapshot` printed or failed with, as a plain sentence. */
export const runDeskSnapshot = Effect.fn("zm.automations.runDeskSnapshot")(function* (input: {
  readonly project: string;
  readonly desk: string;
  readonly out: string;
}) {
  if (!isDeskSlug(input.desk)) {
    return yield* refuse(`"${input.desk}" is not a desk name.`);
  }
  if (input.project.trim() === "") {
    return yield* refuse("Name the zm project.");
  }
  // A zm with `desks` but no `snapshot` fails on the command or on `--out`; the page can be slow.
  const stdout = yield* runZm({
    bin: zmBinary(),
    args: deskSnapshotArgs(input),
    timeout: "60 seconds",
  }).pipe(
    Effect.mapError((error) =>
      /unknown command "(?:desks|snapshot)"|unknown flag: --out/.test(error.message)
        ? refuse(TOO_OLD)
        : error,
    ),
  );
  if (input.out === "-" && !stdout.startsWith("<!doctype html>")) {
    return yield* refuse("zm did not return a desk page; update zm.");
  }
  if (stdout.length > SNAPSHOT_MAX_BYTES) {
    return yield* refuse("zm returned a desk page larger than its limit; update zm.");
  }
  return stdout;
});

/** The desk page as HTML, as of now. */
export const readDeskSnapshot = (input: { readonly project: string; readonly desk: string }) =>
  runDeskSnapshot({ ...input, out: "-" });
