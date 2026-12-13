/**
 * zm instance settings. Shared by the server driver and the client settings form, so it holds
 * only browser-safe schema code.
 *
 * @module provider-zm/settings
 */
import { CustomModelSetting, makeProviderSettingsSchema, TrimmedString } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const ZmSettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(false)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    zmHome: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "zm home",
        description:
          "Directory of the zm daemon to drive (its zm.sock). Empty uses $ZM_HOME, else ~/.zm.",
        providerSettingsForm: { placeholder: "~/.zm", clearWhenEmpty: "omit" },
      }),
    ),
    machine: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Machine",
        description:
          "Another zm machine of the project's team to start sessions on, through its authority. Empty starts them on this machine.",
        providerSettingsForm: { placeholder: "dev-05", clearWhenEmpty: "omit" },
      }),
    ),
    approvals: Schema.Literals(["ask", "never"]).pipe(
      Schema.withDecodingDefault(Effect.succeed("ask")),
      Schema.annotateKey({
        title: "Approvals",
        description:
          "Ask shows each approval in the thread. Never declines whatever the agent's own settings would ask about, in every thread of this provider: use it on a provider kept for automations nobody watches.",
        providerSettingsForm: {
          control: "select",
          options: [
            { value: "ask", label: "Ask" },
            { value: "never", label: "Never (unattended)" },
          ],
          clearWhenEmpty: "omit",
        },
      }),
    ),
    tools: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Tools",
        description:
          "Tools the agent runs without asking, comma-separated. Pair with Approvals Never so unattended runs can act. Applies to new sessions; needs a zm that takes tool grants.",
        providerSettingsForm: {
          placeholder: "Bash, Read, Edit, Write, Glob, Grep",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    customModels: Schema.Array(CustomModelSetting).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: ["zmHome", "machine", "approvals", "tools"],
  },
);
export type ZmSettings = typeof ZmSettings.Type;
