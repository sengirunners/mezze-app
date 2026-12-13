import {
  AuthAccessWriteScope,
  AuthStandardClientScopes,
  type AdvertisedEndpoint,
  type EnvironmentId,
} from "@t3tools/contracts";
import { setPairingTokenOnUrl } from "@t3tools/shared/remote";
import { QrCodeIcon } from "lucide-react";
import { useState } from "react";

import { SettingsRow } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/components/ui/popover";
import { QRCodeSvg } from "~/components/ui/qr-code";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { authEnvironment } from "~/state/auth";
import { readEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { ZM_PHONE_DECISIONS_PATH } from "./ZmPhoneDecisions";

/** `https://<mac>.ts.net/decisions`, plus the one-time pairing token when there is one. */
function phoneDecisionsUrl(baseUrl: string, credential?: string): string {
  const url = new URL(ZM_PHONE_DECISIONS_PATH, baseUrl);
  return (credential ? setPairingTokenOnUrl(url, credential) : url).toString();
}

/**
 * Settings > Connections: a QR the iPhone camera opens as Decisions, already paired. It rides the
 * Tailscale HTTPS row above (iOS installs home-screen apps only from HTTPS origins) and mints a
 * one-time pairing link like Create link does, so it shows and revokes with the others.
 */
export function ZmPhoneDecisionsRow(props: {
  readonly environmentId: EnvironmentId | null;
  readonly endpoint: AdvertisedEndpoint | null;
}) {
  const { environmentId, endpoint } = props;
  const createPairingCredential = useAtomCommand(authEnvironment.createPairingCredential, {
    reportFailure: false,
  });
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const ready = endpoint?.status === "available" && environmentId !== null;
  if (!ready) {
    return (
      <SettingsRow
        title="Decisions on your phone"
        description="Turn on Network access and Tailscale HTTPS above, then scan a code here to open Decisions on your iPhone."
      />
    );
  }
  const plain = phoneDecisionsUrl(endpoint.httpBaseUrl);

  const showCode = async () => {
    if (!readEnvironmentScope(environmentId, AuthAccessWriteScope)) {
      setError("This connection can't pair new devices.");
      return;
    }
    setCreating(true);
    setError(null);
    const result = await createPairingCredential({
      environmentId,
      input: {
        label: "Phone: Decisions",
        scopes: AuthStandardClientScopes.filter((scope) =>
          readEnvironmentScope(environmentId, scope),
        ),
      },
    });
    setCreating(false);
    if (result._tag === "Success") {
      setLink(phoneDecisionsUrl(endpoint.httpBaseUrl, result.value.credential));
    } else {
      setError("Couldn't make a pairing code. Try again.");
    }
  };

  return (
    <SettingsRow
      title="Decisions on your phone"
      description={plain}
      status={error ? <span className="block text-destructive">{error}</span> : null}
      control={
        <Popover
          onOpenChange={(open) => {
            if (open) void showCode();
            else setLink(null);
          }}
        >
          <PopoverTrigger render={<Button size="sm" variant="outline" />}>
            <QrCodeIcon />
            Show QR
          </PopoverTrigger>
          <PopoverPopup align="end">
            <div className="flex max-w-60 flex-col items-center gap-3">
              <PopoverTitle>Decisions on your iPhone</PopoverTitle>
              {link ? (
                <>
                  <div className="rounded-lg bg-white p-1.5">
                    <QRCodeSvg
                      value={link}
                      size={168}
                      level="M"
                      marginSize={1}
                      title="Decisions link. Scan to open on your phone"
                    />
                  </div>
                  <p className="text-center text-xs text-muted-foreground">
                    Scan with the iPhone camera. In Safari, tap Share, then Add to Home Screen. The
                    code works once.
                  </p>
                  <Button size="xs" variant="ghost" onClick={() => copyToClipboard(link)}>
                    {isCopied ? "Copied" : "Copy link"}
                  </Button>
                </>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {creating ? "Making a code…" : (error ?? "")}
                </p>
              )}
            </div>
          </PopoverPopup>
        </Popover>
      }
    />
  );
}
