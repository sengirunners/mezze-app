import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";

import { ReportJudgement } from "./reportJudge.ts";

// zm adds fields freely, so decoders name only what T3 reads and ignore the rest.

export const ZmWho = Schema.Struct({
  kind: Schema.String,
  name: Schema.String,
});
export type ZmWho = typeof ZmWho.Type;

/** One entry of `zm ls --json`. `state` stays a string: zm may add states before T3 knows them. */
export const ZmSession = Schema.Struct({
  address: Schema.String,
  id: Schema.String,
  machine: Schema.String,
  agent: Schema.String,
  state: Schema.String,
  managed: Schema.Boolean,
  /** `pipe` for a structured session; absent for a terminal. */
  mode: Schema.optionalKey(Schema.String),
  project: Schema.optionalKey(Schema.String),
  cwd: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String),
  parent: Schema.optionalKey(Schema.String),
  activity: Schema.optionalKey(Schema.String),
  activity_at: Schema.optionalKey(Schema.String),
  term_title: Schema.optionalKey(Schema.String),
  started: Schema.optionalKey(Schema.String),
  updated: Schema.optionalKey(Schema.String),
  who: Schema.optionalKey(ZmWho),
});
export type ZmSession = typeof ZmSession.Type;

export const ZmSessionList = Schema.Struct({
  sessions: Schema.Array(ZmSession),
});
export type ZmSessionList = typeof ZmSessionList.Type;

export const ZmErrorReason = Schema.Literals([
  "not_installed",
  "command_failed",
  "unexpected_output",
  // zm took the request but didn't answer within the caller's timeout (a slow authority, not a dead daemon).
  "timed_out",
  // No zm project takes the call (`zm project why` names none): a retry cannot change that.
  "no_project",
]);
export type ZmErrorReason = typeof ZmErrorReason.Type;

export class ZmError extends Schema.TaggedError<ZmError>()("ZmError", {
  reason: ZmErrorReason,
  message: Schema.String,
  /** The HTTP status of zm's refusal, when it answered one. */
  status: Schema.optionalKey(Schema.Number),
}) {}

/** One entry of `zm project ls --json`. */
export const ZmProject = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
  name: Schema.optionalKey(Schema.String),
});
export type ZmProject = typeof ZmProject.Type;

export const ZmProjectList = Schema.Array(ZmProject);
export type ZmProjectList = typeof ZmProjectList.Type;

/** One entry of `zm inbox --json`. */
export const ZmMail = Schema.Struct({
  id: Schema.String,
  from: Schema.String,
  body: Schema.String,
  created: Schema.String,
  to: Schema.optionalKey(Schema.String),
  kind: Schema.optionalKey(Schema.String),
  needs: Schema.optionalKey(Schema.String),
  project: Schema.optionalKey(Schema.String),
  ref: Schema.optionalKey(Schema.String),
  via: Schema.optionalKey(Schema.String),
  reply_to: Schema.optionalKey(Schema.String),
  /** The id of its thread's first mail; replies share it. Older zm leaves it out. */
  thread: Schema.optionalKey(Schema.String),
  recipient: Schema.optionalKey(Schema.String),
  acked_at: Schema.optionalKey(Schema.String),
  acked_by: Schema.optionalKey(Schema.String),
  /** On mail to several people: the sender and every recipient, sorted. Older zm leaves it out. */
  members: Schema.optionalKey(Schema.Array(Schema.String)),
  /** The first copy's id, the same on every copy of one send to several people. */
  batch: Schema.optionalKey(Schema.String),
  /** zm SPEC 9 "For you": mail to the reader is news ("know") only they mark read, with Got it. */
  for_you: Schema.optionalKey(Schema.String),
  held_until: Schema.optionalKey(Schema.String),
});
export type ZmMail = typeof ZmMail.Type;

export const ZmInbox = Schema.Struct({
  mail: Schema.Array(ZmMail),
});
export type ZmInbox = typeof ZmInbox.Type;

/** Team chat mail; `clipped` marks a preview whose full body `zm.thread` carries. */
export const ZmTeamMail = Schema.Struct({
  ...ZmMail.fields,
  clipped: Schema.optionalKey(Schema.Boolean),
  /** A report's judged reading (reportJudge.ts); absent until judged, or when no judge runs. */
  judged: Schema.optionalKey(ReportJudgement),
  /** On your mail to several people, folded into one: who read their copy, and when. */
  read_by: Schema.optionalKey(
    Schema.Array(Schema.Struct({ who: Schema.String, at: Schema.String })),
  ),
  /**
   * From an agent session that may have ended: `here` when this Z3 has its thread, so a reply
   * resumes it; `elsewhere` when it ran on another machine (reportReplies.ts).
   */
  resume: Schema.optionalKey(Schema.Literals(["here", "elsewhere"])),
});
export type ZmTeamMail = typeof ZmTeamMail.Type;

/**
 * A channel a person created in a project (zm `GET /v0/channels`; the implied `#agents` and
 * `#general` are not listed), with its posts and their replies, newest first.
 */
export const ZmTeamChannel = Schema.Struct({
  /** The project's slug. */
  project: Schema.String,
  name: Schema.String,
  purpose: Schema.optionalKey(Schema.String),
  /** Set when archived: it stays readable, and nothing more is posted to it. */
  archived: Schema.optionalKey(Schema.String),
  mail: Schema.Array(ZmTeamMail),
});
export type ZmTeamChannel = typeof ZmTeamChannel.Type;

/** `zm channel ls --json`. */
export const ZmChannelList = Schema.Struct({
  channels: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      purpose: Schema.optionalKey(Schema.String),
      archived: Schema.optionalKey(Schema.String),
      default: Schema.optionalKey(Schema.Boolean),
    }),
  ),
});

/** `zm.mail`: the team room, newest first, and who "you" is (`human:<identity>`). */
export const ZmTeamRoom = Schema.Struct({
  mail: Schema.Array(ZmTeamMail),
  me: Schema.optionalKey(Schema.String),
  /** People who have written to a person or to everyone lately: who you can start a chat with. */
  people: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Agents' reports to everyone or to you, and replies in their threads; newest first. */
  updates: Schema.optionalKey(Schema.Array(ZmTeamMail)),
  /** The caller's read marks from zm, per conversation id in milliseconds; absent when zm cannot say. */
  marks: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
  /** Channels people created, per project; absent when zm cannot list them (an older daemon). */
  channels: Schema.optionalKey(Schema.Array(ZmTeamChannel)),
});
export type ZmTeamRoom = typeof ZmTeamRoom.Type;

export const ZmAskChoice = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  /** What picking it does, in one line (zm Z1); older cards have only pros and cons. */
  effect: Schema.optionalKey(Schema.String),
  pros: Schema.optionalKey(Schema.String),
  cons: Schema.optionalKey(Schema.String),
});
export type ZmAskChoice = typeof ZmAskChoice.Type;

/** What zm runs as the owner when they pick choice `on` (zm-4yt9); any other answer runs nothing. */
export const ZmAskAction = Schema.Struct({
  kind: Schema.String,
  ids: Schema.optionalKey(Schema.Array(Schema.String)),
  on: Schema.String,
  /** The machine a run, command or authorize-key action runs on (zm SPEC 16). */
  machine: Schema.optionalKey(Schema.String),
  /** The person whose own machine that is: only their yes runs it (zm SPEC 16). */
  machine_person: Schema.optionalKey(Schema.String),
  /** `irreversible` or `spending`: the `on` choice takes `confirm_word` typed in (zm lane Z2). */
  risk: Schema.optionalKey(Schema.String),
  confirm_word: Schema.optionalKey(Schema.String),
  count: Schema.optionalKey(Schema.Number),
  /** First lines of the affected items, written by other agents: untrusted text. */
  samples: Schema.optionalKey(Schema.Array(Schema.String)),
  /** A `hand` action's agent (`claude`, `codex`) and the brief it carries out (`hand.ts`). */
  agent: Schema.optionalKey(Schema.String),
  brief: Schema.optionalKey(Schema.String),
  brief_sha256: Schema.optionalKey(Schema.String),
  /** A `secret` action's name for the value on `machine`, and the job there that uses it (`secretDrop.ts`). */
  label: Schema.optionalKey(Schema.String),
  job: Schema.optionalKey(Schema.String),
});
export type ZmAskAction = typeof ZmAskAction.Type;

