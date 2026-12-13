import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { type LucideIcon, MessageSquare } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";
import { useAtomCommand } from "~/state/use-atom-command";

import { zmWorkComment } from "./state";

/** A button that opens a small text box; submit returns whether the write landed. */
export function ZmComposer(props: {
  openLabel: string;
  openIcon: LucideIcon;
  placeholder: string;
  submitLabel: string;
  onSubmit: (body: string) => Promise<boolean>;
  extra?: React.ReactNode;
  /** Set both to let the parent own the text (it clears on cancel too, so it never lingers unseen). */
  value?: string;
  onChange?: (text: string) => void;
  /** Said under the box while it holds text. */
  hint?: string;
  /** Another way to send the same text (the note is required, as for the main one). */
  secondary?: {
    label: string;
    placeholder: string;
    onSubmit: (body: string) => Promise<boolean>;
  };
}) {
  const [open, setOpen] = useState(false);
  // Opened by the secondary button, the box is for that alone: its button and Cmd+Enter send it.
  const [viaSecondary, setViaSecondary] = useState(false);
  const [ownText, setOwnText] = useState("");
  const controlled = props.value !== undefined && props.onChange !== undefined;
  const text = controlled ? props.value! : ownText;
  const setText = controlled ? props.onChange! : setOwnText;
  const secondary = viaSecondary ? props.secondary : undefined;
  const close = () => {
    setOpen(false);
    setViaSecondary(false);
    if (controlled) setText("");
  };
  const [sending, setSending] = useState(false);
  const OpenIcon = props.openIcon;
  // Text the parent holds stays in view: a remount must not hide a note a choice would still send.
  if (!open && !(controlled && text !== "")) {
    return (
      <div className="flex gap-1">
        <Button
          size="xs"
          variant="ghost"
          onClick={() => {
            setViaSecondary(false);
            setOpen(true);
          }}
        >
          <OpenIcon />
          {props.openLabel}
        </Button>
        {props.secondary ? (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              setViaSecondary(true);
              setOpen(true);
            }}
          >
            {props.secondary.label}
          </Button>
        ) : null}
        {props.extra}
      </div>
    );
  }
  const submit = async (onSubmit: (body: string) => Promise<boolean>) => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    const sent = await onSubmit(body);
    setSending(false);
    if (sent) {
      setText("");
      setOpen(false);
      setViaSecondary(false);
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <Textarea
        size="sm"
        autoFocus
        value={text}
        placeholder={secondary ? secondary.placeholder : props.placeholder}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            void submit(secondary ? secondary.onSubmit : props.onSubmit);
          }
          if (event.key === "Escape") close();
        }}
      />
      {props.hint && text.trim() ? (
        <p className="text-muted-foreground text-xs">{props.hint}</p>
      ) : null}
      <div className="flex gap-1">
        <Button
          size="xs"
          disabled={!text.trim() || sending}
          onClick={() => void submit(secondary ? secondary.onSubmit : props.onSubmit)}
        >
          {secondary ? secondary.label : props.submitLabel}
        </Button>
        {props.secondary && !secondary ? (
          <Button
            size="xs"
            variant="outline"
            disabled={!text.trim() || sending}
            onClick={() => void submit(props.secondary!.onSubmit)}
          >
            {props.secondary.label}
          </Button>
        ) : null}
        <Button size="xs" variant="ghost" onClick={close}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** Comments on a bd work item (`bd:<id>`); hidden without operate scope. */
export function ZmCommentOnWork(props: { workId: string; environmentId: EnvironmentId }) {
  const comment = useAtomCommand(zmWorkComment, "comment on work item");
  const allowed = useAtomValue(zmWorkComment.permissionAtom(props.environmentId));
  if (!allowed || !props.workId.startsWith("bd:")) return null;
  return (
    <ZmComposer
      openLabel="Comment"
      openIcon={MessageSquare}
      placeholder={`Comment on ${props.workId}`}
      submitLabel="Comment"
      onSubmit={async (body) =>
        (
          await comment({
            environmentId: props.environmentId,
            input: { workId: props.workId, body },
          })
        )._tag === "Success"
      }
    />
  );
}
