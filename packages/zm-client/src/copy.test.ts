import { assert, describe, it } from "@effect/vitest";

import * as copy from "./copy.ts";
import { BANNED_WORDS, CARD, HOME, STATE, bannedTermsIn, faceWordCount } from "./copy.ts";

const { NAV } = copy;

// Every exported object of strings and builders; a new group is checked without editing this file.
const groups = Object.fromEntries(
  Object.entries(copy).filter(([, value]) => typeof value === "object" && !Array.isArray(value)),
) as Record<string, Record<string, unknown>>;

// One sample call per string builder. A builder with no sample here fails the test below.
const samples: Record<string, ReadonlyArray<string>> = {
  "HOME.waitingOn": [HOME.waitingOn("Bea")],
  "HOME.working": [HOME.working(1), HOME.working(23)],
  "UPDATES_FEED.notices": [copy.UPDATES_FEED.notices(1), copy.UPDATES_FEED.notices(4)],
  "UPDATES_FEED.earlier": [copy.UPDATES_FEED.earlier(2)],
  "CARD.askedByAgents": [CARD.askedByAgents(1), CARD.askedByAgents(3)],
  "CARD.openSite": [CARD.openSite("github.com")],
  "STATE.sending": [STATE.sending("Publish", 5)],
  "STATE.working": [STATE.working("2:14 pm")],
  "STATE.yourStep": [
    STATE.yourStep("press Install on github.com", 1),
    STATE.yourStep("press Install on github.com.", 3),
  ],
  "STATE.yourStepUntimed": [STATE.yourStepUntimed("press Install on github.com")],
  "STATE.done": [STATE.done("the page answers")],
  "STATE.didNotHappen": [
    STATE.didNotHappen("The backup did not finish", "A new agent will retry it"),
    STATE.didNotHappen("It failed.", "Retry it."),
  ],
  "STATE.saidYes": [STATE.saidYes("2:14 pm")],
  "STATE.answeredElsewhere": [STATE.answeredElsewhere("Bea", "Wait")],
};

const everyString = (): ReadonlyArray<string> =>
  Object.entries(groups).flatMap(([group, strings]) =>
    Object.entries(strings).flatMap(([key, value]) => {
      if (typeof value === "string") return [value];
      assert.isFunction(value, `${group}.${key} is neither a string nor a builder`);
      const built = samples[`${group}.${key}`];
      assert.isDefined(built, `add a sample for ${group}.${key}`);
      return built;
    }),
  );

describe("owner copy", () => {
  it("passes its own banned-word check, every string and every builder", () => {
    for (const text of everyString()) assert.deepStrictEqual(bannedTermsIn(text), [], text);
  });

  it("keeps nav labels short", () => {
    for (const label of Object.values(NAV)) assert.isAtMost(faceWordCount(label), 3, label);
  });

  it("builds clean sentences", () => {
    assert.strictEqual(CARD.askedByAgents(1), "Asked by 1 agent");
    assert.strictEqual(STATE.didNotHappen("It failed.", "Retry it."), "It failed. Retry it.");
    assert.strictEqual(
      STATE.didNotHappen("It did not start.", "the agent sets it up again"),
      "It did not start. The agent sets it up again.",
    );
    assert.strictEqual(STATE.done("it works."), "Done: it works.");
  });
});

describe("bannedTermsIn", () => {
  it("catches each banned word, in any case, as a plural, quoted and possessive", () => {
    for (const word of BANNED_WORDS) {
      for (const text of [
        `The ${word.toUpperCase()} is here`,
        `Two ${word}s`,
        `Chose '${word}'`,
        `The ${word}'s gone`,
      ]) {
        assert.deepStrictEqual(bannedTermsIn(text), [word], text);
      }
    }
    assert.deepStrictEqual(bannedTermsIn("Ask the authorities"), ["authority"]);
    assert.deepStrictEqual(bannedTermsIn(STATE.sending("rotate key", 5)), ["key"]);
    assert.deepStrictEqual(bannedTermsIn("authToken expired"), ["token"]);
  });

  it("does not flag a banned word inside a longer word", () => {
    assert.deepStrictEqual(bannedTermsIn("Keyboard, hostile, planet, tokenize, leased"), []);
  });

  it("catches priority chips and UTC or GMT times", () => {
    assert.deepStrictEqual(bannedTermsIn("P1 backup"), ["priority"]);
    assert.deepStrictEqual(bannedTermsIn("p4"), ["priority"]);
    assert.deepStrictEqual(bannedTermsIn("Needed by 15:00 UTC"), ["utc"]);
    assert.deepStrictEqual(bannedTermsIn("Needed by 15:00 GMT"), ["utc"]);
    assert.deepStrictEqual(bannedTermsIn("Ran at 2026-11-16T08:12:20Z"), ["utc"]);
    assert.deepStrictEqual(bannedTermsIn("Ran 2026-11-16 08:12:20"), ["utc"]);
    assert.deepStrictEqual(bannedTermsIn("Ran at 08:12Z"), ["utc"]);
  });

  it("catches the syntax of raw errors", () => {
    for (const raw of [
      "TypeError: x is undefined",
      "Error: boom",
      "fatal: not a git repository",
      "connect ECONNREFUSED 127.0.0.1",
      "ENOSPC: no space left",
      "connect EHOSTUNREACH 10.0.0.1",
      "    at run (/srv/a.ts:12:3)",
      "    at async run (/srv/a.ts:12:3)",
      "at /srv/a.ts:12:3",
      "500 Internal Server Error",
      "429 Too Many Requests",
      "ERROR: x",
      "Uncaught Error: x",
      "getaddrinfo EAI_AGAIN github.com",
      "EMFILE: too many open files",
      "Traceback (most recent call last):",
      '{"error-code":1}',
      'Failed with {"code":1}',
    ]) {
      assert.deepStrictEqual(bannedTermsIn(raw), ["rawError"], raw);
    }
  });

  it("allows plain sentences, local times and the word secret", () => {
    for (const plain of [
      "Needed by Tue 3 pm. Paste the secret.",
      "One error: the page did not load.",
      "No error: the backup ran.",
      "at 3:15:00 pm the backup ran",
    ]) {
      assert.notInclude(bannedTermsIn(plain), "rawError", plain);
      assert.notInclude(bannedTermsIn(plain), "utc", plain);
    }
  });
});

describe("faceWordCount", () => {
  it("counts words", () => {
    assert.strictEqual(faceWordCount("  one two\nthree  "), 3);
    assert.strictEqual(faceWordCount(""), 0);
  });
});
