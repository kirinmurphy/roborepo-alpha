// Whether a branch is one agents never work on directly: main, master, the remote's recorded default
// branch, or one named in ROBOREPO_PROTECTED_BRANCHES. The push guard (globals/system/safeguards/
// push-guard.mjs) holds the same list and is what enforces it; that hook runs from a copy outside
// this repo, so it cannot share this module. Reads only local Git, never the host.
import { PLANS_BRANCH } from "../plan-suite/plan-store.mjs";
import { runGitProcess } from "../repositories/git-exec.mjs";

export async function isProtectedBranch(cwd, branch, remote) {
  const named = (process.env.ROBOREPO_PROTECTED_BRANCHES || "").split(",").map((name) => name.trim());
  if (["main", "master", PLANS_BRANCH, ...named].includes(branch)) return true;
  const recorded = await runGitProcess(cwd, ["symbolic-ref", "--quiet", "--short", `refs/remotes/${remote}/HEAD`]);
  return recorded.ok && recorded.stdout.trim() === `${remote}/${branch}`;
}

export async function refuseProtectedBranch(cwd, { branch, remote }) {
  if (await isProtectedBranch(cwd, branch, remote)) throw new Error(`Current branch ${branch} is protected; check out a feature branch`);
}
