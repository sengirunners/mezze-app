import { describe, expect, it } from "vite-plus/test";

import { fixtureAnswer } from "./fixtureAnswer.ts";
import { isZmFixtureFailure, ZM_FIXTURE_SCENARIOS } from "./fixtures/index.ts";
import { ZM_WS_RPCS } from "./rpc.ts";

describe("fixtureAnswer", () => {
  const sources = {
    scenarios: ZM_FIXTURE_SCENARIOS,
    rpcs: ZM_WS_RPCS,
    isFailure: isZmFixtureFailure,
  };
  const answer = (scenario: string, tag: string, machine: string | null = null) =>
    fixtureAnswer(sources, { scenario, machine }, tag);

  it("answers from the chosen machine", () => {
    const studio = answer("busy", "zm.decisions", "studio-box");
    expect("ok" in studio && (studio.ok as { machine: string }).machine).toBe("studio-box");
  });

  it("fails as zm would where the fixture says so", () => {
    const result = answer("unreadable-machine", "zm.decisions", "studio-box");
    expect("error" in result && result.error.reason).toBe("timed_out");
  });

  it("lets an unanswered write succeed and an unanswered read fail", () => {
    expect(answer("empty", "zm.mailAck")).toEqual({ ok: {} });
    const read = answer("empty", "zm.issueBoard");
    expect("error" in read && read.error.message).toContain("no answer for zm.issueBoard");
  });

  it("names an unknown scenario or machine", () => {
    const scenario = answer("nope", "zm.decisions");
    expect("error" in scenario && scenario.error.message).toContain('no zm fixture named "nope"');
    const machine = answer("empty", "zm.decisions", "nowhere");
    expect("error" in machine && machine.error.message).toContain('no machine "nowhere"');
  });
});
