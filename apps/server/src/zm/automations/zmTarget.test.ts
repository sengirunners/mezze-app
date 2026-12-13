import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";

import { zmSelectionFor, zmTargetMachine } from "./zmTarget.ts";

const settings = {
  providerInstances: {
    [ProviderInstanceId.make("zm-dev05")]: {
      driver: "zm",
      enabled: true,
      config: { enabled: true, machine: "dev-05" },
    },
  },
  projectSettingsOverrides: {},
} as never;

const pick = (instanceId: string, model: string) =>
  zmSelectionFor({
    selection: { instanceId: ProviderInstanceId.make(instanceId), model },
    machine: "dev-05",
    projectId: null,
    settings,
  });

it("maps the file's engine onto the machine's zm instance", () => {
  assert.equal(zmTargetMachine("zm:dev-05"), "dev-05");
  assert.isNull(zmTargetMachine("run:box"));
  assert.deepEqual(pick("claudeAgent", "claude-opus-5-5"), {
    ok: true,
    selection: { instanceId: ProviderInstanceId.make("zm-dev05"), model: "claude:claude-opus-5-5" },
  });
  assert.deepEqual(pick("zm-dev05", "claude:haiku"), {
    ok: true,
    selection: { instanceId: ProviderInstanceId.make("zm-dev05"), model: "claude:haiku" },
  });
  assert.isFalse(pick("cursor", "auto").ok);
  const twice = zmSelectionFor({
    selection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
    machine: "dev-05",
    projectId: null,
    settings: {
      providerInstances: {
        a: { driver: "zm", enabled: true, config: { enabled: true, machine: "dev-05" } },
        b: { driver: "zm", enabled: true, config: { enabled: true, machine: "dev-05" } },
      },
      projectSettingsOverrides: {},
    } as never,
  });
  assert.deepInclude(twice, { ok: false });
});
