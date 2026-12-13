import { type CardFace, type Clamped, cardFace } from "@t3tools/zm-client/cardFace";
import type { CardKind } from "@t3tools/zm-client/cardState";
import { CARD } from "@t3tools/zm-client/copy";
import { confirmLine, confirmTyped, theirsLine } from "@t3tools/zm-client/decisions";
import type { ZmAskAction, ZmAskCard } from "@t3tools/zm-client/schema";
import { Check, ExternalLink, MessageSquare, Play, Server } from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { ZmCardKindBadge } from "./ZmCardKindBadge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Kbd } from "~/components/ui/kbd";
import { cn } from "~/lib/utils";

import { choiceConsequence } from "./zmDecisions.logic";

type Choice = ZmAskCard["choices"][number];

/** How the card's action is answered here: one button, or whose answer it needs instead. */
export type ActionBar =
  | {
      readonly kind: "run";
      readonly on: string;
      readonly label: string;
      readonly machine: string | undefined;
      readonly confirm: { readonly word: string | undefined; readonly risk: string } | undefined;
    }
  | { readonly kind: "theirs"; readonly person: string; readonly machine: string | undefined };

/**
 * One card for every decision in the panel, open or decided, a person's or an agent's. Its face
 * keeps to the postcard budgets (`cardFace`): the question, short context, each option with one
 * line, the recommendation and what happens after the press. The rest folds under More, and zm's
 * exact action and check under Details.
 */
