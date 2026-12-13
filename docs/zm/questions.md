# Agent questions

Agents ask a person through zm asks, state their default and keep working; nothing blocks the
turn. Z3's orchestration text tells every provider's agent to do so (a question left in chat is lost
when the thread settles), and the T3 MCP server's `decision_ask` gives every provider the same path,
since zm's own `ask_new` reaches only agents zm is installed into. Its ask's `asked_by` is Z3's
session, not the agent's, so the tool links the ask to the calling thread when it makes it. Without `to` the card goes to
`me`, the person this Z3's zm identity belongs to (zm falls back to the project's owners only when it knows no
such person, as on a shared box), never to every owner by accident (zm-u86y); `owners` asks them all
on purpose; `to` names one person as the user said it (sent as `--owner`, so zm resolves
the name or refuses with its list, which goes back to the agent verbatim; `me` is whoever started the
work, which zm resolves). Z3's own cards (a provider's question, a live
lane) go to `me` too (a run's closing question is the exception: it goes to the project's owners, below), sent as zm's `--to me` (`--owner` is a plain name lookup and refuses `me`); a zm too old for it fails them with an "update zm" message, never to the owners
instead. Z3 reads who "you" is from zm's people directory (`zm people`, the row marked `you`), so an
ask for any of that person's names is theirs; an ask with no person id falls back to the names.
`background` (what was tried, what happens if nobody answers) is optional; Z3 adds no stock
`searched`, and zm refuses a thin card. zm
sessions get no T3 prompt, so provider-zm puts the rule ahead of a session's first turn. Z3 links each ask to the thread whose agent asked, shows the open ones above that
thread's composer, and sends the answer back into the thread. That message says plainly when the
person who answered is not the one the card was for (zm's `approver_person` against the ask's
`owner_person`), or that a card for all owners was answered by whichever owner came first, so the
agent holds a step that cannot be undone until its own person confirms. An agent that still uses its
provider's blocking question tool gets the same cards (below); its turn stays blocked, since a
faithful port of loom's non-blocking requests would have forked orchestration in 25+ places
(zm-eakh.13).

## Linking an ask to its thread

An ask's `asked_by` is a zm session address. `zm session show` gives that session's `runtime_id`,
which is the provider's own session id, the same value T3 keeps as the provider thread's
`nativeThreadRef.nativeId`. zm files an agent's helper processes as child sessions with a shortened
id, so the lookup follows `parent` when the session's own id is not a thread. Links are kept in
`<home>/zm/ask-threads.json` once made, because zm forgets ended sessions and T3 prunes provider
thread rows. `T3CODE_THREAD_ID` in the agent's environment was the other candidate, but zm never
sees it.

## Sending the answer once

The server looks at `zm ask ls` every 30 seconds, and at once after an answer given through Z3
(desktop, web or phone). Each new answer goes through `ThreadManagementService.sendToThread` (the
path `t3_thread_send` uses), steering a running turn or starting a new one, with the command id
`server:zm-ask-answer:<ask id>`. The orchestrator's command receipt makes a resend a no-op, so a
crash between sending and recording the send cannot send twice, and an answer given while the
server was down goes out on its next look. Answers older than the link file are history and never
sent.

## Replies to agents' reports

A reply in Team chat to an agent's report is `zm reply` to the session that posted. A live session
reads it at its next turn. An ended one (and an automation run always has ended by then) never
reads its mail, so when the session's thread is on this Z3, found the same way as an ask's, the
reply also goes into that thread as a new turn, which resumes the agent
([reportReplies.ts](../../packages/zm-client/src/reportReplies.ts)). It is framed as Team chat
data from the person about that report, under the command id `server:zm-report-reply:<reply id>`.
A send that fails waits in `<home>/zm/report-replies.json` for the 30-second look. Z3 marks each
report with whether this Z3 can resume its sender (`resume`), so the card says who reads a reply
before it is written. A session that ran on another machine can only be resumed by Z3 there, and
the card says so.

A person's post in a project's #agents is zm's announce (`zm send all --kind announce`): every
session on the project sees it at its next prompt, and none is woken. Agents answer with
`zm reply`, which threads under the post; a reply there goes to the newest answer's sender by the
same path as a reply to a report (`replyTarget` in `teamChat.ts`).

## Sent back for more context

"Need more context" on a card (web and phone, a note is required) answers with zm's reserved
`needs_context` decision: nothing is decided and nothing is written on the work item. The note is
delivered into the asking thread once, as `SENT BACK, NOT DECIDED`, through the same send as an
answer. The agent asks again with `decision_ask`'s `follows` set to the old ask's id: Z3 refuses an id that
was not sent back, quotes the note at the start of the new card's `context` (leaving the quote out if zm
refuses card text the person wrote, and telling the agent), and folds the id into the default topic so a
retry of the re-ask finds itself. Z3's own asks (mirrored provider questions, lane suggestions) and asks
with an applied default do not offer the button.

