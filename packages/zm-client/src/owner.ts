/**
 * Z3 decides zm asks as the project's owner (zm SPEC 16 "Owners decide"), and links GitHub through
 * the device flow zm's authority runs (SPEC 22). zm's refusals become one plain sentence each.
 */
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  type Approver,
  KeyBound,
  type SocketAnswer,
  thisHost,
  withProject,
  zmAnswerData,
  zmAnswerDetail,
  zmAnswerRequest,
  zmSocketRequest,
} from "./approver.ts";
import { priorAnswer } from "./decisions.ts";
import {
  type ZmChooseInput,
  type ZmChooseResult,
  type ZmGitHubOutcome,
  type ZmGitHubStart,
  type ZmOwnerStatus,
  ZmPriorDecision,
  type ZmProblem,
  type ZmAskOutcomeInput,
  type ZmAskOutcomeResult,
  type ZmUndoDefaultInput,
  type ZmUndoDefaultResult,
} from "./schema.ts";

const OwnerAnswer = Schema.Struct({
  owner: Schema.Boolean,
  github: Schema.optionalKey(Schema.String),
  identity: Schema.optionalKey(Schema.String),
});
const LoginAnswer = Schema.Struct({
  id: Schema.String,
  secret: Schema.String,
  user_code: Schema.String,
  verification_uri: Schema.String,
  expires: Schema.optionalKey(Schema.String),
  authority: Schema.optionalKey(Schema.String),
});
const PollAnswer = Schema.Struct({
  pending: Schema.optionalKey(Schema.Boolean),
  link: Schema.optionalKey(Schema.Struct({ login: Schema.String })),
  key: Schema.optionalKey(KeyBound),
});
const RefusalData = Schema.Struct({ reason: Schema.optionalKey(Schema.String) });
const ChooseAnswer = Schema.Struct({ decision: Schema.String });
const RemotesAnswer = Schema.Struct({
  remotes: Schema.Array(
    Schema.Struct({ project: Schema.Struct({ slug: Schema.String }), url: Schema.String }),
  ),
});
const TailnetAnswer = Schema.Struct({ url: Schema.optionalKey(Schema.String) });

const decodeOwnerAnswer = Schema.decodeUnknownOption(OwnerAnswer);
const decodeLoginAnswer = Schema.decodeUnknownOption(LoginAnswer);
const decodePollAnswer = Schema.decodeUnknownOption(PollAnswer);
const decodeChooseAnswer = Schema.decodeUnknownOption(ChooseAnswer);
const decodeRemotesAnswer = Schema.decodeUnknownOption(RemotesAnswer);
const decodeTailnetAnswer = Schema.decodeUnknownOption(TailnetAnswer);
const decodePrior = Schema.decodeUnknownOption(ZmPriorDecision);
const decodeRefusalData = Schema.decodeUnknownOption(RefusalData);

/** zm's machine-readable reason on a refusal (`error.data.reason`), when it gave one. */
export const refusalReason = (answer: SocketAnswer): string | undefined => {
  const data = decodeRefusalData(zmAnswerData(answer));
  return data._tag === "Some" ? data.value.reason : undefined;
};

// zm from before the `signed-only` reason says it only in this fixed message
// (internal/approvals/owner.go); drop once every authority sends the reason.
const OLD_SIGNED_ONLY = "this choice runs something";

/** zm refused an owner choose because the choice takes a signed answer. */
const signedOnly = (answer: SocketAnswer) => {
  const reason = refusalReason(answer);
  return reason === undefined
    ? zmAnswerDetail(answer).includes(OLD_SIGNED_ONLY)
    : reason === "signed-only";
};

/**
 * An authority from before key sign-in refuses the start one of two fixed ways: a kit without
 * the purpose answers "unknown login purpose", an older one rejects the body's `key` field.
 */
export const noKeyLogins = (answer: SocketAnswer) => {
  if (answer.status !== 400) return false;
  const detail = zmAnswerDetail(answer);
  return detail.includes("unknown login purpose") || detail.includes('unknown field "key"');
};