export function ZmDecisionCard(props: {
  /** Who does the work after a yes; shown at the top. */
  kind?: CardKind | undefined;
  /** What the ask is about (its work item's title), with links to the pull request and the asking thread. */
  about?: string | undefined;
  prUrl?: string | undefined;
  onOpenThread?: (() => void) | undefined;
  /** Shown when it says more than the row's title. */
  question?: string | undefined;
  context?: string | undefined;
  /** What the asker already knows; folded, since an agent wrote it. */
  background?: string | undefined;
  /** What the asker checked first; folded with the background. */
  searched?: string | undefined;
  choices?: ReadonlyArray<Choice> | undefined;
  recommend?: string | undefined;
  /** What zm runs as the owner when they pick `action.on`. */
  action?: ZmAskAction | undefined;
  /** zm's words for exactly what the action runs and where, verbatim, folded under the button. */
  actionText?: string | undefined;
  /** How the decided card's work went (`ZmCardOutcome`), under its choices. */
  outcome?: React.ReactNode;
  /**
   * Set while the action can be answered: its `on` choice is then this one button (with the typed
   * word on a risk card) instead of a row, or the line saying whose answer it needs.
   */
  actionBar?: ActionBar | undefined;
  /** Picks the action's choice, with the word typed on a risk card. */
  onRun?: ((key: string, confirm: string | undefined) => void) | undefined;
  /** A secret card's form (`ZmSecretForm`), which answers the action's choice instead of its button. */
  secretForm?: React.ReactNode;
  /**
   * A choice this card can't send (it runs something and Z3 can't sign it yet): shown without its
   * button, with `lockedRow` under it instead.
   */
  locked?: string | undefined;
  lockedRow?: React.ReactNode;
  /** Why the asker recommends what they do. */
  recommendWhy?: string | undefined;
  /** Who acts after the press and how the owner will know. */
  afterPress?: string | undefined;
  /** The card's check, shown verbatim under Details. */
  verify?: ZmAskCard["verify"] | undefined;
  /** Set once decided: the option's key, or a choice in someone's own words. */
  chosen?: { readonly key?: string; readonly text?: string; readonly by: string } | undefined;
  /** Why it was chosen, in the decider's words. */
  why?: string | undefined;
  /** Present while it can be answered here. */
  onChoose?: ((key: string) => void) | undefined;
  sending?: boolean;
  /** Tags each choice a tap would send with the person's note. */
  withNote?: boolean;
  /** What the person does, for an item with no options. */
  instruction?: string | undefined;
  children?: React.ReactNode;
}) {
  const choices = props.choices ?? [];
  const chosenKey = props.chosen?.key;
  // The action's box takes its choice only while the card is answered here and not yet decided.
  // A card on another person's own machine says so even where nothing here can answer it.
  const bar =
    props.actionBar === undefined || props.chosen !== undefined
      ? undefined
      : props.actionBar.kind === "theirs"
        ? { ...props.actionBar, on: props.action?.on }
        : props.onChoose
          ? props.actionBar
          : undefined;
  const ownWords =
    props.chosen && (chosenKey === undefined || !choices.some((c) => c.key === chosenKey))
      ? (props.chosen.text ?? null)
      : null;
  const open = props.chosen === undefined;
  // An irreversible action's card opens fully, and its button waits while any of it is folded.
  const risk = bar?.kind === "run" && bar.confirm !== undefined;
  const [moreOpen, setMoreOpen] = useState(risk);
  const [detailsOpen, setDetailsOpen] = useState(risk);
  // The action's bar can arrive after the card opens (a draft still loading): open both then.
  const [wasRisk, setWasRisk] = useState(risk);
  if (risk !== wasRisk) {
    setWasRisk(risk);
    if (risk) {
      setMoreOpen(true);
      setDetailsOpen(true);
    }
  }
  const face = cardFace({
    question: props.question,
    context: props.context,
    background: props.background,
    searched: props.searched,
    choices,
    why: open ? props.recommendWhy : undefined,
    afterPress: open ? props.afterPress : undefined,
  });
  const wholeLines = new Map(
    face.choicesInMore.map(({ choice, effect, prosCons }) => [
      choice.key,
      [effect, prosCons].filter(Boolean).join("  "),
    ]),
  );
  return (
    <div className="flex flex-col gap-2" data-z3-part="decision-card">
      {props.kind ? (
        <div className="flex">
          <ZmCardKindBadge kind={props.kind} />
        </div>
      ) : null}
      {props.about ? <p className="break-words font-medium text-sm">About {props.about}</p> : null}
      {props.prUrl || props.onOpenThread ? (
        <div className="flex flex-wrap items-center gap-1">
          {props.prUrl ? (
            <Button
              size="xs"
              variant="outline"
              render={<a href={props.prUrl} target="_blank" rel="noreferrer noopener" />}
            >
              <ExternalLink />
              Open pull request
            </Button>
          ) : null}
          {props.onOpenThread ? (
            <Button size="xs" variant="outline" onClick={props.onOpenThread}>
              <MessageSquare />
              Open thread
            </Button>
          ) : null}
        </div>
      ) : null}
      {face.question ? (
        <p className="break-words text-sm">
          <Cut part={face.question} whole={props.question} />
        </p>
      ) : null}
      {face.context && (face.context.text || face.context.cut) ? (
        <p className="whitespace-pre-wrap break-words text-muted-foreground text-sm">
          <Cut part={face.context} whole={props.context} />
        </p>
      ) : null}
      {props.instruction ? (
        <p className="break-words font-medium text-sm">{props.instruction}</p>
      ) : null}
      {choices.length > 0 || ownWords ? (
        <ol className="flex flex-col gap-1">
          {choices.map((choice, index) => (
            <li key={choice.key}>
              <ChoiceRow
                index={index}
                choice={choice}
                recommended={choice.key === props.recommend}
                chosenBy={choice.key === chosenKey ? props.chosen?.by : undefined}
                decided={props.chosen !== undefined}
                note={choice.key === chosenKey ? props.chosen?.text : undefined}
                line={face.lines.get(choice.key)}
                whole={wholeLines.get(choice.key)}
                consequence={choiceConsequence(props.action, choice.key)}
                onChoose={
                  choice.key === props.locked || choice.key === bar?.on ? undefined : props.onChoose
                }
                action={bar?.kind === "run" && choice.key === bar.on}
                sending={props.sending ?? false}
                withNote={props.withNote ?? false}
              />
              {choice.key === props.locked && choice.key !== bar?.on && props.lockedRow ? (
                <div className="mt-1">{props.lockedRow}</div>
              ) : null}
            </li>
          ))}
          {ownWords ? (
            <li>
              <div className={cn(ROW, CHOSEN)}>
                <Check className="mt-0.5 size-3.5 shrink-0 text-success" />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="whitespace-pre-wrap break-words">{ownWords}</span>
                  <span className="text-muted-foreground text-xs">{props.chosen!.by}</span>
                </span>
              </div>
            </li>
          ) : null}
        </ol>
      ) : null}
      {props.outcome}
      {props.why ? (
        <p className="whitespace-pre-wrap break-words text-muted-foreground text-xs">
          <span className="font-medium text-foreground">Why: </span>
          {props.why}
        </p>
      ) : face.why ? (
        <p className="break-words text-muted-foreground text-xs">
          <Cut part={face.why} whole={props.recommendWhy} />
        </p>
      ) : null}
      {face.afterPress ? (
        <p className="break-words text-muted-foreground text-xs">
          <span className="font-medium text-foreground">After you press: </span>
          <Cut part={face.afterPress} whole={props.afterPress} />
        </p>
      ) : null}
      {face.more ? (
        <More
          open={moreOpen}
          onToggle={setMoreOpen}
          question={face.question?.cut ? props.question : undefined}
          context={face.context?.cut ? props.context : undefined}
          background={props.background}
          searched={props.searched}
          choices={face.choicesInMore}
          why={face.why?.cut ? props.recommendWhy : undefined}
          afterPress={face.afterPress?.cut ? props.afterPress : undefined}
        />
      ) : null}
      {props.actionText || bar ? (
        <ActionBox
          actionText={props.actionText}
          verify={props.verify}
          bar={bar}
          detailsOpen={detailsOpen}
          onDetailsToggle={setDetailsOpen}
          hidden={
            (face.more && !moreOpen) || (Boolean(props.actionText || props.verify) && !detailsOpen)
          }
          locked={bar !== undefined && props.locked === bar.on}
          lockedRow={bar && props.locked === bar.on ? props.lockedRow : undefined}
          onRun={props.onRun}
          secretForm={props.secretForm}
          sending={props.sending ?? false}
        />
      ) : props.verify ? (
        <Details
          actionText={undefined}
          verify={props.verify}
          open={detailsOpen}
          onToggle={setDetailsOpen}
        />
      ) : null}
      {props.children}
    </div>
  );
}

