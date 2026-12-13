import type { ZmHostReport } from "@t3tools/zm-client/host";
import { describe, expect, it } from "vite-plus/test";

import {
  hostCheckFailure,
  hostChecks,
  hostHeadline,
  rootCommandLead,
  hostReady,
  parseImages,
  PARTLY_RAN,
  NO_POOL,
  shareFailureNote,
  sharePool,
  sizeOutcome,
} from "./zmHost.logic";

const DIGEST = "b".repeat(64);

const report = (overrides: Partial<ZmHostReport> = {}): ZmHostReport => ({
  os: "linux",
  arch: "amd64",
  cores: 16,
  ram_mb: 65536,
  free_disk_gb: 300.4,
  kvm: false,
  kvm_problem: "/dev/kvm is not readable",
  layers: [
    {
      name: "oci",
      available: true,
      supported: true,
      version: "27.3",
      isolation: "sandboxed-kernel",
    },
  ],
  share: 0.5,
  sizes: [
    { name: "c1m2", cpu: 1, memory_mb: 2048 },
    { name: "c2m4", cpu: 2, memory_mb: 4096 },
  ],
  best_layer: "oci",
  ...overrides,
});

describe("hostReady and hostHeadline", () => {
  it("collapses a healthy host to one line naming layer and sizes", () => {
    expect(hostReady(report())).toBe(true);
    expect(hostHeadline(report())).toBe(
      "This computer lends VMs: c1m2, c2m4 on oci (up to 50% of it)",
    );
  });

  it("is not ready while a root step is pending, no layer is chosen, or no size fits", () => {
    const pending = report({ root_command: "sudo sh -c 'true'" });
    expect(hostReady(pending)).toBe(false);
    expect(hostHeadline(pending)).toMatch(/root step/);
    expect(rootCommandLead(pending)).toBe("Run once as root, then Re-check:");
    // The panel may show another machine: the card names the one the command is for.
    const remote = report({ root_command: "sudo sh -c 'true'", machine: "dev-05", os: "linux" });
    expect(hostHeadline(remote)).toBe("dev-05 (Linux): Needs one root step before it can host");
    expect(rootCommandLead(remote)).toBe("Run once as root on dev-05 (Linux), then Re-check:");
    expect(hostHeadline(report({ machine: "mac", os: "darwin" }))).toMatch(
      /^mac \(macOS\) lends VMs/,
    );
    expect(hostReady(report({ best_layer: "" }))).toBe(false);
    expect(hostReady(report({ sizes: null }))).toBe(false);
    expect(hostHeadline(report({ best_layer: "", layers: null, sizes: null }))).toMatch(
      /no VM layer/,
    );
  });
});

describe("hostChecks", () => {
  it("lists layer, isolation, KVM and the machine", () => {
    expect(hostChecks(report()).map((check) => [check.label, check.detail, check.tone])).toEqual([
      ["Layer", "oci 27.3", "ok"],
      ["Isolation", "sandboxed-kernel", "ok"],
      ["KVM", "/dev/kvm is not readable", "warn"],
      ["Machine", "16 cores, 64 GB RAM, 300 GB free", "ok"],
    ]);
  });

  it("puts each layer's problems on the Layer row when none is chosen", () => {
    const [layer] = hostChecks(
      report({
        best_layer: "",
        layers: [{ name: "oci", available: false, supported: true, problems: ["no runtime"] }],
      }),
    );
    expect(layer).toEqual({ label: "Layer", detail: "oci: no runtime", tone: "bad" });
  });
});

describe("parseImages", () => {
  it("splits on whitespace, dedupes and separates pinned refs from the rest", () => {
    const good = `registry.example/a@sha256:${DIGEST}`;
    expect(parseImages(`${good}\n  ${good}  other:latest,x@sha256:${DIGEST}\n`)).toEqual({
      valid: [good],
      invalid: ["other:latest,x@sha256:" + DIGEST],
    });
    expect(parseImages("  ")).toEqual({ valid: [], invalid: [] });
  });
});

describe("sizeOutcome", () => {
  const base = { size: { name: "c1m2", cpu: 1, memory_mb: 2048 }, binding: "b", passed: false };
  it("tells bound, failed and still bound from an earlier run apart", () => {
    expect(sizeOutcome({ ...base, passed: true, bound: true }, false)).toBe("bound");
    expect(sizeOutcome({ ...base, bound: false }, false)).toBe("failed");
    expect(sizeOutcome({ ...base, bound: false, still_bound: true }, false)).toBe("still-bound");
    expect(sizeOutcome({ ...base, bound: false }, true)).toBe("planned");
  });
});

describe("hostCheckFailure", () => {
  it("hides the card for a zm without host, but not for a transient failure", () => {
    expect(hostCheckFailure({ reason: "not_installed", message: "zm is not installed" })).toBe(
      "absent",
    );
    expect(
      hostCheckFailure({
        reason: "command_failed",
        message: 'zm host exited 1: Error: unknown command "host" for "zm"',
      }),
    ).toBe("absent");
    expect(
      hostCheckFailure({
        reason: "command_failed",
        message: "zm host did not answer within 15 seconds.",
      }),
    ).toBe("failed");
    expect(hostCheckFailure({ reason: "unexpected_output", message: "x" })).toBe("failed");
    expect(hostCheckFailure(new Error("socket closed"))).toBe("failed");
    expect(hostCheckFailure(null)).toBe("failed");
  });
});

describe("shareFailureNote", () => {
  it("warns that a transport failure may have partly run, and shows zm's own refusal as is", () => {
    expect(shareFailureNote(new Error("socket closed"))).toBe(PARTLY_RAN);
    expect(shareFailureNote(null)).toBe(PARTLY_RAN);
    expect(
      shareFailureNote({
        reason: "command_failed",
        message: "zm host did not answer within 15 minutes.",
      }),
    ).toBe(PARTLY_RAN);
    expect(
      shareFailureNote({ reason: "command_failed", message: " layer oci is not ready\n" }),
    ).toBe("layer oci is not ready");
    expect(shareFailureNote({ reason: "command_failed", message: "" })).toBe(PARTLY_RAN);
    expect(
      shareFailureNote({
        reason: "command_failed",
        message: "zm host share exited 1: layer oci is not ready\nrun the root line first",
      }),
    ).toBe("layer oci is not ready\nrun the root line first");
    expect(
      shareFailureNote({ reason: "command_failed", message: "zm host share exited 137." }),
    ).toBe(PARTLY_RAN);
  });
});

describe("sharePool", () => {
  it("uses the one joined pool, waits for a choice among several, and names none for zero", () => {
    expect(sharePool([], null)).toEqual({ pool: undefined, mustPick: false });
    expect(sharePool(["friends"], null)).toEqual({ pool: "friends", mustPick: false });
    expect(sharePool(["acme", "friends"], null)).toEqual({ pool: undefined, mustPick: true });
    expect(sharePool(["acme", "friends"], "acme")).toEqual({ pool: "acme", mustPick: false });
    // A choice that left the list (revoked since) is no choice.
    expect(sharePool(["acme", "friends"], "gone")).toEqual({ pool: undefined, mustPick: true });
    // "None" is a choice: no pool, and Preview and Share run.
    expect(sharePool(["acme", "friends"], NO_POOL)).toEqual({ pool: undefined, mustPick: false });
  });
});