/**
 * Where the phone decides a project's pull-request asks: zm's approvals page on the
 * project's authority (this Mac's own daemon when it is no member there). The page judges the
 * phone by its own tailnet identity, so Z3 links to it rather than deciding for it.
 */
export function approvalsPage(
  project: string,
  remotes: ReadonlyArray<{ readonly slug: string; readonly url: string }>,
  ownTailnetUrl: string | undefined,
): string | undefined {
  const base = remotes.find((remote) => remote.slug === project)?.url ?? ownTailnetUrl;
  return base ? `${base.replace(/\/+$/, "")}/v0/approvals` : undefined;
}

// zm long-polls a login for at most 30 s; under that, so the RPC answers well inside its own wait.
const LOGIN_WAIT_MS = 20_000;
// The poll's socket must outlast zm's hold, plus room for zm to ask the authority and answer.
const LOGIN_POLL_TIMEOUT_MS = LOGIN_WAIT_MS + 15_000;
// Logins outlive no GitHub code (15 minutes); a forgotten one is dropped after that.
const LOGIN_TTL_MS = 16 * 60_000;
const GITHUB_CODE_MS = 15 * 60_000;

const problem = (
  message: string,
  action: ZmProblem["action"],
  detail: string | undefined,
): ZmProblem => ({
  message,
  ...(action ? { action } : {}),
  ...(detail ? { detail } : {}),
});

/** zm's 409 for an answered ask, naming who answered what when its `data` says; else `fallback`. */
const answeredProblem = (answer: SocketAnswer, fallback: string, detail: string): ZmProblem => {
  const prior = decodePrior(zmAnswerData(answer));
  if (prior._tag === "None") return problem(fallback, "refresh", detail);
  return {
    ...problem(
      `Already answered by ${prior.value.approver}: ${priorAnswer(prior.value)}`,
      "refresh",
      detail,
    ),
    prior: prior.value,
  };
};

/** zm on `host` didn't answer: the card keeps its choices and says which machine to wait for. */
const unreachable = (host: string, detail: string) =>
  problem(`Mezze can't reach zm on ${host} right now. Try again in a minute.`, "retry", detail);

/** zm's answer to a choose that did not record, in plain words. */
export function chooseProblem(answer: SocketAnswer, host: string): ZmProblem {
  const detail = zmAnswerDetail(answer);
  if (answer.status === 403 && /pull request/i.test(detail)) {
    return problem("A pull request's ask is answered on zm's approvals page.", undefined, detail);
  }
  if (answer.status === 403 && signedOnly(answer)) {
    // The owner path is closed to a choice that runs something, owner or not (zm SPEC 16).
    return problem(
      "This choice runs a command, so it takes a signed answer: sign in with GitHub in Mezze, or answer on your phone.",
      "pair-key",
      detail,
    );
  }
  if (answer.status === 403 || answer.status === 401) {
    return problem("Only an owner of this project can decide this.", "sign-in", detail);
  }
  if (answer.status === 409 && /default that stands/i.test(detail)) {
    return problem(
      "A default already stands. Undo it first, then ask for more context.",
      "refresh",
      detail,
    );
  }
  if (answer.status === 409 && /already decided/i.test(detail)) {
    return answeredProblem(answer, "This ask was already decided.", detail);
  }
  if (answer.status === 409 && /withdrawn/i.test(detail)) {
    return problem("This ask was withdrawn.", "refresh", detail);
  }
  if (answer.status === 404) {
    return problem("This ask is gone. It may have been withdrawn.", "refresh", detail);
  }
  if (answer.status === 502 || answer.status === 503) return unreachable(host, detail);
  return problem("zm couldn't record that answer. Try again.", "retry", detail);
}

/** What the asking agent reads when the person cancels their step from Decisions. */
const CANCELLED_NOTE = "the person cancelled this from Decisions: stop work on it";

