/**
 * The cloud environments a person named (docs/zm/cloud-runs.md). Automation files, agent tools and
 * the app write a run's place as one name: a built-in target, which runs as the server's own login
 * in its default environment, or one of these.
 */
import {
  CLOUD_ENVIRONMENT_NAME,
  CLOUD_ENVIRONMENT_NAME_RULE,
  cloudAccountMismatchWords,
} from "@t3tools/zm-client/automations";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { Account, CloudRunError, CloudRunTarget, type CloudRunAdapter } from "./contract.ts";
import * as JsonList from "./jsonList.ts";

export const CloudEnvironment = Schema.Struct({
  /** What files and agents write; never a built-in target's name. */
  name: Schema.String,
  label: Schema.String,
  adapter: CloudRunTarget,
  /** The login that starts its runs (one of the adapter's); null is the server's own. */
  login: Schema.NullOr(Schema.String),
  /** The vendor's id for the environment; null is the login's own default. */
  environmentId: Schema.NullOr(Schema.String),
  /**
   * The account its login was signed in to when it was added (an opaque id and a label, never a
   * token). Absent for one added before this was recorded, or when the CLI did not answer then.
   */
  account: Schema.optionalKey(Account),
});
export type CloudEnvironment = typeof CloudEnvironment.Type;

/** Where a run goes. */
export interface Place {
  readonly target: CloudRunTarget;
  readonly environment: CloudEnvironment | null;
}

const FILE = "zm-cloud-environments.json";
const LABEL_CHARS = 80;
/** Opaque to us; this shape keeps it from being read as a flag or a path. */
const ENVIRONMENT_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

/** An environment's recorded account against the one its login is signed in to now. */
export type AccountCheck =
  | { readonly status: "unrecorded" }
  /** The CLI did not answer, so nothing is known either way. */
  | { readonly status: "unknown"; readonly recorded: Account }
  | { readonly status: "same"; readonly recorded: Account; readonly now: Account }
  | { readonly status: "other"; readonly recorded: Account; readonly now: Account };

/** An environment as clients and agents read it: the account by label, never its id. */
export type ListedEnvironment = Omit<CloudEnvironment, "account"> & {
  readonly account?: {
    readonly label: string;
    readonly now: string | null;
    readonly matches: boolean | null;
  };
};

const listed = (environment: CloudEnvironment, check: AccountCheck): ListedEnvironment => {
  const { account: _id, ...rest } = environment;
  return check.status === "unrecorded"
    ? rest
    : {
        ...rest,
        account: {
          label: check.recorded.label,
          now: check.status === "same" || check.status === "other" ? check.now.label : null,
          matches: check.status === "unknown" ? null : check.status === "same",
        },
      };
};

const isTarget = Schema.is(CloudRunTarget);
const refuse = (message: string) => Effect.fail(new CloudRunError({ message }));

