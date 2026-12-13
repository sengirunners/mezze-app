import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { UPDATES_FEED } from "@t3tools/zm-client/copy";
import {
  postReach,
  replyReach,
  reportSender,
  TURN_INTO_DECISION,
} from "@t3tools/zm-client/decisions";
import type { ZmProject, ZmTeamMail } from "@t3tools/zm-client/schema";
import {
  isPost,
  type NoticeLine,
  noticeLines,
  replyTarget,
  rowLabel,
  sendRefusal,
  speaker,
  type UpdateCard,
  type Updates,
} from "@t3tools/zm-client/teamChat";
import { ArrowUp, ChevronRight, Flag } from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { zmMailReply, zmSessions } from "../state";
import { Body } from "./Body";
import type { RoomContext } from "./roomContext";

export type FeedContext = Pick<RoomContext, "me" | "prefixes" | "threadRef" | "environmentId">;

/**
 * Agents' reports and people's posts, newest first, each with its replies and who sees them; zm's
 * own notices sit folded at the end, one line each, with nothing to answer. A reply goes to the
 * agent that posted (under a post, the one that answered); a report that reads like a decision can
 * be sent back to be filed as one.
 */
export function UpdatesFeed(props: {
  updates: Updates;
  projects: readonly ZmProject[];
  room: FeedContext;
  visible: boolean;
  onSent: () => void;
}) {
  const [now] = useState(() => new Date());
  const [showNotices, setShowNotices] = useState(false);
  const { cards } = props.updates;
  const notices = noticeLines(props.updates.notices);
  const sessions = useEnvironmentQuery(
    props.visible && cards.length > 0
      ? zmSessions({ environmentId: props.room.environmentId, input: {} })
      : null,
  );
  // Unknown until zm ls answers: offer nothing that needs a live agent until then.
  const live =
    sessions.data === null
      ? null
      : new Set(sessions.data.sessions.map((session) => session.address));
  const list = (label: string, entries: readonly UpdateCard[]) => (
    <ol aria-label={label} className="flex flex-col divide-y">
      {entries.map((card) => (
        <li key={card.report.id}>
          <UpdateCardView
            card={card}
            projects={props.projects.filter((entry) => card.projects.includes(entry.id))}
            live={live}
            now={now}
            room={props.room}
            onSent={props.onSent}
          />
        </li>
      ))}
    </ol>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
      <p className="border-b px-3 py-2 text-muted-foreground text-xs">{UPDATES_FEED.purpose}</p>
      {cards.length === 0 ? (
        <p className="px-4 py-6 text-center text-muted-foreground text-xs">{UPDATES_FEED.empty}</p>
      ) : (
        list("Updates", cards)
      )}
      {notices.length > 0 ? (
        <section className="border-t">
          <div className="p-1.5">
            <Button
              size="xs"
              variant="ghost"
              aria-expanded={showNotices}
              onClick={() => setShowNotices((value) => !value)}
            >
              <ChevronRight className={showNotices ? "rotate-90" : undefined} />
              {UPDATES_FEED.notices(notices.length)}
            </Button>
          </div>
          {showNotices ? (
            <>
              <p className="px-3 pb-1 text-muted-foreground text-xs">{UPDATES_FEED.noticesWhy}</p>
              <ol aria-label="Notices from zm" className="flex flex-col divide-y">
                {notices.map((line) => (
                  <li key={line.mail.id}>
                    <NoticeRow
                      line={line}
                      projects={props.projects.filter((entry) => line.projects.includes(entry.id))}
                      now={now}
                      room={props.room}
                    />
                  </li>
                ))}
              </ol>
            </>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

/** One of zm's notices: one line, labelled zm, opened to read in full; nothing to answer or clear. */
function NoticeRow(props: {
  line: NoticeLine;
  projects: readonly ZmProject[];
  now: Date;
  room: FeedContext;
}) {
  const { mail, earlier } = props.line;
  const [open, setOpen] = useState(false);
  return (
    <article className="flex flex-col gap-1 px-3 py-1.5">
      <button
        type="button"
        aria-expanded={open}
        className="flex min-w-0 cursor-pointer items-center gap-1.5 text-left text-xs outline-none focus-visible:underline"
        onClick={() => setOpen((value) => !value)}
      >
        <Badge variant="outline" size="sm">
          zm
        </Badge>
        {props.projects.map((project) => (
          <Badge key={project.id} variant="outline" size="sm">
            {project.slug}
          </Badge>
        ))}
        <span className={open ? "min-w-0 flex-1" : "min-w-0 flex-1 truncate"}>
          {open ? null : mail.body.split("\n", 1)[0]}
        </span>
        {earlier > 0 ? (
          <span className="shrink-0 text-muted-foreground">{UPDATES_FEED.earlier(earlier)}</span>
        ) : null}
        <time dateTime={mail.created} className="shrink-0 text-muted-foreground">
          {rowLabel(mail.created, props.now)}
        </time>
      </button>
      {open ? <Body mail={mail} tone="theirs" room={props.room} /> : null}
    </article>
  );
}

function UpdateCardView(props: {
  card: UpdateCard;
  projects: readonly ZmProject[];
  live: ReadonlySet<string> | null;
  now: Date;
  room: FeedContext;
  onSent: () => void;
}) {
  const { report, replies } = props.card;
  const [open, setOpen] = useState(false);
  const [turned, setTurned] = useState(false);
  const [busy, setBusy] = useState(false);
  const reply = useAtomCommand(zmMailReply, "turn a report into a decision");
  const mayReply = useAtomValue(zmMailReply.permissionAtom(props.room.environmentId));
  const flagged = report.judged === "decision";
  const post = isPost(report);
  const target = replyTarget(props.card, props.room.me);
  const sender =
    props.live === null || target === undefined ? undefined : reportSender(target, props.live);
  const reach = post
    ? postReach(sender)
    : sender === undefined
      ? undefined
      : replyReach(report, sender);
  const unheard = target === undefined || (reach !== undefined && !reach.open);
  // A machine's group mailbox has no agent reading replies, but its next session files a card;
  // a resumable agent reads the request as a new turn.
  const mayTurn = sender === "live" || sender === "resumable" || report.from.startsWith("machine:");
  const turnIntoDecision = async () => {
    if (!mayReply || busy) return;
    setBusy(true);
    const result = await reply({
      environmentId: props.room.environmentId,
      input: { id: report.id, body: TURN_INTO_DECISION },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setTurned(true);
      props.onSent();
    }
  };
  return (
    <article className="flex flex-col gap-1 px-3 py-2.5">
      <header className="flex min-w-0 items-center gap-1.5 text-xs">
        {props.projects.map((project) => (
          <Badge key={project.id} variant="outline" size="sm">
            {project.slug}
          </Badge>
        ))}
        <span className="min-w-0 truncate font-medium">
          {post && report.from === props.room.me ? "You" : speaker(report.from)}
        </span>
        {flagged ? <Badge variant="warning">Decision?</Badge> : null}
        <time dateTime={report.created} className="ms-auto shrink-0 text-muted-foreground">
          {rowLabel(report.created, props.now)}
        </time>
      </header>
      <Body mail={report} tone="theirs" room={props.room} />
      {reach === undefined ? null : <p className="text-muted-foreground text-xs">{reach.line}</p>}
      {turned ? (
        <p className="text-muted-foreground text-xs">
          Asked {speaker(report.from)} to file it as a decision; its card will show in Decisions.
        </p>
      ) : null}
      <div className="flex items-center gap-1">
        {replies.length > 0 || (mayReply && !unheard) ? (
          <Button
            size="xs"
            variant="ghost"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            {replies.length === 0
              ? "Reply"
              : `${replies.length} ${replies.length === 1 ? "reply" : "replies"}`}
          </Button>
        ) : null}
        {flagged && mayReply && mayTurn && !turned ? (
          <Button size="xs" disabled={busy} onClick={() => void turnIntoDecision()}>
            <Flag />
            Turn into a decision
          </Button>
        ) : null}
      </div>
      {open ? (
        <div className="flex flex-col gap-2 border-s-2 ps-3">
          {replies.map((entry) => (
            <ReplyView key={entry.id} mail={entry} now={props.now} room={props.room} />
          ))}
          {mayReply && target !== undefined && !unheard ? (
            <ReplyBox report={target} room={props.room} onSent={props.onSent} />
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

export function ReplyView(props: { mail: ZmTeamMail; now: Date; room: FeedContext }) {
  const { mail } = props;
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-baseline gap-1.5 text-xs">
        <span className="min-w-0 truncate font-medium">
          {mail.from === props.room.me ? "You" : speaker(mail.from)}
        </span>
        <time dateTime={mail.created} className="shrink-0 text-muted-foreground">
          {rowLabel(mail.created, props.now)}
        </time>
      </div>
      <Body mail={mail} tone="theirs" room={props.room} />
    </div>
  );
}

/** Enter sends to whoever wrote `report` (zm reply), Shift+Enter breaks the line. */
export function ReplyBox(props: { report: ZmTeamMail; room: FeedContext; onSent: () => void }) {
  const answer = useAtomCommand(zmMailReply, { label: "reply to an update", reportFailure: false });
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const send = async () => {
    const body = text.trim();
    if (body === "" || sending) return;
    setSending(true);
    setRefused(null);
    const result = await answer({
      environmentId: props.room.environmentId,
      input: { id: props.report.id, body },
    });
    setSending(false);
    if (result._tag === "Success") {
      setText("");
      props.onSent();
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setRefused(sendRefusal(error instanceof Error ? error.message : String(error)));
    }
  };
  const placeholder = `Reply to ${speaker(props.report.from)}`;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-end gap-1">
        <Textarea
          size="sm"
          rows={1}
          value={text}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(event) => {
            setText(event.target.value);
            setRefused(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void send();
            }
          }}
        />
        <Button
          size="icon-xs"
          aria-label="Send reply"
          disabled={!text.trim() || sending}
          onClick={() => void send()}
        >
          <ArrowUp />
        </Button>
      </div>
      {refused !== null ? (
        <p role="alert" className="text-destructive text-xs">
          {refused}
        </p>
      ) : null}
    </div>
  );
}
