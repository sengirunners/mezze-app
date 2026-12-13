import type { ScopedThreadRef } from "@t3tools/contracts";

import { pluginBridge } from "./bridge";
import type { ComposerDelivery, ComposerPlugin } from "./types";
import { walkComposerPlugin } from "./walk/walkComposerPlugin";
import { wormComposerPlugin } from "./worm/WormComposerButton";

/** Fork seam: buttons beside the composer's paperclip. See docs/zm/composer-plugins.md. */
const COMPOSER_PLUGINS: ReadonlyArray<ComposerPlugin> = [wormComposerPlugin, walkComposerPlugin];

export function ZmComposerPlugins(props: {
  readonly targetKey: string;
  readonly threadRef: ScopedThreadRef | null;
  readonly topic: string;
  readonly maxFileBytes: number | null;
  readonly addFiles: (files: File[]) => Promise<boolean>;
  readonly insertText: (text: string, options?: { ensureLeadingBoundary?: boolean }) => boolean;
}) {
  const { addFiles, insertText, maxFileBytes } = props;
  if (!pluginBridge || maxFileBytes === null) return null;
  const deliver = async ({ text, files }: ComposerDelivery) => {
    const attached = files.length === 0 || (await addFiles([...files]));
    if (text) insertText(text, { ensureLeadingBoundary: true });
    return attached;
  };
  return (
    <div className="me-2 flex items-center gap-1 empty:hidden">
      {COMPOSER_PLUGINS.map(({ id, Control }) => (
        <Control
          key={id}
          targetKey={props.targetKey}
          threadRef={props.threadRef}
          topic={props.topic}
          maxFileBytes={maxFileBytes}
          deliver={deliver}
        />
      ))}
    </div>
  );
}
