/**
 * zm's server entry: the driver the server registers.
 *
 * @module provider-zm/server
 */
export { ZmDriver, type ZmDriverEnv } from "./server/driver.ts";
export {
  attachedAddress as zmAttachedAddress,
  type ZmSafeOutputCaps,
  ZmSafeOutputs,
  zmAttachedSessionRef,
} from "./server/adapter.ts";
export { parseZmModel, ZM_DRIVER_KIND } from "./server/models.ts";
