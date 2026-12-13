import type { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { HQ_WIRE_SCENARIOS } from "./hqFake";
import { createHqAdapter } from "./hqRoutes";
import { createHqTransport, type HqAnswer } from "./hqTransport";

const env = "env" as EnvironmentId;
const normal = HQ_WIRE_SCENARIOS.normal;
const shown = { from: "dev-05", epoch: 3 };

const over = (answer: HqAnswer) => {
  const sent: string[] = [];
  const transport = createHqTransport(async (_env, request) => {
    sent.push(`${request.method} ${request.path}`);
    return answer;
  });
  return { transport, adapter: createHqAdapter(transport), sent };
};

describe("HQ transport", () => {
  it("makes a queued write an error on every press, never done", async () => {
    const { adapter } = over({ status: 202, body: { queued: true, write: "w1", note: "later" } });
    for (const press of [
      adapter.setStandby(env, "dev-04", shown),
      adapter.clearStandby(env, "dev-04", shown),
      adapter.moveControl(env, "cancel", "m1"),
      adapter.moveControl(env, "resume", "m1"),
      adapter.formerHqAction(env, "remove_copy", "dev-05", shown),
      adapter.candidates(env),
      adapter.swapPlan(env, "dev-04"),
      adapter.swap(env, { to: "dev-04", planId: "p", ...shown }),
      adapter.takeOver(env, {
        standby: "dev-04",
        oldHomeIsDown: true,
        withoutSecrets: false,
        ...shown,
      }),
    ]) {
      await expect(press).rejects.toThrow("has not happened");
    }
    // Whatever a 202's body says, it is no result.
    await expect(over({ status: 202, body: normal }).adapter.status(env)).rejects.toThrow(
      "has not happened",
    );
  });

  it("reads has_secrets as unknown unless it is true or false", async () => {
    const secrets = async (standby: object) =>
      (await over({ status: 200, body: { ...normal, standby } }).adapter.status(env)).standby
        ?.secrets;
    const { has_secrets: _held, ...without } = normal.standby;
    expect(await secrets(without)).toBe("unknown");
    expect(await secrets({ ...without, has_secrets: null })).toBe("unknown");
    expect(await secrets({ ...without, has_secrets: "yes" })).toBe("unknown");
    expect(await secrets({ ...without, has_secrets: false })).toBe("missing");
    expect(await secrets({ ...without, has_secrets: true })).toBe("held");
  });

  it("throws a refusal's reason, another error's text, and an unreadable answer", async () => {
    const failed = (answer: HqAnswer) => over(answer).adapter.status(env);
    await expect(
      failed({
        status: 409,
        body: { error: { code: "conflict", message: "raw", data: { reason: "stale" } } },
      }),
    ).rejects.toThrow("changed since you looked");
    await expect(
      failed({ status: 500, body: { error: { code: "internal", message: "internal error" } } }),
    ).rejects.toThrow("internal error");
    await expect(failed({ status: 502, body: "<html>" })).rejects.toThrow("(502)");
    await expect(failed({ status: 200, body: undefined })).rejects.toThrow("could not be read");
    const { served_by: _gone, ...noServedBy } = normal;
    await expect(failed({ status: 200, body: noServedBy })).rejects.toThrow("could not be read");
    await expect(
      failed({
        status: 403,
        body: {
          error: { message: "It is offline.", hint: "Start it.", data: { reason: "offline" } },
        },
      }),
    ).rejects.toThrow("It is offline. Start it.");
    await expect(
      failed({ status: 503, body: { error: { message: "x", data: { reason: "no_engine" } } } }),
    ).rejects.toThrow("The program on this machine cannot move HQ.");
  });

  it("takes no route's 200 for its result unless it is one", async () => {
    for (const body of [{}, { queued: true }, []]) {
      const { transport } = over({ status: 200, body });
      const standby = { machine: "dev-04", ...shown };
      for (const call of [
        transport.status(env),
        transport.candidates(env),
        transport.setStandby(env, standby),
        transport.releaseStandby(env, standby),
        transport.move(env, { to: "dev-04" }),
        transport.abortMove(env, { move_id: "m" }),
        transport.resumeMove(env, { move_id: "m" }),
        transport.promote(env, standby),
        transport.retire(env, standby),
      ]) {
        await expect(call).rejects.toThrow("could not be read");
      }
    }
  });

  it("sends each call to its own route", async () => {
    const { transport, sent } = over({
      status: 200,
      // Every route's own fields at once.
      body: {
        ...normal,
        preview: { projects: 1, secrets: [] },
        candidates: [],
        preflight: { id: "p", checks: [], projects: [], unseen: [] },
        id: "m",
        kind: "swap",
        steps: [],
      },
    });
    const standby = { machine: "dev-04", ...shown };
    await transport.status(env);
    await transport.candidates(env);
    await transport.setStandby(env, standby);
    await transport.releaseStandby(env, standby);
    await transport.move(env, { to: "dev-04" });
    await transport.abortMove(env, { move_id: "m" });
    await transport.resumeMove(env, { move_id: "m" });
    await transport.promote(env, standby);
    await transport.retire(env, standby);
    expect(sent).toEqual([
      "GET /v0/authority",
      "GET /v0/authority/candidates",
      "POST /v0/authority/standby",
      "POST /v0/authority/standby/release",
      "POST /v0/authority/move",
      "POST /v0/authority/move/abort",
      "POST /v0/authority/move/resume",
      "POST /v0/authority/promote",
      "POST /v0/authority/retire",
    ]);
  });
});
