// The GitHub provider's `repository` capability's defaultBranchFiles: every file on a repo's
// default branch, as GitHub's Git trees API lists it. The push guard compares these blob ids with the
// permission files on disk, so it reads them from GitHub rather than from local Git data, which an
// agent can rewrite.
import { GitHubError, restJson, unreadable } from "./client.mjs";

// A whole repo's tree in one answer: GitHub sets `truncated` when it is too large to list.
const TREE_MAX_BYTES = 64 * 1024 * 1024;

export async function githubDefaultBranchFiles(cwd, repo, options = {}) {
  const [host, owner, name] = repo.split("/");
  if (!host || !owner || !name) throw new GitHubError("unavailable", `not a GitHub repo: ${repo}`);
  const read = (endpoint) => restJson(cwd, host, endpoint, { ...options, maxBuffer: TREE_MAX_BYTES });
  const branch = (await read(`repos/${owner}/${name}`))?.default_branch;
  if (typeof branch !== "string" || branch === "") throw unreadable();
  const tree = await read(`repos/${owner}/${name}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
  if (!Array.isArray(tree?.tree)) throw unreadable();
  const files = {};
  for (const entry of tree.tree) {
    if (entry?.type === "blob" && typeof entry.path === "string" && typeof entry.sha === "string") {
      files[entry.path] = { sha: entry.sha, mode: String(entry.mode ?? "") };
    }
  }
  return { branch, truncated: tree.truncated === true, files };
}
