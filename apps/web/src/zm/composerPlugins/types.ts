import type { ScopedThreadRef } from "@t3tools/contracts";
import type { ComponentType } from "react";

/** What a plugin hands back: text for the draft and files for the composer's attachment path. */
export interface ComposerDelivery {
  readonly text: string;
  readonly files: ReadonlyArray<File>;
}

export interface ComposerPluginProps {
  /** The composer's draft target: a run belongs to the thread or draft it started in. */
  readonly targetKey: string;
  /** The thread behind the composer; null for a new thread's draft. */
  readonly threadRef: ScopedThreadRef | null;
  /** The thread's title, for naming what the plugin saves. */
  readonly topic: string;
  /** The environment's per-file attachment limit. */
  readonly maxFileBytes: number;
  /** Adds to this composer's draft; false when some files were refused. Never sends. */
  readonly deliver: (delivery: ComposerDelivery) => Promise<boolean>;
}

/**
 * A button beside the paperclip that runs a workflow and returns its output to the composer.
 * The desktop half (apps/desktop/src/zm/plugins) runs the workflow under the same id.
 */
export interface ComposerPlugin {
  /** Matches the desktop half's id; never rename. */
  readonly id: string;
  /** Renders nothing where the plugin can't run. */
  readonly Control: ComponentType<ComposerPluginProps>;
}
