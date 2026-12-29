// Records telemetry change markers for the large rule and skill changes an update installs, so they
// get a before-and-after verdict without anyone marking them.
import fs from "node:fs";
import path from "node:path";
import { estimateTokens } from "./context-cost.mjs";
import { readAppliedPackageIds } from "./package-state.mjs";
import { repoRoot } from "./paths.mjs";
import { hasRenderedRules } from "./rules-render.mjs";
import { frontmatterDescription } from "./slash-commands.mjs";
import { stateSkillsDir, telemetryDir } from "./state-paths.mjs";
import { readPackageVersion } from "./workspace.mjs";

const MINIMUM_TOKENS = 500;
const MINIMUM_SKILL_SHARE = 0.1;
const OUTSIDE_SECTIONS = "(text outside the rule sections)";

// The installed text a session can load. `harnesses` rows are { harness, rulesFile, skills }, where
// `skills` names the skills linked into that harness. `rules` is null for a harness whose file holds
// none of RoboRepo's rules: it is not set up, even when the person has a file of their own.
export function measureInstalledText(harnesses) {
  return {
    packages: readAppliedPackageIds(),
    harnesses: harnesses.map(({ harness, rulesFile, skills }) => {
      const text = readText(rulesFile);
      return { harness, rules: text != null && hasRenderedRules(text) ? text : null, skills };
    }),
    skills: installedSkills(),
  };
}

// The changes worth a marker, as createMarker fields. Pure: takes two measureInstalledText results.
export function largeTextChanges(before, after) {
  return [alwaysLoadedChange(before, after), ...skillChanges(before, after)].filter(Boolean);
}

// Returns the lines to print. Never throws: a marker is not worth failing an update that worked.
export async function recordUpdateMarkers(before, after, { appRoot = repoRoot } = {}) {
  if (!trackingEnabled()) return [];
  const lines = [];
  try {
    const changes = largeTextChanges(before, after);
    if (!changes.length) return lines;
    const { createMarker, isGitRoot } = await import("./telemetry-markers.mjs");
    // A package install can sit inside some other repo, whose commit says nothing about this change.
    const fromCheckout = isGitRoot(appRoot);
    for (const change of changes) {
      const marker = createMarker({
        ...change,
        type: "change",
        scope: "all",
        tags: ["roborepo-update"],
        description: fromCheckout ? change.description : `${change.description} Installed version ${readPackageVersion()}.`,
      }, { cwd: fromCheckout ? appRoot : null });
      lines.push(`marked for telemetry: ${marker.title}: ${marker.marker_id}`);
    }
  } catch (error) {
    lines.push(`warn: could not mark this update's large changes for telemetry: ${error.message}`);
  }
  return lines;
}

function alwaysLoadedChange(before, after) {
  const samePackages = sameSet(before.packages, after.packages);
  const large = after.harnesses.flatMap((current) => {
    const previous = before.harnesses.find((row) => row.harness === current.harness);
    // A harness this update set up had no rules from RoboRepo, so all of them are not a change.
    if (previous?.rules == null || current.rules == null) return [];
    const parts = [
      // A package turned on or off brings or takes whole sections, which session snapshots already
      // date, so only the sections on both sides count then.
      ...compareParts("section", ruleSections(previous.rules), ruleSections(current.rules), { onlyShared: !samePackages }),
      ...compareParts("description", descriptions(before.skills, previous.skills), descriptions(after.skills, current.skills), { onlyShared: true }),
    ];
    const size = (side) => estimateTokens(parts.map((part) => part[side]).join("")).tokens;
    // The blank line after a section goes away when it becomes the last one; that is not an edit.
    const changed = parts.filter((part) => part.from.trimEnd() !== part.to.trimEnd());
    const row = { harness: current.harness, from: size("from"), to: size("to"), changed };
    return Math.abs(row.to - row.from) >= MINIMUM_TOKENS ? [row] : [];
  }).sort((a, b) => Math.abs(b.to - b.from) - Math.abs(a.to - a.from));
  if (!large.length) return null;

  const names = (kind) => [...new Set(large.flatMap((row) => row.changed.filter((part) => part.kind === kind).map((part) => part.name)))];
  const listed = (label, items) => (items.length ? ` ${label}: ${items.join(", ")}.` : "");
  return {
    title: sizeTitle("Always-loaded text", large[0]),
    description: `Estimated tokens: ${large.map((row) => `${row.harness} ${sizeChange(row)}`).join("; ")}.`
      + listed("Rule sections changed", names("section")) + listed("Skill descriptions changed", names("description")),
  };
}

