// Compares the setups sessions ran with, and says which other changes sit near a recorded one.
// Pure functions over the normalized sessions, their configuration snapshots and the report.
//
// A setup is the enabled packages and installed skills of a session's snapshot, plus its harness
// and model. It is keyed on those lists, not on `snapshot_id`, so an app update or a hook-count
// change does not split one setup into several.
import { sessionKeyOf } from "./telemetry-analysis/captures.mjs";
import { splitObservationBoundary } from "./telemetry-boundaries.mjs";
import { CONDITIONS_POLICY } from "./telemetry-observations.mjs";
import { sessionsForMarker } from "./telemetry-skill-use.mjs";

const MINIMUM_SESSIONS = CONDITIONS_POLICY.minimum_cohort;

// Returns { ranked, too_small: { setups, sessions }, unplaced, changes }. `ranked` is grouped by model,
// the one with the most sessions first, and best first within a model: lowest cost per tool call.
// Costs on two models do not compare, so the order across models says nothing about them. Like every comparison here it shows an association, never a cause.
export function buildSetups(sessions, snapshots, report) {
  const snapshotIndex = new Map(snapshots.map((snapshot) => [snapshot.snapshot_id, snapshot]));
  const reportRows = new Map((report.sessions ?? []).map((row) => [sessionKeyOf(row), row]));
  const affected = { spike: keysOf(report.spikes), loop: keysOf(report.loops), "read-warning": keysOf(report.read_warnings) };
  const configured = sessions.map((session) => ({ session, configuration: configurationOf(session, snapshotIndex) }));

  const groups = new Map();
  let unplaced = 0;
  for (const { session, configuration } of configured) {
    // The report row's model is the one its captures name; the normalized session gives its model
    // up when any capture lacks one, which early captures often do.
    const row = reportRows.get(sessionKeyOf(session));
    if (!configuration || !row?.model) {
      unplaced += 1;
      continue;
    }
    const setup = { ...configuration, harness: session.harness, model: row.model };
    const key = JSON.stringify([setup.packages, setup.skills, setup.harness, setup.model]);
    if (!groups.has(key)) groups.set(key, { key, setup, members: [] });
    groups.get(key).members.push({ session, row });
  }

  const all = [...groups.values()];
  const small = all.filter((group) => group.members.length < MINIMUM_SESSIONS);
  return {
    ranked: rankSetups(all.filter((group) => group.members.length >= MINIMUM_SESSIONS)
      .map((group) => ({ key: group.key, ...summarizeGroup(group, affected) }))),
    too_small: { setups: small.length, sessions: small.reduce((sum, group) => sum + group.members.length, 0) },
    unplaced,
    changes: setupChanges(configured),
  };
}

function summarizeGroup({ setup, members }, affected) {
  const trusted = members.map(({ row }) => row).filter((row) => row.tokens_per_tool_call != null);
  const toolCalls = trusted.reduce((sum, row) => sum + row.tool_calls, 0);
  // An assumed or partial cost would rank a setup by how its captures were priced.
  const costed = trusted.filter((row) => row.cost_state === "complete");
  const costedCalls = costed.reduce((sum, row) => sum + row.tool_calls, 0);
  const rate = (keys) => members.filter(({ session }) => keys.has(sessionKeyOf(session))).length / members.length;
  return {
    setup,
    sessions: members.length,
    // Pooled, as the tokens.per_tool_call metric is; null when no session's count can be trusted.
    tokens_per_tool_call: toolCalls > 0 ? Math.round(trusted.reduce((sum, row) => sum + row.total_tokens, 0) / toolCalls) : null,
    // Null below the minimum of complete sessions, however many the setup has.
    cost_per_tool_call: costed.length >= MINIMUM_SESSIONS && costedCalls > 0 ? Math.round(costed.reduce((sum, row) => sum + row.cost, 0) / costedCalls) : null,
    cost_sessions: costed.length,
    problem_rates: Object.fromEntries(Object.entries(affected).map(([kind, keys]) => [kind, rate(keys)])),
    first_seen: members.map(({ session }) => session.first_seen).sort()[0],
    last_seen: members.map(({ session }) => session.last_seen).sort().at(-1),
  };
}

// Ties go to the setup with more sessions, then to key order. A setup with no figure comes last in
// its model.
function rankSetups(groups) {
  const modelSessions = new Map();
  for (const { setup, sessions } of groups) modelSessions.set(setup.model, (modelSessions.get(setup.model) ?? 0) + sessions);
  const figure = (group) => group.cost_per_tool_call ?? Number.MAX_VALUE;
  return [...groups]
    .sort((a, b) => modelSessions.get(b.setup.model) - modelSessions.get(a.setup.model) || a.setup.model.localeCompare(b.setup.model)
      || figure(a) - figure(b) || b.sessions - a.sessions || a.key.localeCompare(b.key))
    .map(({ key, ...group }) => group);
}

const keysOf = (rows) => new Set((rows ?? []).map(sessionKeyOf));

// The packages and skills a session ran with, or null when its snapshots are missing, unreadable,
// or disagree because the setup changed while it ran.
function configurationOf(session, snapshotIndex) {
  const snapshots = [...new Set(session.rows.map((row) => row.config_snapshot_id).filter(Boolean))].map((id) => snapshotIndex.get(id));
  if (!snapshots.length || !snapshots.every(readable)) return null;
  const configurations = new Map(snapshots.map((snapshot) => {
    const configuration = { packages: [...snapshot.packages].sort(), skills: [...snapshot.skills].sort() };
    return [JSON.stringify(configuration), configuration];
  }));
  return configurations.size === 1 ? [...configurations.values()][0] : null;
}