const ROW = "flex w-full items-start gap-2 rounded-md border px-2 py-1.5 text-left text-sm";
const CHOSEN = "border-success/60 bg-success/8";

function ChoiceRow(props: {
  index: number;
  choice: Choice;
  recommended: boolean;
  chosenBy: string | undefined;
  decided: boolean;
  note: string | undefined;
  /** Its one line on the face: the effect, or pros and cons on an older card. */
  line: Clamped | undefined;
  /** The line whole, for Show all when it was cut. */
  whole: string | undefined;
  consequence: ReturnType<typeof choiceConsequence>;
  onChoose: ((key: string) => void) | undefined;
  sending: boolean;
  withNote: boolean;
  /** This is the action's choice, answered by the box above. */
  action: boolean;
}) {
  const { choice } = props;
  const chosen = props.chosenBy !== undefined;
  const [expanded, setExpanded] = useState(false);
  const canExpand = Boolean(props.line?.cut && props.whole);
  const open = expanded && canExpand;
  const body = (
    <>
      {chosen ? (
        <Check className="mt-0.5 size-3.5 shrink-0 text-success" />
      ) : props.onChoose ? (
        <Kbd>{props.index + 1}</Kbd>
      ) : (
        <span className="w-3.5 shrink-0 text-center text-muted-foreground text-xs">
          {String.fromCharCode(65 + props.index)}
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 break-words">
          {choice.label}
          {props.recommended ? (
            <Badge size="sm" variant={props.decided ? "outline" : "success"}>
              Recommended
            </Badge>
          ) : null}
          {chosen ? (
            <Badge size="sm" variant="success">
              {props.chosenBy}
            </Badge>
          ) : null}
          {props.action ? (
            <Badge size="sm" variant="outline">
              button below
            </Badge>
          ) : null}
          {props.onChoose && props.withNote ? (
            <Badge size="sm" variant="outline">
              with your note
            </Badge>
          ) : null}
        </span>
        {props.line ? (
          <span className="whitespace-pre-wrap break-words text-muted-foreground text-xs">
            {open ? props.whole : props.line.text}
            {props.line.cut && !open && !props.line.text.endsWith("…") ? " …" : ""}
          </span>
        ) : null}
        {props.consequence ? (
          <span className="flex flex-col gap-0.5 text-xs">
            <span
              className={
                props.consequence.runs
                  ? "font-medium text-warning-foreground"
                  : "text-muted-foreground"
              }
            >
              {props.consequence.line}
            </span>
            {props.consequence.samples.map((sample) => (
              <span key={sample} className="break-words text-muted-foreground italic">
                “{sample}”
              </span>
            ))}
          </span>
        ) : null}
        {props.note ? (
          <span className="whitespace-pre-wrap break-words text-xs">{props.note}</span>
        ) : null}
      </span>
    </>
  );
  const rowClass = cn(
    ROW,
    chosen && CHOSEN,
    !props.decided && props.recommended && "border-success/40 bg-success/4",
    props.decided && !chosen && "opacity-60",
  );
  // Skins stamp the recommended choice (skinStage/skinMaterials.css).
  const part = {
    "data-z3-part": "decision-choice",
    "data-z3-recommended": !props.decided && props.recommended ? "" : undefined,
  };
  // Beside the row, never inside it: a button can't hold a button.
  const showAll = canExpand ? (
    <div className="mt-0.5 pl-2">
      <ShowAll expanded={open} onToggle={() => setExpanded(!open)} />
    </div>
  ) : null;
  if (!props.onChoose)
    return (
      <>
        <div className={rowClass} {...part}>
          {body}
        </div>
        {showAll}
      </>
    );
  const onChoose = props.onChoose;
  return (
    <>
      <button
        type="button"
        {...part}
        disabled={props.sending}
        aria-label={`Decide ${props.index + 1}: ${choice.label}`}
        className={cn(
          rowClass,
          "cursor-pointer hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-wait disabled:opacity-60",
        )}
        onClick={() => onChoose(choice.key)}
      >
        {body}
      </button>
      {showAll}
    </>
  );
}

/**
 * The action's box: zm's words for exactly what runs, where, and the one button that runs it
 * (PlanetScale's deploy approve, Vercel's type-to-confirm only when zm marks it risky).
 */
function ActionBox(props: {
  actionText: string | undefined;
  verify: ZmAskCard["verify"] | undefined;
  bar: (ActionBar & { readonly on?: string | undefined }) | undefined;
  detailsOpen: boolean;
  onDetailsToggle: (open: boolean) => void;
  /** Part of the card or of what runs is folded: an irreversible action can't be confirmed yet. */
  hidden: boolean;
  /** Z3 can't sign the action's choice yet: its row says why, or the button waits (key reading). */
  locked: boolean;
  lockedRow: React.ReactNode;
  onRun: ((key: string, confirm: string | undefined) => void) | undefined;
  secretForm: React.ReactNode;
  sending: boolean;
}) {
  const [typed, setTyped] = useState("");
  const { bar } = props;
  const run = bar?.kind === "run" ? bar : undefined;
  const unread = run?.confirm !== undefined && props.hidden;
  const ready = run !== undefined && !props.locked && !unread && confirmTyped(run.confirm, typed);
  const go = () => {
    if (!run || !ready || props.sending) return;
    props.onRun?.(run.on, run.confirm ? typed.trim() : undefined);
  };
  return (
    <section
      aria-label="What runs"
      className="flex flex-col gap-1.5 rounded-md border border-warning/50 bg-warning/4 px-2.5 py-2"
    >
      {props.actionText || props.verify ? (
        <Details
          actionText={props.actionText}
          verify={props.verify}
          open={props.detailsOpen}
          onToggle={props.onDetailsToggle}
        />
      ) : null}
      {bar?.machine && !(run && props.secretForm) ? (
        <p className="flex items-center gap-1.5 text-muted-foreground text-xs">
          <Server aria-hidden className="size-3.5" />
          Runs on {bar.machine}
        </p>
      ) : null}
      {bar?.kind === "theirs" ? (
        <p className="text-sm">{theirsLine(bar.person, bar.machine)}</p>
      ) : props.lockedRow ? (
        props.lockedRow
      ) : run && props.secretForm ? (
        props.secretForm
      ) : run ? (
        <form
          className="flex flex-col gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            go();
          }}
        >
          {run.confirm ? (
            <label className="flex flex-col gap-1 text-xs">
              <span className="font-medium text-warning-foreground">
                {confirmLine(run.confirm)}
              </span>
              {run.confirm.word ? (
                <Input
                  size="sm"
                  value={typed}
                  autoComplete="off"
                  spellCheck={false}
                  aria-label={`Type ${run.confirm.word} to approve`}
                  placeholder={run.confirm.word}
                  onChange={(event) => setTyped(event.target.value)}
                />
              ) : null}
            </label>
          ) : null}
          {unread ? (
            <p className="text-muted-foreground text-xs">
              Open {CARD.more} and {CARD.details} to read all of it before you approve.
            </p>
          ) : null}
          <div className="flex justify-end">
            <Button
              type="submit"
              size="sm"
              disabled={!ready || props.sending || !props.onRun}
              aria-label={`Approve: ${run.label}`}
            >
              <Play />
              {run.label}
            </Button>
          </div>
        </form>
      ) : null}
    </section>
  );
}