/** zm's answer to "Looks right" or "Something's wrong" that did not record, in plain words. */
export function outcomeProblem(
  answer: SocketAnswer,
  host: string,
  outcome?: ZmAskOutcomeInput["outcome"],
): ZmProblem {
  const detail = zmAnswerDetail(answer);
  if ((outcome === "stepDone" || outcome === "stuck") && answer.status === 403) {
    // No action: the reason stays on the card instead of a silent refresh.
    return { message: "Only the person this card is for can answer for its step.", detail };
  }
  if (outcome === "cancel" && (answer.status === 403 || answer.status === 401)) {
    return problem("Only an owner of this project can cancel this.", "sign-in", detail);
  }
  if (answer.status === 403 || answer.status === 401) {
    return problem("Only an owner of this project can say how this went.", "sign-in", detail);
  }
  if (answer.status === 409) {
    return problem(
      "This card changed since you looked. It shows how it is now.",
      "refresh",
      detail,
    );
  }
  if (answer.status === 404) {
    return problem("This ask is gone. It may have been withdrawn.", "refresh", detail);
  }
  if (answer.status === 502 || answer.status === 503) return unreachable(host, detail);
  return problem("zm couldn't record that. Try again.", "retry", detail);
}

/** zm's answer to an undo of an applied default that did not record, in plain words. */
export function undoProblem(answer: SocketAnswer, host: string): ZmProblem {
  const detail = zmAnswerDetail(answer);
  if (answer.status === 403 || answer.status === 401) {
    return problem("Only an owner of this project can decide this.", "sign-in", detail);
  }
  if (answer.status === 409 && /no applied default/i.test(detail)) {
    return problem("There's no default to undo here.", "refresh", detail);
  }
  if (answer.status === 409 && /already answered|already decided/i.test(detail)) {
    return answeredProblem(answer, "This ask was already answered.", detail);
  }
  if (answer.status === 404) {
    return problem("This ask is gone. It may have been withdrawn.", "refresh", detail);
  }
  if (answer.status === 502 || answer.status === 503) return unreachable(host, detail);
  return problem("zm couldn't undo that. Try again.", "retry", detail);
}

/** zm's answer to starting or finishing a GitHub sign-in, in plain words. */
export function loginProblem(answer: SocketAnswer, host: string = thisHost()): ZmProblem {
  const detail = zmAnswerDetail(answer);
  if (answer.status === 403 && refusalReason(answer) === "member-too-old") {
    return problem(
      `zm on ${host} is too old to sign Mezze's key in. Update zm on ${host}, then sign in again.`,
      undefined,
      detail,
    );
  }
  if (answer.status === 409) {
    return /another identity/i.test(detail)
      ? problem("That GitHub account is already used by someone else here.", undefined, detail)
      : problem("You're already linked to a different GitHub account.", undefined, detail);
  }
  if (answer.status === 429) {
    return problem("Too many sign-ins at once. Try again in a few minutes.", "retry", detail);
  }
  if (answer.status === 404) return problem("That sign-in expired. Try again.", "retry", detail);
  if (answer.status === 403) {
    return /org|bot/i.test(detail)
      ? problem("Sign in with your own GitHub account, not an organization's.", "retry", detail)
      : problem("GitHub didn't approve the sign-in. Try again.", "retry", detail);
  }
  if (answer.status === 503) {
    return problem("GitHub sign-in isn't available right now. Try again later.", "retry", detail);
  }
  return problem("Sign-in didn't finish. Try again.", "retry", detail);
}

/** Another key sign-in for this person on this machine started after this one, which ends it. */
const replacedProblem = (detail: string | undefined) =>
  problem("Another sign-in on this machine replaced this one. Sign in again.", "retry", detail);

/**
 * `host` names this machine in a refusal ("zm on dev-05"), never "this Mac". With `keys`, a
 * GitHub sign-in also binds Z3's key at the project's authority (login purpose `key`).
 */
