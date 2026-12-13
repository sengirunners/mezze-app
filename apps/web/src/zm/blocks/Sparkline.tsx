import { type SeriesPoint, plotSeries } from "@t3tools/zm-client/deskBlocks";

const WIDTH = 96;
const HEIGHT = 28;

/** A stat's history as one line. Script-free SVG, so it also renders in a sandboxed snapshot. */
export function Sparkline(props: { points: ReadonlyArray<SeriesPoint>; label: string }) {
  if (props.points.length < 2) return null;
  const plotted = plotSeries(props.points, { width: WIDTH, height: HEIGHT });
  const last = plotted.at(-1);
  return (
    <svg
      role="img"
      aria-label={props.label}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      width={WIDTH}
      height={HEIGHT}
      className="shrink-0 text-muted-foreground"
    >
      <polyline
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinejoin="round"
        strokeLinecap="round"
        points={plotted.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ")}
      />
      {last === undefined ? null : <circle cx={last.x} cy={last.y} r={2} fill="currentColor" />}
    </svg>
  );
}
