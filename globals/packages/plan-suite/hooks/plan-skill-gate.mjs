// Prefilter for the plan-suite paired-skill gate. The harness runs this before every shell command,
// as `node <harness hooks>/plan-skill-gate.mjs <harness id>`, with the hook input on stdin.
//
// Starting `roborepo` costs more than a bare Node start, so this file imports only Node built-ins
// and hands the input to `roborepo plans skill-gate` only when the input names `roborepo plans`.
// Every other command passes after one Node start. The gate decides; this file relays its output,
// and stays silent when the gate fails, so it never blocks a command itself.
import fs from "node:fs";

// The input is JSON, so the two words may be apart by more than a space: a closing quote
// (`"roborepo" plans`), an escaped tab, or the `","` between argv items. Matching loosely only
// costs a `roborepo` start; the gate does the exact parse.
// No text matches the separator group in two ways: after a backslash, the first alternative takes
// only `t` or `n`, which the second cannot. So a long run that never reaches `plans` is scanned
// once instead of being retried every way it could be split.
const PLANS_COMMAND = /roborepo(?:\\[tn]|[\s"',\\])+plans\b/;
// Long enough for a cold `roborepo` start and a transcript parse; a hung gate must not hang the shell.
const GATE_TIMEOUT_MS = 10_000;

const harness = process.argv[2];
let input = "";
try {
  input = fs.readFileSync(0, "utf8");
} catch {
  // No input: nothing to check.
}

if (harness && PLANS_COMMAND.test(input)) {
  // Loaded here so the common path, a command that is not a plans command, never pays for it.
  const { spawnSync } = await import("node:child_process");
  const gate = spawnSync("roborepo", ["plans", "skill-gate", "--harness", harness], {
    input,
    encoding: "utf8",
    timeout: GATE_TIMEOUT_MS,
    // Windows installs `roborepo` as a .cmd shim, which only a shell resolves.
    shell: process.platform === "win32",
  });
  if (gate.status === 0 && gate.stdout) process.stdout.write(gate.stdout);
}
