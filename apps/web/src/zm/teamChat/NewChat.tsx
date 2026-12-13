import { initials, recipientChoices, speaker, takeRecipients } from "@t3tools/zm-client/teamChat";
import { ArrowRight, ChevronLeft, X } from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";

// zm takes 2 to 8 people besides you.
const MAX_PEOPLE = 8;

/**
 * "To:" over teammates as chips: Enter or a comma adds one, Backspace takes the last back, and
 * Enter on an empty field opens the chat. Any name zm knows a person by works; zm refuses others.
 */
export function NewChat(props: {
  people: readonly string[];
  /** Add people: the chat's members so far, besides you. */
  initial?: readonly string[];
  /** Several people need to know who you are, to name the group. */
  canGroup: boolean;
  onBack: () => void;
  onPick: (addresses: readonly string[]) => void;
}) {
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<readonly string[]>(props.initial ?? []);
  const full = picked.length >= (props.canGroup ? MAX_PEOPLE : 1);
  const choices = full
    ? []
    : recipientChoices(props.people, query).filter((address) => !picked.includes(address));
  const add = (address: string) => {
    setPicked((previous) => (previous.includes(address) ? previous : [...previous, address]));
    setQuery("");
  };
  const open = (addresses: readonly string[]) => {
    if (addresses.length > 0) props.onPick(addresses);
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1 border-b px-2 py-1.5">
        <Button size="icon-xs" variant="ghost" aria-label="All chats" onClick={props.onBack}>
          <ChevronLeft />
        </Button>
        <h2 className="min-w-0 flex-1 font-medium text-sm">
          {props.initial === undefined ? "New message" : "Add people"}
        </h2>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Open chat"
          disabled={picked.length === 0}
          onClick={() => open(picked)}
        >
          <ArrowRight />
        </Button>
      </div>
      <label className="flex flex-wrap items-center gap-1.5 border-b px-3 py-1.5 text-muted-foreground text-sm">
        To:
        {picked.map((address) => (
          <Badge
            key={address}
            variant="secondary"
            size="control"
            render={<button type="button" aria-label={`Remove ${speaker(address)}`} />}
            onClick={() => setPicked((previous) => previous.filter((entry) => entry !== address))}
          >
            {speaker(address)}
            <X />
          </Badge>
        ))}
        <Input
          size="sm"
          autoFocus
          className="min-w-24 flex-1"
          value={query}
          disabled={full}
          placeholder={picked.length === 0 ? "Teammate" : ""}
          aria-label="To"
          onChange={(event) => {
            const next = takeRecipients(props.people, picked, event.target.value);
            setPicked(next.picked.slice(0, props.canGroup ? MAX_PEOPLE : 1));
            setQuery(next.query);
          }}
          onKeyDown={(event) => {
            const first = choices[0];
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (query.trim() === "") open(picked);
              else if (first !== undefined) add(first);
            }
            if (event.key === "Backspace" && query === "" && picked.length > 0) {
              event.preventDefault();
              setPicked((previous) => previous.slice(0, -1));
            }
            if (event.key === "Escape") {
              event.preventDefault();
              props.onBack();
            }
          }}
        />
      </label>
      <ul aria-label="Teammates" className="flex min-h-0 flex-1 flex-col overflow-y-auto py-1">
        {choices.map((address) => (
          <li key={address}>
            <button
              type="button"
              className="flex w-full cursor-pointer items-center gap-2.5 px-3 py-1.5 text-left text-sm hover:bg-accent"
              onClick={() => add(address)}
            >
              <span className="grid size-7 shrink-0 place-items-center rounded-full bg-secondary font-semibold text-2xs">
                {initials(speaker(address))}
              </span>
              {speaker(address)}
            </button>
          </li>
        ))}
        {choices.length === 0 && picked.length === 0 ? (
          <li className="px-3 py-4 text-center text-muted-foreground text-xs">
            Type a teammate's zm name
          </li>
        ) : null}
      </ul>
    </div>
  );
}
