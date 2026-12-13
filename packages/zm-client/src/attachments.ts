import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { ZmError } from "./schema.ts";
import { ZM_AS_PERSON_ENV, zmBinary } from "./server.ts";

// zm re-encodes to about 1 MiB; the cap only bounds a misbehaving zm.
export const ATTACHMENT_MAX_BYTES = 8 * 1024 * 1024;
const ATTACHMENT_TIMEOUT: Duration.Input = "30 seconds";
const STDERR_TAIL_CHARS = 400;

const startsWith = (bytes: Uint8Array, prefix: ReadonlyArray<number>, at = 0) =>
  bytes.length >= at + prefix.length && prefix.every((byte, index) => bytes[at + index] === byte);

/** The image type from the bytes themselves, never from what zm or the item claims. */
export function sniffImageType(
  bytes: Uint8Array,
): "image/png" | "image/jpeg" | "image/webp" | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8))
    return "image/webp";
  return null;
}

const UTF8 = new TextDecoder("utf-8", { fatal: true });

/** A page as zm stores it: UTF-8 text with no NUL that opens with a tag, after an optional BOM. */
export function looksLikeHtml(bytes: Uint8Array): boolean {
  if (sniffImageType(bytes) !== null || bytes.includes(0)) return false;
  try {
    return UTF8.decode(bytes)
      .replace(/^\uFEFF/, "")
      .trimStart()
      .startsWith("<");
  } catch {
    return false;
  }
}

export const issueAttachmentArgs = (item: string, attachment: string) => [
  "issues",
  "attachments",
  "get",
  item,
  attachment,
  "--out",
  "-",
];

const failed = (message: string) => new ZmError({ reason: "command_failed", message });

/**
 * One attachment's bytes, read through zm (which checks this machine may read the item). The
 * bytes must be what the caller expects; an image's type comes from the bytes, never from zm.
 */
export const readIssueAttachment = Effect.fn("zm.readIssueAttachment")(function* (
  item: string,
  attachment: string,
  expect: "image" | "html" = "image",
  bin: string = zmBinary(),
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const output = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(bin, issueAttachmentArgs(item, attachment), ZM_AS_PERSON_ENV),
      );
      const [chunks, stderr, exitCode] = yield* Effect.all(
        [
          handle.stdout.pipe(
            Stream.runFoldEffect(
              () => ({ size: 0, parts: [] as Array<Uint8Array> }),
              (acc, chunk) => {
                const size = acc.size + chunk.length;
                if (size > ATTACHMENT_MAX_BYTES) {
                  return Effect.fail(failed("zm sent an attachment larger than Mezze shows."));
                }
                acc.parts.push(chunk);
                return Effect.succeed({ size, parts: acc.parts });
              },
            ),
          ),
          Stream.mkString(Stream.decodeText(handle.stderr)),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      return { chunks, stderr, exitCode };
    }),
  ).pipe(
    Effect.catchTags({
      PlatformError: (cause) =>
        Effect.fail(
          cause.reason._tag === "NotFound"
            ? new ZmError({
                reason: "not_installed",
                message: "zm is not installed on this machine.",
              })
            : failed(`Could not run zm: ${cause.message}`),
        ),
    }),
    Effect.timeoutOrElse({
      duration: ATTACHMENT_TIMEOUT,
      orElse: () => Effect.fail(failed("zm did not send the attachment in time.")),
    }),
  );
  if (output.exitCode !== 0) {
    const detail = output.stderr.trim().slice(-STDERR_TAIL_CHARS);
    return yield* failed(
      `zm issues attachments get exited ${output.exitCode}${detail ? `: ${detail}` : "."}`,
    );
  }
  const bytes = new Uint8Array(output.chunks.size);
  let offset = 0;
  for (const part of output.chunks.parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  const type =
    expect === "html" ? (looksLikeHtml(bytes) ? "text/html" : null) : sniffImageType(bytes);
  if (type === null) {
    return yield* new ZmError({
      reason: "unexpected_output",
      message: `zm sent something that is not ${expect === "html" ? "an HTML page" : "an image"}.`,
    });
  }
  return { bytes, type };
});
