// Tokens over time for "Where your tokens go": the report's capture timeline summed into buckets
// of any step, split into re-read context, new context and output, plus the events that could move
// the trend (changes the user marked, and setup changes the report observed). Pure functions with
// no DOM, so the chart and the checks read the same values.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const STEPS = { hour: HOUR, day: DAY, week: 7 * DAY };
export const RANGES = { "24h": DAY, "7d": 7 * DAY, "30d": 30 * DAY, all: null };
// More buckets than this crowd the chart past reading; a finer step is offered only below it.
export const MAX_BUCKETS = 120;

// The step a range reads best at: hours for a day or two, days up to two months, then weeks.
export function autoStep(spanMs) {
  if (spanMs <= 2 * DAY) return "hour";
  if (spanMs <= 60 * DAY) return "day";
  return "week";
}

// Steps that keep the range within MAX_BUCKETS.
export function availableSteps(spanMs) {
  return Object.keys(STEPS).filter((step) => Math.ceil(Math.max(spanMs, 1) / STEPS[step]) <= MAX_BUCKETS);
}

// The window a range covers, ending at the report's last capture (not now: a demo or an idle week
// would otherwise show an empty chart). `focus` centers the window on one moment instead.
export function rangeWindow(timeline, range, focus = null) {
  const times = (timeline ?? []).map((row) => Date.parse(row.ts)).filter(Number.isFinite);
  if (!times.length) return null;
  const first = Math.min(...times);
  const last = Math.max(...times);
  if (focus != null) {
    const half = (RANGES[range] ?? 2 * DAY) / 2;
    return { from: focus - half, to: focus + half };
  }
  const span = RANGES[range];
  return span == null ? { from: first, to: last } : { from: Math.max(first, last - span), to: last };
}

// Local-time bucket start: hours and days follow the reader's clock; weeks start on Monday.
export function bucketStart(ms, step) {
  const date = new Date(ms);
  if (step === "hour") {
    date.setMinutes(0, 0, 0);
    return date.getTime();
  }
  date.setHours(0, 0, 0, 0);
  if (step === "week") date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  return date.getTime();
}

function nextBucket(start, step) {
  const date = new Date(start);
  if (step === "hour") date.setHours(date.getHours() + 1);
  else date.setDate(date.getDate() + (step === "week" ? 7 : 1));
  return date.getTime();
}

// Buckets from the window's first to its last, empty ones included so gaps read as gaps. A capture
// without a split (no tokens) adds nothing; sessions count once per bucket they were active in.
export function tokenSeries(timeline, { from, to, step }) {
  const buckets = new Map();
  for (let start = bucketStart(from, step); start <= to; start = nextBucket(start, step)) {
    buckets.set(start, { start, end: nextBucket(start, step), reread: 0, new: 0, output: 0, total: 0, sessions: new Set() });
    if (buckets.size > MAX_BUCKETS * 2) break;
  }
  for (const row of timeline ?? []) {
    const ms = Date.parse(row.ts);
    if (!Number.isFinite(ms) || ms < from || ms > to || !row.parts) continue;
    const bucket = buckets.get(bucketStart(ms, step));
    if (!bucket) continue;
    bucket.reread += row.parts.reread;
    bucket.new += row.parts.new;
    bucket.output += row.parts.output;
    bucket.total += row.parts.reread + row.parts.new + row.parts.output;
    if (row.session_id) bucket.sessions.add(row.session_id);
  }
  return [...buckets.values()].map((bucket) => ({ ...bucket, sessions: bucket.sessions.size }));
}

// The re-read, new and output totals of a series, for the legend under the chart.
export function seriesTotals(series) {
  return series.reduce((sum, bucket) => ({
    cache_read: sum.cache_read + bucket.reread,
    input: sum.input + bucket.new,
    output: sum.output + bucket.output,
    total: sum.total + bucket.total,
  }), { cache_read: 0, input: 0, output: 0, total: 0 });
}

// Events to flag on the chart: each change the user marked, and each day the report saw the setup
// (configured packages) change. Setup changes are observed per session, so several sessions that
// saw the same change are one flag, at the first of them.
export function chartEvents(report) {
  const marked = (report?.conditions?.changes ?? []).map(({ marker }) => ({
    kind: "marked",
    ts: marker.effective_at ?? marker.ts,
    label: marker.title ?? marker.label ?? "Marked change",
  }));
  const setup = new Map();
  for (const change of report?.conditions?.ambient_changes ?? []) {
    const key = change.ambient_hash ?? change.ts;
    if (!setup.has(key) || change.ts < setup.get(key).ts) setup.set(key, { kind: "setup", ts: change.ts, label: "Setup changed" });
  }
  return [...marked, ...setup.values()]
    .filter((event) => Number.isFinite(Date.parse(event.ts)))
    .sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
}
