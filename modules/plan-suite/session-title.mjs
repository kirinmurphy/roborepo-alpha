// Session titles that name the plan-workflow stage, so a person running many agent sessions can
// tell them apart. Pure: formats and parses text, touches no files and no harness.
//
// The rule text in globals/packages/plan-suite/rules.md states this format for the agent; a test
// keeps the prefixes written there equal to STAGE_PREFIXES.
import { LIFECYCLE_MODEL } from "./lifecycle-manifest.mjs";

// The Claude desktop app requires a title passed at launch to be under 60 characters.
export const SESSION_TITLE_MAX = 59;

export const SUB_TASK_KIND = "sub-task";
export const QUICK_CHANGE_KIND = "quick-change";

// A plan command's kind is the command itself (`plan-execute`), so a command added to the lifecycle
// gets a prefix without a second list.
const KIND_PREFIXES = new Map([
  ...LIFECYCLE_MODEL.commands.map((command) => [command, `/${command}:`]),
  [SUB_TASK_KIND, "/plan sub-task:"],
  [QUICK_CHANGE_KIND, "Quick Change:"],
]);

export const STAGE_PREFIXES = Object.freeze([...KIND_PREFIXES.values()]);

// The line a copied portal prompt carries so the agent, the person, and the title hook all see the
// same title.
export const TITLE_LINE_LABEL = "Session title:";

const ELLIPSIS = "…";

// `kind` is a plan command (`plan-review`), SUB_TASK_KIND, or QUICK_CHANGE_KIND. Returns null for an
// unknown kind or an empty description.
export function sessionTitle(kind, description) {
  const prefix = KIND_PREFIXES.get(kind);
  const text = collapse(description);
  if (!prefix || !text) return null;
  return fitTitle(prefix, text);
}

// The outcome a plan command's completion report opens with. A stage title carries one in front once
// the command has reported, so a sidebar of sessions shows which are ready and which need attention.
export const STATUS_MARKS = Object.freeze({ done: "✅", waiting: "🟡", failed: "⛔" });

// The title with any earlier mark and badges replaced by `mark` and then `badges` (reviewer badges,
// such as a reviewer provider's), or null when `current` is not a stage title: a title the user
// wrote is never renamed.
export function markedSessionTitle(current, mark, badges = []) {
  const stage = parseStageTitle(current);
  if (!stage?.description) return null;
  return fitTitle([mark, ...badges, stage.prefix].join(" "), stage.description);
}

export function hasStagePrefix(title) {
  return parseStageTitle(title) !== null;
}

// Leading emoji tokens, each followed by whitespace: the status mark and any reviewer badges a stage
// title carries. Any pictograph counts, so a new reviewer's badge needs no change here.
const LEADING_BADGES = /^(?:[\p{Extended_Pictographic}\u{FE0F}\u{200D}]+\s+)*/u;

// `{ prefix, description }` for a stage title, ignoring its badges; null for any other title.
function parseStageTitle(title) {
  if (typeof title !== "string") return null;
  const bare = title.replace(LEADING_BADGES, "");
  const prefix = STAGE_PREFIXES.find((candidate) => bare.startsWith(`${candidate} `));
  return prefix ? { prefix, description: collapse(bare.slice(prefix.length)) } : null;
}

export function titleLine(title) {
  return `${TITLE_LINE_LABEL} ${title}`;
}

// The title from a prompt's title line, or null when it has none or the line does not carry a stage
// prefix: the hook only ever sets titles in this format.
export function titleFromPrompt(prompt) {
  if (typeof prompt !== "string") return null;
  for (const line of prompt.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith(`${TITLE_LINE_LABEL} `)) continue;
    // A copied title's badges are dropped: a stage that is starting has no outcome yet.
    const stage = parseStageTitle(collapse(trimmed.slice(TITLE_LINE_LABEL.length)));
    return stage?.description ? fitTitle(stage.prefix, stage.description) : null;
  }
  return null;
}

// `{ command, rest }` when the prompt's first non-blank line opens with a plan command, where `rest`
// is the prompt text after the command; otherwise null.
export function leadingPlanCommand(prompt) {
  if (typeof prompt !== "string") return null;
  const match = /^\s*\/([a-z][a-z0-9-]*)(?=\s|$)/.exec(prompt);
  if (!match || !LIFECYCLE_MODEL.commands.includes(match[1])) return null;
  return { command: match[1], rest: prompt.slice(match[0].length) };
}

// The distinct plan records `text` names, from a plan snapshot's records. A word names a plan by its
// id, its store-relative path, or its file name: a plan keeps its file name when it moves between
// lifecycle folders, so a path typed before a move still finds it.
export function namedPlans(text, records) {
  if (typeof text !== "string") return [];
  const words = new Set(text.split(/\s+/).map((word) => word.replace(/^[`'"(<[]+|[`'")>\],.;:!?]+$/g, "")).filter(Boolean));
  const found = new Set();
  for (const word of words) {
    // An exact id or store-relative path names one plan; only a word that names none exactly falls
    // back to the file name, so a full path never also matches another plan sharing its file name.
    const exact = records.filter(({ plan }) => (plan.id && word === plan.id) || word === plan.relativePath);
    const fileName = word.split(/[\\/]/).pop();
    const matches = exact.length ? exact : records.filter(({ plan }) => plan.relativePath.split("/").pop() === fileName);
    for (const record of matches) found.add(record);
  }
  return [...found];
}

// Joins prefix and description, cutting a description that would take the title past
// SESSION_TITLE_MAX at a word boundary and ending it with an ellipsis. Only the description is ever
// cut, since two prefixes contain a space of their own; a single word longer than the room left is
// cut mid-word.
function fitTitle(prefix, description) {
  const title = `${prefix} ${description}`;
  if (title.length <= SESSION_TITLE_MAX) return title;
  const room = SESSION_TITLE_MAX - prefix.length - 1 - ELLIPSIS.length;
  const head = description.slice(0, room + 1);
  const boundary = head.lastIndexOf(" ");
  const atWord = boundary > 0 ? head.slice(0, boundary).replace(/[\s.,;:!?-]+$/, "") : "";
  return `${prefix} ${atWord || withoutSplitPair(description.slice(0, room))}${ELLIPSIS}`;
}

// A cut at a UTF-16 index can land inside an emoji's surrogate pair; drop the orphaned half.
function withoutSplitPair(text) {
  return /[\uD800-\uDBFF]$/.test(text) ? text.slice(0, -1) : text;
}

function collapse(text) {
  return typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
}
