import { useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";

import "./skinStage.css";

const CONFETTI: Readonly<Record<string, ReadonlyArray<readonly [glyph: string, color: string]>>> = {
  commune: [
    ["★", "#ffd23f"],
    ["★", "#e0301e"],
    ["⚑", "#e0301e"],
  ],
  coop: [
    ["●", "#e5383b"],
    ["●", "#52b788"],
    ["♥", "#e5383b"],
  ],
  chicago: [
    ["$", "#2e7d32"],
    ["¢", "#b8860b"],
    ["▲", "#2e7d32"],
  ],
  desert: [
    ["✦", "#ff7a1a"],
    ["•", "#e3a857"],
    ["◆", "#c4823a"],
  ],
  presbyterian: [
    ["✝", "#e1b12c"],
    ["✦", "#b692f6"],
  ],
};

const PIECES = 18;

export interface ConfettiBurst {
  readonly id: number;
  readonly themeId: string;
  readonly x: number;
  readonly y: number;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  );
}

/** A one-shot burst of the skin's glyphs from a point; unmounts itself when the last piece lands. */
export function useSkinConfetti() {
  const [bursts, setBursts] = useState<ReadonlyArray<ConfettiBurst>>([]);
  const fire = (themeId: string, rect: DOMRect) => {
    if (!CONFETTI[themeId] || prefersReducedMotion()) return;
    const burst = {
      id: Date.now(),
      themeId,
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    };
    setBursts((current) => [...current, burst]);
  };
  const done = (id: number) => setBursts((current) => current.filter((burst) => burst.id !== id));
  const node =
    bursts.length === 0 || typeof document === "undefined"
      ? null
      : createPortal(
          bursts.map((burst) => (
            <Burst key={burst.id} burst={burst} onDone={() => done(burst.id)} />
          )),
          document.body,
        );
  return { fire, node };
}

function Burst({ burst, onDone }: { burst: ConfettiBurst; onDone: () => void }) {
  const glyphs = CONFETTI[burst.themeId] ?? [];
  return Array.from({ length: PIECES }, (_, i) => {
    const [glyph, color] = glyphs[i % glyphs.length]!;
    const angle = (i / PIECES) * Math.PI * 2 + (i % 3) * 0.2;
    const distance = 46 + (i % 4) * 18;
    const style = {
      left: burst.x,
      top: burst.y,
      color,
      "--dx": `${Math.round(Math.cos(angle) * distance)}px`,
      "--dy": `${Math.round(Math.sin(angle) * distance - 18)}px`,
      "--rot": `${(i % 2 === 0 ? 1 : -1) * (90 + i * 20)}deg`,
    } as CSSProperties;
    return (
      <span
        aria-hidden
        data-z3-skin="confetti"
        key={i}
        style={style}
        onAnimationEnd={i === PIECES - 1 ? onDone : undefined}
      >
        {glyph}
      </span>
    );
  });
}
