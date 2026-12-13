import { ZM_WS_METHODS } from "@t3tools/zm-client/rpc";
import type { ZmIssueAttachmentUrlsInput } from "@t3tools/zm-client/schema";
import * as Effect from "effect/Effect";

import { AssetSigner } from "../../assets/AssetSigner.ts";
import { signIssueAttachmentUrls } from "./issueAttachments.ts";

/** `zm.issueAttachmentUrls`, which needs T3's asset key (spread beside makeZmWsHandlers). */
export const makeZmIssueAttachmentWsHandlers = Effect.fn("zm.issueAttachments.makeWsHandlers")(
  function* () {
    const signer = yield* AssetSigner;
    return {
      [ZM_WS_METHODS.issueAttachmentUrls]: (input: ZmIssueAttachmentUrlsInput) =>
        signIssueAttachmentUrls(input).pipe(Effect.provideService(AssetSigner, signer)),
    };
  },
);
