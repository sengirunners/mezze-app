import type { CardState } from "./cardState.ts";
import { STATE } from "./copy.ts";
import type { ZmAsk } from "./schema.ts";

/**
 * The one sentence a decided card says about how its work went (Z3 UX plan 3.2), the same on
 * every client. `at` formats a zm time local and relative. Null for a card that is still waiting,
 * held, being sent, or answered with nothing to run: its own rows already say where it stands.
 */
export function outcomeSentence(
  state: CardState,
  at: (iso: string | undefined) => string | undefined,
  ask: ZmAsk,
): string | null {
  switch (state.kind) {
    case "working": {
      const since = at(state.since);
      return since ? STATE.working(since) : STATE.workingNow;
    }
    case "handedOver":
      return STATE.handedOver;
    case "done":
      return state.evidence ? STATE.done(state.evidence) : STATE.doneChecked;
    case "ranNotChecked":
      return state.objected ? STATE.objected : STATE.ranNotChecked;
    case "didNotHappen":
      if (state.plain) return STATE.didNotHappen(state.plain.why, state.plain.next);
      return ask.action_state_text?.trim() ? STATE.didNotHappenUnexplained : STATE.didNotHappenBare;
    case "saidYes": {
      const when = at(state.at);
      return when ? STATE.saidYes(when) : STATE.saidYesNow;
    }
    case "yourStep": {
      if (state.checkingSince !== undefined) return STATE.checking;
      if (state.stuckSince !== undefined) return STATE.stuck;
      const what = `${state.step.label} on ${state.step.domain}`;
      return state.step.minutes
        ? STATE.yourStep(what, state.step.minutes)
        : STATE.yourStepUntimed(what);
    }
    case "withdrawn":
      return STATE.withdrawn;
    // zm's own words, for a state this client does not know yet.
    case "other":
      return ask.action_state_text?.trim() ? ask.action_state_text : null;
    // A held card's release row and a sending card's Undo row already say where it stands;
    // another person's answer is a toast and the card's "chose" line.
    case "answeredElsewhere":
    case "held":
    case "waiting":
    case "sending":
    case "answered":
      return null;
  }
}