export function makeOwner(
  host = thisHost(),
  keys?: Pick<Approver, "keyLogin" | "bound" | "holdsKey">,
) {
  // The poll secret stays on this server: the client holds only the login's id.
  const logins = new Map<
    string,
    {
      readonly secret: string;
      readonly project: string;
      readonly started: number;
      /**
       * A key sign-in: the authority's receipt key its proof names, and until when GitHub's code
       * holds (epoch ms), so a 404 before it is "replaced".
       */
      readonly key?: { readonly receiptKey: string; readonly expires: number } | undefined;
    }
  >();

  const request = (method: "GET" | "POST", path: string, body?: unknown, timeoutMs?: number) =>
    zmSocketRequest(method, path, body, timeoutMs).pipe(Effect.result);

  const status = Effect.fn("zm.owner.status")(function* (
    project: string,
    approvals: string | undefined,
  ) {
    const result = yield* request("GET", withProject("/v0/owner", project));
    const unknown: ZmOwnerStatus = {
      project,
      decides: null,
      github: null,
      ...(approvals ? { approvals } : {}),
    };
    if (result._tag === "Failure" || result.success.status !== 200) return unknown;
    const decoded = decodeOwnerAnswer(result.success.body);
    if (decoded._tag === "None") return unknown;
    return {
      ...unknown,
      decides: decoded.value.owner,
      github: decoded.value.github ?? null,
      ...(decoded.value.identity ? { identity: decoded.value.identity } : {}),
    } satisfies ZmOwnerStatus;
  });

  const readBody = <A>(path: string, decode: (body: unknown) => Option.Option<A>) =>
    request("GET", path).pipe(
      Effect.map((result) =>
        result._tag === "Success" && result.success.status === 200
          ? Option.getOrUndefined(decode(result.success.body))
          : undefined,
      ),
    );

  const statuses = Effect.fn("zm.owner.statuses")(function* (projects: ReadonlyArray<string>) {
    const [remotes, tailnet] = yield* Effect.all(
      [
        readBody("/v0/team/remotes", decodeRemotesAnswer),
        readBody("/v0/tailnet", decodeTailnetAnswer),
      ],
      { concurrency: 2 },
    );
    const slugs = (remotes?.remotes ?? []).map((remote) => ({
      slug: remote.project.slug,
      url: remote.url,
    }));
    return {
      projects: yield* Effect.forEach(
        [...new Set(projects)],
        (project) => status(project, approvalsPage(project, slugs, tailnet?.url)),
        { concurrency: 4 },
      ),
    };
  });

  const choose = Effect.fn("zm.owner.choose")(function* (input: ZmChooseInput) {
    const result = yield* zmAnswerRequest(
      withProject(`/v0/asks/${encodeURIComponent(input.id)}/choose`, input.project),
      Effect.succeed({
        decision: input.decision,
        ...(input.text ? { text: input.text } : {}),
        ...(input.as ? { as: input.as } : {}),
      }),
    ).pipe(Effect.result);
    if (result._tag === "Failure") {
      return {
        _tag: "refused",
        problem: unreachable(host, result.failure.message),
      } satisfies ZmChooseResult;
    }
    const answer = result.success;
    if (answer.status !== 200) {
      return { _tag: "refused", problem: chooseProblem(answer, host) } satisfies ZmChooseResult;
    }
    const decoded = decodeChooseAnswer(answer.body);
    return {
      _tag: "decided",
      decision: decoded._tag === "Some" ? decoded.value.decision : input.decision,
    } satisfies ZmChooseResult;
  });

  const undoDefault = Effect.fn("zm.owner.undoDefault")(function* (input: ZmUndoDefaultInput) {
    const result = yield* request(
      "POST",
      withProject(`/v0/asks/${encodeURIComponent(input.id)}/undo`, input.project),
      {},
    );
    if (result._tag === "Failure") {
      return {
        _tag: "refused",
        problem: unreachable(host, result.failure.message),
      } satisfies ZmUndoDefaultResult;
    }
    if (result.success.status !== 200) {
      return {
        _tag: "refused",
        problem: undoProblem(result.success, host),
      } satisfies ZmUndoDefaultResult;
    }
    return { _tag: "undone" } satisfies ZmUndoDefaultResult;
  });

  // Giving the work up fails it and mails the asker; the confirm then takes it off Decisions.
  const cancelStep = Effect.fn("zm.owner.cancelStep")(function* (
    id: string,
    input: ZmAskOutcomeInput,
  ) {
    const gaveUp = yield* request("POST", withProject(`/v0/asks/${id}/check`, input.project), {
      card_sha256: input.card_sha256,
      give_up: input.note?.trim() || CANCELLED_NOTE,
    });
    // 409: given up already (a Cancel whose confirm failed, pressed again): confirm it now.
    if (gaveUp._tag === "Failure") return gaveUp;
    if (gaveUp.success.status !== 200 && gaveUp.success.status !== 409) return gaveUp;
    return yield* request("POST", withProject(`/v0/asks/${id}/action/confirm`, input.project), {});
  });

  /**
   * "Looks right" (`action/confirm`) or "Something's wrong" (`object`) on an answered card,
   * "I did it" (`step`) on a card waiting on the reader's own step, "Try again" (`action/retry`)
   * on a failed action that never started, or Cancel on a step (`cancelStep`).
   */
  const askOutcome = Effect.fn("zm.owner.askOutcome")(function* (input: ZmAskOutcomeInput) {
    const id = encodeURIComponent(input.id);
    const result = yield* input.outcome === "confirm"
      ? request("POST", withProject(`/v0/asks/${id}/action/confirm`, input.project), {})
      : input.outcome === "stepDone"
        ? request("POST", withProject(`/v0/asks/${id}/step`, input.project), {
            card_sha256: input.card_sha256,
          })
        : input.outcome === "stuck"
          ? request("POST", withProject(`/v0/asks/${id}/stuck`, input.project), {
              card_sha256: input.card_sha256,
              ...(input.note ? { note: input.note } : {}),
            })
          : input.outcome === "retry"
            ? request("POST", withProject(`/v0/asks/${id}/action/retry`, input.project), {
                card_sha256: input.card_sha256,
              })
            : input.outcome === "cancel"
              ? cancelStep(id, input)
              : request(
                  "POST",
                  withProject(`/v0/asks/${id}/object`, input.project),
                  input.note ? { note: input.note } : {},
                );
    if (result._tag === "Failure") {
      return {
        _tag: "refused",
        problem: unreachable(host, result.failure.message),
      } satisfies ZmAskOutcomeResult;
    }
    if (result.success.status !== 200) {
      return {
        _tag: "refused",
        problem: outcomeProblem(result.success, host, input.outcome),
      } satisfies ZmAskOutcomeResult;
    }
    return { _tag: "recorded" } satisfies ZmAskOutcomeResult;
  });

  const startLogin = (project: string, body: unknown) =>
    request("POST", withProject("/v0/login/github/start", project), body);

  const githubStart = Effect.fn("zm.owner.githubStart")(function* (project: string) {
    const now = yield* Clock.currentTimeMillis;
    for (const [id, login] of logins) {
      if (now - login.started > LOGIN_TTL_MS) logins.delete(id);
    }
    const ready = keys?.holdsKey ? yield* keys.keyLogin(project).pipe(Effect.result) : undefined;
    if (ready?._tag === "Failure") {
      return {
        _tag: "refused",
        problem: problem(
          "Mezze couldn't get its key ready to sign in. Try again.",
          "retry",
          ready.failure.message,
        ),
      } satisfies ZmGitHubStart;
    }
    // A zm without the receipt key route has no key sign-in: sign in as before, linking only.
    const prepared = Option.fromNullishOr(ready?.success);
    let bindsKey = Option.isSome(prepared);
    let result = yield* startLogin(
      project,
      Option.isSome(prepared) ? prepared.value.body : { purpose: "link" },
    );
    // An authority without key sign-in: sign in as before, linking GitHub only.
    if (bindsKey && result._tag === "Success" && noKeyLogins(result.success)) {
      bindsKey = false;
      result = yield* startLogin(project, { purpose: "link" });
    }
    if (result._tag === "Failure") {
      return {
        _tag: "refused",
        problem: unreachable(host, result.failure.message),
      } satisfies ZmGitHubStart;
    }
    if (result.success.status !== 200) {
      // At the start, the kit's only 409 is a later key sign-in from this machine winning.
      if (bindsKey && result.success.status === 409) {
        return {
          _tag: "refused",
          problem: replacedProblem(zmAnswerDetail(result.success)),
        } satisfies ZmGitHubStart;
      }
      return {
        _tag: "refused",
        problem: loginProblem(result.success, host),
      } satisfies ZmGitHubStart;
    }
    const decoded = decodeLoginAnswer(result.success.body);
    if (decoded._tag === "None") {
      return {
        _tag: "refused",
        problem: problem("Sign-in didn't start. Try again.", "retry", undefined),
      } satisfies ZmGitHubStart;
    }
    const expires = decoded.value.expires ? Date.parse(decoded.value.expires) : Number.NaN;
    logins.set(decoded.value.id, {
      secret: decoded.value.secret,
      project,
      started: now,
      ...(bindsKey && Option.isSome(prepared)
        ? {
            key: {
              receiptKey: prepared.value.receiptKey,
              // Without GitHub's expiry Z3 can't tell replaced from expired: it says expired.
              expires: Number.isNaN(expires) ? now : expires,
            },
          }
        : {}),
    });
    return {
      _tag: "started",
      login: decoded.value.id,
      userCode: decoded.value.user_code,
      verificationUri: decoded.value.verification_uri,
      ...(keys?.holdsKey ? { bindsKey } : {}),
      ...(decoded.value.authority ? { authority: decoded.value.authority } : {}),
    } satisfies ZmGitHubStart;
  });

  const githubWait = Effect.fn("zm.owner.githubWait")(function* (id: string) {
    const login = logins.get(id);
    if (login === undefined) {
      return {
        _tag: "refused",
        problem: problem("That sign-in expired. Try again.", "retry", undefined),
      } satisfies ZmGitHubOutcome;
    }
    // Unnamed writes route by the caller's cwd, so the poll must name the project the login started on.
    const result = yield* request(
      "POST",
      withProject(`/v0/login/github/${encodeURIComponent(id)}`, login.project),
      { secret: login.secret, wait_ms: LOGIN_WAIT_MS },
      LOGIN_POLL_TIMEOUT_MS,
    );
    if (result._tag === "Failure") {
      // A slow poll must not end a sign-in the person is still finishing on GitHub: keep waiting
      // while the code holds. A daemon that isn't there fails at once, as before.
      const codeEnds = login.key?.expires ?? login.started + GITHUB_CODE_MS;
      if (result.failure.reason === "timed_out" && (yield* Clock.currentTimeMillis) < codeEnds) {
        return { _tag: "pending" } satisfies ZmGitHubOutcome;
      }
      logins.delete(id);
      return {
        _tag: "refused",
        problem: unreachable(host, result.failure.message),
      } satisfies ZmGitHubOutcome;
    }
    const answer = result.success;
    if (answer.status !== 200) {
      logins.delete(id);
      // A key sign-in the authority dropped before its code ran out: a later one replaced it.
      if (
        answer.status === 404 &&
        login.key &&
        (yield* Clock.currentTimeMillis) < login.key.expires
      ) {
        return {
          _tag: "refused",
          problem: replacedProblem(zmAnswerDetail(answer)),
        } satisfies ZmGitHubOutcome;
      }
      return { _tag: "refused", problem: loginProblem(answer, host) } satisfies ZmGitHubOutcome;
    }
    const decoded = decodePollAnswer(answer.body);
    if (decoded._tag === "Some" && decoded.value.key && keys && login.key) {
      logins.delete(id);
      const bound = decoded.value.key;
      const saved = yield* keys
        .bound(login.project, login.key.receiptKey, bound)
        .pipe(Effect.result);
      if (saved._tag === "Failure") {
        return {
          _tag: "refused",
          problem: problem(
            "Signed in, but Mezze couldn't keep its key. Sign in again.",
            "retry",
            saved.failure.message,
          ),
        } satisfies ZmGitHubOutcome;
      }
      return {
        _tag: "linked",
        github: bound.login ?? decoded.value.link?.login ?? "",
        key: {
          approver: bound.approver,
          fingerprint: bound.fingerprint,
          ...(bound.machine ? { machine: bound.machine } : {}),
        },
      } satisfies ZmGitHubOutcome;
    }
    if (decoded._tag === "Some" && decoded.value.link) {
      logins.delete(id);
      return { _tag: "linked", github: decoded.value.link.login } satisfies ZmGitHubOutcome;
    }
    return { _tag: "pending" } satisfies ZmGitHubOutcome;
  });

  return { statuses, choose, undoDefault, askOutcome, githubStart, githubWait };
}