/** What zm stores on a work item: images (zm-kqss) and self-contained HTML mockups. */
export const ZmAttachmentType = Schema.Literals([
  "image/png",
  "image/jpeg",
  "image/webp",
  "text/html",
]);
export type ZmAttachmentType = typeof ZmAttachmentType.Type;

/**
 * An image or HTML mockup on a work item: bytes stay at the project's authority, items carry this.
 * Only `id` and `type` are required, so a zm that adds or drops a field or type still reads.
 */
export const ZmIssueAttachment = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  size: Schema.optionalKey(Schema.Number),
  sha256: Schema.optionalKey(Schema.String),
  created: Schema.optionalKey(Schema.String),
  created_by: Schema.optionalKey(Schema.String),
  /** RFC 3339; zm deletes it then. */
  expires: Schema.optionalKey(Schema.String),
});
export type ZmIssueAttachment = typeof ZmIssueAttachment.Type;

export const ZmAskCard = Schema.Struct({
  question: Schema.String,
  title: Schema.optionalKey(Schema.String),
  context: Schema.optionalKey(Schema.String),
  /** What the asker already knows that the question leans on; shown folded, written by an agent. */
  background: Schema.optionalKey(Schema.String),
  /** What the asker checked before asking ("Checked first"). */
  searched: Schema.optionalKey(Schema.String),
  choices: Schema.Array(ZmAskChoice),
  recommend: Schema.optionalKey(Schema.String),
  why: Schema.optionalKey(Schema.String),
  /** Who acts after the press and how the owner will know (zm Z1). */
  after_press: Schema.optionalKey(Schema.String),
  action: Schema.optionalKey(ZmAskAction),
  /** The check that proves the work done, run on choice `on` (default the action's); shown verbatim. */
  verify: Schema.optionalKey(
    Schema.Struct({ command: Schema.String, on: Schema.optionalKey(Schema.String) }),
  ),
  /**
   * A step only the person it is for can do on a service's own site (zm SPEC 16 "Your step").
   * zm checked `link` is https on a plain host and stores that host as `domain`.
   */
  owner_step: Schema.optionalKey(
    Schema.Struct({
      label: Schema.String,
      steps: Schema.Array(Schema.String),
      link: Schema.String,
      domain: Schema.optionalKey(Schema.String),
      minutes: Schema.optionalKey(Schema.Number),
    }),
  ),
});
export type ZmAskCard = typeof ZmAskCard.Type;

