import type { EnvironmentId } from "@t3tools/contracts";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { useEffect, useState } from "react";
import { Linking } from "react-native";

import { useAtomCommand } from "../state/use-atom-command";
import { zmPushRegister } from "./state";

// Expo push needs the app's EAS project; a build without one cannot be pushed to.
const projectId: unknown = Constants.expoConfig?.extra?.eas?.projectId;

export type ZmPushState = "unavailable" | "checking" | "ask" | "denied" | "on";

let tokenRequest: Promise<string | null> | null = null;
const expoPushToken = () =>
  (tokenRequest ??= Notifications.getExpoPushTokenAsync({ projectId: String(projectId) }).then(
    (token) => token.data,
    () => {
      tokenRequest = null;
      return null;
    },
  ));

// Registering is idempotent on the server: again only when a Mac's role as card sender changes.
const registered = new Map<EnvironmentId, boolean>();

/**
 * Whether this phone gets a notification for each new decision, and the one action that turns
 * it on. Once the system permission is granted the phone registers with every Z3 it shows; only
 * `sender` (Home's base Mac, `zmAllDecisions`) sends card notifications, since every Mac sees the
 * same cards. Until a Mac has answered as a Z3 there is no sender, and nothing registers.
 */
export function useZmPush(
  environmentIds: ReadonlyArray<EnvironmentId>,
  sender: EnvironmentId | undefined,
) {
  const register = useAtomCommand(zmPushRegister, { label: "push register", reportFailure: false });
  const [permission, setPermission] = useState<"checking" | "granted" | "ask" | "denied">(
    "checking",
  );
  const environmentKey = environmentIds.join(",");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the OS notification permission
  useEffect(() => {
    if (typeof projectId !== "string") return;
    let live = true;
    void Notifications.getPermissionsAsync().then(
      (status) => {
        if (live) setPermission(status.granted ? "granted" : status.canAskAgain ? "ask" : "denied");
      },
      () => {
        if (live) setPermission("denied");
      },
    );
    return () => {
      live = false;
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands this phone's push token to each Z3 server
  useEffect(() => {
    if (permission !== "granted" || sender === undefined) return;
    for (const environmentId of environmentKey.split(",").filter(Boolean) as EnvironmentId[]) {
      const asks = environmentId === sender;
      if (registered.get(environmentId) === asks) continue;
      registered.set(environmentId, asks);
      void expoPushToken().then(async (token) => {
        const result = token
          ? await register({ environmentId, input: { token, environmentId, asks } })
          : null;
        if (result?._tag !== "Success" && registered.get(environmentId) === asks)
          registered.delete(environmentId);
      });
    }
  }, [permission, environmentKey, sender, register]);

  const state: ZmPushState =
    typeof projectId !== "string" ? "unavailable" : permission === "granted" ? "on" : permission;

  return {
    state,
    turnOn: async () => {
      const status = await Notifications.requestPermissionsAsync({
        ios: { allowAlert: true, allowBadge: true, allowSound: true },
      });
      setPermission(status.granted ? "granted" : "denied");
    },
    openSettings: () => void Linking.openSettings(),
  };
}
