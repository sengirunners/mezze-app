import type { ZmCloudEnvironmentList, ZmCloudReach } from "@t3tools/zm-client/automations";

export type CloudComputeTone = "ok" | "warn" | "unknown";

export interface CloudComputeRow {
  readonly key: string;
  readonly adapter: string;
  readonly label: string;
  readonly detail: string;
  readonly tone: CloudComputeTone;
  /** The full words behind a shortened label or detail. */
  readonly title?: string;
}

type ReachLogin = ZmCloudReach["logins"][number];

/** The server's own login, named for the product that signs in with it. */
const SERVER_LOGINS: Readonly<Record<string, string>> = {
  "claude-cloud": "this server's Claude login",
  "codex-cloud": "this server's Codex login",
};

const sameLogin = (a: string | null, b: string | null) => a === b;

/**
 * Compute's cloud rows: each saved environment with whether its login's last listing still names
 * it, then what each login can reach that nobody saved, then logins whose listing failed or found
 * none. Without `reach` (an older server), a saved environment is only checked for its login.
 */
export function cloudComputeRows(
  list: ZmCloudEnvironmentList | null | undefined,
  reach: ZmCloudReach | null | undefined,
): ReadonlyArray<CloudComputeRow> {
  const saved = list?.environments ?? [];
  const logins = reach?.logins ?? [];
  const loginOf = (target: string, login: string | null) =>
    logins.find((entry) => entry.target === target && sameLogin(entry.login, login));
  const rows: Array<CloudComputeRow> = [];

  for (const environment of saved) {
    const listed = loginOf(environment.adapter, environment.login);
    const named =
      environment.login === null
        ? null
        : list?.adapters
            .find((adapter) => adapter.target === environment.adapter)
            ?.logins.find((entry) => entry.id === environment.login);
    const base = { key: `saved:${environment.name}`, adapter: environment.adapter };
    if (environment.login !== null && named === undefined) {
      rows.push({
        ...base,
        label: environment.label,
        detail: "its login is not on this server",
        tone: "warn",
      });
      continue;
    }
    const loginLabel =
      named?.label ?? listed?.label ?? SERVER_LOGINS[environment.adapter] ?? "this server's login";
    if (listed === undefined) {
      rows.push({ ...base, label: environment.label, detail: loginLabel, tone: "ok" });
      continue;
    }
    if (listed.checkedAt === null) {
      rows.push({
        ...base,
        label: environment.label,
        detail: `${loginLabel} · checking`,
        tone: "unknown",
      });
      continue;
    }
    if (listed.error !== null) {
      rows.push({
        ...base,
        label: environment.label,
        detail: `${loginLabel} · could not check`,
        tone: "unknown",
        title: listed.error,
      });
      continue;
    }
    if (environment.environmentId === null) {
      rows.push({
        ...base,
        label: environment.label,
        detail: `${loginLabel} · its default`,
        tone: "ok",
      });
      continue;
    }
    const reachable = listed.environments.some(
      (entry) => entry.environmentId === environment.environmentId,
    );
    rows.push(
      reachable
        ? { ...base, label: environment.label, detail: loginLabel, tone: "ok" }
        : {
            ...base,
            label: environment.label,
            detail: "no longer listed",
            tone: "warn",
            title: `${loginLabel} no longer lists this environment.`,
          },
    );
  }

  const isSaved = (login: ReachLogin, environmentId: string) =>
    saved.some(
      (environment) =>
        environment.adapter === login.target &&
        sameLogin(environment.login, login.login) &&
        environment.environmentId === environmentId,
    );
  for (const login of logins) {
    const loginKey = `${login.target}:${login.login ?? ""}`;
    const unsaved = login.environments.filter((entry) => !isSaved(login, entry.environmentId));
    for (const entry of unsaved) {
      rows.push({
        key: `reach:${loginKey}:${entry.environmentId}`,
        adapter: login.target,
        label: entry.name,
        detail: login.label,
        tone: "ok",
      });
    }
    if (login.error !== null) {
      rows.push({
        key: `error:${loginKey}`,
        adapter: login.target,
        label: login.error,
        detail: login.label,
        tone: "warn",
        title: login.error,
      });
    } else if (login.checkedAt === null && login.environments.length === 0) {
      rows.push({
        key: `checking:${loginKey}`,
        adapter: login.target,
        label: "Listing environments",
        detail: login.label,
        tone: "unknown",
      });
    } else if (
      login.error === null &&
      login.environments.length === 0 &&
      !saved.some(
        (environment) =>
          environment.adapter === login.target && sameLogin(environment.login, login.login),
      )
    ) {
      rows.push({
        key: `none:${loginKey}`,
        adapter: login.target,
        label: "No cloud environments",
        detail: login.label,
        tone: "unknown",
      });
    }
  }
  return rows;
}