export const ZmAsk = Schema.Struct({
  id: Schema.String,
  status: Schema.String,
  created: Schema.String,
  /** The ask's project ULID, the card hash and the authority's receipt key: what an answer signs. */
  project: Schema.optionalKey(Schema.String),
  card_sha256: Schema.optionalKey(Schema.String),
  receipt_key: Schema.optionalKey(Schema.String),
  asked_by: Schema.optionalKey(Schema.String),
  to: Schema.optionalKey(Schema.String),
  /** The person it is for (zm-eakh.6); absent means the project's owners. */
  owner: Schema.optionalKey(Schema.String),
  /** The directory's id of that person (one person may own several names); absent on an older ask. */
  owner_person: Schema.optionalKey(Schema.String),
  /** The person whose machine or token asked, as the directory names them. */
  asker_human: Schema.optionalKey(Schema.String),
  /** Held for someone outside the team (zm `ask.for`): only they can answer, the reader signs. */
  for: Schema.optionalKey(
    Schema.Struct({
      group: Schema.optionalKey(Schema.String),
      /** Who decides, as a person reads it. */
      contact: Schema.optionalKey(Schema.String),
      /** The group's id elsewhere; zm dedupes held asks by `ref`, else `group`. */
      ref: Schema.optionalKey(Schema.String),
      contact_ref: Schema.optionalKey(Schema.String),
    }),
  ),
  /** What the ask is about, as plain lines the card shows: its work item's title, and the asking thread's title and pull request URL (zm-3nnf.14). */
  work_title: Schema.optionalKey(Schema.String),
  thread_title: Schema.optionalKey(Schema.String),
  pr_url: Schema.optionalKey(Schema.String),
  /** The first ask of its group when an agent joined one with the same question. */
  same_as: Schema.optionalKey(Schema.String),
  /** zm's word to the asker on a new ask (a card held for its judge, a busy day); shown as is. */
  note: Schema.optionalKey(Schema.String),
  /** One open ask per subject (or project) and topic. */
  topic: Schema.optionalKey(Schema.String),
  body: Schema.optionalKey(Schema.String),
  card: Schema.optionalKey(ZmAskCard),
  /** zm's words for exactly what the card's action runs, and where (SPEC 16); shown verbatim. */
  action_text: Schema.optionalKey(Schema.String),
  /** zm's words for how that action is going, once its choice was picked. */
  action_state_text: Schema.optionalKey(Schema.String),
  /** The same, as zm records it (orchapi.ActionState); `cardState.ts` reads it. */
  action_state: Schema.optionalKey(
    Schema.Struct({
      /** `queued`, `running`, `approved` (ran, its check has not passed), `done` or `failed`. */
      state: Schema.optionalKey(Schema.String),
      /** Why it failed, in plain words. */
      reason: Schema.optionalKey(Schema.String),
      task: Schema.optionalKey(Schema.String),
      started_at: Schema.optionalKey(Schema.String),
      ended_at: Schema.optionalKey(Schema.String),
      /** An owner saw how it went (`action/confirm`). */
      confirmed_by: Schema.optionalKey(Schema.String),
      confirmed_at: Schema.optionalKey(Schema.String),
      checked_at: Schema.optionalKey(Schema.String),
      check_exit: Schema.optionalKey(Schema.Number),
      check_output: Schema.optionalKey(Schema.String),
      /** A failed action in plain words, judged once by zm's outcome judge; absent when it gave no fit answer. */
      outcome: Schema.optionalKey(
        Schema.Struct({
          plain: Schema.String,
          /** Who fixes it: `agent`, `you` or `nobody`. */
          next_who: Schema.String,
          next_what: Schema.String,
        }),
      ),
      /** When the card's verify check passed. */
      verified_at: Schema.optionalKey(Schema.String),
      /** Who reported the last check: zm records who said so, it does not prove it. */
      checked_by: Schema.optionalKey(Schema.String),
      reminded_at: Schema.optionalKey(Schema.String),
      escalated_at: Schema.optionalKey(Schema.String),
      /** zm handed the work to a fresh lane: its task and machine, else why none could start. */
      relaned_at: Schema.optionalKey(Schema.String),
      relane_task: Schema.optionalKey(Schema.String),
      relane_machine: Schema.optionalKey(Schema.String),
      relane_reason: Schema.optionalKey(Schema.String),
      /** Recorded done with this evidence instead of a passing check (`checked_by` says who). */
      done_evidence: Schema.optionalKey(Schema.String),
      /** When the person last said they did the card's `owner_step`; only a check after it tells. */
      step_done_at: Schema.optionalKey(Schema.String),
      step_done_by: Schema.optionalKey(Schema.String),
      /** When the person last said they are stuck on their step, and what they wrote. */
      step_stuck_at: Schema.optionalKey(Schema.String),
      step_stuck_note: Schema.optionalKey(Schema.String),
      /** It failed before it started and may start again, identical, until `retry_until` (zm `ask retry`). */
      retryable: Schema.optionalKey(Schema.Boolean),
      retry_until: Schema.optionalKey(Schema.String),
    }),
  ),
  /** The approved work waits on the person's own `owner_step` (zm Z2); false while zm checks it. */
  your_step: Schema.optionalKey(Schema.Boolean),
  /** Approved work that is not done yet: its action is queued or running, or its check has not passed. */
  not_done: Schema.optionalKey(Schema.Boolean),
  /** The live images and HTML mockups the ask shows, held on its `subject.work` item. */
  attachments: Schema.optionalKey(Schema.NullOr(Schema.Array(ZmIssueAttachment))),
  /** When the asker needs it (RFC 3339). */
  by: Schema.optionalKey(Schema.String),
  /** zm applies `card.recommend` at `by` if nobody answers; the ask stays open until answered. */
  apply_default: Schema.optionalKey(Schema.Boolean),
  /**
   * zm's card judge could not check this card (its model was down or over its limit), so zm holds
   * it: it reached nobody it is for and takes no answer but a signed release (zm SPEC 16).
   */
  not_checked: Schema.optionalKey(Schema.Boolean),
  not_checked_reason: Schema.optionalKey(Schema.String),
  not_checked_since: Schema.optionalKey(Schema.String),
  /** The approver who released the card without the judge's check. */
  released_unchecked: Schema.optionalKey(Schema.String),
  /** The thing the card is about kept breaking while it was open (zm `--repeat-key`). */
  repeat: Schema.optionalKey(
    Schema.Struct({
      key: Schema.optionalKey(Schema.String),
      /** How often, counting the ask that filed the card. */
      seen: Schema.Number,
      last_seen: Schema.String,
      /** Its newest state in one plain line. */
      latest: Schema.optionalKey(Schema.String),
    }),
  ),
  /** An owner said the answered work is wrong (`object`); the first press stands. */
  objection: Schema.optionalKey(
    Schema.Struct({
      at: Schema.String,
      by: Schema.String,
      note: Schema.optionalKey(Schema.String),
    }),
  ),
  /** When zm applied the recommendation, and when (and by whom) an owner took it back. */
  default_applied: Schema.optionalKey(Schema.String),
  default_undone: Schema.optionalKey(Schema.String),
  default_undone_by: Schema.optionalKey(Schema.String),
  subject: Schema.optionalKey(
    Schema.Struct({
      work: Schema.optionalKey(Schema.String),
      pr: Schema.optionalKey(Schema.Number),
      repo: Schema.optionalKey(Schema.String),
      head_sha: Schema.optionalKey(Schema.String),
    }),
  ),
  /** Present once answered: `answer` is the answer as read, e.g. "B) Keep last year's swaps". */
  decision: Schema.optionalKey(
    Schema.Struct({
      decision: Schema.String,
      time: Schema.String,
      approver: Schema.optionalKey(Schema.String),
      /** The directory's id of the person who answered, from any of their accounts: a different namespace from `owner_person` when a key answered, so never compared with it. */
      approver_person: Schema.optionalKey(Schema.String),
      /** The person the card was for, set exactly when zm says they did not give this answer (absent is no verdict, as from an older zm). */
      not_theirs: Schema.optionalKey(Schema.String),
      answer: Schema.optionalKey(Schema.String),
      text: Schema.optionalKey(Schema.String),
      /** `contact` when the reader recorded the outside contact's answer, else `owner`. */
      answered_as: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type ZmAsk = typeof ZmAsk.Type;

/** `zm ask ls --json`: every ask this machine may see, any status. */
export const ZmAskList = Schema.Array(ZmAsk);

/** `zm session show <address> --json`, reduced to what links an ask to a T3 thread. */
export const ZmSessionShow = Schema.Struct({
  runtime_id: Schema.optionalKey(Schema.String),
  parent: Schema.optionalKey(Schema.String),
  /** `ended` once the session stopped; anything else is live. */
  state: Schema.optionalKey(Schema.String),
  /** The work item the session last claimed; it outlives a lapsed lease. */
  work: Schema.optionalKey(Schema.String),
});

/** `zm project why --json`: the project a write from here goes to, if any, and why. */
export const ZmProjectWhy = Schema.Struct({
  project: Schema.optionalKey(Schema.Struct({ id: Schema.String, slug: Schema.String })),
  steps: Schema.Array(
    Schema.Struct({
      rule: Schema.String,
      input: Schema.optionalKey(Schema.String),
      result: Schema.String,
    }),
  ),
});

export const ZmWorkItem = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: Schema.optionalKey(Schema.String),
  body: Schema.optionalKey(Schema.String),
  labels: Schema.optionalKey(Schema.Array(Schema.String)),
  updated: Schema.optionalKey(Schema.String),
  /** The zm project's id (a ULID, not its slug). */
  project: Schema.optionalKey(Schema.String),
});
export type ZmWorkItem = typeof ZmWorkItem.Type;

/** One person of `zm people --json`, reduced to what Z3 reads. */
export const ZmPerson = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  name: Schema.String,
  /** Every identity name the person holds; `name` is the least. */
  names: Schema.optionalKey(Schema.Array(Schema.String)),
  aliases: Schema.optionalKey(Schema.Array(Schema.String)),
  github: Schema.optionalKey(Schema.String),
  /** The caller's own row. */
  you: Schema.optionalKey(Schema.Boolean),
});
export type ZmPerson = typeof ZmPerson.Type;

/** `zm people --json`: who can answer asks, one row per person. */
export const ZmPeople = Schema.Struct({ people: Schema.Array(ZmPerson) });

/** A person as Decisions' lists carry them: all the names they answer to, and their login. */
export const ZmDirectoryPerson = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  names: Schema.Array(Schema.String),
  github: Schema.optionalKey(Schema.String),
});
export type ZmDirectoryPerson = typeof ZmDirectoryPerson.Type;

/** One entry of `zm ask inbox --json`: an open ask, or a work item labelled for a person. */
export const ZmDecision = Schema.Struct({
  kind: Schema.String,
  priority: Schema.optionalKey(Schema.Number),
  project_slug: Schema.optionalKey(Schema.String),
  /** Who it is for: an ask's owner, or whom a work item's `owner:<name>` label names; absent means anyone. */
  owner_name: Schema.optionalKey(Schema.String),
  ask: Schema.optionalKey(ZmAsk),
  work: Schema.optionalKey(ZmWorkItem),
  /** Added by Z3's server: the T3 thread whose agent asked, when it runs here. */
  thread_id: Schema.optionalKey(Schema.String),
  /** Added by Z3's server: whose turn an approved, not done ask is, as its judge read it. */
  turn: Schema.optionalKey(Schema.Struct({ yourTurn: Schema.Boolean, step: Schema.String })),
});
export type ZmDecision = typeof ZmDecision.Type;

export const ZmDecisionList = Schema.Struct({
  decisions: Schema.Array(ZmDecision),
  /** Every name the reader answers to: the names that mean "you" in `owner_name` of an older ask. */
  reader: Schema.optionalKey(Schema.Array(Schema.String)),
  /** The reader's person ids in zm's people directory (one per authority that has not folded them): what an ask's `owner_person` is compared to. */
  readerPerson: Schema.optionalKey(Schema.Array(Schema.String)),
  /** The directory's people, for naming a person's GitHub login beside their name. */
  people: Schema.optionalKey(Schema.Array(ZmDirectoryPerson)),
  /** Added by Z3's server: the zm machine this list was read on, for the page header. */
  machine: Schema.optionalKey(Schema.String),
  /** zm cut the list (a source over its cap or unreadable): a partial list never looks complete. */
  skipped: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        project: Schema.optionalKey(Schema.String),
        source: Schema.String,
        error: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
  /** Projects whose tracker mirror is loading or stale on that machine (zm `WorkBehind`). */
  behind: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        project: Schema.String,
        source: Schema.optionalKey(Schema.String),
        state: Schema.optionalKey(Schema.String),
        synced: Schema.optionalKey(Schema.String),
        error: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
});
export type ZmDecisionList = typeof ZmDecisionList.Type;

