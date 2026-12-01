import { hasHarnessProvider, getHarnessProvider } from "../../harnesses/registry.mjs";
// Provider session IDs are unique only within a harness. Rate-limit support is capability-driven.
export function hasTokens(event) {
  return event && event.tokens && typeof event.tokens.total === "number";
}

export function sessionKeyOf(event) {
  return JSON.stringify([event.harness ?? null, event.session_id || "unknown"]);
}

export function hasRateLimitsCapability(harness) {
  return hasHarnessProvider(harness) && getHarnessProvider(harness).manifest.capabilities.includes("telemetry-rate-limits");
}

// Whether a capture's stored total is known to run high. The harness's provider answers, since
// only it knows how its transcripts were once parsed; a harness without the method is never marked.
export function overstatedTotal(event) {
  if (!hasHarnessProvider(event.harness)) return false;
  return getHarnessProvider(event.harness).adapters.transcripts?.overstatedTotal?.(event) === true;
}

export function minStr(a, b) { return a <= b ? a : b; }
export function maxStr(a, b) { return a >= b ? a : b; }
