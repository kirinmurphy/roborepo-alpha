// Which sessions used one skill, for a change marker that compares only those (`session_skill`).
// Pure functions over captures and normalized sessions.
import { sessionKeyOf } from "./telemetry-analysis/captures.mjs";

// Returns useOf(session, skill): "used", "not_seen" or "unknown". Pass every capture, before a
// report filter or a token check drops any: a capture left out could be the one that names the skill.
export function sessionSkillUse(events) {
  // Grouped on the first question, because most reports have no marker that asks.
  let captures = null;
  return (session, skill) => {
    captures ??= Map.groupBy(events.filter((event) => event?.schema === 3), sessionKeyOf);
    return skillUse(captures.get(sessionKeyOf(session)) ?? [], skill);
  };
}

// Each capture lists the skills loaded so far in the transcript it read, so a transcript's latest
// capture answers for all of it. Only then can a skill missing everywhere be called not seen.
function skillUse(captures, skill) {
  if (captures.some((capture) => skillList(capture)?.includes(skill))) return "used";
  const transcripts = Map.groupBy(captures.filter((capture) => capture.counter), (capture) => capture.counter);
  if (!transcripts.size) return "unknown";
  return [...transcripts.values()].every(latestHasList) ? "not_seen" : "unknown";
}

// Captures can share the latest time; one without a list leaves the answer open.
function latestHasList(captures) {
  const times = captures.map((capture) => Date.parse(capture.ts));
  const latest = Math.max(...times.filter(Number.isFinite));
  const last = captures.filter((_, index) => times[index] === latest);
  return last.length > 0 && last.every((capture) => skillList(capture) != null);
}

function skillList(capture) {
  const list = capture.session?.skills_loaded;
  return Array.isArray(list) ? list : null;
}

// The sessions a marker compares, out of those in its scope, and how many were left out because
// their use of its skill is unknown. A marker that names no skill keeps them all.
export function sessionsForMarker(sessions, marker, useOf) {
  if (marker.session_skill == null) return { sessions, unknown: 0 };
  const uses = sessions.map((session) => useOf(session, marker.session_skill));
  return { sessions: sessions.filter((_, index) => uses[index] === "used"), unknown: uses.filter((use) => use === "unknown").length };
}