/** Mail and work ids as zm prints them; never starting with "-", so never read as a flag. */
export const ZmId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9:._/-]{0,199}$/));

export const ZmText = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(20_000));

export const ZmMailReplyInput = Schema.Struct({ id: ZmId, body: ZmText });
const ZmPersonAddress = Schema.String.check(Schema.isPattern(/^human:[A-Za-z0-9._-]+$/));
/** `channel:<name>`: zm's address for a created channel. */
const ZmChannelAddress = Schema.String.check(Schema.isPattern(/^channel:[a-z0-9-]{1,40}$/));
/** A Team chat message to everyone on a project (its owners) or to teammates, optionally answering one mail. */
export const ZmTeamPostInput = Schema.Struct({
  project: ZmId,
  body: ZmText,
  replyTo: Schema.optionalKey(ZmId),
  /**
   * One teammate, or 2 to 8 (zm's bound), privately instead of everyone on the project; `all` is
   * #agents: zm's announce, which every session on the project sees and none is woken by.
   */
  to: Schema.optionalKey(
    Schema.Union([
      Schema.Literal("all"),
      ZmChannelAddress,
      ZmPersonAddress,
      Schema.Array(ZmPersonAddress).check(Schema.isMinLength(2), Schema.isMaxLength(8)),
    ]),
  ),
});
export type ZmTeamPostInput = typeof ZmTeamPostInput.Type;
export const ZmMailAckInput = Schema.Struct({ id: ZmId });
/** Read marks in one project: per conversation, the newest time read in milliseconds (zm keeps the later one). */
export const ZmMailMarkReadInput = Schema.Struct({
  project: ZmId,
  marks: Schema.Array(
    Schema.Struct({
      conv: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
      upto_ms: Schema.Int,
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
});
export type ZmMailMarkReadInput = typeof ZmMailMarkReadInput.Type;
export const ZmWorkCommentInput = Schema.Struct({ workId: ZmId, body: ZmText });
/** `<machine>/<session8>`, the address zm gives a session; never a flag or a pattern. */
export const ZmSessionAddress = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9._-]+\/[A-Za-z0-9]+$/),
);
/** Take back an open ask; zm allows its asker or an operator of its area. */
export const ZmAskWithdrawInput = Schema.Struct({ id: ZmId, project: ZmId });
export type ZmAskWithdrawInput = typeof ZmAskWithdrawInput.Type;
export const ZmSessionStopInput = Schema.Struct({ address: ZmSessionAddress });
/** Mail to one session, in the session's project (zm mails inside a project). */
export const ZmSessionSendInput = Schema.Struct({
  address: ZmSessionAddress,
  project: ZmId,
  body: ZmText,
});
export type ZmSessionSendInput = typeof ZmSessionSendInput.Type;

/** Opens a structured session as a thread in `threadId`'s project (zm-eakh.4.2). */
export const ZmSessionOpenThreadInput = Schema.Struct({
  threadId: ZmId,
  address: ZmSessionAddress,
  agent: ZmId,
});
export type ZmSessionOpenThreadInput = typeof ZmSessionOpenThreadInput.Type;

export const ZmSessionThread = Schema.Struct({ threadId: Schema.String });
export type ZmSessionThread = typeof ZmSessionThread.Type;

/** One entry of `zm inflight --json`: a leased work item and who holds it. */
export const ZmInflight = Schema.Struct({
  item: Schema.Struct({
    id: Schema.String,
    title: Schema.String,
    status: Schema.optionalKey(Schema.String),
    body: Schema.optionalKey(Schema.String),
    updated: Schema.optionalKey(Schema.String),
    /** The zm project's id (a ULID, not its slug). */
    project: Schema.optionalKey(Schema.String),
  }),
  lease: Schema.optionalKey(
    Schema.Struct({
      holder: Schema.String,
      claimed: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type ZmInflight = typeof ZmInflight.Type;

export const ZmInflightList = Schema.Array(ZmInflight);
export type ZmInflightList = typeof ZmInflightList.Type;

const isInflightItem = Schema.is(ZmInflight);
/**
 * `zm inflight --json` as zm prints it: a lease on a bare key (`zm lease lock:x`) has no item
 * and is not work, so it is dropped rather than failing the whole list.
 */
export const ZmInflightOutput = Schema.Array(Schema.Unknown).pipe(
  Schema.decodeTo(ZmInflightList, {
    decode: SchemaGetter.transform((entries) => entries.filter(isInflightItem)),
    encode: SchemaGetter.transform((entries) => entries),
  }),
);

/** One entry of `bd ready --json` or `bd list --json`. Ids carry no `bd:` prefix. */
export const BdIssue = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: Schema.String,
  priority: Schema.optionalKey(Schema.Number),
  issue_type: Schema.optionalKey(Schema.String),
  assignee: Schema.optionalKey(Schema.String),
  labels: Schema.optionalKey(Schema.Array(Schema.String)),
  parent: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  updated_at: Schema.optionalKey(Schema.String),
  closed_at: Schema.optionalKey(Schema.String),
  comment_count: Schema.optionalKey(Schema.Number),
  /** Epics: how many children, and how many of them are closed. */
  child_count: Schema.optionalKey(Schema.Number),
  closed_children: Schema.optionalKey(Schema.Number),
});
export type BdIssue = typeof BdIssue.Type;

export const BdIssueList = Schema.Array(BdIssue);
export type BdIssueList = typeof BdIssueList.Type;

export const ZmIssuesView = Schema.Literals([
  "ready",
  "blocked",
  "closed",
  "epics",
  "children",
  "label",
]);
export type ZmIssuesView = typeof ZmIssuesView.Type;

/** bd labels: no spaces or commas (bd splits label flags on commas). */
export const BdLabel = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9:._/-]{0,99}$/));

/** `project` is a zm project slug; absent means every project. */
export const ZmIssuesInput = Schema.Struct({
  view: ZmIssuesView,
  project: Schema.optionalKey(ZmId),
  /** `children`: whose children. */
  parent: Schema.optionalKey(ZmId),
  /** `label`: the open issues carrying it. */
  label: Schema.optionalKey(BdLabel),
});
export type ZmIssuesInput = typeof ZmIssuesInput.Type;

export const ZmIssueThemesInput = Schema.Struct({ project: Schema.optionalKey(ZmId) });

/** A label and how many open issues carry it. */
export const ZmIssueTheme = Schema.Struct({ label: Schema.String, open: Schema.Number });
export type ZmIssueTheme = typeof ZmIssueTheme.Type;

export const ZmIssueThemeList = Schema.Array(ZmIssueTheme);

export const BdComment = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  author: Schema.optionalKey(Schema.String),
  created_at: Schema.String,
});
export type BdComment = typeof BdComment.Type;

/** One entry of `bd show --json`: the whole record, with its parent and blockers. */
export const BdIssueRecord = Schema.Struct({
  ...BdIssue.fields,
  /** Absent from a zm without attachments; Go prints an empty list as null. */
  attachments: Schema.optionalKey(Schema.NullOr(Schema.Array(ZmIssueAttachment))),
  notes: Schema.optionalKey(Schema.String),
  design: Schema.optionalKey(Schema.String),
  acceptance_criteria: Schema.optionalKey(Schema.String),
  close_reason: Schema.optionalKey(Schema.String),
  external_ref: Schema.optionalKey(Schema.String),
  created_at: Schema.optionalKey(Schema.String),
  created_by: Schema.optionalKey(Schema.String),
  dependencies: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        title: Schema.String,
        status: Schema.String,
        dependency_type: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
});
export type BdIssueRecord = typeof BdIssueRecord.Type;

