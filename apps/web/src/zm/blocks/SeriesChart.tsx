import { type SeriesBlock, plotSeries } from "@t3tools/zm-client/deskBlocks";

import { formatDay, withUnit } from "./format";

const WIDTH = 320;
const HEIGHT = 96;
const PAD = 4;

/** A line or bar chart. Stretches to its card; strokes stay one pixel wide when it does. */
export function SeriesChart(props: { block: SeriesBlock }) {
  const { block } = props;
  const { points, unit } = block;
  const first = points[0];
  const last = points.at(-1);
  if (first === undefined || last === undefined) {
    return <p className="text-muted-foreground text-sm">No readings yet.</p>;
  }
  const values = points.map((point) => point.v);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const plotted = plotSeries(points, { width: WIDTH, height: HEIGHT, pad: PAD });
  const bars = block.chart === "bar";
  const slot = (WIDTH - PAD * 2) / points.length;
  const label = `${block.title}: ${points.length} readings from ${withUnit(first.v, unit)} to ${withUnit(last.v, unit)}`;
  return (
    <div className="flex flex-col gap-1">
      <svg
        role="img"
        aria-label={label}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="none"
        className="h-24 w-full text-info"
      >
        {bars ? (
          points.map((point, index) => {
            // Bars grow from a zero line, up for a positive value and down for a negative one.
            const inner = HEIGHT - PAD * 2;
            const floor = Math.min(low, 0) / 2;
            const range = Math.max(high, 0) / 2 - floor;
            const zeroY = PAD + (range === 0 ? inner : (1 - (0 - floor) / range) * inner);
            const valueY =
              PAD + (range === 0 ? inner : (1 - (point.v / 2 - floor) / range) * inner);
            return (
              <rect
                // oxlint-disable-next-line react/no-array-index-key -- two readings may share a time
                key={index}
                x={PAD + index * slot + slot * 0.15}
                y={Math.min(zeroY, valueY)}
                width={slot * 0.7}
                height={Math.abs(zeroY - valueY)}
                fill="currentColor"
                fillOpacity={index === points.length - 1 ? 1 : 0.55}
              >
                <title>{`${formatDay(point.t)}: ${withUnit(point.v, unit)}`}</title>
              </rect>
            );
          })
        ) : (
          <polyline
            fill="none"
            stroke="currentColor"
            strokeWidth={1.5}
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
            points={plotted.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ")}
          />
        )}
      </svg>
      <div className="flex justify-between text-muted-foreground text-xs tabular-nums">
        <span>{formatDay(first.t)}</span>
        <span>
          {withUnit(low, unit)} to {withUnit(high, unit)}
        </span>
        <span>{formatDay(last.t)}</span>
      </div>
    </div>
  );
}
