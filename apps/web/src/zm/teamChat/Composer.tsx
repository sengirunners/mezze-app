import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import type { ZmProject, ZmTeamMail } from "@t3tools/zm-client/schema";
import {
  composeTarget,
  type Conversation,
  personProject,
  postProject,
  replyRoute,
  sendRefusal,
  speaker,
} from "@t3tools/zm-client/teamChat";
import { ArrowUp, CornerDownRight, X } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Textarea } from "~/components/ui/textarea";
import { useAtomCommand } from "~/state/use-atom-command";

import { zmMailReply, zmTeamPost } from "../state";

/** Docked at the bottom: Enter sends, Shift+Enter breaks the line, Escape drops the reply. */
export function Composer({
  ref,
  ...props
}: {
  ref: React.Ref<HTMLTextAreaElement>;
  environmentId: EnvironmentId;
  chat: Conversation;
  /** The teammate in a chat with one, everyone else in a group, `all` in #agents, or `channel:<name>`. */
  to: string | readonly string[] | undefined;
  projects: readonly ZmProject[];
  me: string | undefined;
  replyTo: ZmTeamMail | null;
  onCancelReply: () => void;
  onSent: () => void;
}) {
  const post = useAtomCommand(zmTeamPost, "message the team");
  const answer = useAtomCommand(zmMailReply, "reply to a message");
  const canPost = useAtomValue(zmTeamPost.permissionAtom(props.environmentId));
  const canAnswer = useAtomValue(zmMailReply.permissionAtom(props.environmentId));
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const { replyTo, to } = props;
  const options = {
    replyTo,
    me: props.me,
    room: props.chat.id,
    projects: props.projects,
    picked: picked ?? personProject(props.projects, props.chat.mail)?.slug ?? null,
    ...(to === undefined ? {} : { to }),
  };
  const project = postProject(props.projects, options);
  const compose = composeTarget({ ...options, body: text.trim() });
  const allowed = compose !== null && (compose.kind === "reply" ? canAnswer : canPost);
  if (!canPost && !canAnswer) return null;

  const send = async () => {
    if (compose === null || sending || !allowed) return;
    const request =
      compose.kind === "reply"
        ? answer({ environmentId: props.environmentId, input: compose.input })
        : post({ environmentId: props.environmentId, input: compose.input });
    setSending(true);
    setRefused(null);
    const result = await request;
    setSending(false);
    if (result._tag === "Success") {
      setText("");
      props.onSent();
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setRefused(sendRefusal(error instanceof Error ? error.message : String(error)));
    }
  };
  const placeholder =
    replyTo !== null
      ? `Reply to ${replyTo.from === props.me || replyRoute(replyTo, props.me) === "everyone" ? "everyone" : speaker(replyTo.from)}`
      : `Message ${props.chat.title}`;
  // A chat with a teammate spans projects; zm still sends each message through one.
  const choosesProject =
    replyTo === null &&
    to !== undefined &&
    to !== "all" &&
    !(typeof to === "string" && to.startsWith("channel:")) &&
    props.projects.length > 1;
  return (
    <div className="flex flex-col gap-1.5 border-t p-3">
      {replyTo !== null ? (
        <div className="flex min-w-0 items-center gap-1 text-muted-foreground text-xs">
          <CornerDownRight className="size-3 shrink-0" />
          <span className="shrink-0 font-medium text-foreground">
            {replyTo.from === props.me ? "You" : speaker(replyTo.from)}
          </span>
          <span className="min-w-0 flex-1 truncate">{replyTo.body.split("\n")[0]}</span>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Cancel reply"
            onClick={props.onCancelReply}
          >
            <X />
          </Button>
        </div>
      ) : null}
      <Textarea
        ref={ref}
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
          if (event.key === "Escape" && replyTo !== null) {
            event.preventDefault();
            props.onCancelReply();
          }
        }}
      />
      {refused !== null ? (
        <p role="alert" className="text-destructive text-xs">
          {refused}
        </p>
      ) : null}
      <div className="flex items-center gap-1">
        {choosesProject && project !== undefined ? (
          <Select
            value={project.slug}
            onValueChange={(next) => {
              if (typeof next === "string") setPicked(next);
            }}
          >
            <SelectTrigger size="xs" variant="ghost" className="w-auto" aria-label="Send through">
              <SelectValue>via {project.slug}</SelectValue>
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              {props.projects.map((entry) => (
                <SelectItem key={entry.id} value={entry.slug}>
                  {entry.slug}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        ) : null}
        <Button
          size="icon-xs"
          className="ms-auto"
          aria-label="Send"
          disabled={!text.trim() || sending || !allowed}
          onClick={() => void send()}
        >
          <ArrowUp />
        </Button>
      </div>
    </div>
  );
}
