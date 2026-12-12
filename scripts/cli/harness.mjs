// `roborepo harness ...` command implementations. Thin CLI layer over
// scripts/harnesses/{registry,discovery,state,harness-runtime}.mjs — this module owns argument parsing
// and console output only; harness provider logic stays in scripts/harnesses/.

import { listHarnessProviders, getHarnessProvider, hasHarnessProvider } from "../harnesses/registry.mjs";
import { refreshHarnessState, setHarnessEnabled } from "../harnesses/service.mjs";
import { readHarnessState } from "../harnesses/state.mjs";
import { resolveHarnessPath, hasHarnessPath } from "../harnesses/paths.mjs";
import { detectHarnessProvider } from "../harnesses/discovery.mjs";
import { harnessInstalled } from "../harnesses/installed.mjs";

function requireProviderId(rest, label) {
  const id = rest[0];
  if (!id) {
    console.error(`usage: roborepo harness ${label} <id>`);
    process.exit(2);
  }
  if (!hasHarnessProvider(id)) {
    const known = listHarnessProviders().map((p) => p.id).join(", ");
    console.error(`unknown harness: ${id}. Known harnesses: ${known}`);
    process.exit(2);
  }
  return id;
}

export function harnessList() {
  const state = readHarnessState();
  for (const provider of listHarnessProviders()) {
    const entry = state.providers[provider.id];
    const status = entry?.enabled ? "enabled" : "disabled";
    const confidence = entry?.confidence ?? "absent";
    const runtimes = [...new Set((entry?.evidence ?? []).filter((item) => item.kind === "executable").map((item) => item.source))].join("+") || "none";
    console.log(`${provider.id}\t${provider.manifest.displayName}\t${status}\t${confidence}\t${runtimes}`);
  }
}

export function harnessInspect(rest) {
  const id = requireProviderId(rest, "inspect");
  const provider = getHarnessProvider(id);
  const state = readHarnessState();
  const entry = state.providers[id] ?? null;
  console.log(JSON.stringify({ manifest: provider.manifest, state: entry, runtimes: entry?.evidence.filter((item) => item.kind === "executable") ?? [], warnings: entry?.warnings ?? [] }, null, 2));
}

export function harnessRefresh() {
  refreshHarnessState();
  harnessList();
}

export function harnessEnable(rest) {
  const id = requireProviderId(rest, "enable");
  setHarnessEnabled(id, true);
  console.log(`enabled: ${id}`);
}

export function harnessDisable(rest) {
  const id = requireProviderId(rest, "disable");
  setHarnessEnabled(id, false);
  console.log(`disabled: ${id}`);
}

// Live filesystem discovery, independent of ~/.roborepo/harnesses/state.json — install/uninstall/
// repair/doctor need to know which harnesses are present before any state file exists (a fresh
// install has none yet), so this must not depend on readHarnessState(). This is the row source
// shell installers consume instead of re-implementing provider presence checks
// (manifests/platform/harnesses.tsv's harness_present) or the provider manifest schema themselves.
//
// "present" here is deliberately narrower than discovery's "detected" (which also counts an
// executable on PATH with no home dir yet as present, useful for `harness list`/`refresh` signal).
// Shell install, repair, and doctor steps write or check only where it is "1" (harnessInstalled).
// Uninstall reads the home path and ignores it.
// One row per provider: id, home path, "1"/"0" presence, display name, root-config home
// path, discovery confidence. The root-config
// path's basename follows the same convention as this repo's generated/<id>/<basename> build
// output, so shell installers can derive their generated-source path from it instead of
// hardcoding a per-harness filename.
export function harnessDetected() {
  for (const provider of listHarnessProviders()) {
    const homePath = resolveHarnessPath(provider.manifest, "home");
    const present = harnessInstalled(provider.id) ? "1" : "0";
    const rootConfigPath = hasHarnessPath(provider.manifest, "rootConfig")
      ? resolveHarnessPath(provider.manifest, "rootConfig")
      : "";
    const confidence = detectHarnessProvider(provider.manifest).confidence;
    console.log(`${provider.id}\t${homePath}\t${present}\t${provider.manifest.displayName}\t${rootConfigPath}\t${confidence}`);
  }
}
