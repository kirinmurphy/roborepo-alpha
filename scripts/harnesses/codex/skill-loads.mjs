// The skills one Codex rollout record shows being loaded. Shared by the paired-skill gate and by
// telemetry, so the two agree on which records can hold a load; they differ only in which SKILL.md
// paths count (`skillFile` below). Imports only Node built-ins: telemetry's capture hook runs it on
// every tool call.
//
// Codex has no skill tool. A skill is loaded one of two ways:
//   - the agent reads its SKILL.md with a tool call whose arguments name the file, however it was read
//     (cat, sed, an exec script);
//   - a person picks it by name, and Codex adds the skill's text as a message.
// Messages are not searched for SKILL.md paths, because the rules and skill listing Codex sends
// name the paths of skills nobody loaded.
import os from "node:os";

// Any `skills/<skill>/SKILL.md` path, wherever it is. Either separator, so Windows paths count too;
// arguments can hold a backslash in escaped form, where one reads as two.
const ANY_SKILL_FILE = /skills(?:\/|\\+)([A-Za-z0-9._-]+)(?:\/|\\+)SKILL\.md/g;
// The message Codex adds when a person picks a skill by name (`$<skill>`): the skill's text, opening
// with this header. The agent then has the skill without reading its file.
const SELECTED_SKILL = /^<skill>\s*<name>([A-Za-z0-9._-]+)<\/name>/;
// Rollout records of a tool call: function_call, custom_tool_call, local_shell_call.
const TOOL_CALL = /_call$/;

// `skillFile` is a global pattern whose first group is the skill's name.
export function codexSkillLoads(record, { skillFile = ANY_SKILL_FILE } = {}) {
  if (record?.type !== "response_item") return [];
  const payload = record.payload;
  if (isToolCall(payload)) return [...argumentText(payload).matchAll(skillFile)].map((match) => match[1]);
  if (payload?.type !== "message" || payload.role !== "user" || !Array.isArray(payload.content)) return [];
  return payload.content
    .map((item) => SELECTED_SKILL.exec(typeof item?.text === "string" ? item.text : "")?.[1])
    .filter(Boolean);
}

// Whether a record is a tool call that names any SKILL.md, in a skills folder or not.
export function namesSkillFile(record) {
  return record?.type === "response_item" && isToolCall(record.payload) && argumentText(record.payload).includes("SKILL.md");
}

// Matches a SKILL.md only inside the given absolute folders, written in full or from `~` or `$HOME`,
// so work on a skill's source in a repo does not count as loading it. A relative path cannot be told
// from a source path, so it does not count either.
export function skillFileIn(folders) {
  const separator = "(?:/+|\\\\+)";
  const segments = (folder) => folder.split(/[/\\]+/).map((segment) => segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(separator);
  // A quote closed partway through the path, as in `"$HOME"/...`. A script can hold it, and the `$`, escaped.
  const quote = "(?:\\\\*[\"'])?";
  const home = os.homedir();
  const spellings = folders.flatMap((folder) => {
    const rest = folder.startsWith(home) ? folder.slice(home.length) : null;
    return rest && /^[/\\]/.test(rest) ? [segments(folder), `(?:~|\\\\*\\$(?:HOME|\\{HOME\\}))${quote}${segments(rest)}`] : [segments(folder)];
  });
  // A path that only ends in one of the folders (/backup/Users/me/...) is another folder. An escaped
  // line break (`\n` in a script's source) can touch the path.
  const start = "(?:(?<![\\w.~}/\\\\-])|(?<=\\\\[nrt]))";
  // `..` can lead out of the folder, so it is no part of a load's path.
  const name = "(?!\\.\\.(?:[/\\\\]))[\\w.-]+";
  return new RegExp(`${start}(?:${spellings.join("|")})${quote}${separator}(?:${name}${separator})*?(${name})${separator}SKILL\\.md(?![\\w~+-]|\\.\\w)`, "g");
}

function isToolCall(payload) {
  return TOOL_CALL.test(payload?.type || "");
}

// Every string in a tool call's arguments. A function call keeps its arguments as JSON text, which is
// decoded so a path is matched as the shell received it; a script stays as written.
function argumentText(payload) {
  const value = payload.arguments ?? payload.input ?? payload.action ?? "";
  if (typeof value !== "string") return strings(value).join("\n");
  try {
    return strings(JSON.parse(value)).join("\n");
  } catch {
    return value;
  }
}

function strings(value) {
  if (typeof value === "string") return [value];
  return value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];
}
