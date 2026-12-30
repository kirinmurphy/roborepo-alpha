import { sessionKeyOf } from "./captures.mjs";
import { addStake, captureStake, emptyStake } from "./pricing.mjs";
import { LOOP_REPEAT_THRESHOLD, REPEATABLE_FILE_TOOLS } from "./policy.mjs";
// A loop is one command repeated in a row, found independently within each harness-scoped session.
export function detectLoops(captures, ledger, repositoryNameOf) {
  const bySession = new Map();
  for (const event of captures) {
    if (event.event !== "PostToolUse" || !event.tool?.name) continue;
    const id = sessionKeyOf(event);
    if (!bySession.has(id)) bySession.set(id, []);
    bySession.get(id).push(event);
  }
  const loops = [];
  for (const events of bySession.values()) {
    events.sort((a, b) => a.ts.localeCompare(b.ts));
    const best = longestRun(events);
    if (best.calls.length < LOOP_REPEAT_THRESHOLD) continue;
    // The first call did the work; each repeat after it re-spent tokens.
    const repeats = best.calls.slice(1);
    const wasted = repeats.reduce((sum, event) => sum + (event.delta_tokens || 0), 0);
    const stake = emptyStake();
    for (const event of repeats) {
      const spent = captureStake(event);
      ledger.add(event, "loops", event.delta_tokens || 0, spent);
      addStake(stake, spent);
    }
    const tool = toolLabel(best.calls[0]);
    // A file read is matched by its file only, so repeated reads may cover different parts of it.
    const repeated = best.calls[0].tool.command_hash ? "command" : "file";
    loops.push({
      session_id: events[0].session_id || "unknown",
      repo: repositoryNameOf(best.calls[0]),
      harness: events[0].harness ?? null,
      tool,
      max_repeat: best.calls.length,
      ts: best.calls[0].ts,
      wasted_tokens: wasted,
      stake,
      hint: `${tool} ${repeatedPhrase(repeated)} ${best.calls.length}× in a row — reuse the first result, or change the call before repeating it`,
    });
  }
  return loops.sort((a, b) => b.max_repeat - a.max_repeat);
}

function repeatedPhrase(repeated) {
  return repeated === "file" ? "was called on the same file" : "ran the same command";
}

function toolLabel(event) {
  return event.tool.mcp_tool || event.tool.name;
}

// What a call ran: the tool plus the hash of its command, or of the file it read. A call that
// recorded neither cannot be shown to repeat anything, so it has no identity and ends the run
// before it.
function callIdentity(event) {
  const file = REPEATABLE_FILE_TOOLS.has(event.tool.name) ? event.tool.file_path_hash : null;
  const target = event.tool.command_hash ?? file ?? null;
  return target == null ? null : `${toolLabel(event)}\0${target}`;
}

function longestRun(events) {
  let best = { calls: [] };
  let run = { identity: null, calls: [] };
  for (const event of events) {
    const identity = callIdentity(event);
    if (identity != null && identity === run.identity) run.calls.push(event);
    else run = { identity, calls: identity == null ? [] : [event] };
    if (run.calls.length > best.calls.length) best = { calls: run.calls.slice() };
  }
  return best;
}
