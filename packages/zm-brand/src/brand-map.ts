import {
  type DecodedSourceMap,
  decodedMappings,
  encodedMappings,
  presortedDecodedMap,
  type TraceMap,
} from "@jridgewell/trace-mapping";

/** Replacement spans never cross a newline. Both positions count JS UTF-16 code units. */
export class BrandEdits {
  private readonly spans: Array<{ before: number; after: number; removed: number; added: number }> =
    [];
  private delta = 0;

  record = (start: number, end: number, replacement: string) => {
    const removed = end - start;
    const added = replacement.length;
    this.spans.push({ before: start, after: start + this.delta, removed, added });
    this.delta += added - removed;
  };

  /** Source-map segments arrive in order. Anchor the inside of a new name to its old start. */
  private translate(direction: "before" | "after") {
    let index = 0;
    let shift = 0;
    return (offset: number) => {
      while (index < this.spans.length) {
        const span = this.spans[index]!;
        const start = span[direction];
        if (offset < start) break;
        const length = direction === "before" ? span.removed : span.added;
        if (offset < start + length) return start + shift;
        shift += direction === "before" ? span.added - span.removed : span.removed - span.added;
        index++;
      }
      return offset + shift;
    };
  }

  /** Vite composes this module map with later transforms. */
  moduleMap(file: string, original: string, generated: string) {
    const originalOffset = this.translate("after");
    const lines: DecodedSourceMap["mappings"] = [];
    let start = 0;
    for (const line of generated.split("\n")) {
      const sourceStart = originalOffset(start);
      const segments: DecodedSourceMap["mappings"][number] = [];
      for (let column = 0; column < line.length; column++) {
        segments.push([column, 0, lines.length, originalOffset(start + column) - sourceStart]);
      }
      lines.push(segments);
      start += line.length + 1;
    }
    const map = { version: 3 as const, names: [], sources: [file], sourcesContent: [original] };
    return { ...map, mappings: encodedMappings(presortedDecodedMap({ ...map, mappings: lines })) };
  }

  /** Desktop bundles already have a map. Only the generated columns move. */
  bundleMappings(map: TraceMap, starts: readonly number[]) {
    const generatedOffset = this.translate("before");
    const lines: DecodedSourceMap["mappings"] = decodedMappings(map).map((segments, line) => {
      const start = starts[line];
      if (start === undefined) return segments;
      const generatedStart = generatedOffset(start);
      const moved: DecodedSourceMap["mappings"][number] = [];
      for (const segment of segments) {
        const column = generatedOffset(start + segment[0]) - generatedStart;
        if (moved.at(-1)?.[0] === column) continue;
        const next: typeof segment = [...segment];
        next[0] = column;
        moved.push(next);
      }
      return moved;
    });
    return encodedMappings(
      presortedDecodedMap({ version: 3, sources: map.sources, names: map.names, mappings: lines }),
    );
  }
}
