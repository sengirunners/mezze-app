import * as Schema from "effect/Schema";

/**
 * ChatGPT (Codex) logins in the accounts popover (zm-wzkm). Each extra login is its own CODEX_HOME
 * under `~/.codex-accounts/<id>/`; `default` is Codex's own `~/.codex`. New Codex sessions Z3
 * starts use the active one; running sessions keep theirs. No token ever crosses the wire.
 */

/** `default` or a folder name under `~/.codex-accounts`. */
export const CodexAccountId = Schema.String.check(
  Schema.isPattern(/^(default|[A-Za-z0-9_-]{1,64})$/),
);

const CodexUsageWindow = Schema.Struct({
  pct: Schema.Number,
  /** ISO time, like claude-swap's. */
  resetsAt: Schema.optionalKey(Schema.String),
});

export const CodexAccount = Schema.Struct({
  id: CodexAccountId,
  email: Schema.optionalKey(Schema.String),
  plan: Schema.optionalKey(Schema.String),
  active: Schema.Boolean,
  /** Whether the folder holds an `auth.json`; the server only checks that it exists. */
  signedIn: Schema.Boolean,
  fiveHour: Schema.optionalKey(CodexUsageWindow),
  weekly: Schema.optionalKey(CodexUsageWindow),
  /** Why the meters are missing, when Codex could not answer. */
  usageError: Schema.optionalKey(Schema.String),
  /** A device-code sign-in still waiting for the person: where to go and what to type. */
  login: Schema.optionalKey(Schema.Struct({ url: Schema.String, code: Schema.String })),
});
export type CodexAccount = typeof CodexAccount.Type;

export const CodexAccountList = Schema.Struct({ accounts: Schema.Array(CodexAccount) });
export type CodexAccountList = typeof CodexAccountList.Type;

export const CodexAccountInput = Schema.Struct({ id: CodexAccountId });
export type CodexAccountInput = typeof CodexAccountInput.Type;

export const CodexAccountLogin = Schema.Struct({
  id: CodexAccountId,
  url: Schema.String,
  code: Schema.String,
});
export type CodexAccountLogin = typeof CodexAccountLogin.Type;