## Provider questions

A pending `user_input` request (Claude `AskUserQuestion`, Codex `request_user_input`, an ACP
elicitation) becomes one zm ask per question, read from the orchestrator's domain events the way
upstream's `DelegatedTaskQuestionReactor` reads them; a delegated child's question goes to its
parent agent instead. The ask goes on the work item the thread's zm session holds a lease on, else
it is a plain question in the project zm resolves from the thread's directory. It stays blocking:
answering early would tell the agent something nobody said, and agents that want to keep working
already have `ask_new`. The one exception is reviewed answers (below). When every question is decided, the answers go back through
`runtime-request.respond`, the command the thread's own form sends, under one command id per
request. An answer or dismissal in T3 withdraws the open asks; a withdrawal in zm leaves the request
to the thread. Links live in `<home>/zm/provider-questions.json`, and these asks (topic
`t3-question-…`) never reach the thread's chat. zm refuses card text with paths, ids or numbers;
such a question gets a plain card pointing at the thread.

### Reviewed answers

When every question of a request marks exactly one option `(Recommended)`, two reviewers argue
against it before any ask is made. If both agree on every question, the
recommendations answer the request, each with both reasons in the answer text the thread shows, and
an `AGENT DECISION` comment goes on the thread's work item; no card is made, so nothing reaches the
phone. A disagreement, a failed review or one slower than two minutes falls back to the asks above,
with both reasons in the card's background. Questions without a recommendation are asked at once.

zm cannot add text to an open ask, so reviews run before the card exists; the card comes up to two
minutes later when they disagree. The thread's own form works throughout: an answer there closes the
request, and a review that finishes later is dropped. A server that stops mid-review asks those
questions at its next boot.

Each reviewer is one `claude -p` call with no tools in an empty directory
([questionReviewers.ts](../../apps/server/src/zm/questionReviewers.ts)), since upstream's
TextGeneration only runs its fixed operations. `Z3_QUESTION_REVIEWERS` lists the Claude models, one
reviewer each (default `haiku,sonnet`, two models so the reviews are not one opinion twice); `off`, or
fewer than two, turns reviewing off.

## Questions a run ends on

An agent that ends its turn on a question in chat ("Want me to start a lane on it?") raised no ask,
and upstream's auto-settlement would put the thread away the moment the run completed, burying the
question (zm-eakh.48). So when a top-level run completes, Haiku reads its last message
(`closingPrompt` in `packages/zm-client/src/closingQuestions.ts`) and says whether it waits on the
owner. Nothing is filed then: Z3's old card ("An agent stopped to ask you", with stock choices and a
recommendation taken from the agent's own lean) went to the owner at the end of every such turn and
was mostly withdrawn minutes later (zm-eakh.54.5).

Instead, once the delay passes (`Z3_CLOSING_CARD_DELAY`, a duration, default 10 minutes), Z3 looks
for a card on the thread: an ask its agent filed, or Z3 linked to it, since the run began (Z3's
drafted cards for other questions do not count). If there
is one, the question was filed and nothing more happens. If not, a second Haiku call
(`closingDraftPrompt` in `closingDraft.ts`) reads the closing message and what the thread said after
it, and either says the owner already answered there, or writes a card: title, plain context, the
question, 2 to 4 choices with pros and cons, and the choice the agent leaned toward (zm requires a
recommendation; it decides nothing).

Before filing, Z3 asks a third model whether only an owner may answer it (the owner judge,
`closingOwnerPrompt` in `closingOwner.ts`). It reads the question, the closing message, what the
thread said after it, the drafted card, and the open and answered asks zm's similar-ask search
(`zm ask similar`) finds for the card's question in the thread's project, and answers in a fixed
schema: `owner_only`, a `category`, `private`, `covered_by` and a `reason`. A card is only for the
owners' short list: a login or credential, spending money, contacting anyone
outside the team or publishing, a legal or naming matter, an irreversible step on live systems, a
product choice nobody has ruled on, anything a paying customer could feel, or one person's own
private matter. On 2026-12-10 five drafted cards went to one owner in a day: two about changes that
had already shipped, a "may I run the cleanup", a repeat of an open release decision and a setting
the agent could choose.

- **The agent's call** (`agent_decides`: may I proceed, should I merge, want me to, which of two
  engineering options, retry or not, or anything an earlier answer covers) files no card. Z3 writes
  `AGENT DECISION: <the choice the agent leaned toward>. <why>` on the work item the thread's session
  holds (never on one filed for the question), and a line in the thread either way; the line says
  so when that write failed. The agent is not
  told and does not act on it by itself; the person tells it to go on in the thread.
- **Stale** (it already happened or was settled) files no card; the line in the thread, and the work
  item if there is one, say why.
