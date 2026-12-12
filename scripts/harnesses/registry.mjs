// Trusted static harness-provider registry. RoboRepo-owned executable adapter bindings only —
// a user workspace can enable/disable/configure a known provider but cannot name an arbitrary
// module for RoboRepo to execute. See contract.mjs for validation and capability vocabulary.

import { claudeProvider } from "./claude/index.mjs";
import { codexProvider } from "./codex/index.mjs";
import { opencodeProvider } from "./opencode/index.mjs";

const PROVIDERS = new Map([
  [claudeProvider.id, claudeProvider],
  [codexProvider.id, codexProvider],
  [opencodeProvider.id, opencodeProvider],
]);

export function listHarnessProviders() {
  return [...PROVIDERS.values()];
}

export function getHarnessProvider(id) {
  const provider = PROVIDERS.get(id);
  if (!provider) throw new Error(`unsupported harness: ${id}`);
  return provider;
}

export function hasHarnessProvider(id) {
  return PROVIDERS.has(id);
}

// The human-facing name for a provider id, falling back to the id itself when the id is unknown.
// Centralized so every caller that summarizes detected harnesses (init's handoff message, the
// `web` first-run banner, `harness list`) renders the same name and cannot drift.
export function harnessDisplayName(id) {
  return PROVIDERS.get(id)?.manifest.displayName ?? id;
}
