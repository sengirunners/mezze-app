import { describe, expect, it } from "vite-plus/test";

import type { ZmBoardIssue, ZmSession, ZmTeamMail } from "./schema.ts";
import { groupSessions } from "./sessionGroups.ts";
import { roomItems } from "./teamChat.ts";
import { todaySections } from "./today.ts";

// Hermes, the phone's engine, has none of these; Node does, so a call passes tests and throws on the phone.
const HERMES_MISSING = ["toSorted", "toReversed", "toSpliced"] as const;

const withoutHermesMissing = <A>(run: () => A): A => {
  const prototype = Array.prototype as unknown as Record<string, unknown>;
  const saved = HERMES_MISSING.map((name) => [name, prototype[name]] as const);
  for (const name of HERMES_MISSING) delete prototype[name];
  try {
    return run();
  } finally {
    for (const [name, method] of saved) prototype[name] = method;
  }
};

const session = (id: string, machine: string, state: string): ZmSession => ({
  id,
  address: `${machine}/${id}`,
  machine,
  agent: "claude",
  state,
  managed: false,
});

const mail = (id: string, created: string): ZmTeamMail => ({
  id,
  from: "human:bea",
  to: "owners",
  body: id,
  created,
});

const issue = (id: string, fields: Partial<ZmBoardIssue>): ZmBoardIssue => ({
  id,
  title: id,
  status: "open",
  project: "zm",
  updated_at: "2026-11-05T10:00:00Z",
  ...fields,
});

describe("zm-client code the phone imports", () => {
  it("runs without the array methods Hermes lacks", () => {
    const results = withoutHermesMissing(() => ({
      groups: groupSessions([
        session("a", "dev-02", "idle"),
        session("b", "dev-01", "needs_human"),
        session("c", "dev-01", "running"),
      ]).map((group) => group.key),
      room: roomItems(
        [mail("late", "2026-11-05T11:00:00Z"), mail("early", "2026-11-05T09:00:00Z")],
        { me: undefined, since: undefined },
      ).flatMap((item) => (item.kind === "group" ? item.messages.map((m) => m.mail.id) : [])),
      working: todaySections({
        board: {
          today: "2026-11-05",
          closed: [],
          issues: [
            issue("old", { status: "in_progress", updated_at: "2026-11-04T10:00:00Z" }),
            issue("new", { status: "in_progress", updated_at: "2026-11-05T10:00:00Z" }),
          ],
          groups: [],
          truncated: false,
        },
        decisions: [],
        reader: [],
        utcOffset: 0,
      }).working.map((row) => row.id),
    }));
    expect(results).toEqual({
      groups: ["needs-you", "machine:dev-01", "machine:dev-02"],
      room: ["early", "late"],
      working: ["new", "old"],
    });
  });
});
