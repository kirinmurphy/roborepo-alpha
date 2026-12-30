// What a harness's `sessionLog` adapter shares with the others: the record every reader returns, how a
// JSONL log is read, and finding the log of a session started with a known marker in its prompt.
//
// The record: {
//   commands: [{ command, cwd, exitCode, output }]  shell commands that ran, in order. exitCode is null
//             while unknown; output is what the agent was shown. A reader whose background commands show
//             output later also sets shownAt on every command, a number that grows with each result.
//   edits: [{ path, cwd }]                          files changed through the harness's own edit tools
//   moves: [folder]                                 folders the session moved itself into
//   approvals: [{ request, answeredBy }]            requests someone or something had to answer;
//             answeredBy is null when nobody did
//   refusals: [{ request, reason }]                 calls that did not run
//   blockedHosts: [{ host, reason, command }]       network hosts a sandbox blocked
//   finalMessage                                    the agent's last words, or null
// }
import fs from "node:fs";
import { listTranscriptsIn } from "./transcript-locate.mjs";

export function emptySessionRecord() {
  return { commands: [], edits: [], moves: [], approvals: [], refusals: [], blockedHosts: [], finalMessage: null };
}

// Every entry of a JSONL log. A line still being written does not parse, and is skipped.
export function readJsonLines(file) {
  return fs.readFileSync(file, "utf8").split("\n").flatMap((line) => {
    if (!line.trim()) return [];
    try {
      const entry = JSON.parse(line);
      return entry && typeof entry === "object" ? [entry] : [];
    } catch {
      return [];
    }
  });
}

// The log, among those written since `since`, whose first prompt holds `marker`, or null. Another
// session can quote the marker later on, so only the first prompt counts; `firstPrompt(entries)`
// returns null for a log that is not a session someone started.
export function findJsonlSession({ marker, since, root, maxDepth, firstPrompt }) {
  const files = listTranscriptsIn({ root, maxDepth, matches: (name) => name.endsWith(".jsonl"), modifiedSince: since });
  return files.find((file) => firstPrompt(readJsonLines(file))?.includes(marker)) ?? null;
}

// The text of a message's or tool result's content, a string or a list of text blocks.
export function contentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((block) => (typeof block?.text === "string" ? block.text : "")).join("");
}