/** Canonical work read, scoped to its project (native ids are only project-unique). */
export const ZmWorkReadInput = Schema.Struct({ project: ZmId, id: ZmId });
export const ZmWorkRecord = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  body: Schema.optionalKey(Schema.String),
  status: Schema.String,
});

export const ZmIssueInput = Schema.Struct({ id: ZmId });

/** An issue opened in its own tab: the record in full, its children, comments and holder. */
export const ZmIssueDetail = Schema.Struct({
  issue: BdIssueRecord,
  children: BdIssueList,
  comments: Schema.Array(BdComment),
  /** Who holds its zm lease, if anyone. */
  holder: Schema.optionalKey(Schema.String),
});
export type ZmIssueDetail = typeof ZmIssueDetail.Type;

/** Short-lived URLs for an item's attachments, served by Z3's own route; a bare id is an image. */
export const ZmIssueAttachmentUrlsInput = Schema.Struct({
  id: ZmId,
  attachments: Schema.Array(
    Schema.Union([ZmId, Schema.Struct({ id: ZmId, type: ZmAttachmentType })]),
  ).check(Schema.isMaxLength(10)),
});
export type ZmIssueAttachmentUrlsInput = typeof ZmIssueAttachmentUrlsInput.Type;

/** `url` is relative to the environment's HTTP origin, like T3's asset URLs. */
export const ZmIssueAttachmentUrls = Schema.Array(
  Schema.Struct({ id: Schema.String, url: Schema.String }),
);

export const BdStatus = Schema.Literals(["open", "in_progress", "blocked", "deferred", "closed"]);
export type BdStatus = typeof BdStatus.Type;

const BdIssueText = Schema.String.check(Schema.isMaxLength(100_000));

/** One edit from the issue tab. Each runs one bd (or zm) write as this machine's zm identity. */
export const ZmIssueEditInput = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("update"),
    id: ZmId,
    title: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500))),
    description: Schema.optionalKey(BdIssueText),
    /** Closing takes a reason, so it is its own action. */
    status: Schema.optionalKey(Schema.Literals(["open", "in_progress", "blocked", "deferred"])),
    priority: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4 }))),
    addLabels: Schema.optionalKey(Schema.Array(BdLabel)),
    removeLabels: Schema.optionalKey(Schema.Array(BdLabel)),
  }),
  Schema.Struct({ action: Schema.Literal("claim"), id: ZmId }),
  Schema.Struct({ action: Schema.Literal("release"), id: ZmId }),
  Schema.Struct({ action: Schema.Literal("close"), id: ZmId, reason: ZmText }),
  Schema.Struct({ action: Schema.Literal("reopen"), id: ZmId }),
]);
export type ZmIssueEditInput = typeof ZmIssueEditInput.Type;

export const ZmThreadInput = Schema.Struct({ id: ZmId });

/** One agent on a machine: a session with its helpers (subagents, a hosting shell) folded in. */
export const ZmComputeSession = Schema.Struct({
  address: Schema.String,
  agent: Schema.String,
  state: Schema.String,
  /** What it is on: its leased item, else its activity, name or folder. */
  title: Schema.String,
  /** Project slug. */
  project: Schema.optionalKey(Schema.String),
  /** The work item it leases, without `bd:`. */
  work: Schema.optionalKey(Schema.String),
  /** Subagents and child sessions working under it. */
  helpers: Schema.Number,
  at: Schema.optionalKey(Schema.String),
  /** How an ended session finished, as zm judged it: ok, failed, killed or infra. */
  outcome: Schema.optionalKey(
    Schema.Struct({ kind: Schema.String, note: Schema.optionalKey(Schema.String) }),
  ),
});
export type ZmComputeSession = typeof ZmComputeSession.Type;

/** One machine on the Compute surface: whether it is up, its version, its load and agents. */
export const ZmComputeMachine = Schema.Struct({
  machine: Schema.String,
  local: Schema.Boolean,
  online: Schema.Boolean,
  lastSeen: Schema.optionalKey(Schema.String),
  version: Schema.optionalKey(Schema.String),
  /** Runs a different zm build from this machine. */
  drift: Schema.Boolean,
  /** Whose machine, when it is not this machine's person and not a farm box. */
  person: Schema.optionalKey(Schema.String),
  /** zm would refuse a new session here (memory, swap or disk). Known for this machine only. */
  full: Schema.Boolean,
  needsYou: Schema.Number,
  running: Schema.Number,
  idle: Schema.Number,
  leases: Schema.Number,
  sessions: Schema.Array(ZmComputeSession),
  /** Its newest sessions that ended in the last day, newest first; absent from an older server. */
  ended: Schema.optionalKey(Schema.Array(ZmComputeSession)),
  /** From zm presence, when the machine reports it. */
  memory: Schema.optionalKey(Schema.Struct({ usedMb: Schema.Number, totalMb: Schema.Number })),
  disk: Schema.optionalKey(Schema.Struct({ freeMb: Schema.Number, totalMb: Schema.Number })),
  /**
   * Z3 here: `environmentId` once it runs; `project` when zm may start or pair it for this person
   * (a `t3` block and a project they own or administer).
   */
  z3: Schema.optionalKey(
    Schema.Struct({
      project: Schema.optionalKey(Schema.String),
      environmentId: Schema.optionalKey(Schema.String),
      version: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type ZmComputeMachine = typeof ZmComputeMachine.Type;

/** A VM size a machine lends to a team project's run targets (`zm target ls`). */
export const ZmComputeBoxSize = Schema.Struct({
  host: Schema.String,
  /** Such as c4m16: 4 cores, 16 GB. */
  size: Schema.String,
  /** The program that runs it, such as tart. */
  driver: Schema.String,
});
export type ZmComputeBoxSize = typeof ZmComputeBoxSize.Type;

/** A VM running now on a machine (`zm sandbox ls`), with who holds it. */
export const ZmComputeBoxRun = Schema.Struct({
  handle: Schema.String,
  host: Schema.String,
  size: Schema.optionalKey(Schema.String),
  /** acquiring or ready. */
  state: Schema.String,
  holder: Schema.String,
  project: Schema.String,
  expiresAt: Schema.optionalKey(Schema.String),
});
export type ZmComputeBoxRun = typeof ZmComputeBoxRun.Type;

/** A lending machine whose host turns away new VMs until `until` (Potluck's host.refused). */
export const ZmComputeHostRefusal = Schema.Struct({
  host: Schema.String,
  reason: Schema.String,
  until: Schema.String,
  /** When the host first refused, and how often it has pushed the retry time back since. */
  since: Schema.optionalKey(Schema.String),
  pushed: Schema.optionalKey(Schema.Number),
});
export type ZmComputeHostRefusal = typeof ZmComputeHostRefusal.Type;

/** `zm.boxes`: the VMs each machine lends and runs, across the projects this person can see. */
export const ZmBoxes = Schema.Struct({
  lent: Schema.Array(ZmComputeBoxSize),
  running: Schema.Array(ZmComputeBoxRun),
  /** Absent from an older server. */
  refused: Schema.optionalKey(Schema.Array(ZmComputeHostRefusal)),
});
export type ZmBoxes = typeof ZmBoxes.Type;

/** `zm.machines`: every machine zm knows, problems first, then the busiest. */
export const ZmMachines = Schema.Struct({
  machines: Schema.Array(ZmComputeMachine),
});
export type ZmMachines = typeof ZmMachines.Type;

export const ZmApproverState = Schema.Literals(["unpaired", "unconfirmed", "active"]);
export type ZmApproverState = typeof ZmApproverState.Type;

/** A key that answers as the person at one authority (its `GET /v0/approvers/self`). */
export const ZmActiveKey = Schema.Struct({
  approver: Schema.String,
  /** `p256:<16 hex>`. */
  fingerprint: Schema.String,
  /** The machine it answers from, as the authority names it. */
  machine: Schema.optionalKey(Schema.String),
  login: Schema.optionalKey(Schema.String),
  bound: Schema.optionalKey(Schema.String),
});
export type ZmActiveKey = typeof ZmActiveKey.Type;

/**
 * Z3's key at one authority. `active` answers; `ended` was replaced, removed or expired there
 * (`endedWhy` says which, `replacedBy` names the key that replaced it); `missing` is unknown
 * there; `unconfirmed` is an old paired key still waiting for a phone; `unknown`: that authority
 * could not be read just now.
 */
export const ZmKeyBinding = Schema.Struct({
  /** The authority's receipt key: asks carrying it are answered with this binding. */
  receiptKey: Schema.String,
  /** The project slug it was bound through. */
  project: Schema.String,
  approver: Schema.String,
  state: Schema.Literals(["active", "unconfirmed", "ended", "missing", "unknown"]),
  /** `login`: bound by a GitHub sign-in; `pair`: the old code and phone confirm. */
  via: Schema.Literals(["login", "pair"]),
  /** `github:<numeric id>` and the login it had, from the authority. */
  account: Schema.optionalKey(Schema.String),
  login: Schema.optionalKey(Schema.String),
  /** The machine the key answers from, as the authority names it. */
  machine: Schema.optionalKey(Schema.String),
  boundAt: Schema.String,
  ended: Schema.optionalKey(Schema.String),
  endedWhy: Schema.optionalKey(Schema.String),
  replacedBy: Schema.optionalKey(Schema.String),
  /** Why the authority couldn't be read, when `unknown`. */
  readError: Schema.optionalKey(Schema.String),
  /** Every key active for the person there, this one included, when the authority said. */
  activeKeys: Schema.optionalKey(Schema.Array(ZmActiveKey)),
});
export type ZmKeyBinding = typeof ZmKeyBinding.Type;

/**
 * Z3's own approver key and where it answers. `bindings` is the truth, one per authority; the
 * top-level state, approver, project and receiptKey summarise the newest active binding for
 * clients that read only those.
 */
export const ZmApproverStatus = Schema.Struct({
  state: ZmApproverState,
  approver: Schema.optionalKey(Schema.String),
  /** `p256:<16 hex>`: Z3's key, once made. */
  fingerprint: Schema.optionalKey(Schema.String),
  project: Schema.optionalKey(Schema.String),
  receiptKey: Schema.optionalKey(Schema.String),
  note: Schema.optionalKey(Schema.String),
  bindings: Schema.optionalKey(Schema.Array(ZmKeyBinding)),
});
export type ZmApproverStatus = typeof ZmApproverStatus.Type;

const Sha256Hex = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));

/** zm's reserved answer that releases a card its judge could not check (zm SPEC 16). */
export const RELEASE_UNCHECKED = "release-unchecked";

/**
 * What an answer names, lowercased: a card's choice key (a letter, or a word such as `apply` on a
 * scheduled job's card) or one of zm's reserved answers (`other`, `needs_context`,
 * `release-unchecked`). zm checks it against the card itself.
 */
const ZmAnswerKey = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_-]{0,31}$/));

