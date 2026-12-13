import { RegistryProvider } from "@effect/atom-react";
import { EnvironmentId, ThreadId, TurnItemId, PeerLinkRequestError } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { LinkRequestCard } from "./LinkRequestCard";

const state = vi.hoisted(() => ({ mint: vi.fn(), answer: vi.fn() }));

vi.mock(import("../../state/session"), () => ({
  useEnvironmentScope: (() => true) as never,
  useEnvironmentScopeDenied: (() => false) as never,
  usePreparedConnection: (() => Option.some({})) as never,
}));
vi.mock(import("../../state/peerPairingCode"), () => ({ mintPairingCodeOn: state.mint }));
vi.mock(import("../../state/peerLinks"), async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    peerLinkEnvironment: { answerRequest: { permissionAtom: () => Atom.make(true) } } as never,
    useLinkableMachines: () => [
      {
        environmentId: EnvironmentId.make("box"),
        label: "Box",
        machine: "server",
        urls: ["https://box.example"],
        connected: true,
        connectOnly: false,
        linked: false,
        saved: { enabled: true, connection: { phase: "connected", error: null, traceId: null } },
      },
    ],
  };
});
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: (() => state.answer) as never,
}));
vi.mock(import("./WorkLog"), () => ({ WorkLogRow: () => <></> }));

function setup() {
  state.mint
    .mockReset()
    .mockResolvedValueOnce(Result.succeed("first-code"))
    .mockResolvedValueOnce(Result.succeed("fresh-code"));
  state.answer
    .mockReset()
    .mockResolvedValueOnce(
      AsyncResult.fail(
        new PeerLinkRequestError({
          reason: "link_failed",
          failure: "The machine is unreachable.",
        }),
      ),
    )
    .mockResolvedValueOnce(AsyncResult.success(undefined));
}

it("keeps minting available after a server failure and retries with a fresh code", async () => {
  setup();
  await using screen = await render(
    <RegistryProvider>
      <LinkRequestCard
        environmentId={EnvironmentId.make("local")}
        visibility="local"
        item={{
          id: TurnItemId.make("link-request"),
          threadId: ThreadId.make("thread"),
          type: "link_request",
          environmentId: EnvironmentId.make("box"),
          label: "Box",
          reason: "Manage its threads",
          linkStatus: "pending",
          status: "waiting",
          ordinal: 0,
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          title: null,
          startedAt: null,
          completedAt: null,
          updatedAt: DateTime.makeUnsafe("2026-01-01T00:00:00Z"),
        }}
      />
    </RegistryProvider>,
  );
  await screen.getByRole("button", { name: "Review link…" }).click();
  await page.getByRole("button", { name: "Link", exact: true }).click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("The machine is unreachable.");
  await expect
    .element(page.getByRole("textbox", { name: "Pairing code", exact: true }))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: "Link", exact: true }).click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(state.answer.mock.calls.map(([call]) => call.input.answer.pairingCode)).toEqual([
    "first-code",
    "fresh-code",
  ]);
});