function readable(snapshot) {
  return snapshot?.schema === 2 && ["packages", "skills"].every((dimension) =>
    snapshot.evaluability?.[dimension] === true && !snapshot.unavailable?.includes(dimension) && Array.isArray(snapshot[dimension]));
}

// Each session whose packages or skills differ from the one before it in the same harness. Sessions
// whose configuration cannot be read are passed over, so a change across one is still seen.
function setupChanges(configured) {
  const previous = new Map();
  const changes = [];
  const ordered = configured.filter(({ session, configuration }) => configuration && session.first_seen)
    .sort((a, b) => a.session.first_seen.localeCompare(b.session.first_seen) || a.session.id.localeCompare(b.session.id));
  for (const { session, configuration } of ordered) {
    const last = previous.get(session.harness);
    previous.set(session.harness, configuration);
    if (!last) continue;
    const packages = difference(last.packages, configuration.packages);
    const skills = difference(last.skills, configuration.skills);
    if (packages || skills) changes.push({ at: session.first_seen, harness: session.harness, packages: packages ?? NO_DIFFERENCE, skills: skills ?? NO_DIFFERENCE });
  }
  return changes;
}

const NO_DIFFERENCE = Object.freeze({ added: [], removed: [] });

function difference(before, after) {
  const added = after.filter((id) => !before.includes(id));
  const removed = before.filter((id) => !after.includes(id));
  return added.length || removed.length ? { added, removed } : null;
}

// One entry per change marker: its verdicts, and what else changed close enough to it to be judged
// along with it. `changes` are the conditions report's, `setupChangeList` buildSetups' full list, `useOf` sessionSkillUse's.
export function describeChanges(changes, sessions, setupChangeList, useOf) {
  return changes.map((change) => {
    const { marker } = change;
    const compared = sessionsForMarker(inScope(marker, sessions), marker, useOf);
    const span = nearbySpan(marker, judgedSessions(change, compared.sessions));
    return {
      marker_id: marker.marker_id,
      title: marker.title,
      action_kind: marker.action_kind ?? null,
      scope: marker.scope,
      repository_id: marker.repository_id ?? null,
      session_skill: marker.session_skill ?? null,
      // A metric is compared over every session with token captures, whatever the report's filter, so
      // its own count can differ from the report's.
      unknown_skill_sessions: change.metric_comparison?.unknown_condition ?? compared.unknown,
      effective_at: markerTime(marker),
      nearby_span: span,
      overlaps: span ? overlapsOf(marker, span, setupChangeList, changes.map((other) => other.marker)) : [],
      verdicts: verdictsOf(change),
    };
  });
}

// A verdict that kept only some of the sessions reaches back further to find enough of them.
function judgedSessions(change, sessions) {
  const kept = change.metric_comparison?.compared_sessions;
  if (!kept) return sessions;
  const keys = new Set(kept);
  return sessions.filter((session) => keys.has(sessionKeyOf(session)));
}

// A metric answers for the whole change; without one, each watched problem kind has its own verdict.
function verdictsOf(change) {
  if (change.metric_comparison) return [{ metric: change.metric_comparison.metric, event_kind: null, ...change.metric_comparison.status }];
  return change.comparisons.map((comparison) => ({ metric: null, event_kind: comparison.event_kind, ...comparison.status }));
}

function inScope(marker, sessions) {
  return sessions.filter((session) => marker.scope === "all" || (marker.repository_id && session.repository_id === marker.repository_id));
}

// From the start of the 10th compared session before the marker to the start of the 10th after it,
// 10 being what a verdict needs on each side. A wider span would flag nearly every verdict: the
// comparisons themselves reach back to the first session ever captured.
function nearbySpan(marker, sessions) {
  if (marker.scope !== "all" && !marker.repository_id) return null;
  const { before, after } = splitObservationBoundary(sessions, marker);
  const starts = (side) => side.map((session) => session.first_seen).sort();
  return {
    from: starts(before).slice(-MINIMUM_SESSIONS)[0] ?? markerTime(marker),
    to: starts(after).slice(0, MINIMUM_SESSIONS).at(-1) ?? markerTime(marker),
  };
}

function overlapsOf(marker, span, setupChangeList, markers) {
  const inside = (at) => Date.parse(at) >= Date.parse(span.from) && Date.parse(at) <= Date.parse(span.to);
  const setups = setupChangeList.filter((change) => inside(change.at) && !isOwnSetupChange(marker, change))
    .map((change) => ({ kind: "setup", ...change }));
  const others = markers.filter((other) => other.marker_id !== marker.marker_id && sharesScope(marker, other) && inside(markerTime(other)))
    .map((other) => ({ kind: "marker", at: markerTime(other), marker_id: other.marker_id, title: other.title }));
  return [...setups, ...others].sort((a, b) => a.at.localeCompare(b.at));
}

// A repo's sessions are touched by changes made there or everywhere, never by another repo's. An
// all-repos marker covers every session, so any other change can have reached some of them.
function sharesScope(marker, other) {
  return marker.scope === "all" || other.scope === "all" || other.repository_id === marker.repository_id;
}

// A marker that names the package it records is that setup change, not a second one beside it. The
// skills a named package brings or takes with it belong to the same change.
function isOwnSetupChange(marker, change) {
  const packages = [...change.packages.added, ...change.packages.removed];
  const skills = [...change.skills.added, ...change.skills.removed];
  return packages.every((id) => marker.packages?.includes(id))
    && (packages.length > 0 || skills.every((id) => marker.skills?.includes(id)));
}

const markerTime = (marker) => marker.effective_at ?? marker.ts;
