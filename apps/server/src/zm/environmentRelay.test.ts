import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";
import { expect, vi } from "vite-plus/test";

// The relay-on wording never runs in CI, where no relay config exists: name the relay here.
vi.mock("./connectName.ts", () => ({ connectName: "T3 Connect" }));

const { makeCli } = await import("../binCli.ts");

it.effect("`t3 environment link` names the hosted relay among the addresses", () =>
  Effect.gen(function* () {
    yield* Command.runWith(makeCli({ cloudEnabled: true }), { version: "0.0.0" })([
      "environment",
      "link",
      "--help",
    ]);
    const text = (yield* TestConsole.logLines).join("\n");
    expect(text).toContain("its T3 Connect, Tailscale, LAN or loopback address");
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        NetService.layer,
        FetchHttpClient.layer,
        Layer.fresh(TestConsole.layer),
      ),
    ),
  ),
);
