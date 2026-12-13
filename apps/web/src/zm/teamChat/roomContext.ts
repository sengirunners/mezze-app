import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import type { ZmTeamMail } from "@t3tools/zm-client/schema";

/** What every message in the room needs to render and act. */
export interface RoomContext {
  readonly me: string | undefined;
  /** A chat with one teammate: bubbles need no names. */
  readonly direct: boolean;
  readonly prefixes: readonly string[];
  readonly threadRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  /** Which reply routes this client holds the scope for. */
  readonly may: Readonly<Record<"everyone" | "sender", boolean>>;
  readonly onReply: (mail: ZmTeamMail) => void;
}

export type Tone = "mine" | "theirs" | "nudge";
