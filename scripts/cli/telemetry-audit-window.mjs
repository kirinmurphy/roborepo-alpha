// What was captured since the last telemetry audit, so an audit can say what is new.
import { hasTokens, sessionKeyOf } from "./telemetry-analysis/captures.mjs";

// The tag an audit run puts on the note marker that records it.
export const AUDIT_MARKER_TAG = "telemetry-audit";

// `rows` carry recomputed per-capture deltas, so a session that spans the audit adds only what it
// used after it. With no audit recorded, everything counts and `audited_at` is null.
export function sinceLastAudit(rows, markers) {
  const auditedAt = markers.filter((marker) => marker.type === "note" && marker.tags?.includes(AUDIT_MARKER_TAG))
    .map((marker) => marker.ts).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1) ?? null;
  const later = rows.filter((row) => hasTokens(row) && (!auditedAt || Date.parse(row.ts) > Date.parse(auditedAt)));
  return {
    audited_at: auditedAt,
    sessions: new Set(later.map(sessionKeyOf)).size,
    tokens: later.reduce((sum, row) => sum + (row.delta_tokens || 0), 0),
  };
}
