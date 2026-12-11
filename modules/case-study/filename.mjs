// The article's filename, made from its title as the case-study skill specifies: kebab-case, shortened
// at a word boundary, preferring the part before a colon.
import { parsePlanMarkdown } from "../plan-suite/index.mjs";

const MAX_LENGTH = 50;

export function caseStudyFilename(markdown) {
  // The plan parser reads `---` frontmatter and ignores headings inside code fences, as this needs.
  const { frontmatter, title: heading } = parsePlanMarkdown(markdown.replaceAll("\r\n", "\n"));
  const declared = typeof frontmatter.title === "string" ? frontmatter.title : "";
  const stem = shortStem(kebab(declared) ? declared : heading);
  // Agents load some one-word Markdown files as instructions (CLAUDE.md, AGENTS.md), and macOS
  // ignores case in names. No real title is one word, so a one-word name is refused. Only an ASCII
  // name can be one of those files, and some scripts write a whole title without a space.
  if (/^[a-z0-9]*$/.test(stem)) throw new Error("The draft needs a title of at least two words, in its frontmatter or as its H1");
  return `${stem}.md`;
}

function shortStem(title) {
  const full = kebab(title);
  if (full.length <= MAX_LENGTH) return full;
  const beforeColon = title.includes(":") ? kebab(title.slice(0, title.indexOf(":"))) : "";
  const stem = beforeColon.includes("-") ? beforeColon : full;
  if (stem.length <= MAX_LENGTH) return stem;
  // Searching from the limit itself keeps a word that ends exactly there.
  const cut = stem.lastIndexOf("-", MAX_LENGTH);
  return stem.slice(0, cut > 0 ? cut : MAX_LENGTH);
}

function kebab(text) {
  return text.normalize("NFKD").toLowerCase()
    .replace(/[\s/_\p{Pd}]+/gu, "-")
    .replace(/[^\p{L}\p{N}-]/gu, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}