function skillChanges(before, after) {
  return Object.keys(after.skills).filter((name) => Object.hasOwn(before.skills, name)).flatMap((name) => {
    const change = { from: before.skills[name].tokens, to: after.skills[name].tokens };
    if (change.from == null || change.to == null) return [];
    const moved = Math.abs(change.to - change.from);
    if (moved < MINIMUM_TOKENS || moved < change.from * MINIMUM_SKILL_SHARE) return [];
    return [{ title: sizeTitle(`Skill ${name}`, change), description: "Estimated tokens in the skill's Markdown files.", skills: [name], session_skill: name }];
  });
}

function compareParts(kind, from, to, { onlyShared }) {
  const names = [...new Set([...from.keys(), ...to.keys()])].filter((name) => !onlyShared || (from.has(name) && to.has(name)));
  return names.map((name) => ({ kind, name, from: from.get(name) ?? "", to: to.get(name) ?? "" }));
}

// The file split at its `##` headings, which every rules source starts with. A heading inside a code
// block starts no section. A managed-block line ends one, so the user's own text after the block does
// not count as part of the last rule.
function ruleSections(text) {
  const sections = new Map();
  let heading = OUTSIDE_SECTIONS;
  let fence = null;
  for (const line of text.split(/(?<=\n)/)) {
    fence = fenceAfter(line, fence);
    if (/^<!-- (BEGIN|END) managed:/.test(line)) heading = OUTSIDE_SECTIONS;
    if (!fence && line.startsWith("## ")) heading = line.slice(3).trim();
    sections.set(heading, (sections.get(heading) ?? "") + line);
  }
  return sections;
}

// The code fence open after this line, or null. Only a bare fence of the same character, at least as
// long, closes one, so a longer block can show a shorter fence.
function fenceAfter(line, open) {
  const [, fence, rest] = /^\s*(`{3,}|~{3,})(.*)/.exec(line) ?? [];
  if (!fence) return open;
  if (!open) return fence;
  return fence.startsWith(open) && !rest.trim() ? null : open;
}

function descriptions(skills, names) {
  return new Map(names.filter((name) => Object.hasOwn(skills, name)).map((name) => [name, skills[name].description]));
}

const sizeChange = ({ from, to }) => `${from.toLocaleString("en-US")} → ${to.toLocaleString("en-US")}`;
const sizeTitle = (what, change) => `${what} ${sizeChange(change)} tokens (roborepo update)`;

function sameSet(a, b) {
  return a.length === b.length && a.every((id) => b.includes(id));
}

// `tokens` is null for a skill whose files cannot all be read: a size that leaves some out would look
// like a change once they can be.
function installedSkills() {
  const skills = {};
  for (const name of skillFolders()) {
    const dir = path.join(stateSkillsDir, name);
    const manifest = readText(path.join(dir, "SKILL.md"));
    if (manifest == null) continue;
    skills[name] = { description: frontmatterDescription(manifest.replace(/\r\n/g, "\n")) ?? "", tokens: markdownTokens(dir) };
  }
  return skills;
}

function markdownTokens(dir) {
  try {
    return estimateTokens(markdownIn(dir).join("")).tokens;
  } catch {
    return null;
  }
}

function markdownIn(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(dir, entry.name);
    if (entry.isDirectory()) return markdownIn(target);
    return entry.name.endsWith(".md") ? [fs.readFileSync(target, "utf8")] : [];
  });
}

function skillFolders() {
  try {
    return fs.readdirSync(stateSkillsDir).sort();
  } catch {
    return [];
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function trackingEnabled() {
  try {
    return JSON.parse(fs.readFileSync(path.join(telemetryDir, "state.json"), "utf8")).enabled === true;
  } catch {
    return false;
  }
}
