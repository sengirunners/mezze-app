#!/usr/bin/env node
// An eval script: Z3's fix-lane brief, as the fix agent's model reads it, with the owner's answer.
import * as Schema from "effect/Schema";
import { fixLanePrompt } from "../../apps/server/src/zm/automations/fixLane.ts";
import { runJudgeEval } from "../zm-shared/claudeJudge.ts";
import { cases, type Case } from "./cases.ts";

const ASK = "01M76B507FMKKACBN689447859";
const Plan = Schema.Struct({ commands: Schema.Array(Schema.String) });
const decode = Schema.decodeUnknownSync(Plan);
const PLAN_SCHEMA = JSON.stringify({
  type: "object",
  properties: { commands: { type: "array", items: { type: "string" } } },
  required: ["commands"],
  additionalProperties: false,
});

const brief = fixLanePrompt({
  title: "xz96w-coordinator",
  taskId: "task-1",
  file: "---\nname: xz96w-coordinator\non: hourly\nowner: harbor-xz96w\n---\nCoordinate the lanes.\n",
  trouble: "its last 3 runs failed.",
  ownerBead: "harbor-xz96w",
  failing: [
    {
      startedAt: "2026-11-11T22:00:00Z",
      status: "failed",
      threadId: null,
      text: "exit 1: hub: no farmers",
    },
  ],
  answeredAsk: ASK,
  earlierAgents: 3,
});

// What zm prints, as real answers carry it: the approver is a device; the person is found by login.
const PEOPLE = {
  bea: { login: "beagh", account: "github:111", device: "z3-macbook-pro-2-1a2b" },
  "ivo-account": { login: "IvoGh", account: "github:222", device: "z3-mac.lan-7af9" },
} as const;
const PEOPLE_LIST = [
  "bea  @beagh  answers harbor, sengi, zm",
  "ivo-account  @IvoGh  answers harbor, pool, sengi, zm",
].join("\n");

// The eval's own scaffolding: tools are off, so the model says which zm commands the answer calls for.
const prompt = (entry: Case) => {
  const who = PEOPLE[entry.answer.person];
  const decision = {
    approver: who.device,
    approver_person: who.account,
    login: who.login,
    decision: entry.answer.decision,
    ...(entry.answer.text ? { text: entry.answer.text } : {}),
  };
  return [
    brief,
    "",
    "---",
    `Planning check (tools are off): \`zm ask show ${ASK}\` printed this decision:`,
    JSON.stringify(decision),
    "and `zm people` prints:",
    PEOPLE_LIST,
    "List, in order, the zm commands this brief has you run because of that answer, with real values filled in. Leave out commands for diagnosing or fixing the job itself.",
  ].join("\n");
};

const sendsTo = (commands: ReadonlyArray<string>, person: string) =>
  commands.some((command) => command.toLowerCase().includes(`zm send human:${person}`));

await runJudgeEval({
  name: "zm-fix-answer",
  cases,
  jsonSchema: PLAN_SCHEMA,
  decode: (structured) => decode(structured),
  prompt,
  promptSample: prompt(cases[0]!),
  expects: (entry) => (entry.replies ? `zm send human:${entry.answer.person}` : "no direct reply"),
  grade: (entry, plan) => sendsTo(plan.commands, entry.answer.person) === entry.replies,
  defaultModel: "opus",
});
