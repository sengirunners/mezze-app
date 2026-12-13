// oxlint-disable effecttsgo/node-builtin-import -- plain file moves beside the installed app, outside any Effect runtime.
// swap.sh restores the previous app itself, but a kill it cannot catch (power loss, SIGKILL) while
// the new app is installed and not yet proven leaves the previous one kept aside for good. The
// app finishes that swap the next time it starts.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const readText = (path: string): string | null => {
  try {
    return NodeFS.readFileSync(path, "utf8").trim();
  } catch {
    return null;
  }
};

/** Whether `swap.lock` names a live swap.sh (not another process that reused its pid). */
export function isSwapRunning(dir: string, commandOf: (pid: number) => string | null): boolean {
  const lock = NodePath.join(dir, "swap.lock");
  let holder: string;
  try {
    // A link to the pid, or (an older swap.sh) a folder holding a pid file.
    holder = NodeFS.lstatSync(lock).isSymbolicLink()
      ? NodeFS.readlinkSync(lock)
      : NodeFS.readFileSync(NodePath.join(lock, "pid"), "utf8");
  } catch {
    return false;
  }
  const pid = Number(holder.trim());
  return pid > 0 && (commandOf(pid)?.includes("swap.sh") ?? false);
}

export type Settled = "none" | "kept" | "waiting" | "rolled back";

/**
 * Settles a swap that died after it put the new app in and before it said how it went: keeps the
 * previous app as the backup once this build has proven itself (`launched`), and puts the previous
 * app back when a second start in a row finds this build still unproven.
 */
export function settleDeadSwap(input: {
  readonly dir: string;
  readonly target: string;
  readonly commit: string;
  readonly swapIsRunning: boolean;
}): Settled {
  const { dir, target, commit } = input;
  const outgoing = `${target}.outgoing`;
  const name = NodePath.basename(target);
  const unproven = NodePath.join(dir, "unproven-boot");
  if (input.swapIsRunning) return "none";
  // swap.sh exchanged the new app in and died before it filed the previous one as `.outgoing`.
  // This build is the new one when it is the commit the swap named; otherwise the exchange never
  // happened and `.incoming` is the staged build.
  const exchanging = NodePath.join(dir, "exchanging");
  const exchangingFor = readText(exchanging);
  if (exchangingFor !== null) {
    const incoming = `${target}.incoming`;
    if (exchangingFor === commit && NodeFS.existsSync(incoming) && !NodeFS.existsSync(outgoing)) {
      NodeFS.renameSync(incoming, outgoing);
    }
    NodeFS.rmSync(exchanging, { force: true });
  }
  if (!NodeFS.existsSync(outgoing)) return "none";
  const finish = (outcome: string) => {
    NodeFS.writeFileSync(NodePath.join(dir, "swap-result"), `${outcome} ${commit}\n`);
    NodeFS.rmSync(unproven, { force: true });
  };
  if (readText(NodePath.join(dir, "launched")) === commit) {
    NodeFS.mkdirSync(NodePath.join(dir, "previous"), { recursive: true });
    NodeFS.rmSync(NodePath.join(dir, "previous", name), { recursive: true, force: true });
    NodeFS.renameSync(outgoing, NodePath.join(dir, "previous", name));
    finish("installed");
    return "kept";
  }
  if (readText(unproven) !== commit) {
    NodeFS.writeFileSync(unproven, commit);
    return "waiting";
  }
  const broken = `${target}.failed`;
  NodeFS.rmSync(broken, { recursive: true, force: true });
  NodeFS.renameSync(target, broken);
  try {
    NodeFS.renameSync(outgoing, target);
  } catch (error) {
    NodeFS.renameSync(broken, target);
    throw error;
  }
  NodeFS.rmSync(NodePath.join(dir, "failed"), { recursive: true, force: true });
  NodeFS.mkdirSync(NodePath.join(dir, "failed"), { recursive: true });
  try {
    NodeFS.renameSync(broken, NodePath.join(dir, "failed", name));
  } catch {
    NodeFS.rmSync(broken, { recursive: true, force: true });
  }
  finish("rolled back");
  return "rolled back";
}
