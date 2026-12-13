import type { ZmConnectionMeter } from "@t3tools/zm-client/connections";

/**
 * A meter's bar as percentages of total. Used plus reserved may pass total (overcommit): the bar
 * fills, used first, and `over` says so.
 */
export function meterParts(meter: ZmConnectionMeter) {
  const total = meter.total > 0 ? meter.total : 1;
  const used = Math.min(100, Math.max(0, (meter.used / total) * 100));
  const reserved = Math.min(100 - used, Math.max(0, (meter.reserved / total) * 100));
  const load = (meter.used + meter.reserved) / total;
  return { used, reserved, high: load >= 0.9, over: load > 1 };
}
