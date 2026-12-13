import { isPinnedImage, type ZmHostReport, type ZmHostSizeResult } from "@t3tools/zm-client/host";

export type HostTone = "ok" | "warn" | "bad";

export interface HostCheck {
  readonly label: string;
  readonly detail: string;
  readonly tone: HostTone;
}

const gib = (mb: number) => `${Math.round(mb / 1024)} GB`;

/** The layer share would use: zm's pick, else the first one that is ready. */
function chosenLayer(report: ZmHostReport) {
  const layers = report.layers ?? [];
  return layers.find((layer) => layer.name === report.best_layer);
}

/** Whether this machine can lend now: a layer is chosen, nothing needs root, a size fits. */
export function hostReady(report: ZmHostReport): boolean {
  return (
    chosenLayer(report) !== undefined && !report.root_command && (report.sizes ?? []).length > 0
  );
}

const OS_NAMES: Record<string, string> = { darwin: "macOS", linux: "Linux", windows: "Windows" };

/** "dev-05 (Linux)": the report may describe another machine than the one the viewer sits at. */
function hostMachine(report: ZmHostReport): string | undefined {
  return report.machine === undefined
    ? undefined
    : `${report.machine} (${OS_NAMES[report.os] ?? report.os})`;
}

/** The collapsed line, and what the card says first. */
export function hostHeadline(report: ZmHostReport): string {
  const sizes = (report.sizes ?? []).map((size) => size.name);
  const machine = hostMachine(report);
  if (hostReady(report)) {
    return `${machine ?? "This computer"} lends VMs: ${sizes.join(", ")} on ${report.best_layer} (up to ${Math.round(report.share * 100)}% of it)`;
  }
  const prefix = machine === undefined ? "" : `${machine}: `;
  if (report.root_command) return `${prefix}Needs one root step before it can host`;
  return (report.layers ?? []).length === 0
    ? `${prefix}Cannot host: no VM layer found`
    : `${prefix}Cannot host yet`;
}

/** The line above the root command, naming where to run it. */
export function rootCommandLead(report: ZmHostReport): string {
  const machine = hostMachine(report);
  return machine === undefined
    ? "Run once as root, then Re-check:"
    : `Run once as root on ${machine}, then Re-check:`;
}

/** The checklist: the chosen layer and its isolation, KVM, then the machine's size. */
export function hostChecks(report: ZmHostReport): ReadonlyArray<HostCheck> {
  const layer = chosenLayer(report);
  const checks: HostCheck[] = [];
  if (layer === undefined) {
    const problems = (report.layers ?? []).flatMap((entry) =>
      (entry.problems ?? []).map((problem) => `${entry.name}: ${problem}`),
    );
    checks.push({
      label: "Layer",
      detail: problems.length > 0 ? problems.join("; ") : "none ready",
      tone: "bad",
    });
  } else {
    const version = layer.version ? ` ${layer.version}` : "";
    checks.push({ label: "Layer", detail: `${layer.name}${version}`, tone: "ok" });
    checks.push({
      label: "Isolation",
      detail: layer.isolation || "none",
      tone: layer.isolation ? "ok" : "warn",
    });
  }
  checks.push({
    label: "KVM",
    detail: report.kvm ? "usable" : (report.kvm_problem ?? "not available"),
    // KVM only matters to the incus layer; elsewhere an absence is context, not a fault.
    tone: report.kvm ? "ok" : report.os === "linux" ? "warn" : "ok",
  });
  checks.push({
    label: "Machine",
    detail: `${report.cores} cores, ${gib(report.ram_mb)} RAM, ${Math.round(report.free_disk_gb)} GB free`,
    tone: "ok",
  });
  return checks;
}

export interface ParsedImages {
  readonly valid: ReadonlyArray<string>;
  readonly invalid: ReadonlyArray<string>;
}

/** Splits pasted text into refs (any whitespace) and checks each with zm's pinned rule. */
export function parseImages(text: string): ParsedImages {
  const refs = [...new Set(text.split(/\s+/).filter(Boolean))];
  return {
    valid: refs.filter(isPinnedImage),
    invalid: refs.filter((ref) => !isPinnedImage(ref)),
  };
}

export type SizeOutcome = "bound" | "failed" | "still-bound" | "planned";

export function sizeOutcome(result: ZmHostSizeResult, dryRun: boolean): SizeOutcome {
  if (dryRun) return "planned";
  if (result.bound) return "bound";
  return result.still_bound ? "still-bound" : "failed";
}

export type HostCheckFailure = "absent" | "failed";

/**
 * Why the doctor has no report: this zm has no `host` command (hide the card), or the check
 * failed or timed out (say so, with Re-check). Anything that is not a zm answer is a failure.
 */
export function hostCheckFailure(failure: unknown): HostCheckFailure {
  if (typeof failure !== "object" || failure === null) return "failed";
  const { reason, message } = failure as { reason?: unknown; message?: unknown };
  if (reason === "not_installed") return "absent";
  return reason === "command_failed" &&
    typeof message === "string" &&
    /unknown command/i.test(message)
    ? "absent"
    : "failed";
}

export const PARTLY_RAN = "The share may have partly run; current bindings are below.";

/**
 * A share that threw. zm's plain refusals (not ready, bad image, one already running) mean
 * nothing ran, so zm's own words are the note; a transport error, a timeout or unreadable output
 * may have partly run.
 */
export function shareFailureNote(failure: unknown): string {
  if (typeof failure !== "object" || failure === null) return PARTLY_RAN;
  const { reason, message } = failure as { reason?: unknown; message?: unknown };
  if (reason !== "command_failed" || typeof message !== "string") return PARTLY_RAN;
  if (/did not answer/i.test(message)) return PARTLY_RAN;
  const detail = message.replace(/^.*? exited \d+:\s*/s, "").trim();
  return detail === "" || /^.*? exited \d+\.$/s.test(detail) ? PARTLY_RAN : detail;
}

/** The picker's "no pool" choice: lend into this machine's own project. No pool name starts with "-". */
export const NO_POOL = "-";

/**
 * The pool a share names; the server never picks one. One joined pool is used as is; with several,
 * zm cannot pick (and a dry run would not say so), so Preview and Share wait until the owner
 * chooses a pool or NO_POOL.
 */
export function sharePool(
  pools: ReadonlyArray<string>,
  picked: string | null,
): { readonly pool: string | undefined; readonly mustPick: boolean } {
  if (pools.length === 1) return { pool: pools[0], mustPick: false };
  if (pools.length === 0 || picked === NO_POOL) return { pool: undefined, mustPick: false };
  const pool = picked !== null && pools.includes(picked) ? picked : undefined;
  return { pool, mustPick: pool === undefined };
}
