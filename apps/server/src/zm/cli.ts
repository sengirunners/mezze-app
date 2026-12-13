import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import { Argument, Command, Flag } from "effect/cli";

import { runDeskSnapshot } from "./automations/deskSnapshot.ts";
import * as AgentReadiness from "./readiness/AgentReadiness.ts";

const readinessMark = { ready: "ok", "needs-fix": "FIX", unknown: "??" } as const;

const readinessCommand = Command.make("readiness", {
  path: Argument.String("path").pipe(
    Argument.withDescription("Repository to check (defaults to the current directory)."),
    Argument.withDefault("."),
  ),
}).pipe(
  Command.withDescription("Check whether cloud agents can work in a repository unattended."),
  Command.withHandler(
    Effect.fn("zm.readinessCommand")(function* (flags) {
      const path = yield* Path.Path;
      const readiness = yield* AgentReadiness.AgentReadiness;
      const report = yield* readiness.check(path.resolve(flags.path));
      for (const check of report.checks) {
        yield* Console.log(`${readinessMark[check.status]}\t${check.id}\t${check.summary}`);
        if (check.fix) yield* Console.log(`\t\tfix: ${check.fix}`);
        if (check.fixUrl) yield* Console.log(`\t\t${check.fixUrl}`);
      }
      // Scripts and farm gates act on the exit status.
      if (!report.ready) {
        yield* Effect.sync(() => {
          process.exitCode = 1;
        });
      }
    }, Effect.provide(AgentReadiness.layer)),
  ),
);

const deskSnapshotCommand = Command.make("desk-snapshot", {
  project: Argument.String("project").pipe(Argument.withDescription("The zm project slug.")),
  desk: Argument.String("desk").pipe(Argument.withDescription("The desk slug.")),
  out: Flag.String("out").pipe(
    Flag.withDescription("Write the page here (for `zm ask new --attach`). Default: print it."),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription(
    "Same as `zm desks snapshot <desk> -P <project>`, which renders the page.",
  ),
  Command.withHandler(
    Effect.fn("zm.deskSnapshotCommand")(function* (flags) {
      const result = yield* runDeskSnapshot({
        project: flags.project,
        desk: flags.desk,
        out: Option.getOrElse(flags.out, () => "-"),
      }).pipe(Effect.result);
      if (Result.isFailure(result)) {
        yield* Console.error(result.failure.message);
        yield* Effect.sync(() => {
          process.exitCode = 1;
        });
        return;
      }
      yield* Effect.sync(() => process.stdout.write(result.success));
    }),
  ),
);

/** `t3 zm …`: the fork's CLI commands, registered once in binCli.ts. */
export const zmCommand = Command.make("zm").pipe(
  Command.withDescription("Mezze fork commands."),
  Command.withSubcommands([readinessCommand, deskSnapshotCommand]),
);