export const ZmDecideInput = Schema.Struct({
  id: ZmId,
  /** Slug, for routing to the ask's authority. */
  project: ZmId,
  projectId: ZmId,
  cardSha256: Sha256Hex,
  receiptKey: ZmId,
  /** A choice key, "other" with text alone, or `release-unchecked` for a card zm's judge could not check. */
  decision: ZmAnswerKey,
  text: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2_000))),
  /** `contact` records the answer as the held ask's outside contact's; absent means the reader's. */
  as: Schema.optionalKey(Schema.Literals(["owner", "contact"])),
  /** The word a risk card's action takes, as the person typed it. */
  confirm: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
});
export type ZmDecideInput = typeof ZmDecideInput.Type;

/** What zm answers a decision with, reduced to what the surface shows. */
export const ZmDecideResult = Schema.Struct({
  decision: Schema.String,
  approver: Schema.String,
  mail_error: Schema.optionalKey(Schema.String),
  write_error: Schema.optionalKey(Schema.String),
});
export type ZmDecideResult = typeof ZmDecideResult.Type;

/** `zm identity alias ls --json`: this machine's identity and the names it answers to. */
export const ZmAliases = Schema.Struct({
  identity: Schema.String,
  aliases: Schema.Array(Schema.String),
});

/** A comment an agent left as `AGENT DECISION: ...` on a work item: decided without a person. */
export const ZmAgentDecision = Schema.Struct({
  issue_id: Schema.String,
  /** The work item's title: the question the agent answered. */
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
  text: Schema.String,
  author: Schema.optionalKey(Schema.String),
  created_at: Schema.String,
});
export type ZmAgentDecision = typeof ZmAgentDecision.Type;

export const ZmAgentDecisionList = Schema.Struct({
  decisions: Schema.Array(Schema.Struct({ ...ZmAgentDecision.fields, project: Schema.String })),
});
export type ZmAgentDecisionList = typeof ZmAgentDecisionList.Type;

/** Whether this environment's zm takes its answers in a project (zm `GET /v0/owner`), and its GitHub link. */
export const ZmOwnerStatus = Schema.Struct({
  project: Schema.String,
  /** Null when this zm cannot say (no owner read yet): choices show and a refusal tells. */
  decides: Schema.NullOr(Schema.Boolean),
  /** The linked GitHub login; null when not linked, or when zm cannot say. */
  github: Schema.NullOr(Schema.String),
  /** Whom this zm answers as (its identity), when it said. */
  identity: Schema.optionalKey(Schema.String),
  /** zm's approvals page on the project's authority, where the phone decides pull requests. */
  approvals: Schema.optionalKey(Schema.String),
});
export type ZmOwnerStatus = typeof ZmOwnerStatus.Type;

export const ZmOwnerInput = Schema.Struct({
  projects: Schema.Array(ZmId).check(Schema.isMaxLength(32)),
});

export const ZmOwnerList = Schema.Struct({
  projects: Schema.Array(ZmOwnerStatus),
  /** The login of this machine's own `gh`, read locally and only offered as a sign-in suggestion; absent when gh is missing, logged out, or the machine is already linked. */
  localGithub: Schema.optionalKey(Schema.String),
});
export type ZmOwnerList = typeof ZmOwnerList.Type;

/** The decision zm already holds for an ask (its 409 `error.data`): who answered, and what. */
export const ZmPriorDecision = Schema.Struct({
  decision: Schema.String,
  approver: Schema.String,
  text: Schema.optionalKey(Schema.String),
  /** zm's answer as read: "B) Keep last year's swaps [only these three]". */
  answer: Schema.optionalKey(Schema.String),
});
export type ZmPriorDecision = typeof ZmPriorDecision.Type;

/** A refusal in one plain sentence, what the person can do about it, and zm's own words. */
export const ZmProblem = Schema.Struct({
  message: Schema.String,
  /**
   * `pair-key`: zm takes this choice only as a signed answer, so Z3 answers with its key once
   * the person signs in with GitHub. A wire name only, kept for clients that already read it;
   * clients go through `refusal` and `signInProblem`.
   */
  action: Schema.optionalKey(Schema.Literals(["sign-in", "refresh", "retry", "pair-key"])),
  detail: Schema.optionalKey(Schema.String),
  /** Set when the ask was already answered: the answer that stands. */
  prior: Schema.optionalKey(ZmPriorDecision),
});
export type ZmProblem = typeof ZmProblem.Type;

