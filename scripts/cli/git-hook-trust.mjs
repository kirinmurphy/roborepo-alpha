// `roborepo git trust | untrust | trusted`: the repositories whose own Git hooks agent Git commands
// may run. Agent push, pull, fetch, checkout and switch can run outside the agent's sandbox, so the
// agent Git hooks (globals/system/git-hooks/chain.sh) chain to a repository's hooks only when its
// Git common directory is listed in the trust file beside each installed harness's git-hooks
// folder. Agents cannot write a harness home from inside the sandbox, so trusting is a prompted,
// unsandboxed command.
import fs from "node:fs";
import path from "node:path";
import { runGitProcess } from "../../modules/repositories/git-exec.mjs";
import { listHarnessProviders } from "../harnesses/registry.mjs";
import { harnessHome } from "./paths.mjs";

export const TRUST_FILE_NAME = "roborepo-trusted-git-hooks";

// One trust file per harness whose home has the agent Git hooks installed: chain.sh reads the file
// beside its own folder, which the provider's manifest names.
export function trustFiles({ homes = harnessHome } = {}) {
  return listHarnessProviders()
    .filter((provider) => homes[provider.id] && provider.manifest.paths.gitHooks)
    .map(({ id, manifest }) => path.join(homes[id], path.relative(manifest.paths.home.path, manifest.paths.gitHooks.path)))
    .filter((hooksDir) => fs.existsSync(hooksDir))
    .map((hooksDir) => path.join(path.dirname(hooksDir), TRUST_FILE_NAME));
}

// The real path of the repository's Git common directory, shared by its primary checkout and every
// linked worktree, so one entry covers them all.
export async function repositoryCommonDir(at) {
  const result = await runGitProcess(path.resolve(at), ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  // Only the newline Git ends its output with is removed: a folder name may end in a space.
  const dir = result.ok ? result.stdout.replace(/\r?\n$/, "") : "";
  if (!dir) throw new Error(`${at} is not inside a Git repository`);
  const real = fs.realpathSync(dir);
  // chain.sh compares whole lines; a path with a line break could never match and could forge one.
  if (/[\r\n]/.test(real)) throw new Error(`refusing to trust ${real}: its path holds a line break`);
  return real;
}

export function readTrusted(file) {
  try {
    return fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

function writeTrusted(file, entries) {
  if (entries.length === 0) {
    fs.rmSync(file, { force: true });
    return;
  }
  // Written beside the file and renamed over it, so a hook reading it mid-write never sees a
  // partial list, and a failed write leaves the old list in place.
  const next = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(next, `${entries.join("\n")}\n`);
  fs.renameSync(next, file);
}

export async function setRepositoryTrust({ at = process.cwd(), trusted, files = trustFiles() } = {}) {
  if (files.length === 0) throw new Error("no harness has RoboRepo's agent Git hooks installed; run `roborepo update` first");
  const dir = await repositoryCommonDir(at);
  const changed = [];
  for (const file of files) {
    const entries = readTrusted(file);
    const listed = entries.includes(dir);
    if (listed === trusted) continue;
    writeTrusted(file, trusted ? [...entries, dir] : entries.filter((entry) => entry !== dir));
    changed.push(file);
  }
  return { repository: dir, files, changed };
}

export function listTrusted({ files = trustFiles() } = {}) {
  return [...new Set(files.flatMap(readTrusted))].sort();
}

export async function gitTrustCommand(args) {
  const result = await setRepositoryTrust({ at: args[0] ?? process.cwd(), trusted: true });
  console.log(`${result.changed.length ? "Trusted" : "Already trusted"}: ${result.repository}`);
  console.log("Agents can now run this repository's own Git hooks, and every file they call, outside the sandbox when they push, pull, fetch, checkout or switch. `roborepo git untrust` reverses it.");
  return result;
}

export async function gitUntrustCommand(args) {
  const result = await setRepositoryTrust({ at: args[0] ?? process.cwd(), trusted: false });
  console.log(`${result.changed.length ? "No longer trusted" : "Was not trusted"}: ${result.repository}`);
  return result;
}

export function gitTrustedCommand(args) {
  const entries = listTrusted();
  if (args.includes("--json")) console.log(JSON.stringify({ trusted: entries }, null, 2));
  else if (entries.length === 0) console.log("No repository is trusted: agent Git commands skip every repository's own hooks that run outside the sandbox.");
  else for (const entry of entries) console.log(entry);
  return entries;
}
