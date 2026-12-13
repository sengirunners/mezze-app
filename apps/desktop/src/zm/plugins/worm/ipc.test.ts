import { describe, expect, it } from "vite-plus/test";

import { isWalkError, parseWalkLine } from "./ipc.ts";

describe("worm walk status lines", () => {
  it("reads Worm's walk status and errors and ignores anything else", () => {
    const ready = parseWalkLine(
      '{"schemaVersion":1,"id":"r1","mode":"worm","topic":"Checkout","state":"ready","step":" Walk ready. ","folder":"/w/2026-11-06_10-00-Checkout-x","error":null,"updatedAtMs":1}',
    );
    expect(ready).toEqual({
      id: "r1",
      state: "ready",
      step: "Walk ready.",
      folder: "/w/2026-11-06_10-00-Checkout-x",
      error: null,
    });
    expect(ready && isWalkError(ready)).toBe(false);

    expect(
      parseWalkLine('{"id":"r1","state":"failed","step":"No mic","folder":null,"error":"No mic"}'),
    ).toEqual({ id: "r1", state: "failed", step: "No mic", folder: null, error: "No mic" });

    const error = parseWalkLine('{"error":"The app did not answer."}');
    expect(error).toEqual({ error: "The app did not answer." });
    expect(error && isWalkError(error)).toBe(true);

    expect(parseWalkLine('{"state":"studio"}')).toBeNull();
    expect(parseWalkLine('{"ev":"ready","dir":"/w"}')).toBeNull();
    expect(parseWalkLine("recording: Recording")).toBeNull();
  });
});
