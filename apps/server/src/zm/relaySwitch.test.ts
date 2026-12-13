import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";
import { describe, expect } from "vite-plus/test";

import { makeCli } from "../binCli.ts";

// `makeCli({ cloudEnabled })` is the one switch for which hosted-relay commands and flags the CLI
// lists (the wording that follows the build is `connectName`): these tests do not depend on the
// build's relay config.
const help = (cloudEnabled: boolean, args: ReadonlyArray<string>) =>
  Command.runWith(makeCli({ cloudEnabled }), { version: "0.0.0" })([...args, "--help"]).pipe(
    Effect.andThen(TestConsole.logLines),
    Effect.map((lines) => lines.join("\n")),
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        NetService.layer,
        FetchHttpClient.layer,
        Layer.fresh(TestConsole.layer),
      ),
    ),
  );

describe("the hosted relay switch of makeCli", () => {
  it.effect(
    "lists --connect, the Connect wording and its example in `t3 up` with the relay on",
    () =>
      Effect.gen(function* () {
        const text = yield* help(true, ["up"]);
        expect(text).toContain("--connect");
        expect(text).toContain("a new machine gets T3 Connect");
        expect(text).toContain("t3 up --connect");
      }),
  );

  it.effect("hides them in `t3 up` with the relay off", () =>
    Effect.gen(function* () {
      const text = yield* help(false, ["up"]);
      expect(text).not.toContain("--connect");
      expect(text).not.toContain("T3 Connect");
      expect(text).toContain("--lan");
    }),
  );

  it.effect("registers `t3 auth connect-device` with the relay on and not with it off", () =>
    Effect.gen(function* () {
      expect(yield* help(true, ["auth"])).toContain("connect-device");
      expect(yield* help(false, ["auth"])).not.toContain("connect-device");
    }),
  );

  it.effect("describes `t3 connect` with the relay on and marks it unavailable with it off", () =>
    Effect.gen(function* () {
      expect(yield* help(true, ["connect"])).toContain("Set up T3 Connect for this machine");
      expect(yield* help(false, ["connect"])).toContain(
        "Unavailable in builds without a hosted relay",
      );
    }),
  );
});
