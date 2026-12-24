// What the push guard learns from the Git host before `roborepo update`, `web`, or `delivery
// post-merge` runs: on every call, which repo the application folder's origin names; and, when
// permission files differ from the last update, the files on the recorded repo's default branch. Agents cannot merge pull requests, so a permission file that matches
// the default branch on the host was approved by the owner's merge.
//
// The guard imports only Node built-ins and never loads code from the application folder, which an
// agent can edit, so it runs this file from the hook snapshot as a child process:
//
//   node <snapshot>/modules/forge/policy-evidence.mjs <appRoot> [<repo>]
//
// With a repo (`<host>/<owner>/<name>`) it also lists that repo's default branch. It prints one JSON
// object, { origin, files, truncated } or { origin, error }, and exits 0; `origin` is the repo the
// origin remote names, or null for none or one no forge provider serves.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { providerForHost, providerForRemoteUrl } from "./registry.mjs";

// The repo `appRoot`'s origin remote names, as `<host>/<owner>/<name>`, or null. Reads the configured
// URL as written: what matters is which repo it names, never where Git would connect. Only a checkout
// whose top is `appRoot` counts (a linked worktree is its own top): an npm install inside some other
// checkout would otherwise report that checkout's origin.
export function originRepository(appRoot) {
  const read = (args) => execFileSync("git", ["-C", appRoot, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  let url;
  try {
    if (fs.realpathSync(read(["rev-parse", "--show-toplevel"])) !== fs.realpathSync(appRoot)) return null;
    url = read(["config", "--get", "remote.origin.url"]);
  } catch {
    return null;
  }
  const parsed = providerForRemoteUrl(url);
  return parsed?.provider ? `${parsed.host}/${parsed.repo}` : null;
}

// The files on `repo`'s default branch, from its provider: { branch, truncated, files }.
export async function defaultBranchFiles(repo, options = {}) {
  const provider = providerForHost(String(repo).split("/")[0]);
  if (!provider) throw new Error(`no provider serves ${repo}`);
  return provider.adapters.repository.defaultBranchFiles(process.cwd(), repo, options);
}

async function main([appRoot, repo]) {
  const answer = { origin: originRepository(appRoot) };
  if (repo) {
    try {
      const { truncated, files } = await defaultBranchFiles(repo);
      Object.assign(answer, { truncated, files });
    } catch (error) {
      answer.error = String(error?.message || error);
    }
  }
  process.stdout.write(JSON.stringify(answer));
}

// Node gives import.meta.url with links resolved, and the guard runs this script by a path that may
// pass through one (a state root under /tmp on macOS), so compare real paths. When it is imported,
// argv[1] names the importer, or `-` for code read from stdin, which may not exist as a path.
function entryUrl(argPath) {
  try {
    return argPath ? pathToFileURL(fs.realpathSync(argPath)).href : "";
  } catch {
    return "";
  }
}
const entry = entryUrl(process.argv[1]);
if (import.meta.url === entry) await main(process.argv.slice(2));
