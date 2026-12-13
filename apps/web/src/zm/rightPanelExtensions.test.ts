import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { useClosedViewStore } from "../closedViewStore";
import { reopenClosedView } from "../reopenClosedView";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../rightPanelStore";
import {
  extensionSurfaceActions,
  extensionSurfaceTitle,
  keyedExtensionId,
} from "./rightPanelExtensions";

const ref = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-zm"));
const activeSurface = () =>
  selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, ref);

// Guards the upstream seams an extension surface relies on: persistence and reopen.
describe("right panel extension surfaces", () => {
  it("survive a reload and reopen after close", async () => {
    useClosedViewStore.setState({ entries: [] });
    useRightPanelStore.setState(useRightPanelStore.getInitialState());
    const store = useRightPanelStore.getState();

    store.openExtension(ref, "zm-agents");
    expect(activeSurface()).toEqual({
      id: "ext:zm-agents",
      kind: "extension",
      extensionId: "zm-agents",
    });

    const { storage, name } = useRightPanelStore.persist.getOptions();
    const saved = await storage!.getItem(name!);
    useRightPanelStore.setState(useRightPanelStore.getInitialState());
    await storage!.setItem(name!, saved!);
    await useRightPanelStore.persist.rehydrate();
    expect(activeSurface()?.id).toBe("ext:zm-agents");

    store.closeSurface(ref, "ext:zm-agents");
    expect(activeSurface()).toBeNull();
    await reopenClosedView(useClosedViewStore.getState().entries[0]!, {
      workspaceAvailable: true,
      openPreview: () => {
        throw new Error("An extension tab must not create a browser session");
      },
    });
    expect(activeSurface()?.id).toBe("ext:zm-agents");
  });

  it("open one tab per keyed record, titled by its key and kept out of the menu", () => {
    useRightPanelStore.setState(useRightPanelStore.getInitialState());
    const store = useRightPanelStore.getState();
    store.openExtension(ref, keyedExtensionId("zm-issue", "zm-1"));
    store.openExtension(ref, keyedExtensionId("zm-issue", "zm-2"));
    store.openExtension(ref, keyedExtensionId("zm-issue", "zm-1"));
    const surfaces = useRightPanelStore.getState().byThreadKey;
    const tabs = Object.values(surfaces)[0]!.surfaces.filter((s) => s.kind === "extension");
    expect(tabs.map((tab) => tab.id)).toEqual(["ext:zm-issue/zm-1", "ext:zm-issue/zm-2"]);
    expect(activeSurface()?.id).toBe("ext:zm-issue/zm-1");
    expect(tabs.map((tab) => tab.kind === "extension" && extensionSurfaceTitle(tab))).toEqual([
      "zm-1",
      "zm-2",
    ]);
    // The owners ruled: these seven rows, and nothing else of zm's, in the menu.
    expect(extensionSurfaceActions(() => {}).map((action) => action.label)).toEqual([
      "Decisions",
      "Issues",
      "Agents",
      "Compute",
      "Team chat",
      "Automations",
      "Settings",
    ]);
  });
});