export const ZmChooseInput = Schema.Struct({
  id: ZmId,
  /** Slug, for routing to the ask's authority. */
  project: ZmId,
  /** A choice key, "other" with text alone, or "needs_context" (the text is the note sent back). */
  decision: ZmAnswerKey,
  text: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2_000))),
  /** `contact` on a held ask when its outside contact said this; absent means the reader's answer. */
  as: Schema.optionalKey(Schema.Literals(["owner", "contact"])),
});
export type ZmChooseInput = typeof ZmChooseInput.Type;

export const ZmChooseResult = Schema.Union([
  Schema.TaggedStruct("decided", { decision: Schema.String }),
  Schema.TaggedStruct("refused", { problem: ZmProblem }),
]);
export type ZmChooseResult = typeof ZmChooseResult.Type;

/** Take back a default zm applied at the deadline; the ask stays open for a real answer. */
export const ZmUndoDefaultInput = Schema.Struct({ id: ZmId, project: ZmId });
export type ZmUndoDefaultInput = typeof ZmUndoDefaultInput.Type;

export const ZmUndoDefaultResult = Schema.Union([
  Schema.TaggedStruct("undone", {}),
  Schema.TaggedStruct("refused", { problem: ZmProblem }),
]);
export type ZmUndoDefaultResult = typeof ZmUndoDefaultResult.Type;

/** An owner's word on how an answered card's work went: it looks right, or something is wrong. */
export const ZmAskOutcomeInput = Schema.Struct({
  id: ZmId,
  project: ZmId,
  /**
   * `stepDone`/`stuck`: the person did, or needs more context for, the card's `owner_step`.
   * `retry`: start a failed action that never started again, exactly as approved.
   * `cancel`: give the step's work up (`check` with `give_up`, mailing the asker), then confirm.
   */
  outcome: Schema.Literals(["confirm", "object", "stepDone", "stuck", "retry", "cancel"]),
  note: Schema.optionalKey(Schema.String),
  /** The card the reader saw; zm refuses all but `confirm` and `object` on a card that changed. */
  card_sha256: Schema.optionalKey(Schema.String),
});
export type ZmAskOutcomeInput = typeof ZmAskOutcomeInput.Type;

export const ZmAskOutcomeResult = Schema.Union([
  Schema.TaggedStruct("recorded", {}),
  Schema.TaggedStruct("refused", { problem: ZmProblem }),
]);
export type ZmAskOutcomeResult = typeof ZmAskOutcomeResult.Type;

export const ZmGitHubStartInput = Schema.Struct({ project: ZmId });

/** A GitHub sign-in zm's authority runs: the code the person enters at the URL. */
export const ZmGitHubStart = Schema.Union([
  Schema.TaggedStruct("started", {
    login: Schema.String,
    userCode: Schema.String,
    verificationUri: Schema.String,
    /**
     * False when the authority's zm has no key sign-in yet: the sign-in only links GitHub, and
     * a choice that runs something is answered on the phone.
     */
    bindsKey: Schema.optionalKey(Schema.Boolean),
    /** The machine whose zm runs the sign-in (the project's authority), when it said. */
    authority: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("refused", { problem: ZmProblem }),
]);
export type ZmGitHubStart = typeof ZmGitHubStart.Type;

export const ZmGitHubWaitInput = Schema.Struct({ login: Schema.String });

export const ZmGitHubOutcome = Schema.Union([
  Schema.TaggedStruct("pending", {}),
  Schema.TaggedStruct("linked", {
    github: Schema.String,
    /** The key binding a key sign-in made: Z3 now answers there as `github`. */
    key: Schema.optionalKey(
      Schema.Struct({
        approver: Schema.String,
        fingerprint: Schema.String,
        machine: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
  Schema.TaggedStruct("refused", { problem: ZmProblem }),
]);
export type ZmGitHubOutcome = typeof ZmGitHubOutcome.Type;

/**
 * Z3's door (zm SPEC 18.4): the zm home gives each webhook task a public URL and forwards its
 * deliveries to the task's hook on this machine. Its URLs are credentials, like webhook URLs.
 */
export const ZmDoorState = Schema.Literals([
  "zm-unreachable",
  "unsupported",
  "no-project",
  "unavailable",
  "off",
  "on",
]);
export type ZmDoorState = typeof ZmDoorState.Type;

export const ZmDoorTask = Schema.Struct({
  taskId: Schema.String,
  title: Schema.String,
  /** Absent until the door has given the task a URL. */
  url: Schema.optionalKey(Schema.String),
  queued: Schema.Number,
  lastAt: Schema.optionalKey(Schema.String),
  lastState: Schema.optionalKey(Schema.String),
});
export type ZmDoorTask = typeof ZmDoorTask.Type;

export const ZmDoorStatus = Schema.Struct({
  state: ZmDoorState,
  /** This machine's switch, which can be on while the zm home's door is not open. */
  on: Schema.Boolean,
  project: Schema.optionalKey(Schema.String),
  baseUrl: Schema.optionalKey(Schema.String),
  tasks: Schema.Array(ZmDoorTask),
});
export type ZmDoorStatus = typeof ZmDoorStatus.Type;

export const ZmDoorSetOnInput = Schema.Struct({ on: Schema.Boolean });
export type ZmDoorSetOnInput = typeof ZmDoorSetOnInput.Type;

export const ZmDoorTaskInput = Schema.Struct({ taskId: ZmId });
export type ZmDoorTaskInput = typeof ZmDoorTaskInput.Type;

export const ZmDoorDeliveriesInput = Schema.Struct({
  taskId: ZmId,
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
});
export type ZmDoorDeliveriesInput = typeof ZmDoorDeliveriesInput.Type;

/** One delivery the door took for a task; zm never keeps its body. */
export const ZmDoorDelivery = Schema.Struct({
  id: Schema.String,
  event: Schema.optionalKey(Schema.String),
  bytes: Schema.Number,
  state: Schema.String,
  attempts: Schema.Number,
  status: Schema.optionalKey(Schema.Number),
  error: Schema.optionalKey(Schema.String),
  received: Schema.String,
  ended: Schema.optionalKey(Schema.String),
  nextTryAt: Schema.optionalKey(Schema.String),
});
export type ZmDoorDelivery = typeof ZmDoorDelivery.Type;

export const ZmDoorDeliveries = Schema.Struct({ deliveries: Schema.Array(ZmDoorDelivery) });
export type ZmDoorDeliveries = typeof ZmDoorDeliveries.Type;
/** An Expo push token, as `getExpoPushTokenAsync` returns it. */
export const ZmPushToken = Schema.String.check(
  Schema.isPattern(/^Expo(nent)?PushToken\[[A-Za-z0-9_-]{8,200}\]$/),
);

/** A phone asking to be told about new asks; `environmentId` is this server's id as it knows it. */
export const ZmPushRegisterInput = Schema.Struct({
  token: ZmPushToken,
  environmentId: ZmId,
  /** Whether this Mac sends the phone's ask alerts: the phone picks one, so a card buzzes once. */
  asks: Schema.optionalKey(Schema.Boolean),
});

/** A session joined with the work it leases and its project's slug: one Agents row. */
export const ZmAgent = Schema.Struct({
  address: Schema.String,
  machine: Schema.String,
  agent: Schema.String,
  state: Schema.String,
  managed: Schema.Boolean,
  /** A structured session, which opens as a thread instead of a terminal. */
  pipe: Schema.optionalKey(Schema.Boolean),
  project: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String),
  parent: Schema.optionalKey(Schema.String),
  /** What it is doing now, from zm's activity or the terminal title, without status glyphs. */
  activity: Schema.optionalKey(Schema.String),
  activity_at: Schema.optionalKey(Schema.String),
  /** The working directory's last segment. */
  folder: Schema.optionalKey(Schema.String),
  started: Schema.optionalKey(Schema.String),
  updated: Schema.optionalKey(Schema.String),
  work: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      claimed: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type ZmAgent = typeof ZmAgent.Type;

/** `machine` is this server's own zm machine, when zm says. */
export const ZmAgentList = Schema.Struct({
  machine: Schema.optionalKey(Schema.String),
  agents: Schema.Array(ZmAgent),
});
export type ZmAgentList = typeof ZmAgentList.Type;

/** The Issues home. `utcOffset` is the reader's clock minus UTC in minutes, so days are theirs. */
export const ZmIssueBoardInput = Schema.Struct({
  project: Schema.optionalKey(ZmId),
  utcOffset: Schema.Int.check(Schema.isBetween({ minimum: -840, maximum: 840 })),
});
export type ZmIssueBoardInput = typeof ZmIssueBoardInput.Type;

/** An issue in play: active, blocked, leased, or touched today. `local:` ids are zm-only items. */
export const ZmBoardIssue = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: Schema.String,
  /** The zm project's slug. */
  project: Schema.String,
  priority: Schema.optionalKey(Schema.Number),
  /** Who holds its zm lease, else its bd assignee. */
  holder: Schema.optionalKey(Schema.String),
  parent: Schema.optionalKey(Schema.String),
  labels: Schema.optionalKey(Schema.Array(Schema.String)),
  updated_at: Schema.optionalKey(Schema.String),
  /** Only when it started today. */
  started_at: Schema.optionalKey(Schema.String),
  closed_at: Schema.optionalKey(Schema.String),
});
export type ZmBoardIssue = typeof ZmBoardIssue.Type;

/**
 * An issue whose children changed in the last 30 days. Counts are of direct children;
 * `month`, `week` and `today` count those closed in the last 30 days, 7 days, and today.
 */
export const ZmBoardGroup = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: Schema.String,
  project: Schema.String,
  priority: Schema.optionalKey(Schema.Number),
  total: Schema.Number,
  done: Schema.Number,
  month: Schema.Number,
  week: Schema.Number,
  today: Schema.Number,
  /** The newest change to any child. */
  active_at: Schema.String,
});
export type ZmBoardGroup = typeof ZmBoardGroup.Type;

export const ZmIssueBoard = Schema.Struct({
  /** The reader's date, YYYY-MM-DD. */
  today: Schema.String,
  /** Issues closed per day over the last 30 days, oldest first, ending today. */
  closed: Schema.Array(Schema.Number),
  issues: Schema.Array(ZmBoardIssue),
  groups: Schema.Array(ZmBoardGroup),
  /** A project had more issues in play than the board carries. */
  truncated: Schema.Boolean,
});
export type ZmIssueBoard = typeof ZmIssueBoard.Type;

/** `project` is a zm slug or id; left out, every project the reader sees. */
export const ZmWorkRollupInput = Schema.Struct({ project: Schema.optionalKey(ZmId) });
export type ZmWorkRollupInput = typeof ZmWorkRollupInput.Type;

/** Items by state, as zm counts them: `urgent` is the open and blocked ones at priority 0 or 1. */
const ZmRollupCounts = {
  total: Schema.Number,
  open: Schema.Number,
  urgent: Schema.Number,
  working: Schema.Number,
  blocked: Schema.Number,
  deferred: Schema.Number,
  done: Schema.Number,
};

/** A theme or epic of zm's rollup; its counts include everything beneath it. */
export const ZmRollupNode = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  /** zm types it as a string; "theme" is the one kind read specially, the rest are epics. */
  kind: Schema.String,
  parent: Schema.optionalKey(Schema.String),
  children: Schema.optionalKey(Schema.Array(Schema.String)),
  ...ZmRollupCounts,
  claims: Schema.optionalKey(Schema.Struct({ live: Schema.Number, blocked: Schema.Number })),
  /** The newest change beneath it. */
  changed: Schema.optionalKey(Schema.String),
});
export type ZmRollupNode = typeof ZmRollupNode.Type;

/** A live lease on an item; `epic` is the node that counts the item. */
export const ZmRollupClaim = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  priority: Schema.optionalKey(Schema.Number),
  holder: Schema.String,
  epic: Schema.optionalKey(Schema.String),
  /** "blocked" is the one state read specially. */
  state: Schema.optionalKey(Schema.String),
});
export type ZmRollupClaim = typeof ZmRollupClaim.Type;

