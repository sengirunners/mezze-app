/**
 * zm's client definition: settings form, label, and glyph. Browser- and React Native-safe.
 *
 * @module provider-zm/client
 */
import { ProviderDriverKind } from "@t3tools/contracts";
import { defineProviderClient } from "@t3tools/provider-core/client";

import { ZmSettings } from "./settings.ts";

export const zmClient = defineProviderClient({
  driverKind: ProviderDriverKind.make("zm"),
  label: "zm",
  featured: false,
  hasDefaultInstance: false,
  settingsSchema: ZmSettings,
  icon: {
    viewBox: "0 0 24 24",
    fill: { light: "#0F766E", dark: "#5EEAD4" },
    paths: [{ d: "M4 4h16v3.2L9.6 16.8H20V20H4v-3.2L14.4 7.2H4Z" }],
  },
});
