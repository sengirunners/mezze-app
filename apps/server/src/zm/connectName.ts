import { hasCloudPublicConfig } from "../cloud/publicConfig.ts";

/**
 * What the `t3` CLI calls T3's hosted tunnel, or null in a build without its public config (every
 * Z3 build: packages/zm-brand/src/hosted.ts). CLI text outside the Connect commands reads this
 * instead of spelling the name, so with hosted services off it never says it (zm-eakh.53.58).
 */
export const connectName: string | null = hasCloudPublicConfig ? "T3 Connect" : null;
