// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/process-env-in-effect, effecttsgo/global-timers -- a fake zm daemon on a Unix socket, found through $ZM_HOME; it holds a reply in node's own HTTP callback, outside any Effect.
import * as Effect from "effect/Effect";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export interface Seen {
  readonly method: string;
  readonly url: string;
  readonly protocol: string | undefined;
  readonly body: any;
}

/**
 * A zm daemon at $ZM_HOME/zm.sock that answers by route and keeps what it saw. An answer may name
 * how long zm holds it before replying (ms), as a long poll does.
 */
export const fakeZm = (
  answer: (seen: Seen) => readonly [number, unknown] | readonly [number, unknown, number],
) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zm-approver-"));
      const seen: Array<Seen> = [];
      const server = NodeHttp.createServer((request, response) => {
        const chunks: Array<Buffer> = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
          const text = Buffer.concat(chunks).toString();
          const entry: Seen = {
            method: request.method ?? "",
            url: request.url ?? "",
            protocol: request.headers["zm-protocol"] as string | undefined,
            body: text ? JSON.parse(text) : undefined,
          };
          seen.push(entry);
          const [status, body, holdMs = 0] = answer(entry);
          setTimeout(() => {
            response.writeHead(status, { "content-type": "application/json" });
            response.end(JSON.stringify(body));
          }, holdMs);
        });
      });
      await new Promise<void>((resolve) => server.listen(NodePath.join(dir, "zm.sock"), resolve));
      const previous = process.env.ZM_HOME;
      process.env.ZM_HOME = dir;
      return { dir, seen, server, previous };
    }),
    ({ dir, server, previous }) =>
      Effect.promise(async () => {
        if (previous === undefined) delete process.env.ZM_HOME;
        else process.env.ZM_HOME = previous;
        await new Promise((resolve) => server.close(resolve));
        NodeFS.rmSync(dir, { recursive: true, force: true });
      }),
  );
