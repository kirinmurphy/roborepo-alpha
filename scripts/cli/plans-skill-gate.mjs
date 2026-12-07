// `roborepo plans skill-gate --harness <id>`: the plan-suite paired-skill gate. The harness runs it,
// through the package's prefilter hook script, before a shell command that names `roborepo plans`.
// When the command writes the plan store and the session loaded a lifecycle skill without every
// skill that skill requires on each run, it prints the harness's output that refuses the command.
//
// It is a backstop, so it fails open: a harness without the capability, input it cannot read, an
// unreadable transcript, or any error exits 0 with no output. A broken gate must never block the
// plan store.
import { gatedSubcommand, missingRequiredSkills, skillGateRefusal } from "../../modules/plan-suite/skill-gate.mjs";
import { getHarnessProvider, hasHarnessProvider } from "../harnesses/registry.mjs";
import { harnessArg, readHookStdin } from "./hook-command-input.mjs";

export function plansSkillGateCommand(args, { input = readHookStdin(), write = (text) => process.stdout.write(text) } = {}) {
  try {
    const output = skillGateHookOutput({ harness: harnessArg(args), input });
    if (output) write(`${output}\n`);
  } catch {
    // Fail open; see the header.
  }
}

// The text the hook prints, or null when the command may run. `skillsRoot` and `provider` let
// checks point the gate at fixture skills and a fixture provider.
export function skillGateHookOutput({ harness, input, skillsRoot, provider = registeredProvider(harness) }) {
  // The platform default: a harness whose provider has no adapter runs no gate.
  if (!provider?.manifest.capabilities.includes("paired-skill-gate")) return null;
  const adapter = provider.adapters.pairedSkillGate;
  const hookInput = adapter.readHookInput(input);
  const subcommand = gatedSubcommand(hookInput.command);
  // Checked before the transcript is read, so an ungated command costs no transcript parse.
  if (!subcommand) return null;
  const gaps = missingRequiredSkills(adapter.loadedSkills(hookInput), { skillsRoot });
  if (!gaps.length) return null;
  return adapter.denyOutput({ reason: skillGateRefusal(subcommand, gaps) });
}

function registeredProvider(harness) {
  return harness && hasHarnessProvider(harness) ? getHarnessProvider(harness) : null;
}