/** A face part; one that was cut grows to its whole text where it is on Show all, and folds back. */
function Cut(props: { part: Clamped; whole: string | undefined }) {
  const [expanded, setExpanded] = useState(false);
  const whole = props.whole?.trim();
  const open = expanded && Boolean(whole);
  return (
    <>
      {open ? whole : props.part.text}
      {props.part.cut && whole ? (
        <>
          {!open && !props.part.text.endsWith("…") ? " …" : ""}{" "}
          <ShowAll expanded={open} onToggle={() => setExpanded(!open)} />
        </>
      ) : null}
    </>
  );
}

function ShowAll(props: { expanded: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-expanded={props.expanded}
      className="cursor-pointer text-foreground text-xs underline"
      onClick={props.onToggle}
    >
      {props.expanded ? "Show less" : "Show all"}
    </button>
  );
}

/** Everything the face left out, whole: cut parts, the background, what was checked, pros and cons. */
function More(props: {
  open: boolean;
  onToggle: (open: boolean) => void;
  question: string | undefined;
  context: string | undefined;
  background: string | undefined;
  searched: string | undefined;
  choices: CardFace["choicesInMore"];
  why: string | undefined;
  afterPress: string | undefined;
}) {
  const part = (label: string | null, text: string | undefined) =>
    text?.trim() ? (
      <p className="mt-1 whitespace-pre-wrap break-words">
        {label ? <span className="font-medium text-foreground">{label}: </span> : null}
        {text}
      </p>
    ) : null;
  return (
    <details
      className="text-muted-foreground text-xs"
      open={props.open}
      onToggle={(event) => props.onToggle(event.currentTarget.open)}
    >
      <summary className="cursor-pointer select-none">{CARD.more}</summary>
      {part(null, props.question)}
      {part(null, props.context)}
      {part("Background", props.background)}
      {part("Checked first", props.searched)}
      {props.choices.map(({ choice, effect, prosCons }) => (
        <p key={choice.key} className="mt-1 whitespace-pre-wrap break-words">
          <span className="font-medium text-foreground">{choice.label}: </span>
          {[effect, prosCons].filter(Boolean).join("  ")}
        </p>
      ))}
      {part("Why", props.why)}
      {part("After you press", props.afterPress)}
    </details>
  );
}

/** zm's exact words for what runs and how it is checked: the receipt, never on the face. */
function Details(props: {
  actionText: string | undefined;
  verify: ZmAskCard["verify"] | undefined;
  open: boolean;
  onToggle: (open: boolean) => void;
}) {
  return (
    <details
      className="text-muted-foreground text-xs"
      open={props.open}
      onToggle={(event) => props.onToggle(event.currentTarget.open)}
    >
      <summary className="cursor-pointer select-none">{CARD.details}</summary>
      {props.actionText ? (
        <p className="mt-1 whitespace-pre-wrap break-words">{props.actionText}</p>
      ) : null}
      {props.verify ? (
        <p className="mt-1 whitespace-pre-wrap break-words">
          <span className="font-medium text-foreground">Its check: </span>
          <code className="font-mono [overflow-wrap:anywhere]">{props.verify.command}</code>
        </p>
      ) : null}
    </details>
  );
}
