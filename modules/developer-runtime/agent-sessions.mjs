// Which processes are coding-agent sessions. A session can listen on local ports from the checkout it
// works in, so by its ports and folder alone it looks like a dev server. Whatever stops servers or
// removes a worktree asks here first.
//
// A process is a session when the program it runs is a harness's executable, or that name with a
// suffix (`opencode-cli`). Only the program counts: a path or argument that mentions a harness does not.

import path from "node:path";
import { defaultRunCommand } from "./command-exec.mjs";
import { agentForProgram } from "./provenance.mjs";

const PS_TIMEOUT_MS = 3000;
// A harness installed as a script runs under one of these, so its own name is the script's.
const INTERPRETER = /^(node|bun|deno)$/;

// The agent's name for each of `pids`: a string for a session, null for any other program. A pid `ps`
// did not describe is absent, so a caller can tell "not an agent" from "unknown".
export async function identifyAgentSessions(pids, { runCommand = defaultRunCommand } = {}) {
  const agents = new Map();
  if (!pids.length) return agents;
  // Loaded here and not at the top: the registry fixes the state folder's path when it loads, and
  // everything that uses Runtime imports this module.
  const { listHarnessProviders } = await import("../../scripts/harnesses/registry.mjs");
  const harnesses = listHarnessProviders().map(({ manifest }) => ({ label: manifest.displayName, executables: manifest.detection.executables }));
  // Two reads, because each hides something: `comm` keeps a path with spaces in one piece, and `args`
  // shows the script an interpreter runs, or the title a CLI gave itself.
  const [programs, commandLines] = await Promise.all(["comm", "args"].map((field) => readPs(field, pids, runCommand)));
  for (const [pid, program] of programs) {
    if (!commandLines.has(pid)) continue;
    agents.set(pid, agentNamed(program, harnesses) ?? agentNamed(scriptOrTitle(program, commandLines.get(pid)), harnesses));
  }
  return agents;
}

async function readPs(field, pids, runCommand) {
  const rows = new Map();
  try {
    const result = await runCommand("ps", ["-o", `pid=,${field}=`, "-p", pids.join(",")], { timeoutMs: PS_TIMEOUT_MS });
    for (const line of String(result.stdout ?? result).split("\n")) {
      const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
      if (match) rows.set(Number(match[1]), match[2]);
    }
  } catch {
    // `ps` also fails when every pid is gone. Either way nothing is known about them.
  }
  return rows;
}

function scriptOrTitle(program, commandLine) {
  if (!INTERPRETER.test(path.basename(program))) return null;
  const [first, ...rest] = commandLine.split(/\s+/);
  return INTERPRETER.test(path.basename(first)) ? rest.find((word) => !word.startsWith("-")) ?? null : first;
}

function agentNamed(program, harnesses) {
  if (!program) return null;
  const name = path.basename(program).toLowerCase();
  const harness = harnesses.find(({ executables }) => executables.some((executable) => name === executable || name.startsWith(`${executable}-`)));
  return harness?.label ?? agentForProgram(name)?.label ?? null;
}

// "an agent session is open there (Claude Code, pid 37966)", for a reason a person reads.
export function describeSessions(sessions) {
  const names = sessions.map((session) => `${session.agent}, pid ${session.pid}`).join("; ");
  return `${sessions.length === 1 ? "an agent session is" : `${sessions.length} agent sessions are`} open there (${names})`;
}

// What frees a checkout those sessions hold.
export function freeSessions(sessions) {
  return sessions.length === 1 ? "leave the worktree or close that session" : "leave the worktree in each session or close it";
}
