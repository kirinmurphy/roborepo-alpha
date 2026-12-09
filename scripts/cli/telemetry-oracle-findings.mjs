import { hasTokens, sessionKey, mcpServer } from "./telemetry-oracle-observations.mjs";

const LOOP_REPEAT_THRESHOLD = 8;
const LARGE_DOCUMENT_READ_CHARS = 20_000;
const REPEATED_DOCUMENT_READ_COUNT = 2;
const DOC_EXTS = new Set([".md", ".mdx", ".rst", ".txt"]);
const SOURCE_EXTS = new Set([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".json", ".css", ".scss", ".sh", ".py", ".rb", ".go", ".rs", ".java", ".kt", ".swift", ".php", ".cs", ".cpp", ".c", ".h", ".hpp", ".toml", ".yaml", ".yml"]);

export function spikeSessions(operations, evidence) {
  const growth = counterGrowth(operations.filter(hasTokens), evidence.filter(hasTokens));
  const deltas = growth.map((entry) => entry.growth).filter((value) => value > 0);
  let threshold = 50_000;
  if (deltas.length >= 2) {
    const mean = deltas.reduce((sum, value) => sum + value, 0) / deltas.length;
    const variance = deltas.reduce((sum, value) => sum + (value - mean) ** 2, 0) / deltas.length;
    threshold = Math.max(threshold, Math.round(mean + 2 * Math.sqrt(variance)));
  }
  return new Set(growth.filter((entry) => threshold > 0 && entry.growth >= threshold).map((entry) => sessionKey(entry.row)));
}

// How much each capture grew the running total it belongs to. A session can hold several running
// totals (one per transcript), so each capture is first placed on one: by its `counter` label once
// that label has been seen, otherwise on the total it could have grown from — the highest one that
// does not exceed it. A first-seen label takes over an unlabelled total it continues.
function counterGrowth(captures, evidence) {
  const perSession = new Map();
  for (const row of captures) {
    const key = sessionKey(row);
    if (!perSession.has(key)) perSession.set(key, []);
    perSession.get(key).push(row);
  }
  // Each labelled total's first reading anywhere in the evidence: `captures` keeps one row per
  // operation, so the reading that saw the first growth can be missing from it.
  const firstReading = new Map();
  for (const row of [...evidence].sort(byCaptureOrder)) {
    const key = JSON.stringify([sessionKey(row), row.counter]);
    if (row.counter != null && !firstReading.has(key)) firstReading.set(key, row);
  }
  const out = [];
  for (const rows of perSession.values()) {
    rows.sort(byCaptureOrder);
    const totals = []; // [{ label, value }]
    let first = true;
    for (const row of rows) {
      const label = row.counter ?? null, value = row.tokens.total;
      let home = label === null ? undefined : totals.find((entry) => entry.label === label);
      if (!home) {
        const eligible = totals.filter((entry) => entry.value <= value && (label === null || entry.label === null));
        home = eligible.sort((a, b) => b.value - a.value)[0];
        if (home && label !== null) home.label = label;
      }
      let growth = home ? Math.max(0, value - home.value) : value;
      // The evidence can start partway through a running total (the spool trims, a report can be
      // windowed). The growth recorded with a total's first reading then says how much of it came
      // earlier. That record is usable for the session's opening capture and for any labelled total;
      // unlabelled captures recorded growth across totals.
      if (!home && (first || label !== null)) {
        const reading = label === null ? row : firstReading.get(JSON.stringify([sessionKey(row), label]));
        const earlier = Number.isFinite(reading.delta_tokens) ? reading.tokens.total - Math.max(0, reading.delta_tokens) : 0;
        growth = Math.max(0, value - Math.max(0, earlier));
      }
      first = false;
      if (home) home.value = value; else totals.push({ label, value });
      out.push({ row, growth });
    }
  }
  return out;
}

function byCaptureOrder(a, b) {
  return String(a.ts).localeCompare(String(b.ts))
    || String(a.spool_provenance?.source ?? "").localeCompare(String(b.spool_provenance?.source ?? ""))
    || (a.spool_provenance?.sequence ?? 0) - (b.spool_provenance?.sequence ?? 0);
}

export function loopSessions(operations) {
  const groups = new Map();
  for (const row of operations.filter(hasTokens)) {
    if (row.event !== "PostToolUse" || !row.tool?.name) continue;
    const key = sessionKey(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const affected = new Set();
  for (const [key, rows] of groups) {
    let previous = null, run = 0, best = 0;
    for (const row of rows.sort((a, b) => String(a.ts).localeCompare(String(b.ts)))) {
      // Only the same command again, or the same file read again, counts; any other call breaks the run.
      const target = row.tool.command_hash ?? (row.tool.name === "Read" ? row.tool.file_path_hash : null);
      const call = target == null ? null : JSON.stringify([row.tool.mcp_tool || row.tool.name, target]);
      run = call === null ? 0 : call === previous ? run + 1 : 1;
      previous = call;
      best = Math.max(best, run);
    }
    if (best >= LOOP_REPEAT_THRESHOLD) affected.add(key);
  }
  return affected;
}

function isNativeSourceRead(row) {
  const name = row.tool?.name || row.last_result?.tool;
  if (!["Read", "Grep", "Glob", "Bash"].includes(name)) return false;
  if (SOURCE_EXTS.has(row.tool?.file_ext)) return true;
  return name === "Bash" && (row.tool?.command_chars || 0) > 0 && (row.last_result?.chars || 0) > 0;
}

export function readWarningSessions(operations) {
  const affected = new Set(), byDocument = new Map(), bySession = new Map();
  for (const row of operations) {
    const key = sessionKey(row);
    if (!bySession.has(key)) bySession.set(key, []);
    bySession.get(key).push(row);
    const fileHash = row.tool?.file_path_hash, extension = row.tool?.file_ext;
    if (row.event === "PostToolUse" && row.last_result?.chars >= LARGE_DOCUMENT_READ_CHARS && DOC_EXTS.has(extension)) affected.add(key);
    if (row.event === "PostToolUse" && fileHash && DOC_EXTS.has(extension)) {
      const documentKey = `${key}:${fileHash}`;
      const current = byDocument.get(documentKey) ?? { key, count: 0, chars: 0 };
      current.count += 1;
      current.chars += row.last_result?.chars || 0;
      byDocument.set(documentKey, current);
    }
  }
  const repeated = new Set();
  for (const row of byDocument.values()) if (row.count >= REPEATED_DOCUMENT_READ_COUNT && row.chars >= LARGE_DOCUMENT_READ_CHARS) {
    affected.add(row.key); repeated.add(row.key);
  }
  return affected;
}
