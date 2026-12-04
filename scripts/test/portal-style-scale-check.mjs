#!/usr/bin/env node
// Portal CSS sizes come from the shared scale in portal/shared/base.css: every padding, margin, and
// gap uses a --space-* token, and every font-size a --text-* token. This flags a bare px value
// there, so drift is caught when it is written rather than noticed on screen later.
//
// Allowed raw: 0 and 1px (hairlines), spacing above 48px (layout sizes, not rhythm), the token
// definitions themselves, and the few rules listed in ALLOWED, each with its reason.
//
// Usage: node scripts/test/portal-style-scale-check.mjs [dir]   (default: the repo's portal/)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const portalDir = path.resolve(process.argv[2] || path.join(here, "..", "..", "portal"));

// "file|selector|property|px" → reason. Each entry exempts one value of one property, so other
// declarations in the same rule are still checked. Keep this short: each entry is a size the scale
// deliberately does not cover.
const ALLOWED = new Map([
  ["shared/base.css|.page-splash-title|font-size|34", "display headline on the first-run splash"],
  ["tokens/styles.css|.waste-pct|font-size|44", "display number, the page's headline figure"],
]);

const SPACING = /(^|[;{\s])((?:padding|margin)(?:-[a-z-]+)?|gap|row-gap|column-gap)\s*:\s*([^;{}]+)/g;
const FONT = /(^|[;{\s])(font-size|font)\s*:\s*([^;{}]+)/g;
const PX = /(?:^|[\s(,/-])(\d+(?:\.\d+)?)px\b/g;

function cssFiles(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) cssFiles(full, files);
    else if (entry.name.endsWith(".css")) files.push(full);
  }
  return files;
}

// The selector a declaration belongs to: the text after the last "}" or ";"-free block start.
function selectorAt(source, index) {
  const open = source.lastIndexOf("{", index);
  const close = source.lastIndexOf("}", open);
  return source.slice(close + 1, open).replace(/\/\*[\s\S]*?\*\//g, "").trim().split(/\s*,\s*/)[0];
}

// The `font` shorthand without its "/ line-height" part, which may be a function with spaces inside
// (`/calc(1em + 8px)`): skip from "/" to the end of that token, counting parentheses.
function withoutLineHeight(value) {
  const slash = value.indexOf("/");
  if (slash === -1) return value;
  let i = slash + 1;
  while (/\s/.test(value[i] || "")) i += 1;
  let depth = 0;
  for (; i < value.length; i += 1) {
    if (value[i] === "(") depth += 1;
    else if (value[i] === ")") depth -= 1;
    else if (/\s/.test(value[i]) && depth === 0) break;
  }
  return value.slice(0, slash) + value.slice(i);
}

function lineAt(source, index) {
  return source.slice(0, index).split("\n").length;
}

const problems = [];
for (const file of cssFiles(portalDir)) {
  const rel = path.relative(portalDir, file).split(path.sep).join("/");
  // Comments can quote old values; they are not styles.
  const source = fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
  const scan = (pattern, kind, isBad) => {
    for (const match of source.matchAll(pattern)) {
      const [, lead, prop, value] = match;
      const at = match.index + lead.length;
      const selector = selectorAt(source, at);
      // In the `font` shorthand, a value after "/" is the line height, not the font size.
      const sized = prop === "font" ? withoutLineHeight(value) : value;
      const bad = [...sized.matchAll(PX)]
        .map((m) => Number(m[1]))
        .filter(isBad)
        .filter((px) => !ALLOWED.has(`${rel}|${selector}|${prop}|${px}`));
      if (!bad.length) continue;
      problems.push(`${rel}:${lineAt(source, at)}  ${selector} { ${prop}: ${value.trim()} }  → use a --${kind}-* token`);
    }
  };
  scan(SPACING, "space", (px) => px > 1 && px <= 48);
  scan(FONT, "text", (px) => px > 0);
}

if (problems.length) {
  console.error(`portal-style-scale-check: ${problems.length} raw size${problems.length === 1 ? "" : "s"} off the shared scale (portal/shared/base.css):`);
  for (const line of problems) console.error(`  ${line}`);
  console.error("Use the --space-* / --text-* tokens, or add a reasoned entry to ALLOWED in this script.");
  process.exit(1);
}
console.log("portal-style-scale-check: ok");