export const ZmRollupProject = Schema.Struct({
  project: Schema.String,
  /** zm leaves it out for a project without one. */
  slug: Schema.optionalKey(Schema.String),
  totals: Schema.Struct(ZmRollupCounts),
  no_epic: Schema.Struct(ZmRollupCounts),
  /** Flat, most urgent first; `parent` and `children` are the tree. */
  nodes: Schema.Array(ZmRollupNode),
  claimed: Schema.Array(ZmRollupClaim),
});
export type ZmRollupProject = typeof ZmRollupProject.Type;

export const ZmWorkRollup = Schema.Struct({ rollups: Schema.Array(ZmRollupProject) });
export type ZmWorkRollup = typeof ZmWorkRollup.Type;

const CswapWindow = Schema.Struct({
  pct: Schema.Number,
  resetsAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

/** One row of `cswap list --json` (claude-swap 0.27, schemaVersion 1), the fields T3 reads. */
export const CswapRawAccount = Schema.Struct({
  number: Schema.Number,
  email: Schema.String,
  alias: Schema.optionalKey(Schema.String),
  active: Schema.Boolean,
  disabled: Schema.optionalKey(Schema.Boolean),
  /** `ok`, or why usage is missing: `token_expired`, `relogin_required`, `api_key`, ... */
  usageStatus: Schema.String,
  usageFetchedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  usage: Schema.NullOr(
    Schema.Struct({
      fiveHour: Schema.optionalKey(CswapWindow),
      sevenDay: Schema.optionalKey(CswapWindow),
    }),
  ),
});
export const CswapRawList = Schema.Struct({ accounts: Schema.Array(CswapRawAccount) });
export type CswapRawList = typeof CswapRawList.Type;

const CswapUsageWindow = Schema.Struct({
  pct: Schema.Number,
  resetsAt: Schema.optionalKey(Schema.String),
});

/** A Claude login that claude-swap manages on the server's machine. */
export const CswapAccount = Schema.Struct({
  number: Schema.Number,
  email: Schema.String,
  alias: Schema.optionalKey(Schema.String),
  active: Schema.Boolean,
  disabled: Schema.Boolean,
  usageStatus: Schema.String,
  fiveHour: Schema.optionalKey(CswapUsageWindow),
  sevenDay: Schema.optionalKey(CswapUsageWindow),
});
export type CswapAccount = typeof CswapAccount.Type;

/** Whether claude-swap's `cswap auto` LaunchAgent is running; launchd exists only on macOS. */
export const CswapAutoSwitch = Schema.Struct({
  state: Schema.Literals(["on", "off", "not_installed", "unavailable"]),
});
export type CswapAutoSwitch = typeof CswapAutoSwitch.Type;

export const CswapAccountList = Schema.Struct({
  accounts: Schema.Array(CswapAccount),
  /** Absent from servers older than the toggle. */
  autoSwitch: Schema.optionalKey(CswapAutoSwitch),
});
export type CswapAccountList = typeof CswapAccountList.Type;

export const CswapSwitchInput = Schema.Struct({ number: Schema.Number });
export const CswapAutoSwitchSetInput = Schema.Struct({ enabled: Schema.Boolean });
export const CswapRotationSetInput = Schema.Struct({
  number: Schema.Number,
  inRotation: Schema.Boolean,
});