- **Unclear**, a verdict whose fields disagree, or no model answering: nothing is filed. The question
  holds and is judged again on the same backoff as a refused draft, indefinitely. It is never passed
  through. The thread gets a line when it is first held, and again only when the kind of hold changes
  (the judge failing, or the judge unsure), never because the model worded its reason differently.
- **An open ask already asks it** (`covered_by`, which must be an open ask the search returned):
  nothing is filed. The work item the thread's session holds, if any, and the thread each get one
  line, "already asked as <id>, not filed again", and the question ends there. Z3 does not join the
  open ask (`zm ask join`): an earlier version did, and two reviews in a row found its retry path
  broken, so it was cut.
- **Otherwise** Z3 files the card for the project's owners (`--to owners`), so either owner can answer
  it; only a question the judge marks private to the thread's person goes to `me`.

Z3 files it through `zm ask new`, so zm's card judge
reads it like any card, on the work item the thread's session holds (zm read in the thread's folder,
so a joined project's lease counts; with no live lease, the item the session last claimed), else the
one bead the thread's first message names as `bd:<id>` when zm knows it, else a local work item Z3
files with the question in the project zm maps the thread's folder to. Z3 passes the item's project
to zm, so a folder zm maps to no project still files on a held bead. zm refuses a repeat only per
work item and topic, so before drafting Z3 looks for the run's own card in both ask lists, whatever
item it is on: a try cut off after zm stored its card is followed and linked, not filed again, even
when the owner answered it before the retry. The closing check
also reads the thread's newest drafted card, open or answered, and says whether the run still waits
on that same thing (`sameNeed`). If it does, Z3 files nothing new and says so in the thread: an agent
ending each turn on "still waiting on your approval" once made six cards for one approval (zm-3n33).
A different need gets its own card. A drafted card keeps the agent's wording, never carries an
action, an applied default or a deadline, and when the approval is given somewhere else (inside a
product, say) it names where and copies the link, with choices that do not read as approving it.
The session carrying on meanwhile, in that run or new ones, does not stop it. Once the card is
filed, people often answer in the thread instead: each later run that finishes while the card is
open gets the drafter's same answered check, and on a yes Z3 withdraws the card, with any open copy
of the same run's card, and says so in the thread.

The agent gets no notice. Every provider takes text from Z3 only as a user turn, and a nudge typed
into the thread would read as the owner telling it to go on, so Z3 sends none and the drafted card is
the path. A future provider channel for harness notices would offer the agent one thing only: file a
proper card.

Each step writes one line into the run's transcript, for the person and never sent to the agent: the
card Z3 filed (with zm's own note, such as a card held for its judge), a draft that could not be filed
and why, or a drafted card withdrawn unanswered. A draft zm refuses, or one the model cannot write,
is tried again with zm's reasons, backing off to every 30 minutes for six tries, then every six
hours; it is never dropped while zm is there. With no zm on the machine, or no work item and a folder
no zm project takes, a due draft ends with a line in the thread instead (the latter names the fix),
since no retry can file it. A drafted card is the closing question above the composer, with its
choices and a Clear. zm lists only its newest asks, and a joined project's only from its folder, so
a card Z3 follows or linked that is off the list is looked up by id in the thread's folder; one zm
cannot show keeps holding, and its answer is still sent to the thread.

The thread does not auto-settle until the run is checked, while a question waits for its card, and while
that card is open (`ThreadSettlementService`, the seam in ZM-SEAMS.md); a scheduled run's thread waits for the check
before its own settle. A failed check keeps holding, says so in the thread, and is retried at boot,
since a thread left in the list is cheaper than a lost question. With no `claude` on the server's
PATH (a Codex-only machine) no check can ever run, so finished runs settle unchecked, with one info
log per boot and no line in the thread.

The same check covers a run that ends promising a wait ("waiting on CI, then I'll merge",
"watching the deploy"), which would otherwise settle mid-wait with nobody checking the result
(zm-d5b4). The model names what the run waits on, and the thread stays in the list, with no ask,
until a new run in it is checked or someone settles it. A run a scheduled task started, with no person writing in it, never
holds for a wait: the task's next run picks the work up in a new thread, so this one would wait
for a run that never comes. A Monitor the provider still reports
running after the turn holds the thread too, since it wakes the thread when it fires; a background
command does not, because it is usually a dev server.

Models, not pattern matches, decide, because the incident's question was an offer with no question
words a regex could rely on, and an end-of-turn flag would depend on the same agent compliance that
failed. All three prompts have evals (`evals/zm-closing-check`, `evals/zm-closing-draft`, `evals/zm-closing-owner`).
`Z3_CLOSING_QUESTIONS` names another Claude model for all three, or `off` turns the check, the drafted
cards and the hold off. If Claude is unavailable, each step can use GPT-6 Luna on an enabled Codex
account. If both calls fail, Z3 keeps the thread in the list and retries. Runs that completed before the store began
(`<home>/zm/closing-questions.json`) never hold.
