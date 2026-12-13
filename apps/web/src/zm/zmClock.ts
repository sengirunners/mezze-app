import { useNowMinute } from "~/hooks/useNowMinute";

/** Epoch ms floored to the minute, advancing each wall-clock minute (`minuteTick` is UTC). */
export function useNowMinuteMs(): number {
  return Date.parse(`${useNowMinute()}:00Z`);
}