export const make = Effect.fn("zm.cloudRuns.environments.make")(function* (
  adapterOf: (target: CloudRunTarget) => CloudRunAdapter | null,
) {
  const file = yield* JsonList.make(FILE, CloudEnvironment);

  /** The account the environment's login is signed in to now, asked of its CLI each time. */
  const accountNow = (environment: CloudEnvironment) => {
    const adapter = adapterOf(environment.adapter);
    return adapter?.account === undefined
      ? Effect.succeed(null)
      : adapter.account(environment.login);
  };
  const compare = (environment: CloudEnvironment, now: Account | null): AccountCheck => {
    const recorded = environment.account;
    if (recorded === undefined) return { status: "unrecorded" };
    if (now === null) return { status: "unknown", recorded };
    // Another email is another account; an organization only tells accounts apart when the CLI
    // named one both times, since it does not always (it may fill in later for the same sign-in).
    const other =
      now.id !== recorded.id ||
      (now.org !== undefined && recorded.org !== undefined && now.org !== recorded.org);
    return { status: other ? "other" : "same", recorded, now };
  };

  const namesIn = (environments: ReadonlyArray<CloudEnvironment>) => [
    ...CloudRunTarget.literals,
    ...environments.map((environment) => environment.name),
  ];
  const adapterNamed = (target: string) => {
    const adapter = isTarget(target) ? adapterOf(target) : null;
    return adapter === null || !isTarget(target)
      ? refuse(`${target} has no adapter, so no environment can use it.`)
      : Effect.succeed({ target, adapter });
  };
  const changeOne = (
    name: string,
    change: (environment: CloudEnvironment) => ReadonlyArray<CloudEnvironment>,
  ) =>
    file.update((environments) =>
      environments.some((environment) => environment.name === name)
        ? Effect.succeed(
            environments.flatMap((environment) =>
              environment.name === name ? change(environment) : [environment],
            ),
          )
        : refuse(`No cloud environment named ${name}.`),
    );

  return {
    list: file.read,

    /**
     * Each environment with its account against the one signed in now: one question to the CLI
     * per login, and none for an environment with no account recorded.
     */
    listChecked: Effect.gen(function* () {
      const environments = yield* file.read;
      const logins = new Map(
        environments
          .filter((environment) => environment.account !== undefined)
          .map((environment) => [
            `${environment.adapter}\n${environment.login ?? ""}`,
            environment,
          ]),
      );
      const answers = new Map(
        yield* Effect.forEach(
          logins,
          ([key, environment]) =>
            accountNow(environment).pipe(Effect.map((now) => [key, now] as const)),
          { concurrency: 4 },
        ),
      );
      return environments.map((environment) =>
        listed(
          environment,
          compare(
            environment,
            answers.get(`${environment.adapter}\n${environment.login ?? ""}`) ?? null,
          ),
        ),
      );
    }),

    /**
     * Refuses a launch into an environment that belongs to another account than its login is
     * signed in to now, saying so. An unrecorded environment, or a login whose account cannot be
     * read, goes through as before: nothing is claimed that was not checked.
     */
    requireAccount: Effect.fn("zm.cloudRuns.environments.requireAccount")(function* (
      environment: CloudEnvironment,
    ) {
      const check = compare(
        environment,
        environment.account === undefined ? null : yield* accountNow(environment),
      );
      if (check.status === "other") {
        return yield* refuse(
          cloudAccountMismatchWords({
            environment: environment.label,
            recorded: check.recorded.label,
            now: check.now.label,
          }),
        );
      }
    }),

    /** Every name `cloud:<name>` and cloud_run_launch accept: built-in targets first. */
    names: file.read.pipe(Effect.map(namesIn)),

    /** The targets an environment can use, each with the logins it can start runs as. */
    adapters: Effect.forEach(
      CloudRunTarget.literals.flatMap((target) => {
        const adapter = adapterOf(target);
        return adapter === null ? [] : [{ target, adapter }];
      }),
      ({ target, adapter }) =>
        adapter.logins.pipe(
          Effect.map((logins) => ({
            target,
            product: adapter.product,
            logins,
            captures: adapter.pickedEnvironment !== undefined,
            discovers: adapter.listEnvironments !== undefined,
            needsEnvironmentId: adapter.needsEnvironmentId,
          })),
        ),
    ),

    add: Effect.fn("zm.cloudRuns.environments.add")(function* (input: {
      readonly name: string;
      readonly label: string;
      readonly adapter: string;
      readonly login: string | null;
      readonly environmentId: string | null;
    }) {
      const name = input.name.trim();
      const environmentId = input.environmentId?.trim() || null;
      if (!CLOUD_ENVIRONMENT_NAME.test(name)) {
        return yield* refuse(CLOUD_ENVIRONMENT_NAME_RULE);
      }
      if (isTarget(name)) return yield* refuse(`${name} is a built-in target; pick another name.`);
      const label = input.label.trim() || name;
      if (label.length > LABEL_CHARS) {
        return yield* refuse(`A label is at most ${LABEL_CHARS} characters.`);
      }
      const { target, adapter } = yield* adapterNamed(input.adapter);
      const logins = yield* adapter.logins;
      if (input.login !== null && !logins.some((login) => login.id === input.login)) {
        return yield* refuse(`${target} has no login ${input.login} on this server.`);
      }
      if (environmentId === null && adapter.needsEnvironmentId) {
        return yield* refuse(
          `${adapter.product} has no default environment, so an environment there needs its id.`,
        );
      }
      if (environmentId !== null && !ENVIRONMENT_ID.test(environmentId)) {
        return yield* refuse(
          "An environment id is letters, digits, `_`, `.`, `:` and `-`, starting with a letter or digit.",
        );
      }
      // From the CLI's own answer at this moment; none recorded when it does not answer.
      const account = adapter.account === undefined ? null : yield* adapter.account(input.login);
      const added: CloudEnvironment = {
        name,
        label,
        adapter: target,
        login: input.login,
        environmentId,
        ...(account === null ? {} : { account }),
      };
      yield* file.update((environments) =>
        environments.some((environment) => environment.name === name)
          ? refuse(`There is already a cloud environment named ${name}.`)
          : Effect.succeed([...environments, added]),
      );
      return added;
    }),

    /** The environment id `login` itself picks now, for a person adding an environment. */
    capture: Effect.fn("zm.cloudRuns.environments.capture")(function* (input: {
      readonly adapter: string;
      readonly login: string | null;
    }) {
      const { target, adapter } = yield* adapterNamed(input.adapter);
      if (adapter.pickedEnvironment === undefined) {
        return yield* refuse(`${target} cannot say which environment a login picked; type its id.`);
      }
      const picked = yield* adapter.pickedEnvironment(input.login);
      if (!ENVIRONMENT_ID.test(picked)) {
        return yield* refuse(
          `The login's settings name an environment id this cannot use: ${picked}`,
        );
      }
      return picked;
    }),

    /** The environments `login` has, by name, for a person adding one; read from the vendor's CLI. */
    discover: Effect.fn("zm.cloudRuns.environments.discover")(function* (input: {
      readonly adapter: string;
      readonly login: string | null;
      /** A folder the vendor's CLI trusts. */
      readonly cwd: string;
    }) {
      const { target, adapter } = yield* adapterNamed(input.adapter);
      if (adapter.listEnvironments === undefined) {
        return yield* refuse(`${target} cannot list a login's environments; type an id.`);
      }
      const listed = yield* adapter.listEnvironments({ login: input.login, cwd: input.cwd });
      const unusable = listed.find((environment) => !ENVIRONMENT_ID.test(environment.id));
      if (unusable !== undefined) {
        return yield* refuse(
          `${target} listed ${unusable.name} with an id this cannot use: ${unusable.id}`,
        );
      }
      return listed;
    }),

    relabel: Effect.fn("zm.cloudRuns.environments.relabel")(function* (input: {
      readonly name: string;
      readonly label: string;
    }) {
      const label = input.label.trim() || input.name;
      if (label.length > LABEL_CHARS) {
        return yield* refuse(`A label is at most ${LABEL_CHARS} characters.`);
      }
      yield* changeOne(input.name, (environment) => [{ ...environment, label }]);
    }),

    /** Tasks that name it are refused when they next fire, saying why. */
    remove: Effect.fn("zm.cloudRuns.environments.remove")(function* (name: string) {
      yield* changeOne(name, () => []);
    }),

    resolve: Effect.fn("zm.cloudRuns.environments.resolve")(function* (name: string) {
      if (isTarget(name)) return { target: name, environment: null } satisfies Place;
      const environments = yield* file.read;
      const environment = environments.find((candidate) => candidate.name === name);
      if (environment === undefined) {
        return yield* refuse(
          `No cloud target or environment named ${name}. Known: ${namesIn(environments).join(", ")}.`,
        );
      }
      return { target: environment.adapter, environment } satisfies Place;
    }),
  };
});
