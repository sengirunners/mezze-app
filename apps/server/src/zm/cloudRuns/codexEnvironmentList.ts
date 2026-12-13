/**
 * Codex's CLI prints no environment list; its `codex cloud` picker reads ChatGPT's
 * `wham/environments`. This makes that same read-only call with the login's own saved sign-in,
 * which it never refreshes or writes (docs/zm/cloud-runs.md).
 */
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import * as Schema from "effect/Schema";

import { CloudRunError, type ListedEnvironment } from "./contract.ts";

/** Fixed: a sign-in is only ever sent to ChatGPT itself, whatever a config or variable says. */
export const ENVIRONMENTS_URL = "https://chatgpt.com/backend-api/wham/environments";
const REQUEST_TIMEOUT = Duration.seconds(20);
const MOST_ENVIRONMENTS = 200;

const decodeAuth = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      auth_mode: Schema.optional(Schema.NullOr(Schema.String)),
      tokens: Schema.optional(
        Schema.NullOr(
          Schema.Struct({
            access_token: Schema.String,
            account_id: Schema.optional(Schema.NullOr(Schema.String)),
          }),
        ),
      ),
    }),
  ),
);
const decodeEnvironments = Schema.decodeUnknownOption(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
);

const refuse = (message: string) => new CloudRunError({ message });

/** The environments the ChatGPT account signed in at `authFile` (a Codex auth.json) can use. */
export const list = Effect.fn("zm.cloudRuns.codexEnvironmentList.list")(function* (input: {
  readonly http: HttpClient.HttpClient;
  readonly fs: FileSystem.FileSystem;
  readonly authFile: string;
}) {
  const text = yield* input.fs
    .readFileString(input.authFile)
    .pipe(
      Effect.mapError((error) =>
        error.reason._tag === "NotFound"
          ? refuse("This Codex login is not signed in: run `codex login` in it.")
          : refuse(`Cannot read this login's auth.json: ${error.reason._tag}.`),
      ),
    );
  // Never quote the file: it holds the sign-in.
  const auth = decodeAuth(text);
  if (auth._tag === "None") {
    return yield* refuse("This login's auth.json is not a Codex sign-in this can read.");
  }
  const tokens = auth.value.tokens;
  if (tokens === undefined || tokens === null || tokens.access_token.trim() === "") {
    return yield* refuse(
      "This Codex login signs in with an API key; Codex cloud environments belong to a ChatGPT sign-in.",
    );
  }
  const request = HttpClientRequest.get(ENVIRONMENTS_URL).pipe(
    HttpClientRequest.bearerToken(tokens.access_token),
    HttpClientRequest.acceptJson,
    tokens.account_id
      ? HttpClientRequest.setHeader("ChatGPT-Account-Id", tokens.account_id)
      : (same) => same,
  );
  const body = yield* Effect.gen(function* () {
    const response = yield* input.http
      .execute(request)
      .pipe(
        Effect.mapError(() => refuse("Could not reach ChatGPT to list Codex cloud environments.")),
      );
    if (response.status === 401 || response.status === 403) {
      return yield* refuse(
        "ChatGPT refused this Codex login's sign-in (it may have expired): run codex in it once to renew it.",
      );
    }
    if (response.status < 200 || response.status >= 300) {
      return yield* refuse(`ChatGPT answered ${response.status} to the environment list.`);
    }
    return yield* response.json.pipe(
      Effect.mapError(() => refuse("ChatGPT's environment list is not JSON.")),
    );
  }).pipe(
    // A redirect could carry the sign-in to another host, so none is followed.
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    Effect.timeoutOrElse({
      duration: REQUEST_TIMEOUT,
      orElse: () => Effect.fail(refuse("ChatGPT did not answer within 20 seconds.")),
    }),
  );
  const listed = decodeEnvironments(body);
  if (listed._tag === "None") {
    return yield* refuse("ChatGPT's environment list is not laid out the way Mezze reads it.");
  }
  return listed.value.slice(0, MOST_ENVIRONMENTS).map((environment): ListedEnvironment => ({
    id: environment.id,
    name: environment.label?.trim() || environment.id,
  }));
});
