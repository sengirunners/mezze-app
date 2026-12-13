import { isLiveToken, type ZmAccess, type ZmAccessRevokeInput } from "@t3tools/zm-client/access";

import { formatRelativeTimeLabel } from "~/timestampFormat";

export interface ZmAccessRow {
  readonly key: string;
  readonly title: string;
  readonly detail: string;
  /** What this kind of row is and when to touch it; set on the first row of each kind only. */
  readonly hint?: string;
  readonly revoke: ZmAccessRevokeInput;
  readonly action: string;
}

const where = (project: string | undefined, area: string | undefined) =>
  project ? (area ? `${project}/${area}` : project) : "every project";

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** Live tokens, every approver and invites still waiting: the ways in, newest first. */
export function zmAccessRows(access: ZmAccess, now: number) {
  const tokens: ZmAccessRow[] = access.tokens
    .filter((token) => isLiveToken(token, now))
    .map((token) => ({
      key: `token:${token.id}`,
      title: `${token.identity} · ${token.role}`,
      detail: [
        `Token for ${where(token.project, token.area)}`,
        token.machine ? `from ${token.machine}` : null,
        token.note || null,
        token.last_used ? `used ${formatRelativeTimeLabel(token.last_used, now)}` : "never used",
      ]
        .filter((bit): bit is string => bit !== null)
        .join(" · "),
      revoke: { kind: "token", id: token.id },
      action: "Revoke",
    }));
  const approvers: ZmAccessRow[] = access.approvers.map((approver) => ({
    key: `approver:${approver.name}`,
    title: approver.name,
    detail: [
      approver.state === "active" ? "Approver" : `Approver, ${approver.state}`,
      approver.daemon ? `paired on ${approver.daemon}` : null,
      approver.node_name ?? approver.key ?? null,
      approver.paired ? `paired ${formatRelativeTimeLabel(approver.paired, now)}` : null,
    ]
      .filter((bit): bit is string => bit !== null)
      .join(" · "),
    revoke: { kind: "approver", id: approver.name },
    action: "Remove",
  }));
  const invites: ZmAccessRow[] = access.invites
    .filter((invite) => invite.state === "live")
    .map((invite) => ({
      key: `invite:${invite.id}`,
      title: `${invite.as} · ${invite.role}`,
      detail: `Invite to ${where(invite.project, invite.area)} · expires ${formatRelativeTimeLabel(invite.expires, now)}`,
      revoke: { kind: "invite", id: invite.id },
      action: "Remove",
    }));
  const summary =
    tokens.length + approvers.length + invites.length === 0
      ? "Nobody else"
      : [
          tokens.length ? plural(tokens.length, "token") : null,
          approvers.length ? plural(approvers.length, "approver") : null,
          invites.length ? plural(invites.length, "invite") : null,
        ]
          .filter((bit): bit is string => bit !== null)
          .join(" · ");
  const withHint = (rows: ZmAccessRow[], hint: string) =>
    rows.map((row, index) => (index === 0 ? { ...row, hint } : row));
  return {
    rows: [
      ...withHint(
        tokens,
        "A token is a key that lets a person, machine or script reach zm. Revoke it if it's no longer used or you don't know what it is.",
      ),
      ...withHint(
        approvers,
        "An approver is a phone or device that can tap Confirm on asks. Remove it if the phone is lost or no longer yours.",
      ),
      ...withHint(
        invites,
        "An invite is a link someone can use once to join. Remove it if you sent it by mistake.",
      ),
    ],
    summary,
  };
}
