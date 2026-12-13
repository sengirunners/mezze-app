import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  threadContextRecord,
  threadLinkContextReferences,
} from "@t3tools/shared/composerContextReferences";
import { promptLinksOpenOn } from "@t3tools/shared/promptLinks";
import {
  formatHostedThreadLink,
  formatThreadLink,
  hostedThreadLink,
  parseThreadLinkHref,
  threadLinkRefs,
} from "@t3tools/shared/threadLinks";
import { describe, expect, it } from "vite-plus/test";

const thread = { environmentId: EnvironmentId.make("env-1"), threadId: ThreadId.make("thread-1") };
const chip = (title: string) =>
  `[${title}](t3-context://v1/thread/${threadContextRecord(thread, title).contextId})`;

describe("links with T3's hosted app off", () => {
  it("copies a thread as an in-app link that pastes back as its chip", () => {
    const target = threadChipCopyTarget(thread, "Fix the login flow");
    expect(target.value).toBe("<t3-thread://v2/env-1/thread-1>");
    expect(
      threadLinkContextReferences(`See ${target.value}`, target.fragment!.records, () => undefined)
        .text,
    ).toBe(`See ${chip("Fix the login flow")}`);
    expect(threadLinkContextReferences(target.value, [], () => undefined).text).toBe(
      chip("Thread"),
    );
  });

  it("keeps a copied Markdown thread link a link", () => {
    const markdown = formatHostedThreadLink(thread, "Fix");
    expect(markdown).toBe("[Fix](<t3-thread://v2/env-1/thread-1>)");
    expect(threadLinkRefs(markdown, thread.environmentId)).toEqual([thread]);
  });

  it("links a thread whose ids a v2 link cannot hold", () => {
    for (const ref of [
      { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("work item") },
      { environmentId: EnvironmentId.make("a/b"), threadId: ThreadId.make("t") },
    ]) {
      const link = hostedThreadLink(ref);
      expect(link).toMatch(/^<https:\/\/.+>$/);
      expect(parseThreadLinkHref(link.slice(1, -1))).toEqual({ ...ref, hosted: true });
      expect(threadLinkRefs(formatThreadLink(ref), ref.environmentId)).toEqual([ref]);
      expect(threadLinkRefs(formatThreadLink(ref, "Fix"), ref.environmentId)).toEqual([ref]);
    }
  });

  it("still links through a hosted app this build configures", () => {
    expect(hostedThreadLink(thread, "https://t3.example.com")).toBe(
      "https://t3.example.com/threads/env-1/thread-1",
    );
    expect(promptLinksOpenOn("https://t3.example.com")).toBe(true);
    expect(promptLinksOpenOn()).toBe(false);
  });
});
