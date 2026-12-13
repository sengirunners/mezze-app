// oxlint-disable effecttsgo/global-console -- a one-line CLI for shell scripts, outside Effect.
// Prints the phone app's bundle id and deep-link scheme for one build, space separated:
//   node packages/zm-brand/src/mobile-id.ts [development|preview|production]
import { mobileIdentity } from "./mobile.ts";

const variant = process.argv[2] ?? "development";
if (variant !== "development" && variant !== "preview" && variant !== "production") {
  console.error(`mobile-id: unknown variant ${JSON.stringify(variant)}`);
  process.exit(2);
}
const { bundleId, scheme } = mobileIdentity(variant);
process.stdout.write(`${bundleId} ${scheme}\n`);
