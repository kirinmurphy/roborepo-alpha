// The parts of uninstall and `harness withdraw` that need to understand what RoboRepo wrote, called
// from scripts/install/uninstall-lib.sh:
//
//   packages [--harness <id>]                takes out what applied packages registered
//   root-config <harness> <file> <baseline>  takes RoboRepo's settings out of a root config
//   repo-hooks                               removes the cleanup hook RoboRepo put in repos
//
// Each takes --dry-run. `root-config` exits 3 when it left the file to the caller's own checks.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { repoRoot, STATE_ROOT } from "./paths.mjs";
import { isMainModule } from "./roots.mjs";
import { removeAppliedPackageRegistrations } from "./packages.mjs";
import { readPermissionOverrides, rootConfigPermissionRender } from "./permissions-render.mjs";
import { getHarnessProvider } from "../harnesses/registry.mjs";
import { loadRegistry } from "../../modules/repositories/index.mjs";
import { inspectWorktreeHook, manageWorktreeHook } from "./worktree-hook.mjs";
import { agentIdentityProviders } from "./agent-identity-package.mjs";

const NOT_HANDLED = 3;

// What RoboRepo writes into an empty config: the baseline, then the permission render, with the
// person's settings and without, and with the bot identity on and off, since the file may hold rules
// from before any of those changed.
function roborepoRenders(provider, file, baselineText) {
  const merged = provider.adapters.rootConfig.merge(baselineText, "");
  const renders = [merged];
  for (const overrides of [readPermissionOverrides(), { behaviors: {}, commands: {} }]) {
    for (const identities of [[], agentIdentityProviders().map(({ id }) => id)]) {
      const render = rootConfigPermissionRender(provider.id, file, { overrides, agentIdentityProviders: identities });
      if (render) renders.push(render(merged));
    }
  }
  return renders;
}

export function withdrawRootConfig(harness, file, baseline, { dryRun = false, home = os.homedir() } = {}) {
  const provider = getHarnessProvider(harness);
  const withdraw = provider.adapters.rootConfig?.withdraw;
  if (!withdraw || !fs.existsSync(baseline)) return null;
  const backup = path.join(home, ".roborepo", "backups", "pre-install", harness, path.basename(file));
  const original = fs.existsSync(backup) ? fs.readFileSync(backup, "utf8") : null;
  const current = fs.readFileSync(file, "utf8");
  const baselineText = fs.readFileSync(baseline, "utf8");
  let next;
  try {
    const render = rootConfigPermissionRender(provider.id, file) ?? ((text) => text);
    const applied = original === null ? undefined : render(provider.adapters.rootConfig.merge(baselineText, original));
    next = withdraw(current, { ours: roborepoRenders(provider, file, baselineText), original, applied });
  } catch (error) {
    return { left: `${error.message}` };
  }
  if (next === null) return { left: "it is not plain JSON" };
  const would = dryRun ? "would " : "";
  // Used up: a later install starts from the file as it is now, and has to back that up afresh.
  const spendBackup = () => { if (!dryRun) fs.rmSync(backup, { force: true }); };
  if (next === current) spendBackup();
  if (next === current) return { line: `ok (root_config): ${file} holds nothing of RoboRepo's` };
  if (next === "") {
    if (!dryRun) fs.rmSync(file);
    spendBackup();
    return { line: `${would}remove (root_config): ${file}` };
  }
  if (!dryRun) fs.writeFileSync(file, next);
  spendBackup();
  return { line: next === original ? `${would}restore (root_config): ${backup} -> ${file}` : `${would}clean (root_config): took RoboRepo's settings out of ${file}, kept yours` };
}

// The `post-merge` hook a person can have RoboRepo install in a repo runs this program by its path,
// which uninstall is about to take away. Only a hook with RoboRepo's marker is removed.
async function removeRepoHooks({ dryRun }) {
  const roots = Object.values(loadRegistry({ stateRoot: STATE_ROOT }).localRootPaths ?? {}).map((entry) => entry.path);
  for (const cwd of new Set(roots.filter((dir) => fs.existsSync(dir)))) {
    try {
      const { state, hook } = await inspectWorktreeHook({ cwd });
      if (state !== "installed") continue;
      if (!dryRun) await manageWorktreeHook({ cwd, install: false });
      console.log(`${dryRun ? "would remove" : "remove"} (repo hook): ${hook}`);
    } catch (error) {
      console.warn(`warn: could not check ${cwd} for RoboRepo's post-merge hook: ${error.message}`);
    }
  }
}

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2).filter((arg) => arg !== "--dry-run");
  const dryRun = process.argv.includes("--dry-run");
  const [command, ...rest] = args;
  if (command === "packages") {
    removeAppliedPackageRegistrations({ dryRun, harness: rest[0] === "--harness" ? rest[1] : null });
  } else if (command === "repo-hooks") {
    await removeRepoHooks({ dryRun });
  } else if (command === "root-config" && rest.length === 3) {
    const [harness, file, baseline] = rest;
    const result = withdrawRootConfig(harness, file, path.resolve(repoRoot, baseline), { dryRun });
    if (result?.left) console.error(`warn: left ${file} as it is (${result.left}); take RoboRepo's settings out of it yourself`);
    else if (result) console.log(result.line);
    if (!result) process.exitCode = NOT_HANDLED;
  } else {
    console.error("usage: node uninstall-harness-config.mjs packages [--harness <id>] | repo-hooks | root-config <harness> <file> <baseline> [--dry-run]");
    process.exitCode = 2;
  }
}
