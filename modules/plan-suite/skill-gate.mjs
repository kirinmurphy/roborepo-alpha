// The paired-skill gate's platform rules: which `roborepo plans` commands it holds, which skills a
// lifecycle skill requires on every run, and the refusal it gives. Harness-specific input, transcript
// reading, and output live in each provider's `paired-skill-gate` adapter; this module names no
// harness.
//
// A lifecycle skill is a skill the plan-suite package ships. The gate enforces only `requires` rows
// whose Load when is `Always`: a row anchored to a mode or step cannot be checked, because nothing
// outside the agent knows which mode or step it is in.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isAlwaysCondition, pairedSkillRows } from "../../scripts/cli/skill-package-boundaries.mjs";
import { LIFECYCLE_MODEL } from "./lifecycle-manifest.mjs";

export const LIFECYCLE_SKILLS_ROOT = fileURLToPath(new URL("../../globals/packages/plan-suite/skills/", import.meta.url));

// The subcommands that write the plan store: the two direct writes, and every lifecycle transition.
export const GATED_SUBCOMMANDS = Object.freeze(["save", "approve", ...LIFECYCLE_MODEL.transitions.map((transition) => transition.id)]);
const GATED = new Set(GATED_SUBCOMMANDS);

// Words a shell command may open with before the program it runs.
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const PREFIX_WORDS = new Set(["env", "command", "exec", "time", "nohup", "sudo"]);

// The gated subcommand a shell command runs, or null. Each `&&`, `||`, `;`, `|`, `&`, or newline
// separated part is checked on its own, after any subshell or group opener, leading variable
// assignments, and prefix words. Quoting is stripped, not interpreted: a part whose first word is
// not `roborepo` never matches.
export function gatedSubcommand(commandText) {
  if (typeof commandText !== "string") return null;
  for (const part of commandText.split(/&&|\|\||[;|&\n]/)) {
    const words = part.trim().replace(/^[({\s]+/, "").split(/\s+/).map((word) => word.replace(/^["']|["']$/g, ""));
    while (words.length && (ENV_ASSIGNMENT.test(words[0]) || PREFIX_WORDS.has(words[0]))) words.shift();
    if (path.basename(words[0] || "") !== "roborepo" || words[1] !== "plans") continue;
    if (GATED.has(words[2])) return words[2];
  }
  return null;
}

// Each lifecycle skill under `skillsRoot`, mapped to the skills its `Always` `requires` rows name.
export function alwaysRequiredSkills(skillsRoot = LIFECYCLE_SKILLS_ROOT) {
  const required = new Map();
  for (const entry of fs.readdirSync(skillsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const skillFile = path.join(skillsRoot, entry.name, "SKILL.md");
    if (!fs.existsSync(skillFile)) continue;
    const rows = pairedSkillRows(fs.readFileSync(skillFile, "utf8")) || [];
    required.set(entry.name, rows.filter((row) => row.relationship === "requires" && isAlwaysCondition(row.when)).map((row) => row.skill));
  }
  return required;
}

// For each lifecycle skill the session loaded, the required skills it has not loaded. A session
// that loaded no lifecycle skill, such as a person running a plans command by hand, has no gaps.
export function missingRequiredSkills(loadedSkills, { skillsRoot } = {}) {
  const loaded = new Set(loadedSkills);
  const gaps = [];
  for (const [skill, required] of alwaysRequiredSkills(skillsRoot)) {
    if (!loaded.has(skill)) continue;
    const missing = required.filter((name) => !loaded.has(name));
    if (missing.length) gaps.push({ skill, missing });
  }
  return gaps;
}

export function skillGateRefusal(subcommand, gaps) {
  const lines = gaps.map(({ skill, missing }) => `${skill} requires ${missing.join(", ")}`);
  return [
    `roborepo: \`roborepo plans ${subcommand}\` records plan work, but this session has not loaded every skill its plan commands require on each run.`,
    ...lines.map((line) => `- ${line}`),
    "Load the missing skills, recheck the work this command records against them, then rerun the command.",
  ].join("\n");
}
