// The skills one Claude transcript record shows being loaded. Shared by the paired-skill gate and by
// telemetry, so the two cannot disagree on what a load is. Imports nothing: telemetry's capture hook
// runs it on every tool call.
//
// Claude records a skill load two ways, both kept in the transcript file across context compaction
// (the file is appended to; compaction adds a summary record and removes nothing):
//   - a `Skill` tool call: an assistant record whose content has a tool_use block named "Skill",
//     with the skill's name in input.skill;
//   - a typed slash command: a user record whose text carries `<command-name>/<skill></command-name>`.
//     A typed command that is not a skill, such as /clear, is listed too.

const COMMAND_NAME = /<command-name>\/?([^<\s]+)<\/command-name>/g;

// The skills whose names can be read. A `Skill` call without one is left out, so a caller that treats
// a missing skill as "not loaded" must also check hasUnreadableClaudeSkillLoad.
export function claudeSkillLoads(record) {
  if (record?.type === "user") return [...userText(record.message?.content).matchAll(COMMAND_NAME)].map((match) => match[1]);
  return skillCalls(record).map((block) => block.input?.skill).filter(isSkillName);
}

// Whether the record has a `Skill` call with no readable name, as when Claude's format has changed.
export function hasUnreadableClaudeSkillLoad(record) {
  return skillCalls(record).some((block) => !isSkillName(block.input?.skill));
}

function skillCalls(record) {
  const content = record?.message?.content;
  if (record?.type !== "assistant" || !Array.isArray(content)) return [];
  return content.filter((block) => block?.type === "tool_use" && block.name === "Skill");
}

function isSkillName(value) {
  return typeof value === "string" && value !== "";
}

// The text a person typed. Tool results are left out: they echo files and command output, which can
// quote a command-name tag without anyone having run that command.
function userText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter((block) => block?.type === "text" && typeof block.text === "string").map((block) => block.text).join("\n");
}
