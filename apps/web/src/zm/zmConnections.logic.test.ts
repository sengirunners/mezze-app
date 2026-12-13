import { describe, expect, it } from "vite-plus/test";

import { meterParts } from "./zmConnections.logic";

const meter = (used: number, reserved: number, total: number) => ({
  key: "m",
  label: "Cores",
  used,
  reserved,
  total,
  unit: "cores",
  account: "a",
});

describe("meterParts", () => {
  it("splits used and reserved out of total", () => {
    expect(meterParts(meter(2, 2, 8))).toEqual({
      used: 25,
      reserved: 25,
      high: false,
      over: false,
    });
  });
  it("warns near full and clamps an overcommitted pool", () => {
    expect(meterParts(meter(7, 0.5, 8)).high).toBe(true);
    expect(meterParts(meter(10, 6, 8))).toEqual({ used: 100, reserved: 0, high: true, over: true });
    expect(meterParts(meter(4, 10, 8))).toEqual({ used: 50, reserved: 50, high: true, over: true });
  });
});
