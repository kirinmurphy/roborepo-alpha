import { locateStore, readStoreConfig } from "../../modules/plan-suite/plan-store.mjs";
import { resolveWorktreeFolder } from "../../modules/repositories/worktree-folder.mjs";
import { STATE_ROOT } from "../cli/roots.mjs";

function nonEmpty(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

// The default way a provider trusts a repository's worktree folder: the folders its permission
// render receives as `workspaceRoots`. They are the repository's worktree folder (which also holds
// its reserved plans worktree) plus any extra `workspaceRoots` the plans config lists. Outside a Git
// repository there is nothing to trust, so the render widens nothing.
export function loadPermissionWorkspaceRootsForCwd(cwd = process.cwd(), { stateRoot = STATE_ROOT } = {}) {
  const resolved = resolveWorktreeFolder(cwd, { stateRoot });
  if (!resolved) return [];
  const roots = [resolved.folder];
  const store = locateStore(cwd);
  const config = store && !store.missing ? readStoreConfig(store.root) : null;
  if (Array.isArray(config?.workspaceRoots)) {
    for (const root of config.workspaceRoots) {
      if (nonEmpty(root)) roots.push(root.trim());
    }
  }
  return [...new Set(roots)];
}
