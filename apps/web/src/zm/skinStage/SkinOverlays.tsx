import { useSyncExternalStore, type CSSProperties } from "react";
import { createPortal } from "react-dom";

import { skinDrawerFlavor } from "../skinEnhance";
import { SkinSprite, skinBannerStyle } from "./SkinBanner";
import { endSkinMoment, skinMoments, subscribeSkinMoments, type SkinMoment } from "./skinOverlay";
import { skinEmblemUrl } from "./skinChrome";
import { skinScript } from "./skinScript";
import { SKIN_MARCHERS } from "./skinSprites";
import "./skinStage.css";

const INTRO_MS = 3400;
const PARADE_MS = 4200;
const PARADERS = 5;

const NONE: ReadonlyArray<SkinMoment> = [];
const focusOnMount = (node: HTMLElement | null) => node?.focus();

/** Mounted once with the sidebar; draws whatever moment is playing, then unmounts it. */
export function SkinOverlays() {
  const moments = useSyncExternalStore(subscribeSkinMoments, skinMoments, () => NONE);
  if (moments.length === 0 || typeof document === "undefined") return null;
  return createPortal(
    moments.map((moment) =>
      moment.kind === "intro" ? (
        <SkinIntro
          key={moment.id}
          id={moment.id}
          themeId={moment.themeId}
          headline={moment.headline}
          line={moment.line}
        />
      ) : (
        <SkinParade key={moment.id} id={moment.id} themeId={moment.themeId} cheer={moment.cheer} />
      ),
    ),
    document.body,
  );
}

function SkinIntro({
  id,
  themeId,
  headline,
  line,
}: {
  id: number;
  themeId: string;
  headline?: string | undefined;
  line?: string | undefined;
}) {
  const style = skinBannerStyle(themeId);
  const title = headline ?? skinDrawerFlavor(themeId)?.title ?? skinScript(themeId)?.oath ?? "";
  const oath = line ?? skinScript(themeId)?.oath ?? "";
  if (!style) return null;
  const end = () => endSkinMoment(id);
  return (
    <div
      aria-label={`${title}. ${oath} Click to continue.`}
      data-z3-skin="intro"
      data-skin-intro={themeId}
      aria-modal="true"
      role="dialog"
      style={{ "--z3-moment-ms": `${INTRO_MS}ms` } as CSSProperties}
      tabIndex={-1}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) end();
      }}
      onClick={end}
      onKeyDown={(event) => {
        if (event.repeat) return;
        if (event.key !== "Escape" && event.key !== "Enter" && event.key !== " ") return;
        event.stopPropagation();
        end();
      }}
      ref={focusOnMount}
    >
      <span aria-hidden data-z3-skin="intro-scene" style={{ backgroundImage: style.scene }} />
      <span
        aria-hidden
        data-z3-skin="intro-emblem"
        style={{ backgroundImage: skinEmblemUrl(themeId) ?? undefined }}
      />
      <span data-z3-skin="intro-hero">
        <SkinSprite loops={6} size={208} themeId={themeId} />
      </span>
      <span data-z3-skin="intro-title" style={style.title}>
        {title}
      </span>
      <span data-z3-skin="intro-oath" style={style.saying}>
        {oath}
      </span>
      <Marchers themeId={themeId} durationMs={INTRO_MS} size={72} />
    </div>
  );
}

function SkinParade({ id, themeId, cheer }: { id: number; themeId: string; cheer: string }) {
  const style = skinBannerStyle(themeId);
  if (!style) return null;
  return (
    <div aria-live="polite" data-z3-skin="parade" data-skin-parade={themeId}>
      <span data-z3-skin="parade-cheer" style={style.title}>
        {cheer}
      </span>
      <Marchers
        themeId={themeId}
        durationMs={PARADE_MS}
        size={64}
        onDone={() => endSkinMoment(id)}
      />
    </div>
  );
}

function Marchers({
  themeId,
  durationMs,
  size,
  onDone,
}: {
  themeId: string;
  durationMs: number;
  size: number;
  onDone?: () => void;
}) {
  const cycleMs = SKIN_MARCHERS[themeId]?.cycleMs ?? 500;
  return (
    <span
      aria-hidden
      data-z3-skin="marchers"
      style={{ "--z3-moment-ms": `${durationMs}ms` } as CSSProperties}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) onDone?.();
      }}
    >
      {Array.from({ length: PARADERS }, (_, i) => (
        <SkinSprite
          cast="marcher"
          key={i}
          loops={Math.ceil(durationMs / cycleMs)}
          size={size}
          themeId={themeId}
        />
      ))}
    </span>
  );
}
