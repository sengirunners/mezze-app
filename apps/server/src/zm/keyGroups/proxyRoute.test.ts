import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { HttpClient, HttpClientResponse, HttpRouter } from "effect/http";

import * as KeyGroups from "./KeyGroups.ts";
import { layerKeyGroups } from "./KeyGroups.testkit.ts";
import * as ProxyRoute from "./proxyRoute.ts";

type Upstream = (headers: Readonly<Record<string, string>>) => Response;

const fixture = Effect.fn("proxyRoute.test.fixture")(function* (upstream: Upstream) {
  const fileSystem = yield* FileSystem.FileSystem;
  const stateBase = yield* fileSystem.makeTempDirectoryScoped({ prefix: "zm-key-proxy-" });
  const seen: Array<{ readonly url: string; readonly headers: Readonly<Record<string, string>> }> =
    [];
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      seen.push({ url: request.url, headers: request.headers });
      return HttpClientResponse.fromWeb(request, upstream(request.headers));
    }),
  );
  const secrets = new Map<string, Uint8Array>();
  const keys = layerKeyGroups(stateBase, secrets);
  const clientKey = yield* Effect.gen(function* () {
    const groups = yield* KeyGroups.KeyGroups;
    yield* groups.addKey({
      group: "pool",
      label: "a",
      value: "sk-ant-test-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    });
    yield* groups.addKey({
      group: "pool",
      label: "b",
      value: "sk-ant-test-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    });
    return yield* groups.clientKey("pool");
  }).pipe(Effect.provide(keys));
  const { handler, dispose } = HttpRouter.toWebHandler(
    ProxyRoute.layer.pipe(
      Layer.provideMerge(keys),
      Layer.provideMerge(Layer.succeed(HttpClient.HttpClient, client)),
    ),
    { disableLogger: true },
  );
  yield* Effect.addFinalizer(() => Effect.promise(dispose));
  const call = (init: {
    readonly key?: string;
    readonly address?: string;
    readonly group?: string;
    readonly headers?: Record<string, string>;
  }) => {
    const request = new Request(
      `http://z3.test/api/zm/key-groups/${init.group ?? "pool"}/v1/messages?beta=1`,
      {
        method: "POST",
        headers: {
          ...init.headers,
          ...(init.key === undefined ? {} : { "x-api-key": init.key }),
          authorization: "Bearer client-secret",
          "anthropic-version": "2023-06-01",
        },
        body: "{}",
      },
    );
    return Effect.promise(() =>
      handler(Object.assign(request, { socket: { remoteAddress: init.address ?? "127.0.0.1" } })),
    );
  };
  return { call, seen, clientKey, secrets };
});

it.effect(
  "swaps in the provider key, never forwards the client key, and retries the next key on 429",
  () =>
    Effect.gen(function* () {
      const { call, seen, clientKey } = yield* fixture((headers) =>
        headers["x-api-key"] === "sk-ant-test-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
          ? new Response("{}", { status: 429, headers: { "retry-after": "5" } })
          : new Response("ok", { status: 200 }),
      );
      const response = yield* call({ key: clientKey });
      assert.strictEqual(response.status, 200);
      assert.strictEqual(yield* Effect.promise(() => response.text()), "ok");
      assert.deepStrictEqual(
        seen.map((entry) => entry.headers["x-api-key"]),
        [
          "sk-ant-test-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "sk-ant-test-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        ],
      );
      assert.strictEqual(seen[0]?.url, "https://api.anthropic.com/v1/messages?beta=1");
      assert.strictEqual(seen[0]?.headers["anthropic-version"], "2023-06-01");
      for (const entry of seen) {
        assert.isUndefined(entry.headers.authorization);
        assert.isFalse(JSON.stringify(entry.headers).includes(clientKey));
      }
      yield* call({ key: clientKey });
      assert.strictEqual(
        seen.at(-1)?.headers["x-api-key"],
        "sk-ant-test-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("answers 429 with the earliest retry-after when every key is cooling", () =>
  Effect.gen(function* () {
    const { call, clientKey } = yield* fixture(
      () => new Response("{}", { status: 529, headers: { "retry-after": "12" } }),
    );
    const response = yield* call({ key: clientKey });
    assert.strictEqual(response.status, 429);
    assert.strictEqual(response.headers.get("retry-after"), "12");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("passes SSE chunks through in order without buffering headers", () =>
  Effect.gen(function* () {
    const encoder = new TextEncoder();
    const { call, clientKey } = yield* fixture(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              for (const chunk of ["event: a\n\n", "event: b\n\n", "event: c\n\n"]) {
                controller.enqueue(encoder.encode(chunk));
              }
              controller.close();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    );
    const response = yield* call({ key: clientKey });
    assert.strictEqual(response.headers.get("cache-control"), "no-store, no-transform");
    const reader = response.body!.getReader();
    const seen: Array<string> = [];
    while (true) {
      const next = yield* Effect.promise(() => reader.read());
      if (next.done) break;
      seen.push(new TextDecoder().decode(next.value));
    }
    assert.strictEqual(seen.join(""), "event: a\n\nevent: b\n\nevent: c\n\n");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("rejects a bad client key and refuses non-loopback callers", () =>
  Effect.gen(function* () {
    const { call, seen, clientKey } = yield* fixture(() => new Response("ok"));
    const bad = yield* call({ key: "nope" });
    assert.strictEqual(bad.status, 401);
    const body = yield* Effect.promise(() => bad.json());
    assert.strictEqual((body as { error: { type: string } }).error.type, "authentication_error");
    assert.strictEqual((yield* call({})).status, 401);
    assert.strictEqual((yield* call({ key: clientKey, address: "192.168.1.9" })).status, 403);
    assert.deepStrictEqual(seen, []);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("refuses a loopback socket that a local proxy forwarded for a remote caller", () =>
  Effect.gen(function* () {
    const { call, seen, clientKey } = yield* fixture(() => new Response("ok"));
    for (const headers of [
      { "x-forwarded-for": "100.64.0.9" },
      { forwarded: "for=100.64.0.9" },
      { "x-real-ip": "100.64.0.9" },
      { "cf-connecting-ip": "100.64.0.9" },
      { "tailscale-user-login": "a@example.com" },
      { host: "box.tail1234.ts.net" },
    ]) {
      assert.strictEqual((yield* call({ key: clientKey, headers })).status, 403);
    }
    assert.deepStrictEqual(seen, []);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("answers a prototype-like group name 401 and creates no secret", () =>
  Effect.gen(function* () {
    const { call, secrets, clientKey } = yield* fixture(() => new Response("ok"));
    const before = [...secrets.keys()].sort();
    for (const group of ["__proto__", "constructor", "toString"]) {
      assert.strictEqual((yield* call({ key: clientKey, group })).status, 401);
    }
    assert.deepStrictEqual([...secrets.keys()].sort(), before);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("passes a 403 through untouched without retrying or cooling a key", () =>
  Effect.gen(function* () {
    const { call, seen, clientKey } = yield* fixture(() => new Response("{}", { status: 403 }));
    assert.strictEqual((yield* call({ key: clientKey })).status, 403);
    assert.strictEqual((yield* call({ key: clientKey })).status, 403);
    assert.deepStrictEqual(
      seen.map((entry) => entry.headers["x-api-key"]),
      [
        "sk-ant-test-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sk-ant-test-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      ],
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
