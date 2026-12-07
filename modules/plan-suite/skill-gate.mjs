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
const PREFIX_WORDS = new Set([
  "env", "command", "exec", "time", "nohup", "sudo",
  "{", "!", "if", "elif", "then", "else", "while", "until", "do",
]);
const SHELLS = new Set(["sh", "bash", "zsh"]);
// A shell option group that ends in `c`, such as `-c` or `-lc`: the next word is a script.
const SCRIPT_OPTION = /^-\w*c$/;
// A script handed to a shell may itself hand a script to a shell; stop following after this many.
const MAX_SCRIPT_DEPTH = 3;

// The gated subcommand a shell command runs, or null. The command is split into simple commands at
// unquoted `;`, `|`, `&`, newlines, parentheses, and backticks, so `a && b`, a subshell, and a
// command substitution are each checked on their own. Each one is read after leading variable
// assignments and prefix words. A script given to `sh`, `bash`, or `zsh` with `-c` is read the same
// way. Text inside quotes, a `#` comment, and a heredoc body are never commands.
//
// Known limits: a command substitution inside double quotes is not looked into, and a `<<` shift in
// shell arithmetic is read as a heredoc opener, which hides the lines after it.
export function gatedSubcommand(commandText) {
  return typeof commandText === "string" ? gatedIn(commandText, 0) : null;
}

function gatedIn(text, depth) {
  for (const words of simpleCommands(text)) {
    let first = 0;
    while (first < words.length && (ENV_ASSIGNMENT.test(words[first]) || PREFIX_WORDS.has(path.basename(words[first])))) first += 1;
    const program = path.basename(words[first] || "");
    if (program === "roborepo" && words[first + 1] === "plans" && GATED.has(words[first + 2])) return words[first + 2];
    if (SHELLS.has(program) && depth < MAX_SCRIPT_DEPTH) {
      const script = shellScript(words.slice(first));
      const found = script === null ? null : gatedIn(script, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

// The script a shell's words hand it with `-c`, or null. The first word that is not an option is a
// script file with its own arguments, so the search stops there.
function shellScript(words) {
  for (let index = 1; index < words.length; index += 1) {
    if (SCRIPT_OPTION.test(words[index])) {
      const script = words[index + 1] === "--" ? words[index + 2] : words[index + 1];
      return script ?? null;
    }
    if (!words[index].startsWith("-")) return null;
  }
  return null;
}

// Splits shell text into simple commands, each a list of words with their quoting removed.
function simpleCommands(text) {
  const commands = [];
  let words = [];
  let word = null;
  let quote = null;
  // Terminators of heredocs opened on the current line; their bodies start at the next newline.
  let heredocs = [];
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endCommand = () => {
    endWord();
    if (words.length) commands.push(words);
    words = [];
  };
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (char === quote) quote = null;
      else if (char === "\\" && quote === '"' && index + 1 < text.length) word += text[++index];
      else word += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      word ??= "";
    } else if (char === "\\" && index + 1 < text.length) {
      // A backslash before a newline continues the line; before anything else it keeps that character.
      const next = text[++index];
      if (next !== "\n") word = (word ?? "") + next;
    } else if (char === "#" && word === null) {
      const lineEnd = text.indexOf("\n", index);
      index = (lineEnd === -1 ? text.length : lineEnd) - 1;
    } else if (text.startsWith("<<<", index)) {
      // A here-string: its word follows on the same line and is an ordinary argument.
      endWord();
      index += 2;
    } else if (text.startsWith("<<", index)) {
      endWord();
      const opener = /^<<(-?)\s*(?:'([^']*)'|"([^"]*)"|\\?([^\s;|&()<>`]+))/.exec(text.slice(index));
      if (opener) {
        heredocs.push({ terminator: opener[2] ?? opener[3] ?? opener[4], stripTabs: opener[1] === "-" });
        index += opener[0].length - 1;
      } else {
        index += 1;
      }
    } else if (char === "\n") {
      endCommand();
      for (const heredoc of heredocs) index = heredocBodyEnd(text, index, heredoc);
      heredocs = [];
    } else if (/[;|&()`]/.test(char)) {
      endCommand();
    } else if (/\s/.test(char)) {
      endWord();
    } else {
      word = (word ?? "") + char;
    }
  }
  endCommand();
  return commands;
}

// The index of the newline that ends a heredoc's terminator line, given the newline its body starts
// after; the end of the text when the terminator never comes.
function heredocBodyEnd(text, newline, { terminator, stripTabs }) {
  let lineStart = newline + 1;
  while (lineStart <= text.length) {
    const found = text.indexOf("\n", lineStart);
    const lineEnd = found === -1 ? text.length : found;
    const line = text.slice(lineStart, lineEnd);
    if ((stripTabs ? line.replace(/^\t+/, "") : line) === terminator) return lineEnd;
    if (found === -1) break;
    lineStart = found + 1;
  }
  return text.length;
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
