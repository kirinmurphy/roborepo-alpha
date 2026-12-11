// Takes RoboRepo's settings out of a JSON root config and leaves the person's, for uninstall and
// `harness withdraw`. A root config is shared: RoboRepo, the person, and the harness itself all write
// to it, so neither deleting the file nor putting an old copy back keeps what the others wrote.
//
// What stays is:
//   the config as it was before install (`original`), without what the person has changed or deleted
//   since, plus
//   everything in the current file that RoboRepo would not have written (`ours`).
//
// A value missing from the current file was deleted by the person only if RoboRepo had left it there,
// which `applied`, the original as RoboRepo changed it, shows.
//
// Text in, text out: "" when nothing is left, null when the file cannot be read as plain JSON.

import { isDeepStrictEqual } from "node:util";

// Entries only RoboRepo writes, whatever release wrote them: its own commands as permission rules or
// hooks, files under its state folder (but not the person's workspace there), and its marker key.
const ROBOREPO_ENTRY = /^(?:\w+\()?(?:\.\/bin\/)?roborepo[ :*)]|\.roborepo\/(?!workspace(?:\/|$))/;
// Lists that are one command's words, which mean nothing with a word taken out: their order and repeats
// matter, so each is one value, never a set of items to subtract, follow, or join.
const ARGUMENT_LISTS = new Set(["command", "args"]);
const ROBOREPO_KEY = "MANAGED_BY_ROBOREPO";

//   ours      texts RoboRepo renders for this file, each from an empty config
//   original  the file's text before install, or null
//   applied   what RoboRepo made of `original`; needed with it
//   prepare   (parsed current) => the same without what the provider can identify itself
//   ordered   top-level lists whose order has meaning and whose RoboRepo entries `prepare` removes
//             exactly: what it leaves is the person's list, in the order they have it now
export function withdrawJsonConfig(currentText, { ours, original = null, applied = "{}", prepare = (value) => value, ordered = [] }) {
  const current = parseObject(currentText);
  if (!current) return null;
  let kept = prepare(current);
  for (const text of ours) kept = subtract(kept, parseObject(text) ?? {}) ?? {};
  kept = withoutRoborepoEntries(kept) ?? {};
  if (original === null) return Object.keys(kept).length ? print(kept) : "";
  const before = parseObject(original);
  // RoboRepo never writes to a file that is not plain JSON, so the person rewrote this one since: what
  // they have in it now is theirs, and the old text is not.
  if (!before) return print(kept);
  const still = followEdits(withoutRoborepoEntries(before) ?? {}, parseObject(applied) ?? {}, current) ?? {};
  for (const key of ordered) {
    if (kept[key]) still[key] = kept[key];
    else if (still[key]?.length) delete still[key];
  }
  const result = combine(still, kept);
  if (!Object.keys(result).length && Object.keys(before).length) return "";
  return isDeepStrictEqual(result, before) ? original : print(result);
}

function parseObject(text) {
  try {
    const value = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

function print(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function isObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// `value` without what `ours` also holds; undefined when that leaves nothing.
function subtract(value, ours, key) {
  if (Array.isArray(value) && Array.isArray(ours) && !ARGUMENT_LISTS.has(key)) {
    const owned = new Set(ours.map((item) => JSON.stringify(item)));
    return unlessEmptied(value, value.filter((item) => !owned.has(JSON.stringify(item))));
  }
  if (isObject(value) && isObject(ours)) {
    return unlessEmptied(value, mapObject(value, (child, name) => (Object.hasOwn(ours, name) ? subtract(child, ours[name], name) : child)));
  }
  return isDeepStrictEqual(value, ours) ? undefined : value;
}

function withoutRoborepoEntries(value) {
  if (Array.isArray(value)) {
    return unlessEmptied(value, value.flatMap((item) => {
      const text = typeof item === "string" ? item : item?.command;
      if (typeof text === "string" && ROBOREPO_ENTRY.test(text)) return [];
      const rest = withoutRoborepoEntries(item);
      // A hook entry ({ matcher, hooks: [...] }) whose commands were all RoboRepo's.
      return rest === undefined || (item?.hooks && !rest.hooks) ? [] : [rest];
    }));
  }
  if (!isObject(value)) return value;
  return unlessEmptied(value, mapObject(value, (child, key) => {
    if (key === ROBOREPO_KEY) return undefined;
    return ARGUMENT_LISTS.has(key) && Array.isArray(child) ? child : withoutRoborepoEntries(child);
  }));
}

// A container RoboRepo's entries filled goes with them; one the person left empty stays.
function unlessEmptied(before, after) {
  const size = (value) => (Array.isArray(value) ? value.length : Object.keys(value).length);
  return size(after) === 0 && size(before) > 0 ? undefined : after;
}

function mapObject(value, change) {
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, change(child, key)]).filter(([, child]) => child !== undefined));
}

// `before` as the person has it now, wherever RoboRepo had left their value alone; undefined when they
// deleted it. Where RoboRepo replaced or removed the value, `before` is what they last chose.
function followEdits(before, applied, current, key) {
  if (applied === undefined) return before;
  if (current === undefined) return undefined;
  if (Array.isArray(before) && Array.isArray(applied) && Array.isArray(current) && !ARGUMENT_LISTS.has(key)) {
    const has = (list) => { const texts = new Set(list.map((item) => JSON.stringify(item))); return (item) => texts.has(JSON.stringify(item)); };
    const wasApplied = has(applied);
    const isCurrent = has(current);
    return unlessEmptied(before, before.filter((item) => !wasApplied(item) || isCurrent(item)));
  }
  if (isObject(before) && isObject(applied) && isObject(current)) {
    return unlessEmptied(before, mapObject(before, (child, name) => followEdits(child, own(applied, name), own(current, name), name)));
  }
  return isDeepStrictEqual(before, applied) ? current : before;
}

function own(value, key) {
  return Object.hasOwn(value, key) ? value[key] : undefined;
}

// `before` with `kept` laid over it: lists joined, a changed value taken from `kept`.
function combine(before, kept, key) {
  if (ARGUMENT_LISTS.has(key)) return kept;
  if (Array.isArray(before) && Array.isArray(kept)) {
    const have = new Set(before.map((item) => JSON.stringify(item)));
    return [...before, ...kept.filter((item) => !have.has(JSON.stringify(item)))];
  }
  if (!isObject(before) || !isObject(kept)) return kept;
  const result = { ...before };
  for (const [key, value] of Object.entries(kept)) result[key] = Object.hasOwn(before, key) ? combine(before[key], value, key) : value;
  return result;
}
