// GET /api/folders: the portal's folder picker. A page can't read a full path from the browser's
// own picker, so the portal lists folders through this server instead. Read-only and folders only:
// it never returns a file name or a file's contents.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { send } from "./portal-routes-http.mjs";
import { defineRoutes } from "./portal-router.mjs";

// A folder with more children than this lists the first ones, alphabetically, and says it stopped.
const MAX_FOLDERS = 500;

// `~` and `~/…` are the home folder; anything else must be absolute, so the result never depends
// on where the portal process happened to start.
export function resolvePickerPath(input, home = os.homedir()) {
  const raw = String(input || "").trim();
  if (!raw || raw === "~") return home;
  if (raw.startsWith("~/")) return path.join(home, raw.slice(2));
  if (!path.isAbsolute(raw)) return null;
  return path.resolve(raw);
}

// The path as a person reads it: under home it starts with `~`.
export function displayPath(target, home = os.homedir()) {
  if (target === home) return "~";
  const rel = path.relative(home, target);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? `~/${rel.split(path.sep).join("/")}` : target;
}

export function listFolders(input, { hidden = false, home = os.homedir() } = {}) {
  const target = resolvePickerPath(input, home);
  if (!target) return { status: 400, body: { error: "Use a full path, or one starting with ~/." } };
  let entries;
  try {
    entries = fs.readdirSync(target, { withFileTypes: true });
  } catch (error) {
    const missing = error.code === "ENOENT" || error.code === "ENOTDIR";
    return {
      status: missing ? 404 : 403,
      body: { error: missing ? "That folder doesn't exist." : "RoboRepo can't open that folder." },
    };
  }
  const folders = entries
    .filter((entry) => isFolder(target, entry))
    .filter((entry) => hidden || !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }));
  const parent = path.dirname(target);
  return {
    status: 200,
    body: {
      path: target,
      display: displayPath(target, home),
      home,
      parent: parent === target ? null : parent,
      crumbs: pathCrumbs(target, home),
      truncated: folders.length > MAX_FOLDERS,
      folders: folders.slice(0, MAX_FOLDERS).map((name) => {
        const full = path.join(target, name);
        return { name, path: full, git: fs.existsSync(path.join(full, ".git")) };
      }),
    },
  };
}

// The path's segments, each with the folder it opens: from `~` under home, else from the root
// (`/`, or a drive such as `C:\\` on Windows).
export function pathCrumbs(target, home = os.homedir()) {
  const rel = path.relative(home, target);
  const underHome = target === home || (rel && !rel.startsWith("..") && !path.isAbsolute(rel));
  const start = underHome ? home : path.parse(target).root;
  const crumbs = [{ name: underHome ? "~" : start, path: start }];
  let current = start;
  for (const part of path.relative(start, target).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    crumbs.push({ name: part, path: current });
  }
  return crumbs;
}

// A symlink counts when it points at a folder, so a linked projects folder can still be opened.
function isFolder(parent, entry) {
  if (entry.isDirectory()) return true;
  if (!entry.isSymbolicLink()) return false;
  try {
    return fs.statSync(path.join(parent, entry.name)).isDirectory();
  } catch {
    return false;
  }
}

export const foldersRoutes = defineRoutes([
  {
    method: "GET",
    path: "/api/folders",
    handler: (req, res, { qs }) => {
      const query = new URLSearchParams(qs);
      const result = listFolders(query.get("path"), { hidden: query.get("hidden") === "1" });
      send(res, result.status, "application/json", JSON.stringify(result.body));
      return true;
    },
  },
]);
