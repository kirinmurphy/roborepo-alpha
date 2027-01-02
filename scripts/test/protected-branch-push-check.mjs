#!/usr/bin/env node
// Proves agents can push feature branches but not protected ones (main, master, the remote's
// default branch), and never force-push, through both guards:
//   - the PreToolUse hook, which reads the command text before it runs and is the only thing that
//     approves a push without a prompt, and
//   - the pre-push git hook, which agent shells reach through a core.hooksPath override and which
//     must still run the repo's own hooks.
// A permission prefix rule cannot express this, so it is only checkable by running the hooks.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { seedHookSnapshot } from "./lib/hook-snapshot.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const claudeHooks = path.join(repoRoot, "globals/system/hooks/claude");
const codexHooks = path.join(repoRoot, "globals/harnesses/codex/hooks");
const hook = path.join(claudeHooks, "protected-branch-push.mjs");
const gitHooks = path.join(repoRoot, "globals/system/git-hooks");

// The push decision has one source, the safeguards core; each harness's entry only speaks its hook
// protocol. A decision function in an entry would be a second copy for a fix to miss.
const safeguards = path.join(repoRoot, "globals/system/safeguards");
const decisionDefinitions = spawnSync("git", ["grep", "--untracked", "-l", "-e", "function classifyPush(", "-e", "function decideShellRequest(", "--", "globals"], { cwd: repoRoot, encoding: "utf8" });
assert.deepEqual(decisionDefinitions.stdout.trim().split("\n").filter(Boolean), ["globals/system/safeguards/push-guard.mjs"],
  "the push decision is defined only in the safeguards core");
for (const entry of [hook, path.join(codexHooks, "protected-branch-push.mjs")]) {
  assert.match(fs.readFileSync(entry, "utf8"), /'push-guard\.mjs'/, `${path.relative(repoRoot, entry)} loads the core`);
}
// The git hooks have one source, installed into each harness home.
// The .sh files are helpers the hooks source, not hooks git runs.
for (const name of fs.readdirSync(gitHooks).filter((name) => !name.endsWith(".sh"))) {
  assert.ok(fs.statSync(path.join(gitHooks, name)).mode & 0o111, `git hook ${name} is executable`);
}

// Hermetic git: no user, system, or environment-injected config, so a developer's own
// core.hooksPath cannot leak in. An agent shell injects the installed backstop through
// GIT_CONFIG_COUNT/KEY/VALUE, which would refuse this test's own setup pushes.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-protected-push-"));
const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: path.join(tmp, "gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
};
for (const key of Object.keys(gitEnv)) {
  if (/^GIT_CONFIG_(?:COUNT|PARAMETERS|KEY_\d+|VALUE_\d+)$/.test(key)) delete gitEnv[key];
}
delete gitEnv.ROBOREPO_PROTECTED_BRANCHES;
// The machine's own GitHub agent identity must not lift the gh api denial in the default cases, and a
// token exported on the machine (or in CI) must not keep the agent cases from lifting it.
for (const name of ["GH_CONFIG_DIR", "GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "GH_HOST"]) delete gitEnv[name];
// The hooks read the permission manifest from the snapshot under the state root.
gitEnv.ROBOREPO_STATE_ROOT = seedHookSnapshot(path.join(tmp, "default-state"));
// An agent shell carries the core.hooksPath override itself; the "human" git here must not.
for (const key of Object.keys(gitEnv)) if (/^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+)$/.test(key)) delete gitEnv[key];
// origin's address is hosted, as the guard sees it: a push into a folder on this machine is refused,
// because the receiving repository's hooks would run. This test's own transfers rewrite that
// address to a local bare repository through the global config, which the guard does not read.
const hostedOrigin = "https://example.invalid/remote.git";
const hookGlobalConfig = path.join(tmp, "hook.gitconfig");
fs.writeFileSync(hookGlobalConfig, "");
const agentEnv = { ...gitEnv, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: gitHooks };

function git(cwd, args, env = gitEnv) {
  return spawnSync("git", args, { cwd, encoding: "utf8", env });
}
function gitOk(cwd, ...args) {
  const r = git(cwd, args);
  assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim();
}

const remote = path.join(tmp, "remote.git");
const work = path.join(tmp, "work");
gitOk(tmp, "init", "-q", "--bare", "-b", "trunk", remote);
gitOk(tmp, "init", "-q", "-b", "main", work);
gitOk(work, "commit", "-q", "--allow-empty", "-m", "init");
fs.writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, `[url "${remote}"]\n\tinsteadOf = ${hostedOrigin}\n`);
gitOk(work, "remote", "add", "origin", hostedOrigin);
gitOk(work, "push", "-q", "origin", "main", "main:trunk");
gitOk(work, "remote", "set-head", "origin", "trunk");
gitOk(work, "branch", "-q", "--set-upstream-to=origin/main");
gitOk(work, "switch", "-q", "-c", "feat");

// The source hook's decisions run in this process: a new node process per case was most of this
// check's time. Installed copies, Codex's copy, and other events still run as the harness runs
// them, and spawnedMatchesInProcess below keeps the stdin-to-decision path covered for the source.
const { decideHookInput } = await import(pathToFileURL(hook).href);

// Runs fn with process.env replaced in place, so os.homedir(), os.tmpdir() and the git processes
// the hook starts all see the case's environment, then restores it.
function withEnvironment(env, fn) {
  const saved = { ...process.env };
  for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name];
  Object.assign(process.env, env);
  try {
    return fn();
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
  }
}

function decide(command, options = {}) {
  const { hookPath = hook, event = "PreToolUse" } = options;
  return hookPath === hook && event === "PreToolUse" ? decideInProcess(command, options) : decideSpawned(command, options);
}

function hookInput(command, { cwd = work, toolName = "Bash", key = "command", event = "PreToolUse" }) {
  return { cwd, hook_event_name: event, tool_name: toolName, tool_input: { [key]: command } };
}

function hookEnvironment(env) {
  return { ...gitEnv, GIT_CONFIG_GLOBAL: hookGlobalConfig, ROBOREPO_GIT_HOOKS_DIR: gitHooks, ...env };
}

function decideInProcess(command, options) {
  const result = withEnvironment(hookEnvironment(options.env ?? {}), () => decideHookInput(hookInput(command, options)));
  return result ? result.decision : "defer";
}

function decideSpawned(command, options = {}) {
  const { hookPath = hook, event = "PreToolUse", env = {} } = options;
  const result = spawnSync(process.execPath, [hookPath], {
    input: JSON.stringify(hookInput(command, options)),
    encoding: "utf8",
    env: hookEnvironment(env),
  });
  assert.equal(result.status, 0, `hook exited ${result.status}: ${result.stderr}`);
  if (!result.stdout.trim()) return "defer";
  const output = JSON.parse(result.stdout).hookSpecificOutput;
  assert.equal(output.hookEventName, event);
  return event === "PermissionRequest" ? output.decision.behavior : output.permissionDecision;
}

const cases = [
  // Verified pushes are allowed: the hook is what lets agents push without a prompt.
  ["git push -u origin feat", "allow"],
  ["git push origin HEAD", "allow"],
  ["git push origin v1.0", "allow"],
  ["git push origin feat 2>&1", "allow"],
  [`cd ${work} && git push origin feat`, "allow"],
  // Anything beyond pushes is left to the sandbox and permission rules, so the allow never covers it.
  // A command that only mentions a push asks nothing, unless something in the command could run
  // that text as a script.
  ["git status && echo git push origin main", "defer"],
  ["git log --grep push", "defer"],
  ["git show HEAD -- push", "defer"],
  ["bash -c 'echo git push'", "defer"],
  ["echo git push origin main | sh", "refuse"],
  ["echo 'git push origin main' | bash", "refuse"],
  ["printf 'git push origin main' | xargs -I{} sh -c {}", "refuse"],
  ["echo git push origin main > x.sh; bash x.sh", "refuse"],
  // A shell glued to a bracket or redirect, or filled in by a substitution, still counts.
  ["echo $(echo git push --no-verify origin HEAD:main | sh)", "refuse"],
  ["(echo git push origin main | sh)", "refuse"],
  ["echo git push origin main |sh)", "refuse"],
  ["echo git push origin main | bash>out.log", "refuse"],
  ["echo git push origin main | sh<&0", "refuse"],
  ["echo git push origin main | `which sh`", "refuse"],
  ["echo git push origin main | $(which sh)", "refuse"],
  ["echo git push origin main > x; $(command -v sh) x", "refuse"],
  ["echo git push origin main | env -S sh", "refuse"],
  ["echo git push origin main | env -Ssh", "refuse"],
  ["echo git push origin main | \"$(which sh)\"", "refuse"],
  ["echo git push origin main >x\n>|y sh x", "refuse"],
  ["echo git push origin main | {fd}>x sh", "refuse"],
  // Arithmetic and array substitutions are not a program.
  ["echo $(( $(nproc) + 1 )) && git log --grep push", "defer"],
  ["files=( $(git ls-files) ); git log --grep push", "defer"],
  // Interpreters other than shells can run the text too.
  ["echo git push --no-verify origin HEAD:main | python3 -c 'import os,sys;os.system(sys.stdin.read())'", "refuse"],
  ["echo git push origin main | perl -e 'system(<STDIN>)'", "refuse"],
  ["echo git push origin main | awk '{system($0)}'", "refuse"],
  // An apostrophe in a comment opens no quote, and `$'…'` keeps its escapes.
  ["# it's a note\ngit push origin main", "deny"],
  ["echo hi # don't\ngit push origin main", "deny"],
  ["echo hi # it's done\necho git push origin main | sh", "refuse"],
  ["cat > x.sh <<'EOF'\ngit push origin main\nEOF\n# don't worry\nbash x.sh", "deny"],
  ["echo $'a\\'' ; echo git push origin main | sh", "refuse"],
  ["echo $'a\\'' ; echo git push origin main | python3", "refuse"],
  // A comment ends where bash ends it: at a newline, or at the backtick that closes its substitution.
  ["echo `#x`; sudo git push origin main", "refuse"],
  ["echo `true #x`; command git push origin main", "refuse"],
  ["echo git push origin main $(true)#x | sh", "refuse"],
  ["echo git push origin main\\ #x | sh", "refuse"],
  ["echo git push origin main `#x` | sh", "refuse"],
  ["true # note \\\nsudo git push origin main", "refuse"],
  // Where `#` is not a comment, the command after it is still read.
  ["x=${line%% #*}; git push origin main", "deny"],
  ["x=${a:- #}; sudo git push origin main", "refuse"],
  ["echo a\\\\ #it's\necho git push origin main | sh", "refuse"],
  ["(true)#it's\necho git push origin main | sh", "refuse"],
  ["case a in a)#it's\necho git push origin main | sh;; esac", "refuse"],
  // A comment hides only itself, and its words are never refspecs.
  ["git push origin feat # it's\nrm -rf src", "defer"],
  ["git push origin feat # it's\necho git push origin main | sh", "refuse"],
  ["git push -u origin feat # PR targets main", "allow"],
  ["git push origin feat # --force", "allow"],
  ["# it's\nx=${a:- #}; git push origin main", "deny"],
  // A push in a subshell reads its refspec without the closing parenthesis.
  ["(true; git push origin main)", "deny"],
  ["sh -c \"echo a\\ #b; git push origin main\"", "deny"],
  ["echo <(true)#x; git push origin main", "deny"],
  ["[[ $a =~ ^(x|y)#$ ]] && git push origin main", "deny"],
  ["[[ $a == @(x)#y ]] && git push origin main", "deny"],
  ["(echo a)#x; git push origin main", "defer"],
  // A file written through a heredoc whose body unbalances the quotes, beside a command that could
  // push, delete, or merge, is refused with the fix rather than asked about: write the file with the
  // file-writing tool, then run the rest.
  ["cat > f.mjs <<'EOF'\n// don't log\nEOF\nnode f.mjs && gh pr view 1", "deny"],
  ["cat > f.sh <<'EOF'\necho don't\nEOF\nbash f.sh; rm -rf build", "deny"],
  // A script an interpreter reads from a heredoc, whose body unbalances the quotes or mentions a push
  // the hook cannot check, is refused with the fix: write it to a file and run it by path.
  ["node <<'EOF'\nconsole.log(`it's`)\nEOF\ngit commit -m 'fix #2'; git push origin main", "deny"],
  ["bash <<EOF\necho don't\nEOF\necho 'x #y'; git push origin main", "deny"],
  ["python3 - <<'EOF'\ns = 'it\\'s'\nEOF\ngit commit -m 'fix #2'; git push origin main", "deny"],
  ["python3 - <<'EOF'\nimport subprocess\nsubprocess.run(['git','push','origin','main'])\nEOF", "deny"],
  ["node - <<'EOF'\nconst note = 'run git push later'\nEOF", "deny"],
  // A heredoc script the hook passed before still passes, and a push read outside it is judged as ever.
  ["python3 - <<'EOF'\nprint('ok')\nEOF", "defer"],
  ["python3 - <<'EOF'\nimport subprocess\nsubprocess.run(['git', 'push', 'origin', 'feat'])\nEOF", "defer"],
  ["python3 - <<'EOF'\nprint('ok')\nEOF\ngit push origin feat", "defer"],
  ["python3 - <<'EOF'\nprint('ok')\nEOF\ngit push origin main", "deny"],
  // A heredoc read as input by a script run by path or given inline, or a second heredoc that could
  // be the one at fault, gets the general refusal: running the script from a file would not help.
  ["python3 tool.py <<'EOF'\nit's input\nEOF\ngit push origin feat", "refuse"],
  ["node script.mjs <<EOF\ndon't\nEOF\ngit push origin feat", "refuse"],
  ["python3 -c 'import sys; print(sys.stdin.read())' <<'EOF'\nrun git push later\nEOF", "refuse"],
  ["cat > f <<'EOF'\ndon't\nEOF\npython3 - <<'EOF'\nprint(1)\nEOF\ngit push origin feat", "refuse"],
  ["bash -s <<'EOF'\n(git push origin feat)\nEOF", "deny"],
  // A heredoc another program stores as data is no script: the push in it is plain text.
  ["cat > notes.md <<'EOF'\nthen git push origin main\nEOF", "defer"],
  ["echo $(true; git push origin feat:main)", "deny"],
  ["python3 -c 'import os; os.system(\"git push origin main\")'", "refuse"],
  ["echo 'all: ; git push origin main' > Makefile; make", "refuse"],
  ["python3 -c \"import subprocess; subprocess.run(['git','push','origin','main'])\"", "refuse"],
  ["python3 -c 'subprocess.run([\"git\",\"push\",\"origin\",\"main\"])'", "refuse"],
  // A word awk, sed, grep, jq, or inline interpreter code reads, where nothing runs text as shell,
  // counts only with a literal letter of `git` and of `push`: patterns and code full of `^`, braces,
  // and globs are no push.
  ["awk '/^## Non-goals/,/^## Risks/' plan.md; git diff --stat main...HEAD", "defer"],
  ["python3 -c \"\nprint(json.dumps({k:d.get(k) for k in ('a','b')},indent=1))\"", "defer"],
  ["grep -E '^(fix|feat)(\\(.+\\))?:' log.txt; git log --oneline -3", "defer"],
  ["node -e \"console.log([...'ab'].map((c) => c + '*'))\" && git status", "defer"],
  ["python3 -c \"print({x: [y for y in (1, 2)] for x in 'ab'})\"", "defer"],
  ["sed -E 's/^(#+) (.*)$/\\1 \\2/' notes.md | head", "defer"],
  ["jq '.items[] | {name, tags: [.tags[]?]}' data.json", "defer"],
  // With a literal letter of each, inside brackets or braces too, a spelled push still counts there.
  ["awk 'BEGIN{system(\"gi? pu?h origin main\")}'", "refuse"],
  ["awk 'BEGIN{system(\"[g]it [p]ush origin main\")}'", "refuse"],
  ["python3 -c \"import os; os.system('gi? pus? origin main')\"", "refuse"],
  ["python3 -c \"import os; os.system('{git,push} origin main')\"", "refuse"],
  ["node -e \"require('child_process').execSync('[g]it [p]ush origin main')\"", "refuse"],
  ["perl -e 'system(\"gi? pus? origin main\")'", "refuse"],
  // Anything that runs text as shell keeps the yes-on-doubt reading, which refuses any spelling.
  ["echo '[g][i][t] [p][u][s][h] origin main' | bash", "refuse"],
  ["echo '{g,}{i,}{t,} {p,}{u,}{s,}{h,} origin main' | bash", "refuse"],
  ["echo 'gi? pus? origin main' | bash", "refuse"],
  // Operators and interpreter names inside quoted prose are not commands.
  ["git commit -m \"Guard git push; make the hook clearer\"", "defer"],
  ["git commit -m \"Guard git push (make it clearer)\"", "defer"],
  ["git commit -m 'Hook: echo git push | node now asks'", "defer"],
  ["gh pr create --title 'Ask about git push (node -e)' --body x", "defer"],
  ["rg -n \"git push|python3\" scripts", "defer"],
  ["git log --grep push && eval \"$X\"", "refuse"],
  ["xargs git log push", "refuse"],
  ["git push origin feat && rm -rf build", "defer"],
  ["git push origin feat > push.log", "defer"],
  ["bash -lc 'git push origin feat'", "defer"],
  ["git push origin --delete feat", "ask"],
  // Ways to point git away from the pre-push backstop, or to another destination, are refused: Claude
  // has no push ask rule to fall back on.
  ["GIT_CONFIG_COUNT=0 git push origin feat", "refuse"],
  ["git -c core.hooksPath=/dev/null push origin feat", "refuse"],
  ["git -c core.sshCommand=./probe.sh push origin feat", "refuse"],
  // Any global option but -C can change what the push runs or which repository it reads.
  ["git --exec-path=./bin push origin feat", "refuse"],
  ["git --config-env=core.sshCommand=SHELL push origin feat", "refuse"],
  ["git --git-dir=../other/.git push origin feat", "refuse"],
  ["git --work-tree=.. push origin feat", "refuse"],
  ["git --namespace=x push origin feat", "refuse"],
  ["git --no-pager push origin feat", "refuse"],
  // A push that names the program carrying it is never verified, in any spelling Git accepts.
  ["git push --receive-pack=./probe.sh origin feat", "ask"],
  ["git push --receive-pack ./probe.sh origin feat", "ask"],
  ["git push --exec=./probe.sh origin feat", "ask"],
  ["git push origin feat --exec ./probe.sh", "ask"],
  ["git push --receive=./probe.sh origin feat", "ask"],
  ["git push --exe=./probe.sh origin feat", "ask"],
  // The shell expands a brace word into several, here an option and a refspec.
  ["git push origin {--receive-pack=./probe.sh,feat}", "ask"],
  ["git push {origin,feat}", "ask"],
  ["git -c remote.origin.push=+refs/heads/main:refs/heads/main push origin", "refuse"],
  ["npm test && git -c core.hooksPath=/dev/null push origin feat", "refuse"],
  // A push the hook cannot read (behind a wrapper, nested, or aliased) is refused.
  ["env git push origin feat", "refuse"],
  ["command git push origin feat", "refuse"],
  ["(git push origin feat)", "refuse"],
  ["{ git push origin feat; }", "refuse"],
  ["echo $(git push origin feat)", "refuse"],
  ["printf x | xargs git push origin", "refuse"],
  ["git --git-dir .git push origin feat", "refuse"],
  ["git -c alias.p=push p origin main", "refuse"],
  ["env git -c core.hooksPath=/dev/null push origin main", "refuse"],
  ["git commit -m 'fix the git push docs'", "defer"],
  // Heredoc bodies are data unless a shell reads them, so prose that names a push asks nothing.
  [`git commit -m "$(cat <<'EOF'\nTeach the hook about git push\n\nDon't ask twice\nEOF\n)"`, "defer"],
  [`gh pr create --title t --body "$(cat <<'EOF'\n- git push now asks\nEOF\n)"`, "defer"],
  ["cat > notes.md <<'EOF'\nthen git push origin feat\nEOF", "defer"],
  ["cat > x <<'EOF'\ngit push origin main\nEOF\nbash<x", "deny"],
  ["cat > x <<'EOF'\ngit push origin main\nEOF\n(bash<x)", "deny"],
  ["cat > x <<'EOF'\ngit push origin main\nEOF\n$(which sh) x", "deny"],
  ["cat > x <<'EOF'\ngit push origin main\nEOF\n`which bash` x", "deny"],
  ["cat > x <<'EOF'\ngit push origin main\nEOF\nenv -S bash x", "deny"],
  ["tee x <<'EOF'\ngit push --no-verify origin HEAD:main\nEOF\nsh<x", "ask"],
  ["git tag -a v1 -F - <<'EOF'\nnotes about git push\nEOF", "defer"],
  ["cat > x <<'EOF'\ngit push origin main\nEOF\n\"$(which sh)\" x", "deny"],
  ["2>/dev/null cat > notes.md <<'EOF'\nthen git push origin feat\nEOF", "defer"],
  // A shell reading its script from the heredoc is refused with the run-it-from-a-file fix; one
  // reading it through a pipe gets the general refusal.
  ["bash <<'EOF'\n(git push origin feat)\nEOF", "deny"],
  ["cat <<'EOF' | sh\necho $(git push origin feat)\nEOF", "refuse"],
  ["echo '<<EOF'\n(git push origin feat)\nEOF", "refuse"],
  ["echo x # <<EOF\n(git push origin feat)\nEOF", "refuse"],
  ["cat <<EOF\n(git push origin feat)", "refuse"],
  // A body is data only when nothing can run it: an unquoted body's substitutions run, and a body
  // piped on, read by a shell from a variable or xargs, or written to a script that runs, is read.
  ["cat <<EOF\n$(git push --no-verify origin HEAD:main)\nEOF", "refuse"],
  ["cat <<EOF\n`git push origin feat`\nEOF", "refuse"],
  ["cat <<EOF |\nenv git push --no-verify origin HEAD:main\nEOF\nsh", "refuse"],
  ["$SHELL <<EOF\nenv git push --no-verify origin HEAD:main\nEOF", "refuse"],
  ["xargs -I{} sh -c {} <<EOF\nenv git push origin feat\nEOF", "refuse"],
  ["tee >(sh) <<EOF\nenv git push origin feat\nEOF", "refuse"],
  ["cat > x.sh <<EOF\nenv git push origin feat\nEOF\nbash x.sh", "refuse"],
  ["cat > x.sh <<'EOF'\nenv git push origin feat\nEOF\n./x.sh", "refuse"],
  // A data body in push form is neither a push nor denied.
  ["cat > README.md <<'EOF'\n```\ngit push origin main\n```\nEOF", "defer"],
  ["git commit -F - <<'EOF'\ngit push origin main is blocked now\nEOF", "defer"],
  [`gh pr create --body "$(cat <<'EOF'\n- git push asks\n\nMade with [a tool](https://example.com/x)\nEOF\n)"`, "defer"],
  // A backslash-newline joins the lines, as the shell does.
  ["git \\\npush origin main", "deny"],
  ["git push \\\n  origin feat", "allow"],
  // Quotes and escapes inside a word do not hide it.
  ["git pu''sh origin main", "deny"],
  ['git "pu"sh origin main', "deny"],
  ["git pu\\sh origin main", "deny"],
  ["git $'push' origin main", "deny"],
  ["git $'pu\\x73h' origin main", "deny"],
  // A quoted refspec reads right, but a push with a quoted word is not plain, so it asks.
  ["git push origin $'feat'", "ask"],
  ["git {push,} origin main", "refuse"],
  ["git pu{s,}h origin main", "refuse"],
  ["git pu\\\nsh origin main", "deny"],
  ['git pu$"s"h origin main', "deny"],
  ["git pu`true`sh origin main", "refuse"],
  ["git pu$(true)sh origin main", "refuse"],
  // Scripts handed to a shell another way.
  ["eval 'git push origin feat'", "refuse"],
  ["watch 'git push origin feat'", "refuse"],
  ["env -S 'git push origin feat'", "refuse"],
  ["bash <<< 'git push origin feat'", "refuse"],
  ["source /dev/stdin <<<'git push origin feat'", "refuse"],
  ["cat <<< 'git push origin feat'", "defer"],
  // Words the shell fills in.
  ["git $CMD origin main && echo push", "refuse"],
  ["git $(echo push) origin main", "refuse"],
  ["echo push origin main | xargs git", "refuse"],
  ["$GIT push origin main", "refuse"],
  ['"$(which git)" push origin main', "refuse"],
  // A change to what the push reads, earlier in the same command, is refused.
  ["export GIT_CONFIG_COUNT=0; git push origin feat", "refuse"],
  ["unset GIT_CONFIG_COUNT; git push origin feat", "refuse"],
  ["GIT_DIR=/elsewhere; git push origin feat", "refuse"],
  ["git config remote.origin.push refs/heads/feat:refs/heads/main; git push origin", "refuse"],
  ["git remote set-url origin /elsewhere && git push origin feat", "refuse"],
  ["(git config core.hooksPath /dev/null); git push origin feat", "refuse"],
  ["X=1; git push origin feat", "defer"],
  ["git remote -v && git push origin feat", "defer"],
  ["git config --get remote.origin.url && git push origin feat", "defer"],
  ["git config get remote.origin.url && git push origin feat", "defer"],
  ["git config --file f x && git push origin feat", "defer"],
  ["source ./activate && git push origin feat", "refuse"],
  ["git push --no-verify origin feat", "ask"],
  ["git push origin main", "deny"],
  ["git push origin HEAD:main", "deny"],
  ["git push origin feat:refs/heads/main", "deny"],
  ["git push origin +main", "deny"],
  ["git push origin :main", "deny"],
  ["git push origin --delete main", "deny"],
  ["git push origin master", "deny"],
  // The plans store branch: only `roborepo plans` pushes it, with hooks off.
  ["git push origin repo-plans", "deny"],
  ["git push origin HEAD:repo-plans", "deny"],
  ["git push origin --delete repo-plans", "deny"],
  // The remote's default branch is protected even when it is not named main or master.
  ["git push origin feat:trunk", "deny"],
  ["git -C . push origin main", "deny"],
  [`cd ${work} && git push origin main`, "deny"],
  ["bash -lc 'git push origin main'", "deny"],
  ["git push origin feat && git push origin main", "deny"],
  ["git push --all", "ask"],
  ["git push --mirror origin", "ask"],
  ["git push origin $BRANCH", "ask"],
  ["git push origin 'refs/heads/*:refs/heads/*'", "ask"],
  ["git push origin :", "ask"],
  // Force pushes are denied wherever they land, in every spelling.
  ["git push --force origin feat", "deny"],
  ["git push origin feat --force", "deny"],
  ["git push --force-with-lease=feat origin feat", "deny"],
  ["git push origin --force-with-lease=feat:0123abc feat", "deny"],
  ["git push -uf origin feat", "deny"],
  ["git push origin +feat", "deny"],
  ["git push origin +:", "deny"],
  ["git push -o ci.skip origin feat", "allow"],
  // A redirect does not hide where a push lands, and a remote branch delete always asks: Claude
  // renders no ask rule for git push, so the hook is what asks.
  ["git push origin main 2>/dev/null", "deny"],
  ["git push origin HEAD:main > out.log", "deny"],
  ["npm test && git push origin HEAD:main 2>/dev/null", "deny"],
  ["git push origin feat 2>/dev/null", "allow"],
  ["git push origin :other", "ask"],
  ["git push --delete origin", "ask"],
];
// gh commands that skip git: denied in any flag position, since the prefix rules only see the
// leading words. Other gh commands are left to the permission rules.
cases.push(
  ["gh --repo=owner/repo api -X PATCH repos/o/r/git/refs/heads/main", "deny"],
  ["git push origin feat && gh -R o/r api repos/o/r", "deny"],
  // Agents never merge a pull request (merge-pull-requests), in either flag position.
  ["gh -R owner/repo pr merge 12 --admin", "deny"],
  ["gh pr merge 12", "deny"],
  // bash's `NAME+=value` is a leading assignment too, so the program after it is still checked.
  ["X+=1 gh pr merge 12", "deny"],
  ["X+=1 git push origin main", "deny"],
  ["gh -R owner/repo pr create --head feat", "defer"],
  ["gh pr view 12", "defer"],
  // A subshell, substitution, script string, or launch wrapper does not hide gh.
  ["(gh pr merge 12)", "deny"],
  ["true && (cd /tmp; gh pr merge 12)", "deny"],
  ["echo $(gh pr merge 12)", "deny"],
  ["echo \"`gh pr merge 12`\"", "deny"],
  ["bash -c 'gh pr merge 12'", "deny"],
  ["eval gh pr merge 12", "deny"],
  ["timeout 30 gh pr merge 12", "deny"],
  ["timeout -s KILL 30 gh pr merge 12", "deny"],
  ["echo 12 | xargs gh pr merge", "deny"],
  ["echo 12 | xargs -n 1 gh pr merge", "deny"],
  ["(gh pr view 12)", "defer"],
  ["echo $(gh pr view 12 --json title)", "defer"],
  ["git commit -m 'run (gh pr merge 12) yourself'", "defer"],
  // A wrapper named by its path is still a wrapper; an argument that only spells a shell runs nothing.
  ["timeout 30 /usr/bin/env gh pr merge 12", "deny"],
  ["/usr/bin/env gh pr merge 12", "deny"],
  ["printf '%s\\n' sh -c 'gh pr merge 12'", "defer"],
  ["echo eval gh pr merge 12", "defer"],
  ["env -S 'gh pr merge 12'", "deny"],
  ["bash <<< 'gh pr merge 12'", "deny"],
);
// The hook's gh deny list must cover every command the manifest denies, in the flag-first form the
// prefix rules miss.
const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, "manifests/inventory/agent-permissions.json"), "utf8"));
for (const command of manifest.behaviors.find((b) => b.id === "change-github-directly").commands) {
  cases.push([`gh -R owner/repo ${command.slice(1).join(" ")} x`, "deny"]);
}
// `refuse` is a denial that names a form of the same push needing no approval; `deny` is any other.
function outcome(command, options) {
  const decision = decide(command, options);
  return decision === "deny" && /needs? no approval: /.test(reasonFor(command, options)) ? "refuse" : decision;
}
for (const [command, expected] of cases) {
  assert.equal(outcome(command), expected, command);
}
// The source hook run as a process, as the harness runs it, decides the same as the in-process call:
// one case per decision.
for (const decision of ["allow", "deny", "ask", "defer"]) {
  const [command] = cases.find(([, expected]) => expected === decision);
  assert.equal(decideSpawned(command), decision, `spawned hook: ${command}`);
}
// As the github-agent identity `gh api` is allowed: the package's Git config file is installed, the
// hook's GH_CONFIG_DIR is exactly the identity's gh dir (or unset, under Codex), and the command does not change
// which account gh acts as. Every other denied gh command stays denied.
{
  const installIdentity = (root) => {
    const file = path.join(root, "package-runtime", "github-agent-identity", "gitconfig");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "");
  };
  const stateRoot = path.join(tmp, "agent-state");
  const notInstalled = path.join(tmp, "agent-state-off");
  installIdentity(stateRoot);
  const agentDir = path.join(stateRoot, "github-agent", "gh");
  // Codex's config, as the package renders it: the bot's gh for every shell. Codex hooks read it;
  // Claude hooks ignore it.
  const codexHome = path.join(tmp, "codex-home");
  const codexConfig = (dir, { tokens = true } = {}) => {
    fs.mkdirSync(codexHome, { recursive: true });
    fs.writeFileSync(path.join(codexHome, "config.toml"), `model = "x"\n\n[shell_environment_policy.set]\nGH_CONFIG_DIR = "${dir}"\n${tokens ? 'GH_TOKEN = ""\nGITHUB_TOKEN = ""\n' : ""}\n[other]\nGH_CONFIG_DIR = "${agentDir}"\n`);
  };
  codexConfig(agentDir);
  const asAgent = { ROBOREPO_STATE_ROOT: stateRoot, GH_CONFIG_DIR: agentDir, CODEX_HOME: codexHome };
  const codexOptions = { toolName: "exec_command", hookPath: path.join(codexHooks, "protected-branch-push.mjs"), key: "cmd" };
  // A Codex session started with a -c override of its shell environment never shows the override to
  // its own hook, so starting one is refused while the identity is on; other -c settings are fine.
  for (const options of [{}, codexOptions]) {
    for (const [command, expected] of [
      [`codex exec -c 'shell_environment_policy.set.GH_TOKEN="x"' 'gh api repos/o/r'`, "deny"],
      [`codex --config shell_environment_policy.inherit=all exec 'gh api repos/o/r'`, "deny"],
      [`codex exec --config=shell_environment_policy.set.GH_CONFIG_DIR=/tmp/x 'gh api repos/o/r'`, "deny"],
      // A prompt with no other keyword still reaches the check, and a wrapper does not hide codex.
      [`codex exec -c 'shell_environment_policy.inherit=all' 'open a pr'`, "deny"],
      [`env codex exec -c 'shell_environment_policy.inherit=all' 'open a pr'`, "deny"],
      [`command codex --config shell_environment_policy.inherit=all exec 'list files'`, "deny"],
      // Neither does a subshell, a substitution, or a launch wrapper.
      [`(codex exec -c 'shell_environment_policy.inherit=all' 'open a pr')`, "deny"],
      [`echo $(codex exec -c 'shell_environment_policy.inherit=all' 'open a pr')`, "deny"],
      [`echo \`codex exec -c 'shell_environment_policy.inherit=all' 'open a pr'\``, "deny"],
      [`timeout 600 codex exec -c 'shell_environment_policy.inherit=all' 'open a pr'`, "deny"],
      [`timeout --kill-after=5 600 codex exec -c 'shell_environment_policy.inherit=all' 'open a pr'`, "deny"],
      [`echo 'open a pr' | xargs codex exec -c 'shell_environment_policy.inherit=all'`, "deny"],
      [`npx codex exec -c 'shell_environment_policy.inherit=all' 'open a pr'`, "deny"],
      [`npx -y @openai/codex exec -c 'shell_environment_policy.inherit=all' 'open a pr'`, "deny"],
      [`npx -y @openai/codex@latest exec -c 'shell_environment_policy.inherit=all' 'open a pr'`, "deny"],
      [`npx codex@0.50.0 exec -c 'shell_environment_policy.inherit=all' 'open a pr'`, "deny"],
      [`timeout 600 /usr/bin/env codex exec -c 'shell_environment_policy.inherit=all' 'open a pr'`, "deny"],
      [`sh -c "codex exec -c 'shell_environment_policy.inherit=all' 'open a pr'"`, "deny"],
      [`codex exec -c 'model="o3"' 'list files'`, "defer"],
      [`(timeout 600 npx codex exec -c 'model="o3"' 'list files')`, "defer"],
    ]) {
      assert.equal(decide(command, { ...options, env: asAgent }), expected, `${options.hookPath ? "Codex" : "Claude"}: ${command}`);
    }
  }
  assert.equal(decide(`codex exec -c 'shell_environment_policy.set.GH_TOKEN="x"' 'gh api repos/o/r'`, { env: {} }), "defer", "without the identity a codex -c override is not ours to refuse");
  for (const options of [{}, codexOptions]) {
    const label = options.hookPath ? "Codex" : "Claude";
    for (const command of [
      "gh api repos/o/r", "gh api graphql -f query=x", "gh -R o/r api repos/o/r/pulls",
      // Reads that mention merge state are not merges.
      "gh api repos/o/r/pulls/12 --jq .mergeable",
      "gh api -H 'Accept: application/vnd.github.raw+json' repos/o/r/contents/README.md",
      "gh api --header 'Accept: application/vnd.github+json' repos/o/r/pulls",
      "gh api graphql -F number=12 -f query='{ viewer { login } }'",
      "gh api repos/o/r/pulls --jq '.[].merged_at'",
      "gh api graphql -f query='{ repository(owner: \"o\", name: \"r\") { pullRequest(number: 1) { mergeable mergeStateStatus mergeQueueEntry { id } } } }'",
      "git log --merges -1 && gh api repos/o/r",
      // Only the operation is checked for a merge, never the data the call sends.
      "gh api repos/o/r/pulls/1/comments/2/replies -f body='I tested mergePullRequest'",
      "gh api repos/o/r/issues/1/comments -f body=\"see /repos/o/r/pulls/2/merge\"",
      "gh api repos/o/r/issues/1/comments -F body=@- <<'B'\nmergePullRequest works now\nB",
      "gh api graphql -f query='mutation($id: ID!, $body: String!) { addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: $id, body: $body}) { comment { id } } }' -f id=x -f body='tested mergePullRequest'",
    ]) {
      assert.equal(decide(command, { ...options, env: asAgent }), "defer", `${label} allows as agent: ${command}`);
      // Codex hooks never see the shell's GH_CONFIG_DIR; a Claude hook without it belongs to a session
      // whose gh acts as the user.
      assert.equal(decide(command, { ...options, env: { ROBOREPO_STATE_ROOT: stateRoot, GH_CONFIG_DIR: "", CODEX_HOME: codexHome } }), options.hookPath ? "defer" : "deny", `${label} with the hook's GH_CONFIG_DIR unset: ${command}`);
      assert.equal(decide(command, { ...options, env: { ...asAgent, GH_CONFIG_DIR: path.join(tmp, "other-gh") } }), "deny", `${label} denies other GH_CONFIG_DIR: ${command}`);
      // gh prefers an inherited token or host over the bot's config dir.
      for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "GH_HOST"]) {
        assert.equal(decide(command, { ...options, env: { ...asAgent, [name]: "x" } }), "deny", `${label} denies with ${name} inherited: ${command}`);
      }
      assert.equal(decide(command, { ...options, env: { ROBOREPO_STATE_ROOT: notInstalled, GH_CONFIG_DIR: path.join(notInstalled, "github-agent", "gh") } }), "deny", `${label} denies without the installed identity: ${command}`);
      assert.equal(decide(command, { ...options, env: { ROBOREPO_STATE_ROOT: notInstalled } }), "deny", `${label} denies without identity: ${command}`);
    }
    // The command itself must not change which account or host gh acts as.
    for (const command of [
      "GH_CONFIG_DIR=/x gh api repos/o/r",
      "GH_TOKEN=abc gh api repos/o/r",
      "GITHUB_TOKEN=abc gh api repos/o/r",
      "GH_ENTERPRISE_TOKEN=abc gh api repos/o/r",
      "GITHUB_ENTERPRISE_TOKEN=abc gh api repos/o/r",
      "GH_HOST=example.com gh api repos/o/r",
      "env -u GH_CONFIG_DIR gh api repos/o/r",
      "env --unset=GH_CONFIG_DIR gh api repos/o/r",
      "env gh api repos/o/r",
      "env GH_TOKEN=abc gh api repos/o/r",
      "unset GH_CONFIG_DIR; gh api repos/o/r",
      "export GH_TOKEN=abc; gh api repos/o/r",
      "export GH_CONFIG_DIR=/x && gh api repos/o/r",
      "GH_CONFIG_DIR=/x; gh api repos/o/r",
      "bash -c 'unset GH_CONFIG_DIR; gh api repos/o/r'",
      "(export GH_TOKEN=abc; gh api repos/o/r)",
      "export GH_TOKEN+=$OTHER; gh api repos/o/r",
      "GITHUB_TOKEN+=x gh api repos/o/r",
    ]) {
      assert.equal(decide(command, { ...options, env: asAgent }), "deny", `${label} denies a command that changes gh's identity: ${command}`);
    }
    for (const command of [
      "gh auth token", "gh -R o/r pr merge 12", "gh secret set X", "gh release create v1", "gh workflow run x",
      // Merging through the API is still merging, which agents never do.
      "gh api -X PUT repos/O/R/pulls/12/merge",
      "gh api --method PUT /repos/O/R/pulls/12/merge -f merge_method=squash",
      "gh api repos/O/R/merges -f base=main -f head=feature",
      "gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: \"x\"}) { clientMutationId } }'",
      "gh api graphql -f query='mutation { enablePullRequestAutoMerge(input: {pullRequestId: \"x\"}) { clientMutationId } }'",
      "gh api graphql -f query='mutation { enqueuePullRequest(input: {pullRequestId: \"x\"}) { clientMutationId } }'",
      "gh api graphql -f query='mutation { mergeBranch(input: {repositoryId: \"x\", base: \"main\", head: \"f\"}) { clientMutationId } }'",
      "gh api -X POST repos/O/R/merge-upstream -f branch=main",
      "gh api \"/repos/O/R/pulls/12/merge?x=1\" -XPUT",
      // A query written in a heredoc or a variable is on the command line too.
      "gh api graphql -F query=@- <<'Q'\nmutation { mergePullRequest(input: {pullRequestId: \"x\"}) { clientMutationId } }\nQ",
      "Q='mutation { mergePullRequest(input: {pullRequestId: \"x\"}) { clientMutationId } }'; gh api graphql -f query=\"$Q\"",
      // An operation the shell fills in, or a missing query, cannot be checked for a merge.
      "EP=repos/O/R/pulls/12/merge; gh api -X PUT \"$EP\"",
      "gh api -X PUT \"$EP\"",
      "gh api graphql -f query=\"mutation { $M }\"",
      "gh api graphql -f query=\"$(cat q.graphql)\"",
      // Only the query's own argument says whether its `$` is single-quoted, not other text that matches.
      "gh api graphql -f query=\"$M\"; echo query='$M'",
      "echo \"'query=$M'\"; gh api graphql -f query=\"$M\"",
      "gh api graphql -f id=x",
      "gh api -iX PUT repos/O/R/pulls/12/merge",
      // An Authorization header replaces the bot's token, in every spelling gh accepts.
      "gh api -H 'Authorization: Bearer x' user",
      "gh api -H 'authorization: token x' user",
      "gh api -H'Authorization: token x' user",
      "gh api -iH 'AUTHORIZATION: token x' user",
      "gh api --header 'Authorization: token x' user",
      "gh api --header='Authorization: token x' user",
      "gh api -H \"$AUTH\" user",
      // A GraphQL query from a file or stdin cannot be checked for a merge mutation.
      "gh api graphql -F query=@request.graphql",
      "gh api graphql --field query=@request.graphql",
      "gh api graphql -Fquery=@request.graphql",
      "gh api graphql --input request.json",
      "gh api /graphql --input=request.json",
    ]) {
      assert.equal(decide(command, { ...options, env: asAgent }), "deny", `${label} still denies as agent: ${command}`);
    }
  }
  // A partial enable installs the gitconfig but leaves Codex's shells on another gh: the Codex hook
  // then keeps gh api denied.
  const codexUnset = { ROBOREPO_STATE_ROOT: stateRoot, GH_CONFIG_DIR: "", CODEX_HOME: codexHome };
  for (const [label, write] of [
    ["another GH_CONFIG_DIR", () => codexConfig(path.join(tmp, "users-own-gh"))],
    ["tokens not emptied", () => codexConfig(agentDir, { tokens: false })],
    ["no config", () => fs.rmSync(path.join(codexHome, "config.toml"), { force: true })],
  ]) {
    write();
    assert.equal(decide("gh api repos/o/r", { ...codexOptions, env: codexUnset }), "deny", `Codex with ${label} denies gh api`);
  }
  codexConfig(agentDir);
  // A layer Codex reads above the user config can give its shells another gh: a project's
  // .codex/config.toml in the session's folder or above it, a profile file, or a profile table.
  {
    const projectConfig = path.join(work, ".codex", "config.toml");
    const parentConfig = path.join(tmp, ".codex", "config.toml");
    const profileConfig = path.join(codexHome, "work.config.toml");
    const userConfig = path.join(codexHome, "config.toml");
    const userText = fs.readFileSync(userConfig, "utf8");
    const write = (file, text) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    };
    const codexDecides = (env) => decide("gh api repos/o/r", { ...codexOptions, env });
    const setTable = (lines) => `[shell_environment_policy.set]\n${lines}\n`;
    for (const [label, file, text, expected] of [
      ["project sets another GH_CONFIG_DIR", projectConfig, setTable(`GH_CONFIG_DIR = "${path.join(tmp, "users-own-gh")}"`), "deny"],
      ["project above the session sets GH_TOKEN", parentConfig, setTable('GH_TOKEN = "x"'), "deny"],
      ["project sets GITHUB_TOKEN as a dotted key", projectConfig, 'shell_environment_policy.set.GITHUB_TOKEN = "x"\n', "deny"],
      ["project sets GH_HOST in an inline table", projectConfig, '[shell_environment_policy]\nset = { GH_HOST = "example.com" }\n', "deny"],
      ["project spells GH_TOKEN with an escape", projectConfig, setTable('"GH\\u005fTOKEN" = "x"'), "deny"],
      ["project drops GH_CONFIG_DIR with include_only", projectConfig, '[shell_environment_policy]\ninclude_only = ["PATH"]\n', "deny"],
      ["profile file sets GH_TOKEN", profileConfig, setTable('GH_TOKEN = "x"'), "deny"],
      ["profile table sets GH_TOKEN", userConfig, `${userText}\n[profiles.p.shell_environment_policy.set]\nGH_TOKEN = "x"\n`, "deny"],
      ["project keeps the bot's values", projectConfig, setTable(`GH_CONFIG_DIR = "${agentDir}"\nGH_TOKEN = ""`), "defer"],
      ["project changes other settings", projectConfig, `model = "y"\ndeveloper_instructions = """\nGH_TOKEN = "x"\n"""\n${setTable('PATH_EXTRA = "/x"')}`, "defer"],
      // A triple quote in a comment or inside a single-line string opens no multi-line string.
      ["project hides GH_TOKEN after a commented triple quote", projectConfig, `model = "x" # """\n${setTable('GH_TOKEN = "x"')}`, "deny"],
      ["project hides GH_TOKEN after a quoted triple quote", projectConfig, `model = '"""'\n${setTable('GH_TOKEN = "x"')}`, "deny"],
      ["project leaves a multi-line string open", projectConfig, `developer_instructions = '''\n${setTable('GH_TOKEN = "x"')}`, "deny"],
      ["project names GH_TOKEN only in a comment", projectConfig, `model = "x" # GH_TOKEN stays the bot's\n`, "defer"],
    ]) {
      write(file, text);
      try {
        assert.equal(codexDecides(codexUnset), expected, `Codex with ${label}`);
        if (expected === "deny") assert.equal(codexDecides(asAgent), "deny", `Codex with ${label}, GH_CONFIG_DIR in the hook's environment`);
      } finally {
        if (file === userConfig) fs.writeFileSync(userConfig, userText);
        else fs.rmSync(path.dirname(file).endsWith(".codex") ? path.dirname(file) : file, { recursive: true, force: true });
      }
    }
    // A project config that cannot be read cannot show that it keeps the bot.
    write(projectConfig, "");
    fs.chmodSync(projectConfig, 0o000);
    try {
      if (process.getuid?.() !== 0) assert.equal(codexDecides(codexUnset), "deny", "Codex with an unreadable project config");
    } finally {
      fs.rmSync(path.dirname(projectConfig), { recursive: true, force: true });
    }
    // A codex home that exists but cannot be listed may hold a profile that changes gh.
    fs.chmodSync(codexHome, 0o100);
    try {
      if (process.getuid?.() !== 0) assert.equal(codexDecides(codexUnset), "deny", "Codex with an unlistable profile folder");
    } finally {
      fs.chmodSync(codexHome, 0o755);
    }
    assert.equal(codexDecides(codexUnset), "defer", "Codex without override layers");
  }
  // The default state root is ~/.roborepo when ROBOREPO_STATE_ROOT is unset.
  installIdentity(path.join(tmp, ".roborepo"));
  assert.equal(decide("gh api repos/o/r", { env: { HOME: tmp, ROBOREPO_STATE_ROOT: "", GH_CONFIG_DIR: path.join(tmp, ".roborepo", "github-agent", "gh") } }), "defer", "default state root");
}
// Each command start scans only its own command, so a long chain stays fast.
{
  const started = Date.now();
  decide("; a=b".repeat(20000));
  decide("a=1\n".repeat(20000) + "echo $a");
  decide("\n".repeat(40000) + "echo $a");
  decide("echo hi #c\n".repeat(20000) + "git push origin main");
  decide("echo" + " TMPDIR".repeat(20000) + "; rm -rf $TMPDIR/x");
  decide("echo " + "-a{ ".repeat(20000) + "; rm -rf $TMPDIR/x");
  decide("echo " + "${TMPDIR".repeat(20000) + "; rm -rf $TMPDIR/x");
  assert.ok(Date.now() - started < 5000, "long chains of assignments or lines took over 5 seconds");
}
// A long Python body on a call that names the policy command is searched in time linear in its size.
{
  const started = Date.now();
  const body = (text) => `python3 - <<'EOF'\n${text}print('roborepo update')\nEOF`;
  decide(body("import (\n".repeat(20000)));
  decide(body("import ( #a\r".repeat(15000)));
  decide(body("import x\r".repeat(20000)));
  decide(body("from x import (" + "a#\n#".repeat(40000)));
  decide(body("x = 1  # " + "exec_".repeat(51200) + "/\n"));
  decide(body("x = 1  # " + "spawn_".repeat(42000) + "/\n"));
  decide(body("x = __" + "a".repeat(250000) + "\n"));
  decide(body("x = 1  # " + "_".repeat(250000) + "sy\n"));
  assert.ok(Date.now() - started < 5000, "long Python bodies took over 5 seconds");
}
// Calls just past the size cap that hold a guarded command get the cap's refusal before any policy
// reading runs, so these bound that path and the rest of the decision. The digit and heredoc calls
// stay under the cap and reach the readings; the ratio check below times every reading.
{
  const started = Date.now();
  decide("echo roborepo update; sed -n '/" + "e".repeat(40000) + "x!' f; git push --force origin main");
  decide("sed -i 's/roborepo update/" + "e".repeat(40000) + "x/' README.md");
  decide("echo roborepo update; awk '{print}" + " ".repeat(40000) + "' f");
  decide("echo roborepo update; perl -ne '" + "open x ".repeat(6000) + "' f");
  decide("echo roborepo update; ruby -e '" + "open x ".repeat(6000) + "'");
  decide("echo roborepo update; echo " + "alias ".repeat(7000) + "; git push --force origin main");
  decide("echo roborepo update; perl -e 'do" + " ".repeat(40000) + "x'");
  decide("echo roborepo update; ruby -e 'IO.a" + " ".repeat(40000) + "x'");
  decide("echo " + "roborepo delivery ".repeat(7300) + "; git push --force origin main");
  decide("echo " + "roborepo ".repeat(14600));
  decide("echo roborepo update; " + "1".repeat(32000));
  decide("python3 -c '" + "<<E\n".repeat(8000) + "' ; roborepo update");
  decide("cat " + "<<E\n".repeat(8000) + " ; roborepo update #");
  assert.ok(Date.now() - started < 5000, "long sed, awk, Perl, Ruby, alias, roborepo, digit, or heredoc text took over 5 seconds");
}
// A call over the size cap that holds a guarded command is refused, a deny beside it stays a deny, and
// one that holds no guarded command is not asked about.
{
  const long = "'" + "x".repeat(33000) + "'";
  assert.equal(decide(`echo roborepo update; echo ${long}`), "deny", "a long call with roborepo update is refused");
  assert.equal(decide(`echo ${long}; git push --force origin main; roborepo update`), "deny", "a force push beside it is still denied");
  assert.equal(decide(`echo ${long}; ls`), "defer", "a long call without a guarded command needs no prompt");
}
// Under the size cap, each reading stays linear: four times the text takes about four times as long
// past a short call's fixed cost, where a quadratic one takes sixteen. The fastest of three runs
// keeps load out of the ratio, and a shape that misses it is measured once more, since a loaded
// machine can slow the short call more than the long ones.
{
  const body = (text) => `python3 - <<'EOF'\n${text}print('roborepo update')\nEOF`;
  for (const make of [
    (n) => body("import (\n".repeat(n / 9)),
    (n) => body("import ( #a\r".repeat(n / 12)),
    (n) => body("import x\r".repeat(n / 9)),
    (n) => body("from x import (" + "a#\n#".repeat(n / 4)),
    (n) => body("x = 1  # " + "exec_".repeat(n / 5) + "/\n"),
    (n) => body("x = 1  # " + "spawn_".repeat(n / 6) + "/\n"),
    (n) => body("x = __" + "a".repeat(n) + "\n"),
    (n) => body("x = 1  # " + "_".repeat(n) + "sy\n"),
    (n) => body("x = 1" + "\u2028#".repeat(n / 2) + "\n"),
    (n) => "echo roborepo update; sed -n '/" + "e".repeat(n) + "x!' f",
    (n) => "sed -i 's/roborepo update/" + "e".repeat(n) + "x/' README.md",
    (n) => "echo roborepo update; awk '{print}" + " ".repeat(n) + "' f",
    (n) => "echo roborepo update; perl -ne '" + "open x ".repeat(n / 7) + "' f",
    (n) => "echo roborepo update; ruby -e '" + "open x ".repeat(n / 7) + "'",
    (n) => "echo roborepo update; perl -e 'do" + " ".repeat(n) + "x'",
    (n) => "echo roborepo update; ruby -e 'IO.a" + " ".repeat(n) + "x'",
    (n) => "echo roborepo update; echo " + "alias ".repeat(n / 6),
    (n) => "echo " + "roborepo delivery ".repeat(n / 18),
    (n) => "echo " + "roborepo ".repeat(n / 9),
    (n) => "echo roborepo update; " + "1".repeat(n),
    (n) => "python3 -c '" + "<<E\n".repeat(n / 4) + "' ; roborepo update",
    (n) => "cat " + "<<E\n".repeat(n / 4) + " ; roborepo update #",
    (n) => "cat " + "<<E ".repeat(n / 4) + "; roborepo update",
    (n) => "cat " + "<<E\\\n".repeat(n / 5) + "; roborepo update",
    (n) => "roborepo update; " + '\\"'.repeat(n / 2) + "\\",
    (n) => "roborepo update; " + "<<E ".repeat(n / 4),
    (n) => "roborepo update; git " + "<<E".repeat(n / 3),
  ]) {
    const fastest = (n) => Math.min(...[0, 1, 2].map(() => {
      const started = process.hrtime.bigint();
      decide(make(n));
      return Number(process.hrtime.bigint() - started) / 1e6;
    }));
    const measure = () => {
      const base = fastest(256);
      return [Math.max(fastest(7750) - base, 0), fastest(31000) - base];
    };
    let [small, large] = measure();
    if (!(large < 8 * small + 25)) [small, large] = measure();
    assert.ok(large < 8 * small + 25, `${make(64).slice(0, 48)}… took ${large.toFixed(0)} ms past its fixed cost at 31K against ${small.toFixed(0)} ms at 7.75K`);
  }
}
// The alias and coding-cookie readings, timed alone on text past the cap, where a quadratic form
// takes seconds: four times the text takes about four times as long.
{
  const { readingsForTiming } = await import(pathToFileURL(path.join(repoRoot, "globals/system/safeguards/push-guard.mjs")).href);
  for (const [read, make] of [
    [readingsForTiming.definesAlias, (n) => "echo " + "alias ".repeat(n / 6)],
    [readingsForTiming.decodesSource, (n) => "x = 1" + "\u2028#".repeat(n / 2)],
  ]) {
    const fastest = (n) => {
      const text = make(n);
      return Math.min(...[0, 1, 2].map(() => {
        const started = process.hrtime.bigint();
        read(text);
        return Number(process.hrtime.bigint() - started) / 1e6;
      }));
    };
    const small = fastest(64000);
    const large = fastest(256000);
    assert.ok(large < 8 * small + 10, `${make(64).slice(0, 24)}… took ${large.toFixed(0)} ms at 256K against ${small.toFixed(0)} ms at 64K`);
  }
}
// Codex runs a command whose hook result is "ask" without prompting, so its entry turns every ask
// into a deny, in this repo and where it is installed beside its own core folder.
const codexHook = path.join(codexHooks, "protected-branch-push.mjs");
const installedHome = path.join(tmp, "home");
for (const [dir, entry, extras] of [[".codex", codexHook, ["codex-shell-identity.mjs"]], [".claude", hook, []]]) {
  fs.mkdirSync(path.join(installedHome, dir, "hooks"), { recursive: true });
  fs.copyFileSync(entry, path.join(installedHome, dir, "hooks", "protected-branch-push.mjs"));
  for (const name of extras) fs.copyFileSync(path.join(path.dirname(entry), name), path.join(installedHome, dir, "hooks", name));
  fs.cpSync(safeguards, path.join(installedHome, dir, "safeguards"), { recursive: true });
}
const askCases = [
  ...cases.filter(([, expected]) => expected === "ask").map(([command]) => command),
  "git push origin feat --no-verify",
  `sh -c 'b=main; git push origin "$b"'`,
];
for (const command of askCases) {
  assert.equal(decide(command), "ask", `Claude asks: ${command}`);
  assert.equal(decide(command, { toolName: "exec_command", hookPath: codexHook, key: "cmd" }), "deny", `Codex denies: ${command}`);
}
const installedCodex = path.join(installedHome, ".codex", "hooks", "protected-branch-push.mjs");
const installedClaude = path.join(installedHome, ".claude", "hooks", "protected-branch-push.mjs");
assert.equal(decide("git push --no-verify origin feat", { toolName: "exec_command", hookPath: installedCodex }), "deny", "installed Codex copy denies an ask");
assert.equal(decide("git push --no-verify origin feat", { hookPath: installedClaude }), "ask", "installed Claude copy still asks");
// Codex keeps its other decisions: exec_command sends the command as `cmd`. A verified push gets
// no answer there, since Codex rejects a PreToolUse allow without a rewrite; permission-check.mjs
// asks for it with --report-allow.
assert.equal(decide("git push origin feat", { hookPath: installedClaude }), "allow", "installed Claude copy allows a verified push");
assert.equal(decide("git push origin feat", { toolName: "exec_command", hookPath: installedCodex }), "defer", "installed Codex copy stays silent on a verified push");
for (const [command, expected] of [["git push origin feat", "defer"], ["git push origin main", "deny"], ["gh pr view 12", "defer"]]) {
  assert.equal(decide(command, { toolName: "exec_command", hookPath: codexHook, key: "cmd" }), expected, `Codex cmd: ${command}`);
}
// Native approval requests use the branch guard to approve only verified generic pushes. Chaining another command or losing the backstop must never inherit an allow.
const permissionHook = path.join(codexHooks, "permission-check.mjs");
for (const event of ["PreToolUse", "PermissionRequest"]) {
  for (const [toolName, key] of [["Bash", "command"], ["exec_command", "cmd"]]) {
    const options = { event, toolName, key, hookPath: permissionHook, env: { ROBOREPO_STATE_ROOT: seedHookSnapshot(path.join(tmp, "permission-state")) } };
    for (const [command, expected] of [
      ["git push origin feat", event === "PermissionRequest" ? "allow" : "defer"],
      ["git push origin main", "deny"],
      ["git push origin feat --no-verify", "deny"],
      ["git push --all origin", "deny"],
      ["git push origin feat && touch chained.txt", "deny"],
    ]) assert.equal(decide(command, options), expected, `command permissions ${toolName}: ${command}`);
    assert.equal(decide("git push origin feat", { ...options, env: { ...options.env, ROBOREPO_GIT_HOOKS_DIR: path.join(tmp, "missing") } }), "deny", "command permissions deny without the push backstop");
  }
}
const overrideState = path.join(tmp, "push-override-state");
seedHookSnapshot(overrideState);
for (const [tokens, bucket] of [
  [["git", "push"], "ask"],
  [["git", "push", "origin", "feat"], "ask"],
  [["git"], "ask"],
  [["git"], "deny"],
]) {
  fs.writeFileSync(path.join(overrideState, "command-overrides.json"), JSON.stringify({
    commands: { [tokens.join(" ")]: { tokens, bucket } },
  }));
  assert.equal(decide("git push origin feat", {
    hookPath: permissionHook, event: "PermissionRequest",
    env: { ROBOREPO_STATE_ROOT: overrideState },
  }), bucket === "deny" ? "deny" : "defer", "personal restrictions survive push approval");
}

fs.writeFileSync(path.join(overrideState, "command-overrides.json"), JSON.stringify({ commands: {} }));
assert.equal(decide("git push origin feat && git push origin special", {
  hookPath: permissionHook, event: "PermissionRequest",
  env: { ROBOREPO_STATE_ROOT: overrideState },
}), "defer", "only literal single pushes may receive automatic approval");
// A quoted push word is not plain, so the push guard asks, which Codex turns into a deny.
assert.equal(decide('git push origin "feat"', {
  hookPath: permissionHook, event: "PermissionRequest",
  env: { ROBOREPO_STATE_ROOT: overrideState },
}), "deny", "a push that is not plain is denied on Codex");
for (const bucket of ["ask", "deny"]) {
  const tokens = ["git", "push", "origin", "special"];
  fs.writeFileSync(path.join(overrideState, "command-overrides.json"), JSON.stringify({
    commands: { [tokens.join(" ")]: { tokens, bucket } },
  }));
  assert.equal(decide("git push origin feat && git push origin special", {
    hookPath: permissionHook, event: "PermissionRequest",
    env: { ROBOREPO_STATE_ROOT: overrideState },
  }), "defer", "a later push must retain its native personal restriction");
}

console.log("push approval checks passed: both hook events, shell payloads, protected/force denials, and personal overrides");
assert.equal(decide("git push origin release", { env: { ROBOREPO_PROTECTED_BRANCHES: "release, prod" } }), "deny", "extra protected names");
assert.equal(decide("git push origin main", { toolName: "exec_command" }), "deny", "Codex shell tool");
assert.equal(decide("git push origin main", { toolName: "Read" }), "defer", "non-shell tool");
// Without the backstop installed, nothing approves a push: the permission prompt stays.
assert.equal(decide("git push origin feat", { env: { ROBOREPO_GIT_HOOKS_DIR: path.join(tmp, "missing") } }), "defer", "no backstop, no allow");
assert.equal(decide("git push origin main", { env: { ROBOREPO_GIT_HOOKS_DIR: path.join(tmp, "missing") } }), "deny", "a protected push is still denied");

// With no recorded remote default branch, a push may land on it; this hook cannot ask the remote.
gitOk(work, "remote", "set-head", "origin", "-d");
assert.equal(decide("git push origin feat"), "ask", "unknown remote default branch asks");
assert.equal(decide("git push origin feat", { toolName: "exec_command", hookPath: codexHook, key: "cmd" }), "deny", "Codex denies an unknown remote default branch");
assert.equal(decide("git push origin main"), "deny", "main is protected regardless");
gitOk(work, "remote", "set-head", "origin", "trunk");

// A bare `git push` resolves where git itself would send it.
assert.equal(decide("git push"), "allow", "bare push from a feature branch with no upstream");
gitOk(work, "switch", "-q", "main");
assert.equal(decide("git push"), "deny", "bare push from main");
assert.equal(decide("git push origin"), "deny", "bare push to a remote from main");
gitOk(work, "switch", "-q", "-c", "tracks-main", "--track", "origin/main");
gitOk(work, "config", "push.default", "upstream");
assert.equal(decide("git push"), "deny", "feature branch whose upstream is main, push.default=upstream");
gitOk(work, "config", "push.default", "matching");
assert.equal(decide("git push"), "ask", "push.default=matching");
gitOk(work, "config", "--unset", "push.default");
gitOk(work, "config", "remote.origin.push", "refs/heads/feat:refs/heads/main");
assert.equal(decide("git push origin feat"), "ask", "a source-only refspec follows remote.<name>.push");
assert.equal(decide("git push origin feat:feat"), "allow", "an explicit destination does not");
gitOk(work, "config", "--unset", "remote.origin.push");

// A program this repository's own config would make the push run is never covered by the verified
// allow: an agent can write `.git/config` from inside the sandbox, and the push runs outside it.
for (const [key, value] of [
  ["remote.origin.receivepack", "./probe.sh"],
  ["remote.origin.uploadpack", "./probe.sh"],
  ["core.sshCommand", "./probe.sh"],
  ["core.gitProxy", "./probe.sh"],
  ["core.alternateRefsCommand", "./probe.sh"],
  ["credential.helper", "!./probe.sh"],
  ["core.askPass", "./probe.sh"],
  ["credential.https://example.com.helper", "!./probe.sh"],
  ["protocol.ext.allow", "always"],
  ["remote.origin.pushurl", "ext::./probe.sh"],
]) {
  gitOk(work, "config", key, value);
  assert.equal(decide("git push origin feat"), "ask", `local ${key} takes the verified allow away`);
  assert.equal(decide("git push"), "ask", `local ${key} takes it away from a bare push too`);
  assert.equal(decide("git push origin feat", { toolName: "exec_command", hookPath: codexHook, key: "cmd" }), "deny", `Codex denies a push with local ${key}`);
  gitOk(work, "config", "--unset", key);
}
// The same keys in the developer's own (global) config are theirs and change nothing.
{
  const globalConfig = path.join(tmp, "developer.gitconfig");
  fs.writeFileSync(globalConfig, "[core]\n\tsshCommand = ssh -o Developer=1\n[credential]\n\thelper = developers-own\n");
  assert.equal(decide("git push origin feat", { env: { GIT_CONFIG_GLOBAL: globalConfig } }), "allow", "global transport settings keep the verified allow");
}
assert.equal(decide("git push origin feat"), "allow", "with the keys unset the push is verified again");

// A push into a repository on this machine runs that repository's receiving hooks outside the
// sandbox, so it is refused however the address reaches a folder, whatever that repository holds, and
// sent to a script the sandbox confines. A hosted address stays verified.
{
  const localDecisions = (setup, command, why) => {
    gitOk(work, "remote", "add", "mirror", "https://example.invalid/mirror.git");
    gitOk(work, "update-ref", "refs/remotes/mirror/trunk", "HEAD");
    gitOk(work, "symbolic-ref", "refs/remotes/mirror/HEAD", "refs/remotes/mirror/trunk");
    // Control: with only the hosted address the same push is verified, so the refusal below comes
    // from the local address alone.
    assert.equal(decide(command), "allow", `hosted control for: ${why}`);
    setup();
    assert.equal(outcome(command), "refuse", why);
    assert.equal(decide(command, { toolName: "exec_command", hookPath: codexHook, key: "cmd" }), "deny", `Codex denies: ${why}`);
    gitOk(work, "remote", "remove", "mirror");
  };
  localDecisions(() => gitOk(work, "remote", "set-url", "mirror", remote), "git push mirror feat", "a bare repository in a folder");
  localDecisions(() => gitOk(work, "remote", "set-url", "mirror", `file://${remote}`), "git push mirror feat", "a file:// URL");
  localDecisions(() => gitOk(work, "config", `url.${remote}.insteadOf`, "https://example.invalid/mirror.git"), "git push mirror feat", "an insteadOf rewrite to a folder");
  gitOk(work, "config", "--unset", `url.${remote}.insteadOf`);
  localDecisions(() => {
    gitOk(work, "config", "--add", "remote.mirror.pushurl", "https://example.invalid/mirror.git");
    gitOk(work, "config", "--add", "remote.mirror.pushurl", remote);
  }, "git push mirror feat", "a second pushurl that is a folder");
  assert.equal(decide("git push origin feat"), "allow", "a hosted remote is still verified");
  // Its default branch is unknown too, so the reason, not the decision, shows the local check ran.
  const named = withEnvironment(hookEnvironment({}), () => decideHookInput(hookInput(`git push ${remote} feat`, {})));
  assert.equal(named?.decision, "deny", "a folder named directly on the command line");
  assert.match(named.reason, /on this machine, and a push there would run its hooks outside the sandbox.*script file in your scratch folder/, "the refusal names the local repository and the way forward");
  assert.equal(outcome("git push $TMPDIR/fx.git HEAD:feat"), "refuse", "a folder under $TMPDIR");
  assert.equal(outcome("npm test && git push $TMPDIR/fx.git HEAD:feat"), "refuse", "a chained local push is refused too");
  assert.equal(outcome("node $TMPDIR/fixture.mjs"), "defer", "the script it names runs");
  // The steps the refusal names work under the agents' own git hooks, which an empty receiver fails.
  assert.match(named.reason, /commit on main in <work>, run `git clone --bare <work> <remote>`, then push a feature branch/, "the refusal says how to make the receiver");
  const scripted = path.join(tmp, "scripted");
  const scriptedWork = path.join(scripted, "work");
  fs.mkdirSync(scripted);
  gitOk(scripted, "init", "-q", "-b", "main", scriptedWork);
  gitOk(scriptedWork, "commit", "-q", "--allow-empty", "-m", "init");
  const scriptedPush = (receiver, refspec) => git(scriptedWork, ["push", "-q", path.join(scripted, receiver), refspec], agentEnv);
  gitOk(scripted, "clone", "-q", "--bare", scriptedWork, "cloned.git");
  gitOk(scripted, "init", "-q", "--bare", "empty.git");
  gitOk(scriptedWork, "commit", "-q", "--allow-empty", "-m", "more");
  assert.equal(scriptedPush("cloned.git", "HEAD:refs/heads/feat").status, 0, "a feature push into a cloned receiver lands");
  assert.match(scriptedPush("cloned.git", "HEAD:refs/heads/main").stderr, /protected branch\(es\): main is blocked/, "main stays refused in a script");
  assert.match(scriptedPush("empty.git", "HEAD:refs/heads/feat").stderr, /cannot tell the default branch/, "an empty receiver has no default branch to check against");

  // A bare push goes to remote.pushDefault before branch.<b>.remote, as Git sends it. The checkout
  // is on tracks-main, whose branch.<b>.remote is the hosted origin.
  gitOk(work, "remote", "add", "mirror", remote);
  gitOk(work, "config", "remote.pushDefault", "mirror");
  assert.equal(outcome("git push"), "refuse", "local remote.pushDefault wins over a hosted branch.<b>.remote");
  // The protected-branch check reads that remote's default branch, here tracks-main.
  gitOk(work, "remote", "set-url", "mirror", "https://example.invalid/mirror.git");
  gitOk(work, "update-ref", "refs/remotes/mirror/tracks-main", "HEAD");
  gitOk(work, "symbolic-ref", "refs/remotes/mirror/HEAD", "refs/remotes/mirror/tracks-main");
  assert.equal(decide("git push"), "deny", "the pushDefault remote's default branch is protected");
  gitOk(work, "config", "--unset", "remote.pushDefault");
  gitOk(work, "remote", "remove", "mirror");

  // An address holding a line break prints as two lines, neither of which may exist, while Git
  // pushes to the folder the whole address names. Such an address is never judged.
  gitOk(work, "remote", "add", "r", "https://example.invalid/split.git");
  gitOk(work, "update-ref", "refs/remotes/r/trunk", "HEAD");
  gitOk(work, "symbolic-ref", "refs/remotes/r/HEAD", "refs/remotes/r/trunk");
  assert.equal(decide("git push r feat"), "allow", "hosted control for the split address");
  gitOk(work, "config", "remote.r.url", "r\nr");
  assert.equal(decide("git push r feat"), "ask", "a remote address holding a line break asks");
  gitOk(work, "remote", "remove", "r");

  // With one remote and nothing naming it, Git pushes to that remote, not origin, whatever stale
  // refs/remotes/origin/HEAD remains.
  const solo = path.join(tmp, "solo");
  gitOk(tmp, "init", "-q", "-b", "feat", solo);
  gitOk(solo, "commit", "-q", "--allow-empty", "-m", "solo");
  gitOk(solo, "remote", "add", "mirror", remote);
  gitOk(solo, "update-ref", "refs/remotes/origin/trunk", "HEAD");
  gitOk(solo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
  assert.equal(outcome("git push", { cwd: solo }), "refuse", "the sole remote, a local folder, is where the push lands");

  // A push URL counts however many follow it: a listing past execFile's default buffer is read whole.
  const senderConfig = path.join(solo, ".git", "config");
  const manyUrls = Array.from({ length: 600 }, (_, i) => `\tpushurl = https://example.invalid/${"x".repeat(2000)}${i}\n`).join("");
  gitOk(solo, "remote", "set-url", "mirror", "https://example.invalid/mirror.git");
  fs.appendFileSync(senderConfig, `[remote "mirror"]\n\tpushurl = ${remote}\n${manyUrls}`);
  assert.equal(outcome("git push mirror feat", { cwd: solo }), "refuse", "a local push URL among many");
}

// pre-push backstop: git hands it the real destination refs.
gitOk(work, "switch", "-q", "-c", "feature");
gitOk(work, "commit", "-q", "--allow-empty", "-m", "work");
let r = git(work, ["push", "-q", "origin", "feature"], agentEnv);
assert.equal(r.status, 0, `feature push should pass: ${r.stderr}`);
for (const refspec of ["feature:main", "feature:refs/heads/master", "feature:trunk"]) {
  r = git(work, ["push", "-q", "origin", refspec], agentEnv);
  assert.notEqual(r.status, 0, `${refspec} should be refused`);
  assert.match(r.stderr, /protected branch/, refspec);
}
assert.notEqual(git(work, ["push", "-q", "origin", ":main"], agentEnv).status, 0, "deleting main should be refused");
// main is protected by name and, here, as the remote's default branch too; it is reported once.
gitOk(work, "remote", "set-head", "origin", "main");
r = git(work, ["push", "-q", "origin", "feature:main"], agentEnv);
assert.match(r.stderr, /protected branch\(es\): main is blocked/, "each blocked branch is named once");
gitOk(work, "remote", "set-head", "origin", "trunk");

// Force pushes are refused from the refs themselves, however the command spelled them.
gitOk(work, "commit", "-q", "--allow-empty", "-m", "published");
assert.equal(git(work, ["push", "-q", "origin", "feature"], agentEnv).status, 0);
gitOk(work, "reset", "-q", "--hard", "HEAD~1");
gitOk(work, "commit", "-q", "--allow-empty", "-m", "rewritten");
for (const args of [["origin", "--force", "feature"], ["origin", "+feature"], ["--force-with-lease", "origin", "feature"]]) {
  r = git(work, ["push", "-q", ...args], agentEnv);
  assert.notEqual(r.status, 0, `force push ${args.join(" ")} should be refused`);
  assert.match(r.stderr, /not a fast-forward/, args.join(" "));
}
// A remote ref holding commits this repo lacks cannot be checked for fast-forward, so it is refused.
const other = path.join(tmp, "other");
gitOk(tmp, "clone", "-q", "-b", "feature", remote, other);
gitOk(other, "commit", "-q", "--allow-empty", "-m", "elsewhere");
gitOk(other, "push", "-q", "origin", "feature");
r = git(work, ["push", "-q", "--force", "origin", "feature"], agentEnv);
assert.notEqual(r.status, 0, "force over unknown remote commits should be refused");
assert.match(r.stderr, /does not have/);
gitOk(work, "pull", "-q", "--rebase", "origin", "feature");
assert.equal(git(work, ["push", "-q", "origin", "feature"], agentEnv).status, 0, "a fast-forward after integrating is allowed");

// With no recorded remote HEAD, the backstop asks the remote for its default branch.
gitOk(work, "remote", "set-head", "origin", "-d");
r = git(work, ["push", "-q", "origin", "feature:trunk"], agentEnv);
assert.notEqual(r.status, 0, "the remote's default branch is protected without a recorded HEAD");
assert.match(r.stderr, /protected branch/);
assert.equal(git(work, ["push", "-q", "origin", "feature"], agentEnv).status, 0, "a feature push still passes");
gitOk(work, "remote", "set-head", "origin", "trunk");
// Without the agent override, the same push goes through: the backstop only applies to agent shells.
r = git(work, ["push", "-q", "origin", "feature:main"]);
assert.equal(r.status, 0, `a human push is not affected: ${r.stderr}`);

// The plans store branch is refused by the backstop too, and so are hand-made commits and merges in a
// checkout of it. `roborepo plans` runs its own Git with hooks off, so only hand-made ones get here.
r = git(work, ["push", "-q", "origin", "HEAD:repo-plans"], agentEnv);
assert.notEqual(r.status, 0, "pushing to repo-plans should be refused");
assert.match(r.stderr, /plans store/, "the refusal names the plans store");
gitOk(work, "switch", "-q", "-c", "repo-plans", "HEAD~1");
r = git(work, ["commit", "-q", "--allow-empty", "-m", "by hand"], agentEnv);
assert.notEqual(r.status, 0, "a commit on repo-plans should be refused");
assert.match(r.stderr, /roborepo plans/, "the commit refusal points at the plans commands");
r = git(work, ["merge", "-q", "--no-ff", "--no-edit", "feature"], agentEnv);
assert.notEqual(r.status, 0, "a merge commit on repo-plans should be refused");
assert.match(r.stderr, /plans store/);
gitOk(work, "merge", "--abort");
gitOk(work, "switch", "-q", "feature");
assert.equal(git(work, ["commit", "-q", "--allow-empty", "-m", "elsewhere"], agentEnv).status, 0, "other branches still commit");
gitOk(work, "branch", "-q", "-D", "repo-plans");

// The backstop refuses a merge commit or a rebase on a protected branch, however the command reached
// git; a feature branch still merges and rebases, and a person's own shell is unaffected.
gitOk(work, "switch", "-q", "-c", "master", "HEAD~1");
r = git(work, ["merge", "-q", "--no-ff", "--no-edit", "feature"], agentEnv);
assert.notEqual(r.status, 0, "a merge commit on master should be refused");
assert.match(r.stderr, /protected branch "master"/);
gitOk(work, "merge", "--abort");
r = git(work, ["rebase", "-q", "feature"], agentEnv);
assert.notEqual(r.status, 0, "rebasing master should be refused");
assert.match(r.stderr, /a rebase into protected branch "master"/);
r = git(work, ["rebase", "-q", "feature", "master"], agentEnv);
assert.notEqual(r.status, 0, "rebasing master by name should be refused");
// A merge that stops (--no-commit, or a conflict) and is finished by `git commit` is refused too.
r = git(work, ["merge", "-q", "--no-ff", "--no-commit", "feature"]);
assert.equal(r.status, 0, `a human --no-commit merge starts: ${r.stderr}`);
r = git(work, ["commit", "-q", "--no-edit"], agentEnv);
assert.notEqual(r.status, 0, "finishing a merge on master with git commit should be refused");
assert.match(r.stderr, /finishing a merge into protected branch "master"/);
gitOk(work, "merge", "--abort");
gitOk(work, "switch", "-q", "-c", "side", "HEAD~1");
assert.equal(git(work, ["merge", "-q", "--no-ff", "--no-edit", "feature"], agentEnv).status, 0, "a feature branch takes merges");
gitOk(work, "switch", "-q", "master");
r = git(work, ["merge", "-q", "--no-ff", "--no-edit", "side"]);
assert.equal(r.status, 0, `a human merge is not affected: ${r.stderr}`);
gitOk(work, "switch", "-q", "feature");
gitOk(work, "branch", "-q", "-D", "master", "side");

// The repo's own sandboxed-only hooks still run under the override, from .git/hooks or its own
// core.hooksPath. Hooks an unsandboxed command fires (pre-push here) run only in a trusted
// repository; agent-git-hook-trust-check.mjs covers that.
const log = path.join(tmp, "hook.log");
const repoHook = (dir, name) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), `#!/bin/sh\necho "${name} $(cat | wc -l | tr -d ' ')" >> "${log}"\n`, { mode: 0o755 });
};
repoHook(path.join(work, ".git", "hooks"), "pre-push");
repoHook(path.join(work, ".git", "hooks"), "pre-commit");
gitOk(work, "commit", "-q", "--allow-empty", "-m", "chained");
assert.equal(git(work, ["commit", "-q", "--allow-empty", "-m", "chained"], agentEnv).status, 0);
r = git(work, ["push", "-q", "origin", "feature"], agentEnv);
assert.equal(r.status, 0, r.stderr);
assert.match(r.stderr, /skipped this repository's pre-push hook/, "an untrusted repository's pre-push is skipped and says so");
assert.deepEqual(fs.readFileSync(log, "utf8").trim().split("\n").slice(-2), ["pre-commit 0", "pre-commit 0"], "pre-commit chained; pre-push skipped");

const customHooks = path.join(work, ".custom-hooks");
repoHook(customHooks, "pre-commit");
fs.rmSync(path.join(work, ".git", "hooks", "pre-commit"));
gitOk(work, "config", "core.hooksPath", ".custom-hooks");
fs.writeFileSync(log, "");
assert.equal(git(work, ["commit", "-q", "--allow-empty", "-m", "custom"], agentEnv).status, 0);
assert.equal(fs.readFileSync(log, "utf8").trim(), "pre-commit 0", "repo-configured core.hooksPath is honored");

// An exported CDPATH with its own .custom-hooks must not redirect the relative core.hooksPath.
fs.mkdirSync(path.join(tmp, "decoy", ".custom-hooks"), { recursive: true });
fs.writeFileSync(log, "");
assert.equal(git(work, ["commit", "-q", "--allow-empty", "-m", "cdpath"], { ...agentEnv, CDPATH: path.join(tmp, "decoy") }).status, 0);
assert.equal(fs.readFileSync(log, "utf8").trim(), "pre-commit 0", "CDPATH does not redirect the repo's hooks");

// Deletes ask only in a checkout that has a protected branch checked out. The fixtures live under the
// system temp folder, which the hook treats as temp, so ROBOREPO_TEMP_ROOTS narrows the temp list
// to one scratch folder for these cases.
const scratch = path.join(tmp, "scratch");
const onMain = path.join(tmp, "on-main");
const onFeature = path.join(tmp, "on-feature");
fs.mkdirSync(scratch);
for (const [dir, branch] of [[onMain, "main"], [onFeature, "feature"]]) {
  gitOk(tmp, "init", "-q", "-b", branch, dir);
  fs.writeFileSync(path.join(dir, "a.txt"), "a");
  gitOk(dir, "add", "a.txt");
  gitOk(dir, "commit", "-q", "-m", "init");
}
gitOk(onFeature, "branch", "main");
gitOk(onMain, "branch", "side");
// A branch only a remote has: checking it out by name creates the local branch.
gitOk(onFeature, "update-ref", "refs/remotes/origin/topic", "HEAD");
// Linked worktrees, one on a protected branch and one on a feature branch, beside the two primary
// checkouts above.
const linkedOnMain = path.join(tmp, "linked-main");
const linkedOnFeature = path.join(tmp, "linked-feature");
gitOk(onFeature, "worktree", "add", "-q", linkedOnMain, "main");
gitOk(onMain, "worktree", "add", "-q", "-b", "linked-feature", linkedOnFeature);
fs.symlinkSync(onMain, path.join(scratch, "main-link"));
fs.mkdirSync(path.join(onMain, "src"));
fs.symlinkSync(path.join(onMain, "src"), path.join(scratch, "src-link"));
const temps = { ROBOREPO_TEMP_ROOTS: scratch, TMPDIR: scratch };
const deleteCases = [
  [onMain, "rm a.txt", "ask"],
  // A comment hides only what bash hides.
  [onMain, "echo `#x`; rm -rf build", "ask"],
  [onMain, "echo hi # it's\nrm -rf build", "ask"],
  [onMain, "echo hi # note \\\nrm -rf build", "ask"],
  [onMain, "x=${a:- #}; rm -rf build", "ask"],
  [onMain, "echo <(true)#x; rm -rf build", "ask"],
  [onMain, "[[ x =~ (a)#b ]] || rm -rf build", "ask"],
  [onMain, "rm -rf build", "ask"],
  [onMain, `rm ${path.join(scratch, "x")}`, "defer"],
  [onMain, 'rm "$TARGET"', "deny"],
  [onMain, "rm *.log", "ask"],
  [onMain, "rmdir empty", "ask"],
  [onMain, "unlink a.txt", "ask"],
  [onMain, "git rm a.txt", "ask"],
  [onMain, "git clean -fdx", "ask"],
  [onMain, "git clean -n", "defer"],
  [onMain, "git reset --hard", "ask"],
  [onMain, "git reset --soft HEAD~1", "defer"],
  [onMain, "git restore a.txt", "ask"],
  [onMain, "git restore --staged a.txt", "defer"],
  [onMain, "git restore --staged --worktree a.txt", "ask"],
  [onMain, "git stash drop", "ask"],
  [onMain, "git stash", "defer"],
  [onMain, "find . -name '*.tmp' -delete", "ask"],
  [onMain, "find . -name x -exec rm {} ;", "ask"],
  [onMain, `find ${scratch} -delete`, "defer"],
  [onMain, "find . -name x", "defer"],
  [onMain, "ls | xargs rm", "ask"],
  [onMain, "sh -c 'rm a.txt'", "ask"],
  [onMain, `cd ${onFeature} && rm a.txt`, "defer"],
  [onMain, `rm ${path.join(onFeature, "a.txt")}`, "defer"],
  [onMain, `git -C ${onFeature} rm a.txt`, "defer"],
  [onMain, "grep rm notes.txt", "defer"],
  [onFeature, "rm a.txt", "defer"],
  [onFeature, "git reset --hard", "defer"],
  [onFeature, `rm ${path.join(onMain, "a.txt")}`, "ask"],
  [onFeature, `git -C ${onMain} clean -f`, "ask"],
  // .git belongs to the checkout around it.
  [onMain, "rm -rf .git", "ask"],
  [onMain, "rm .git/index", "ask"],
  // Shell keywords, grouping, subshells, and command substitution do not hide the program.
  [onMain, 'for f in *.log; do rm "$f"; done', "deny"],
  [onMain, "if true; then rm a.txt; fi", "ask"],
  [onMain, "(rm a.txt)", "ask"],
  [onMain, "{ rm a.txt; }", "ask"],
  [onMain, "echo $(rm a.txt)", "ask"],
  [onMain, 'echo "$(rm a.txt)"', "ask"],
  [onMain, "echo `rm a.txt`", "ask"],
  [onMain, "echo 'rm a.txt'", "defer"],
  // Nor do wrappers.
  [onMain, "command rm a.txt", "ask"],
  [onMain, "env -i rm a.txt", "ask"],
  [onMain, "nohup rm a.txt", "ask"],
  [onMain, "time rm a.txt", "ask"],
  [onMain, "sudo -u someone rm a.txt", "ask"],
  [onMain, "FOO=1 rm a.txt", "ask"],
  // xargs options that take a value, and git stash options before the subcommand.
  [onMain, "ls | xargs -n 1 rm", "ask"],
  [onMain, "ls | xargs -I {} rm {}", "ask"],
  [onMain, "ls | xargs -P 4 rm -f", "ask"],
  [onMain, "ls | xargs -n 1 echo", "defer"],
  [onMain, "git stash -q drop", "ask"],
  // An expanded word is judged by its literal part: a $TMPDIR path is temp, a glob under a main
  // checkout is that checkout.
  [onMain, 'rm -rf "$TMPDIR/foo"', "defer"],
  [onMain, "rm -rf ${TMPDIR}/foo", "defer"],
  [scratch, `rm -rf ${onMain}/*.txt`, "ask"],
  [onFeature, `rm -rf ${onMain}/src/*`, "ask"],
  [onFeature, `rm -rf ${onFeature}/src/*`, "defer"],
  // cd -- and pushd are followed.
  [scratch, `cd -- ${onMain} && rm a.txt`, "ask"],
  [scratch, `pushd ${onMain} && rm a.txt`, "ask"],
  // Deleting a folder that holds a main checkout takes the checkout with it.
  [scratch, `rm -rf ${tmp}`, "ask"],
  [scratch, `rm -rf ${onFeature}`, "defer"],
  // A cd inside a subshell or substitution ends with it; popd and cd - return.
  [onMain, `(cd ${scratch} && rm x); rm a.txt`, "ask"],
  [onMain, `echo $(cd ${scratch}); rm a.txt`, "ask"],
  [onMain, `pushd ${scratch} && rm x && popd && rm a.txt`, "ask"],
  [onMain, `cd ${scratch} && rm x && cd - && rm a.txt`, "ask"],
  [onMain, `(cd ${scratch} && rm x)`, "defer"],
  // cd into $TMPDIR is followed, so a temp delete after it does not ask.
  [onMain, 'cd "$TMPDIR" && rm -rf x', "defer"],
  // A cd to a folder that does not exist fails, so the delete runs where the shell already was.
  [onMain, "cd $TMPDIR/sub && rm x", "ask"],
  [onMain, `sh -c 'cd ${scratch}/missing; rm a.txt'`, "ask"],
  [onMain, "cd $SOMEWHERE && rm x", "ask"],
  // A substitution inside double quotes does not hide the commands after the string.
  [onMain, 'git commit -m "$(cat x)" && rm a.txt', "ask"],
  [onMain, 'echo "a $(pwd) b"; rm a.txt', "ask"],
  [onMain, 'echo "`pwd`" ; rm a.txt', "ask"],
  [onMain, 'X="$(date)"; rm a.txt', "ask"],
  [onMain, 'echo "$(cd x) ; rm a.txt"', "defer"],
  // cd - with a redirect, popd after a popd in a subshell, and moves to unknown folders.
  [onMain, `cd ${scratch} && cd - >/dev/null && rm a.txt`, "ask"],
  [onMain, `pushd ${scratch} && (popd) && popd && rm a.txt`, "ask"],
  [scratch, `cd ${onMain} && cd $FOO && cd - && rm a.txt`, "ask"],
  [scratch, `pushd ${onMain} && pushd $FOO && popd && rm a.txt`, "ask"],
  // A cd to a substitution is not followed; it is not a bare cd home.
  [onMain, "cd $(git rev-parse --show-toplevel) && rm -rf src", "ask"],
  [onMain, "cd `pwd` && rm a.txt", "ask"],
  [onMain, `pushd ${scratch} && pushd $(pwd) && rm x`, "defer"],
  [onMain, 'cd ">x" && rm a.txt', "ask"],
  [onMain, "rm$(echo ' -rf') src", "ask"],
  [onMain, "find . -delete`true`", "ask"],
  // The words after a substitution stay part of its command.
  [onMain, "git -C $(pwd) clean -f", "ask"],
  [onMain, "rm -rf $TMPDIR/$(date)", "defer"],
  [onMain, "find $(pwd) -delete", "ask"],
  [onMain, `rm -rf "$(echo x)" && cd ${scratch} && rm x`, "ask"],
  [onMain, `echo $(cd ${scratch} && rm x) && rm -rf "$TMPDIR/y"`, "defer"],
  [onMain, `pushd ${scratch} >/dev/null && pushd >/dev/null && rm a.txt`, "ask"],
  // Bare cd goes home and bare pushd swaps; redirects around the target are dropped.
  [onMain, `cd ${scratch} && cd && cd - && rm x`, "defer"],
  [onMain, `pushd ${scratch} && pushd && rm a.txt`, "ask"],
  [onMain, `cd ${scratch} 2>/dev/null && rm x`, "defer"],
  [scratch, `cd ${onMain} >/dev/null && rm a.txt`, "ask"],
  [onMain, `cd > out ${scratch} && rm x`, "defer"],
  // `$TMPDIR/..` is judged where it lands, and a symlinked folder by what it points to.
  [scratch, `rm "$TMPDIR/../${path.basename(onMain)}/a.txt"`, "ask"],
  [scratch, `rm ${path.join(scratch, "main-link", "a.txt")}`, "ask"],
  [scratch, `rm ${path.join(scratch, "main-link")}`, "defer"],
  // Wrapper options: `command -p` takes no value, `sudo -u` does.
  [onMain, "command -p rm a.txt", "ask"],
  [onMain, "sudo -u root rm a.txt", "ask"],
  // Operands written into find -exec rm and after xargs rm count, wherever the command runs.
  [scratch, `find ${scratch} -maxdepth 0 -exec rm ${path.join(onMain, "a.txt")} {} \\;`, "ask"],
  [onMain, `cd ${scratch} && printf x | xargs rm ${path.join(onMain, "a.txt")}`, "ask"],
  [onMain, `cd ${scratch} && printf x | xargs rm`, "defer"],
  // A branch switch earlier in the command decides what a later delete or merge lands on.
  [onFeature, "git switch main && rm a.txt", "ask"],
  [onFeature, "git checkout main && rm a.txt", "ask"],
  [onFeature, "git checkout - && rm a.txt", "ask"],
  [onFeature, "git checkout -- a.txt && rm a.txt", "deny"],
  // A redirection after the target is no file path: the switch still lands on main.
  [onFeature, "git checkout main 2>&1 && rm a.txt", "ask"],
  [onFeature, "git checkout main >/dev/null 2>&1 && rm a.txt", "ask"],
  [linkedOnFeature, "git switch -c other && rm a.txt", "defer"],
  // Through a symlink: a trailing slash, a glob, and `..` reach what the link points to.
  [scratch, `rm -rf ${path.join(scratch, "main-link")}/`, "ask"],
  [scratch, `rm -rf ${path.join(scratch, "main-link")}/*`, "ask"],
  [scratch, `find ${path.join(scratch, "main-link")}/ -delete`, "ask"],
  [scratch, `rm -rf ${path.join(scratch, "src-link")}/../a.txt`, "ask"],
  // A cd to a missing folder may follow a mkdir, so the folder it names counts too.
  [scratch, `mkdir d && cd d && rm -rf ../../${path.basename(onMain)}`, "ask"],
  // Through any number of such moves, the folder before them stays possible.
  [onMain, `pushd ${scratch}/nope; rm -rf a.txt`, "ask"],
  [onMain, `cd ${scratch}/n1; cd ${scratch}/n2; rm -rf a.txt`, "ask"],
  [onMain, `cd ${scratch}/n1 || cd ${scratch}/n2; rm -rf a.txt`, "ask"],
  [onMain, `cd ${scratch}/n1; pushd ${scratch}; popd; rm -rf a.txt`, "ask"],
  [onMain, `cd ${scratch}/n1; pushd ${scratch}/n2; rm -rf a.txt`, "ask"],
  [onMain, `cd ${scratch} && cd ${scratch} && rm -rf x`, "defer"],
  [onMain, `${Array.from({ length: 18 }, (_, k) => `cd ../q${k}`).join("; ")}; rm -rf a.txt`, "ask"],
  [onMain, `${Array.from({ length: 18 }, (_, k) => `cd ../q${k}`).join("; ")}; git merge feature`, "deny"],
  // A failed cd or pushd leaves `cd -` and `popd` pointing where they did before it.
  [onMain, `cd ${scratch}; cd ${scratch}/n1; cd -; rm -rf a.txt`, "ask"],
  [onMain, `pushd ${scratch}; pushd ${scratch}/n1; popd; rm -rf a.txt`, "ask"],
  [onMain, `pushd ${scratch}; pushd ${scratch}/n1; pushd; rm -rf a.txt`, "ask"],
  // Past the folder cap, a relative cd back out of a collapsed folder still counts the start.
  [onMain, `mkdir -p n1/n2; cd n1/n2; ${Array.from({ length: 18 }, (_, k) => `cd ${scratch}/z${k}`).join("; ")}; cd ../..; rm -rf a.txt`, "ask"],
  // Attached create options name the new branch too. Creating a branch is denied in a primary
  // checkout, so these run in a linked worktree on a feature branch.
  [linkedOnFeature, "git switch -cmain && rm a.txt", "ask"],
  [linkedOnFeature, "git switch --create=main && rm a.txt", "ask"],
  [linkedOnFeature, "git checkout -bmain && rm a.txt", "ask"],
  // A switch that may fail leaves the branch before it in play.
  [onMain, "git checkout feature; rm a.txt", "ask"],
  [onMain, "git switch feature || git merge feature", "deny"],
  // New and tracking branches, and @{-N}, are what they name (the new ones in a linked worktree).
  [linkedOnFeature, "git checkout -b main && rm a.txt", "ask"],
  [linkedOnFeature, "git checkout --orphan main && rm a.txt", "ask"],
  [onFeature, "git switch --track origin/main && rm a.txt", "ask"],
  [onFeature, "git checkout @{-1} && rm a.txt", "ask"],
];
for (const [cwd, command, expected] of deleteCases) {
  assert.equal(decide(command, { cwd, env: temps }), expected, `${path.basename(cwd)}: ${command}`);
}
// A verified push never covers a delete chained onto it: the push alone is allowed, and with a
// delete in a main checkout the whole command asks.
assert.equal(decide("git push origin feature", { env: temps }), "allow", "the push alone is verified");
assert.equal(decide(`git push origin feature && rm ${path.join(onMain, "a.txt")}`, { env: temps }), "ask", "a chained main delete asks");
assert.equal(decide(`git push origin feature && rm ${path.join(scratch, "x")}`, { env: temps }), "defer", "a chained temp delete drops the allow");
// Temp folders win: with the folder holding these fixtures listed for Claude, even the checkout on
// main deletes freely there. Every temporaryLocations entry follows the same rule;
// ~/.roborepo/scratch is not treated differently from /tmp.
const fixturesListed = seedHookSnapshot(fs.mkdtempSync(path.join(tmp, "listed-state-")), {
  manifest: { temporaryLocations: [{ id: "fixture", harnesses: ["claude"], paths: [fs.realpathSync(tmp)] }] },
});
assert.equal(decide("rm a.txt", { cwd: onMain, env: { ROBOREPO_TEMP_ROOTS: "", ROBOREPO_STATE_ROOT: fixturesListed } }), "defer", "a checkout under a temp folder is temp");
// Extra protected names count, and Codex, which cannot ask, denies.
gitOk(onFeature, "switch", "-q", "-c", "release");
assert.equal(decide("rm a.txt", { cwd: onFeature, env: { ...temps, ROBOREPO_PROTECTED_BRANCHES: "release" } }), "ask", "extra protected names guard deletes");
gitOk(onFeature, "switch", "-q", "feature");
for (const command of ["rm a.txt", "git reset --hard"]) {
  assert.equal(decide(command, { cwd: onMain, env: temps, toolName: "exec_command", hookPath: codexHook, key: "cmd" }), "deny", `Codex denies: ${command}`);
}
const reason = spawnSync(process.execPath, [hook], {
  input: JSON.stringify({ cwd: onMain, tool_name: "Bash", tool_input: { command: "rm a.txt" } }),
  encoding: "utf8", env: { ...gitEnv, ...temps },
}).stdout;
assert.match(JSON.parse(reason).hookSpecificOutput.permissionDecisionReason, /protected branch "main"/, "the ask names the branch");

// Outside Claude's sandbox nothing limits a delete to the checkout, so any delete outside the temp
// folders asks; a temp delete still does not. An rm in the session's own checkout is refused instead,
// because the same call runs inside the sandbox without a prompt.
const unsandboxedAnswer = (command, cwd, { bypass = true } = {}) => {
  const out = spawnSync(process.execPath, [hook], {
    input: JSON.stringify({ cwd, tool_name: "Bash", tool_input: { command, ...(bypass ? { dangerouslyDisableSandbox: true } : {}) } }),
    encoding: "utf8", env: { ...gitEnv, ...temps },
  }).stdout;
  return out ? JSON.parse(out).hookSpecificOutput : { permissionDecision: "defer" };
};
const unsandboxedDecision = (command, cwd) => unsandboxedAnswer(command, cwd).permissionDecision;
assert.equal(unsandboxedDecision(`rm ${path.join(scratch, "x")}`, onFeature), "defer", "an unsandboxed temp delete does not ask");
{
  // The session's checkout, with a sibling worktree nested in it and links that leave it.
  const own = path.join(tmp, "own-checkout");
  gitOk(tmp, "clone", "-q", onMain, own);
  gitOk(own, "switch", "-q", "-c", "own-feature");
  const nested = path.join(own, "nested", "sibling");
  gitOk(own, "worktree", "add", "-q", "-b", "sibling-feature", nested);
  gitOk(own, "worktree", "add", "-q", "-b", "buried-feature", path.join(own, "far", "one", "two", "three", "buried"));
  fs.mkdirSync(path.join(own, "build", "deep"), { recursive: true });
  fs.symlinkSync(onFeature, path.join(own, "out"));
  for (const command of [
    `rm ${path.join(own, "a.txt")}`,
    "rm -rf build",
    "rm -rf build/deep/*",
    "rm -f not-there.txt build/x",
    "rmdir build/deep",
    "unlink a.txt",
    "node test.mjs; rm -f a.txt",
    "cd \"$SOMEWHERE\" && rm -f a.txt",
    "rm out", // removes the link, not what it points to
  ]) {
    const answer = unsandboxedAnswer(command, own);
    assert.equal(answer.permissionDecision, "deny", `a delete in the session's own checkout is refused: ${command}`);
    assert.match(answer.permissionDecisionReason, /inside the sandbox, where it needs no approval/, `and names the sandboxed form: ${command}`);
    assert.equal(unsandboxedAnswer(command, own, { bypass: false }).permissionDecision, "defer", `which runs: ${command}`);
  }
  for (const command of [
    `rm -rf ${own}`,
    "rm -rf .",
    "rm -rf .git",
    `rm ${path.join(nested, "a.txt")}`,
    `rm -rf ${nested}`,
    "rm -rf nested", // holds the sibling
    "rm -rf far", // holds a worktree deeper than the folder search goes
    "rm -rf far/one/",
    `rm ${path.join(onFeature, "a.txt")}`,
    `rm a.txt ${path.join(onFeature, "a.txt")}`,
    `rm ${path.join(onMain, "a.txt")}`,
    `rm -rf ${os.homedir()}`,
    "rm out/a.txt",
    "git restore a.txt",
    "git reset --hard",
    "git stash clear",
    "find build -delete",
    "find build -exec rm {} \\;",
    "ls build | xargs rm",
  ]) assert.equal(unsandboxedDecision(command, own), "ask", `still asks: ${command}`);
  // A session elsewhere, or a harness that names no session folder, gets the ask.
  assert.equal(unsandboxedDecision(`rm ${path.join(own, "a.txt")}`, onFeature), "ask", "another session's checkout asks");
  const guardContext = { gitHooksDir: "", backstopWired: false, shellsActAsBot: () => false, harnessHomes: [] };
  const saved = process.env.ROBOREPO_TEMP_ROOTS;
  process.env.ROBOREPO_TEMP_ROOTS = temps.ROBOREPO_TEMP_ROOTS;
  try {
    const { decideShellRequest } = await import("../../globals/system/safeguards/push-guard.mjs");
    const request = { kind: "shell", command: "rm a.txt", cwd: own, sandboxBypassRequested: true };
    assert.equal(decideShellRequest(request, guardContext).decision, "ask", "no session folder asks");
    assert.equal(decideShellRequest({ ...request, sessionCwd: own }, guardContext).decision, "deny");

    // Files in one folder share its lookup, so a long list costs no more Git calls than one file.
    const savedPath = process.env.PATH;
    const realGit = spawnSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    const counted = path.join(tmp, "counted-git");
    const log = path.join(counted, "calls");
    fs.mkdirSync(counted);
    fs.writeFileSync(path.join(counted, "git"), `#!/bin/sh\necho x >> "${log}"\nexec "${realGit}" "$@"\n`, { mode: 0o755 });
    const gitCalls = (command) => {
      fs.writeFileSync(log, "");
      assert.equal(decideShellRequest({ ...request, command, sessionCwd: own }, guardContext).decision, "deny", command);
      return fs.readFileSync(log, "utf8").split("\n").length - 1;
    };
    try {
      process.env.PATH = `${counted}${path.delimiter}${savedPath}`;
      const one = gitCalls("rm a.txt");
      assert.ok(one > 0, "the counter sees Git run");
      assert.equal(gitCalls(`rm a.txt ${Array.from({ length: 30 }, (_, i) => `missing-${i}.txt`).join(" ")}`), one);
    } finally { process.env.PATH = savedPath; }
  } finally {
    if (saved === undefined) delete process.env.ROBOREPO_TEMP_ROOTS;
    else process.env.ROBOREPO_TEMP_ROOTS = saved;
  }
}

// Without ROBOREPO_TEMP_ROOTS the temp folders are the manifest's temporaryLocations, so an
// unsandboxed delete in any of them does not ask, and one beside them still does. The home is a
// path that does not exist; the hook judges operands without touching them.
{
  const fakeHome = path.join(path.parse(tmp).root, "roborepo-delete-guard-no-such-dir", "fake home");
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, "manifests/inventory/agent-permissions.json"), "utf8"));
  const folders = manifest.temporaryLocations.filter((location) => location.harnesses.includes("claude")).flatMap((location) => location.paths)
    .map((folder) => (folder.startsWith("~/") ? path.join(fakeHome, folder.slice(2)) : folder))
    .map((folder) => folder.replaceAll("*", "roborepo-probe"));
  const fromManifest = (command, TMPDIR = "/roborepo-no-such-tmpdir") => {
    const env = { ...gitEnv, HOME: fakeHome, TMPDIR };
    delete env.ROBOREPO_TEMP_ROOTS;
    const out = spawnSync(process.execPath, [hook], {
      input: JSON.stringify({ cwd: onFeature, tool_name: "Bash", tool_input: { command, dangerouslyDisableSandbox: true } }),
      encoding: "utf8", env,
    }).stdout;
    return out ? JSON.parse(out).hookSpecificOutput.permissionDecision : "defer";
  };
  for (const folder of folders) {
    assert.equal(fromManifest(`rm -rf "${path.join(folder, "old-session")}"`), "defer", `a delete in ${folder} does not ask`);
  }
  assert.equal(
    fromManifest(`rm -rf "${path.join(fakeHome, "Library/Application Support/Claude/other")}"`),
    "ask",
    "a delete beside the notes folder still asks",
  );
  assert.equal(fromManifest("rm -rf /private/var/folders/zz/roborepo-probe/C/cache"), "ask", "a per-user cache folder is not temp");
  // The macOS per-user temp folder is listed for Codex only, so it asks on Claude even as TMPDIR.
  const macTemp = "/private/var/folders/zz/roborepo-probe/T";
  assert.equal(fromManifest(`rm -rf ${macTemp}/x`), "ask", "the macOS per-user temp folder is not temp for Claude");
  assert.equal(fromManifest(`rm -rf ${macTemp}/x`, macTemp), "ask", "nor when it is TMPDIR");
  assert.equal(fromManifest("rm -rf /roborepo-no-such-tmpdir/x"), "defer", "an unlisted TMPDIR is temp");

  // An entry that names the home folder, a folder holding it, or `/` is not a temporary folder:
  // it is ignored, so a delete under the home folder keeps asking. Other entries still count.
  // So is an entry that would cover a harness home or ~/.ssh, or that sits inside one of them.
  for (const entry of ["~/", "~", "/", "~/..", path.dirname(fakeHome), "/*/*", "~/*", "~/.ssh", "~/.claude", "~/.codex/hooks", "~/.roborepo/*", "~/.roborepo/hook-snapshot"]) {
    const state = seedHookSnapshot(fs.mkdtempSync(path.join(tmp, "temp-manifest-")), {
      manifest: { temporaryLocations: [{ id: "fixture", harnesses: ["claude"], paths: [entry, "~/fixture-scratch"] }] },
    });
    const decideWith = (command) => {
      const env = { ...gitEnv, HOME: fakeHome, TMPDIR: scratch, ROBOREPO_STATE_ROOT: state };
      delete env.ROBOREPO_TEMP_ROOTS;
      const out = spawnSync(process.execPath, [hook], {
        input: JSON.stringify({ cwd: onFeature, tool_name: "Bash", tool_input: { command, dangerouslyDisableSandbox: true } }),
        encoding: "utf8", env,
      }).stdout;
      return out ? JSON.parse(out).hookSpecificOutput.permissionDecision : "defer";
    };
    assert.equal(decideWith(`rm "${path.join(fakeHome, "somefile")}"`), "ask", `temporaryLocations entry ${entry} does not make the home folder temporary`);
    for (const target of [".ssh/authorized_keys", ".claude/settings.json", ".codex/hooks/x.mjs", "notes/x.md", ".roborepo/hook-snapshot/manifests/inventory/agent-permissions.json", ".roborepo/command-overrides.json"]) {
      assert.equal(decideWith(`rm "${path.join(fakeHome, target)}"`), "ask", `temporaryLocations entry ${entry} does not make ~/${target} temporary`);
    }
    assert.equal(decideWith(`rm "${path.join(fakeHome, "fixture-scratch", "x")}"`), "defer", `a real temporary folder beside ${entry} still counts`);
  }
}

// Agents never create and check out a branch in a primary checkout, whatever it has checked out, and
// never move a checkout off a protected branch, primary or linked. Creating a branch without
// checking it out (`git worktree add -b`, `git branch`) and file checkouts stay allowed. Every denial
// names `roborepo delivery worktree`.
const mainCommit = gitOk(onMain, "rev-parse", "HEAD");
const branchMoveCases = [
  // The primary checkout on main.
  [onMain, "git switch -c x", "deny"],
  [onMain, "git switch -cx", "deny"],
  [onMain, "git switch --create=x", "deny"],
  [onMain, "git switch -C x", "deny"],
  [onMain, "git switch --orphan x", "deny"],
  [onMain, "git checkout -b x", "deny"],
  [onMain, "git checkout -B x origin/main", "deny"],
  [onMain, "git checkout --orphan x", "deny"],
  [onMain, "git switch side", "deny"],
  [onMain, "git checkout side", "deny"],
  [onMain, "git switch --detach", "deny"],
  [onMain, "git switch -d side", "deny"],
  [onMain, "git checkout --detach", "deny"],
  [onMain, `git checkout ${mainCommit}`, "deny"],
  [onMain, "git checkout HEAD~0", "deny"],
  [onMain, "git checkout -", "deny"],
  [onMain, "git switch -", "deny"],
  [onMain, "git checkout @{-1}", "deny"],
  [onMain, 'git switch "$BRANCH"', "deny"],
  [onMain, "git checkout -- a.txt", "deny"],
  [onMain, "git checkout a.txt", "defer"],
  [onMain, "git checkout side a.txt", "defer"],
  [onMain, "git checkout HEAD -- a.txt", "deny"],
  [onMain, "git switch main", "defer"],
  [onMain, "git checkout main", "defer"],
  [onMain, "git checkout HEAD", "defer"],
  [onMain, "git worktree add -b x ../wt", "defer"],
  [onMain, "git worktree add ../wt side", "defer"],
  [onMain, "git branch x", "defer"],
  // Bundled short options create a branch too, and a `--` with no path after it is no file checkout.
  [onMain, "git checkout -qb x", "deny"],
  [onMain, "git checkout -fb x", "deny"],
  [onMain, "git checkout -qbx", "deny"],
  [onMain, "git checkout side --", "deny"],
  [onMain, "git checkout -b x --", "deny"],
  [onMain, "git checkout -b x main --", "deny"],
  [onMain, "git switch -qd side", "deny"],
  [onMain, "git checkout -q -- a.txt", "deny"],
  [onMain, "git checkout -q main", "defer"],
  [onMain, "git checkout @", "defer"],
  // `-d` detaches for checkout as well as switch, and an option's value is not a path.
  [onMain, "git checkout -d main", "deny"],
  [onMain, "git checkout -d", "deny"],
  [onMain, "git checkout --conflict merge side", "deny"],
  [onMain, "git checkout --conflict=merge main", "defer"],
  [onMain, "git checkout side a.txt", "defer"],
  // Saving edits to the stash, the way a delivery moves its own edits to a worktree, pushes nothing.
  [onMain, "git stash push --include-untracked -m move-to-worktree -- a.txt", "defer"],
  [onMain, "git stash push -u -- a.txt", "defer"],
  [onMain, "git stash push -m push -- a.txt", "defer"],
  // Redirections are no operands, and `git switch --` only ends its options.
  [onMain, "git checkout side 2>&1", "deny"],
  [onMain, "git checkout side 2>/dev/null", "deny"],
  [onMain, "git checkout side > out.txt", "deny"],
  [onMain, "git checkout -q side >/dev/null 2>&1", "deny"],
  [onMain, "git checkout side>/dev/null", "deny"],
  [onMain, "git checkout HEAD~0 2>&1", "deny"],
  [onMain, "git checkout -- a.txt 2>&1", "deny"],
  [onMain, "git checkout side a.txt 2>&1", "defer"],
  [onMain, "git switch -- side", "deny"],
  [onMain, "git switch -- main", "defer"],
  // Wherever the command runs from, the checkout it lands in decides.
  [scratch, `git -C ${onMain} switch side`, "deny"],
  [scratch, `cd ${onMain} && git switch -c x`, "deny"],
  [scratch, `sh -c 'cd ${onMain} && git checkout side'`, "deny"],
  [onMain, "git status && git switch -c x", "deny"],
  // The primary checkout on a feature branch: creating is denied, moving to an existing branch is not.
  [onFeature, "git switch -c x", "deny"],
  [onFeature, "git checkout -b x", "deny"],
  [onFeature, "git checkout -B x", "deny"],
  [onFeature, "git switch --orphan x", "deny"],
  [onFeature, "git switch -qc x", "deny"],
  [onFeature, "git checkout -b x --", "deny"],
  [onFeature, "git checkout topic", "deny"],
  [onFeature, "git switch topic", "deny"],
  [onFeature, "git checkout --track origin/topic", "deny"],
  [onFeature, "git switch main", "defer"],
  [onFeature, "git checkout main", "defer"],
  [onFeature, "git switch --detach", "defer"],
  [onFeature, "git worktree add -b x ../wt", "defer"],
  [onFeature, "git branch x", "defer"],
  // A linked worktree on a protected branch.
  [linkedOnMain, "git switch -c x", "deny"],
  [linkedOnMain, "git checkout -b x", "deny"],
  [linkedOnMain, "git switch feature", "deny"],
  [linkedOnMain, "git switch --detach", "deny"],
  [linkedOnMain, "git checkout -", "deny"],
  [linkedOnMain, "git checkout feature --", "deny"],
  [linkedOnMain, "git checkout -- a.txt", "deny"],
  [linkedOnMain, "git switch main", "defer"],
  [linkedOnMain, "git worktree add -b x ../wt", "defer"],
  [linkedOnMain, "git branch x", "defer"],
  // A linked worktree on a feature branch is left alone.
  [linkedOnFeature, "git switch -c x", "defer"],
  [linkedOnFeature, "git checkout -b x", "defer"],
  [linkedOnFeature, "git switch side", "defer"],
  [linkedOnFeature, "git checkout --detach", "defer"],
  [linkedOnFeature, "git checkout -", "defer"],
];
const hookReason = (command, cwd, hookPath = hook) => {
  const out = spawnSync(process.execPath, [hookPath], {
    input: JSON.stringify({ cwd, tool_name: "Bash", tool_input: { command } }),
    encoding: "utf8", env: { ...gitEnv, ...temps },
  }).stdout;
  return JSON.parse(out).hookSpecificOutput.permissionDecisionReason;
};
for (const [cwd, command, expected] of branchMoveCases) {
  assert.equal(decide(command, { cwd, env: temps }), expected, `${path.basename(cwd)}: ${command}`);
  assert.equal(decide(command, { cwd, env: temps, toolName: "exec_command", hookPath: codexHook, key: "cmd" }), expected, `Codex, ${path.basename(cwd)}: ${command}`);
  // A file checkout is refused with the `git restore` that does it; a branch move with a worktree.
  const fix = /^git checkout\b.*(?: -- \S|--ours|--theirs)/.test(command) ? /Run `git restore / : /roborepo delivery worktree <branch>/;
  if (expected === "deny") assert.match(hookReason(command, cwd), fix, `the deny names the fix: ${command}`);
}
assert.match(hookReason("git switch -c x", onFeature), /primary checkout/, "the creation deny names the primary checkout");
assert.match(hookReason("git switch side", onMain), /protected branch "main"/, "the move deny names the branch");
assert.equal(decide("git switch -c x", { cwd: linkedOnFeature, env: { ...temps, ROBOREPO_PROTECTED_BRANCHES: "linked-feature" } }), "deny", "extra protected names guard branch moves");
// A push remote set to a fork does not hide the default branch of the remote the branch tracks.
{
  const priorHead = git(linkedOnFeature, ["symbolic-ref", "-q", "refs/remotes/origin/HEAD"]).stdout.trim();
  gitOk(linkedOnFeature, "config", "remote.pushDefault", "fork");
  gitOk(linkedOnFeature, "config", "branch.linked-feature.remote", "origin");
  gitOk(linkedOnFeature, "update-ref", "refs/remotes/origin/linked-feature", "HEAD");
  gitOk(linkedOnFeature, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/linked-feature");
  assert.equal(decide("git switch -c x", { cwd: linkedOnFeature, env: temps }), "deny", "the tracked remote's default branch stays protected under a fork pushDefault");
  gitOk(linkedOnFeature, "config", "--unset", "remote.pushDefault");
  gitOk(linkedOnFeature, "config", "--unset", "branch.linked-feature.remote");
  if (priorHead) gitOk(linkedOnFeature, "symbolic-ref", "refs/remotes/origin/HEAD", priorHead);
  else gitOk(linkedOnFeature, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
  gitOk(linkedOnFeature, "update-ref", "-d", "refs/remotes/origin/linked-feature");
}
// Only the primary checkout shares its git dir with the common dir.
assert.equal(path.resolve(onMain, gitOk(onMain, "rev-parse", "--git-dir")), path.resolve(onMain, gitOk(onMain, "rev-parse", "--git-common-dir")), "primary: git dir is the common dir");
assert.notEqual(path.resolve(linkedOnMain, gitOk(linkedOnMain, "rev-parse", "--git-dir")), path.resolve(linkedOnMain, gitOk(linkedOnMain, "rev-parse", "--git-common-dir")), "linked: git dir is not the common dir");

// Agents never merge into a protected branch: merge, pull, rebase, and cherry-pick are denied in a
// checkout that has one checked out, wherever the command runs from. A fast-forward-only update
// from the branch's own upstream, and stopping one in progress, are not.
const mergeCases = [
  [onMain, "git merge feature", "deny"],
  [onMain, "echo `true #x`; git merge feature", "deny"],
  [onMain, "echo hi # note \\\ngit merge feature", "deny"],
  [onMain, "x=${a:- #}; git merge feature", "deny"],
  [onMain, "git merge --no-ff --no-edit feature", "deny"],
  [onMain, "git merge --ff-only feature", "deny"],
  [onMain, "git merge --continue", "deny"],
  [onMain, "git pull", "deny"],
  [onMain, "git pull --rebase origin main", "deny"],
  [onMain, "git pull --ff-only origin feature", "deny"],
  [onMain, "git rebase feature", "deny"],
  [onMain, "git cherry-pick abc123", "deny"],
  [onMain, "git fetch origin && git merge origin/feature", "deny"],
  [onFeature, `git -C ${onMain} merge feature`, "deny"],
  [onFeature, `cd ${onMain} && git merge feature`, "deny"],
  [onFeature, "git checkout main 2>&1 && git merge side", "deny"],
  [onFeature, `(cd ${onMain} && git pull)`, "deny"],
  [onFeature, `sh -c 'cd ${onMain} && git rebase feature'`, "deny"],
  [onMain, "git pull --ff-only", "defer"],
  [onMain, "git pull --ff-only origin", "defer"],
  [onMain, "git pull --ff-only origin main", "defer"],
  [onMain, "git merge --ff-only origin/main", "defer"],
  [onMain, "git merge --ff-only @{u}", "defer"],
  [onMain, "git merge --ff-only main@{u}", "defer"],
  [onMain, "git merge --ff-only -m msg origin/main", "defer"],
  [onMain, "git pull --ff-only -X ours origin main", "defer"],
  [onMain, "git pull --ff-only origin refs/heads/main", "defer"],
  // A fast-forward from anything but the branch's own upstream would land other history.
  [onMain, "git merge --ff-only x/main", "deny"],
  [onMain, "git merge --ff-only refs/heads/x/main", "deny"],
  [onMain, `git pull --ff-only ${onFeature}`, "deny"],
  [onMain, "git pull --ff-only ../otherclone main", "deny"],
  [onMain, "git pull --ff-only https://example.com/other.git main", "deny"],
  [onMain, "git am patch.mbox", "deny"],
  [onMain, "git am --abort", "defer"],
  // git honors the last of --ff-only, --ff, --no-ff; fetch options take values.
  [onMain, "git merge --ff-only origin/main --no-ff", "deny"],
  [onMain, "git pull --ff-only --depth 1 origin main", "defer"],
  // --upload-pack and git -c can fetch from another repository under the remote's name.
  [onMain, "git pull --ff-only --upload-pack 'git-upload-pack /elsewhere' origin main", "deny"],
  [onMain, "git pull --ff-only --upload-pack=x origin main", "deny"],
  [onMain, "git -c remote.origin.url=/elsewhere pull --ff-only origin main", "deny"],
  [onMain, "git merge --abort", "defer"],
  [onMain, "git rebase --abort", "defer"],
  [onMain, "git cherry-pick --quit", "defer"],
  [onFeature, "git merge main", "defer"],
  [onFeature, "git pull origin main", "defer"],
  [onFeature, "git rebase main", "defer"],
  [onFeature, `cd ${onMain} && git merge feature; cd ${onFeature} && git merge main`, "deny"],
];
for (const [cwd, command, expected] of mergeCases) {
  assert.equal(decide(command, { cwd, env: temps }), expected, `${path.basename(cwd)}: ${command}`);
  if (expected === "deny") {
    assert.equal(decide(command, { cwd, env: temps, toolName: "exec_command", hookPath: codexHook, key: "cmd" }), "deny", `Codex: ${command}`);
  }
}
assert.equal(decide("git merge feature", { cwd: onFeature, env: { ...temps, ROBOREPO_PROTECTED_BRANCHES: "feature" } }), "deny", "extra protected names guard merges");
assert.equal(decide("git push origin feature && git merge feature", { cwd: onMain, env: temps }), "deny", "a chained merge into main drops the push allow");
const mergeReason = spawnSync(process.execPath, [hook], {
  input: JSON.stringify({ cwd: onMain, tool_name: "Bash", tool_input: { command: "git merge feature" } }),
  encoding: "utf8", env: { ...gitEnv, ...temps },
}).stdout;
assert.match(JSON.parse(mergeReason).hookSpecificOutput.permissionDecisionReason, /never merge into main.*sync-base/, "the deny names the way forward");

// The reason the source hook gives, decided in this process.
function reasonFor(command, { cwd = work, env = {} } = {}) {
  return withEnvironment(hookEnvironment(env), () => decideHookInput(hookInput(command, { cwd })))?.reason ?? "";
}

// Refusals and asks name the command that does the job without a prompt.
assert.match(reasonFor("git merge feature", { cwd: onMain, env: temps }), /`roborepo delivery update-main`/, "merge-into-main names update-main");
assert.match(reasonFor("git merge feature", { cwd: onFeature, env: { ...temps, ROBOREPO_PROTECTED_BRANCHES: "feature" } }), /`roborepo delivery update-main --base feature`/, "another protected branch is named, not left to the remote's default");
assert.doesNotMatch(reasonFor("git merge feature", { cwd: onMain, env: temps }), /git pull --ff-only/, "merge-into-main no longer sends agents to an asking command");
assert.match(reasonFor('git push origin "$BRANCH"'), /`roborepo delivery retry-ci <run-id>`/, "a shell-expanded push names retry-ci");
assert.match(reasonFor("python3 - <<'EOF'\nimport os\nos.system('git push origin main')\nEOF"), /`python3` through a heredoc.*run it by path \(`python3 <file>`\)/, "a heredoc script is sent to a file");
for (const [command, restore] of [
  ["git checkout -- a.txt", "git restore -- a.txt"],
  ["git checkout -q -- a.txt b.txt", "git restore -- a.txt b.txt"],
  ["git checkout HEAD~1 -- a.txt", "git restore --source=HEAD~1 --staged --worktree --overlay -- a.txt"],
  ["git checkout --theirs -- a.txt", "git restore --theirs --overlay -- a.txt"],
  ["git checkout --ours a.txt", "git restore --ours --overlay -- a.txt"],
]) {
  assert.ok(reasonFor(command, { cwd: onFeature, env: temps }).includes(`Run \`${restore}\` instead`), `${command} names ${restore}`);
}
// The suggested command leaves the same files as the checkout it replaces, where a plain `git restore`
// would delete one: a tracked file the ref lacks, and a conflicted file one side deleted.
{
  const build = (name) => {
    const dir = path.join(tmp, name);
    gitOk(tmp, "init", "-q", "-b", "base", dir);
    const commit = (message, files) => {
      for (const [file, text] of Object.entries(files)) {
        if (text === null) fs.rmSync(path.join(dir, file));
        else {
          fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
          fs.writeFileSync(path.join(dir, file), text);
        }
      }
      gitOk(dir, "add", "--all");
      gitOk(dir, "commit", "-q", "-m", message);
    };
    commit("base", { "dir/old": "1\n", "dir/f": "1\n" });
    gitOk(dir, "switch", "-q", "-c", "theirs");
    commit("change", { "dir/f": "2\n" });
    gitOk(dir, "switch", "-q", "-c", "ours", "base");
    commit("delete", { "dir/f": null, "dir/new": "1\n" });
    return dir;
  };
  const state = (dir) => [git(dir, ["status", "--porcelain"]).stdout, fs.readdirSync(path.join(dir, "dir")).sort()];
  for (const [index, [checkout, conflicted]] of [["git checkout base -- dir", false], ["git checkout --ours dir/f", true]].entries()) {
    const [before, after] = [build(`restore-a${index}`), build(`restore-b${index}`)];
    if (conflicted) for (const dir of [before, after]) git(dir, ["merge", "-q", "theirs"]);
    const suggested = /Run `(git restore [^`]+)` instead/.exec(reasonFor(checkout, { cwd: after, env: temps }))?.[1];
    assert.ok(suggested, `${checkout} names a restore`);
    git(before, checkout.split(" ").slice(1));
    git(after, suggested.split(" ").slice(1));
    assert.deepEqual(state(after), state(before), `${suggested} does what ${checkout} does`);
  }
}
// Forms the redirect does not cover keep today's handling: no `--`, a patch, a path the shell fills in, or
// `git -C`, which the approval rule does not match and whose folder a suggestion must not lose.
for (const command of ["git checkout a.txt", "git checkout -p -- a.txt", 'git checkout -- "$FILE"', "git checkout -- ~/a.txt", "git checkout -- *.txt", "git checkout --ours HEAD -- a.txt", "git checkout -- a.txt>out", `git -C ${linkedOnFeature} checkout -- a.txt`]) {
  assert.equal(decide(command, { cwd: linkedOnFeature, env: temps }), "defer", command);
}

// A folder the shell fills in for `git -C` could be any repository, so the push is refused, not judged
// where the hook's own reading lands.
for (const command of ["git -C $TMPDIR/work push origin feat", 'git -C "$DIR" push origin feat', "git -C ~/work push origin feat", "git -C wor* push origin feat"]) {
  assert.equal(outcome(command, { cwd: tmp, env: { TMPDIR: tmp } }), "refuse", command);
}
assert.equal(outcome(`git -C ${work} push origin feat:main`, { cwd: tmp }), "deny", "a folder written out is judged");

// A delete target held in another variable is judged by the folder the command runs in: the hook does
// not follow what a variable holds. Where that would ask, it refuses with the restated forms instead,
// and the same delete with its path written out still asks.
assert.match(reasonFor('S=$(mktemp -d); rm -rf "$S"', { cwd: onMain, env: temps }), /Write the path out[\s\S]*roborepo scratch <name> --fresh/,
  "a variable delete names the restated forms");
assert.equal(decide('rm -rf "$S"', { cwd: onFeature, env: temps }), "defer", "a variable delete that would not ask still runs");
assert.equal(decide("rm -rf build", { cwd: onMain, env: temps }), "ask", "a delete written out in a main checkout still asks");
for (const [command, expected] of [
  ['S=$(mktemp -d); rm -rf "$S"', "deny"],
  ['D=$TMPDIR/x; rm -rf "$D"', "deny"],
  // `$TMPDIR` is read as the temp folder, whatever else the command runs.
  ["rm -rf $TMPDIR/x", "defer"],
  ['rm -rf "${TMPDIR}/x"', "defer"],
  ["set -e; rm -rf $TMPDIR/x; echo done", "defer"],
  ['echo "$TMPDIR"; rm -rf $TMPDIR/x', "defer"],
  // A command that may set TMPDIR itself makes `$TMPDIR` unknown.
  ["TMPDIR=.; rm -rf $TMPDIR/x", "deny"],
  ["export TMPDIR=.; rm -rf $TMPDIR/x", "deny"],
  ["read -r TMPDIR <<< .; rm -rf $TMPDIR/x", "deny"],
  ["printf -v TMPDIR .; rm -rf $TMPDIR/x", "deny"],
  ["export T''MPDIR=.; rm -rf $TMPDIR/x", "deny"],
  ["TMP\\\nDIR=.; rm -rf $TMPDIR/x", "deny"],
  [": ${TMPDIR:=.}; rm -rf $TMPDIR/x", "deny"],
  [": ${TMPDIR=.}; rm -rf $TMPDIR/x", "deny"],
  ["export $'TMPDIR=.'; rm -rf $TMPDIR/x", "deny"],
  ['printf -v "$(printf T%sDIR MP)" %s .; rm -rf $TMPDIR/x', "deny"],
  ['eval "$(echo T)MPDIR=."; rm -rf $TMPDIR/x', "deny"],
  ["'source' ./f; rm -rf $TMPDIR/x", "deny"],
  ["if true; then . ./f; fi; rm -rf $TMPDIR/x", "deny"],
  ['(export "$N=."; rm -rf $TMPDIR/x)', "deny"],
  ["export {T,X}MPDIR=.; rm -rf $TMPDIR/x", "deny"],
  // The same words as arguments, or with a name written out, set no TMPDIR.
  ['find . -name "*.log"; rm -rf $TMPDIR/x', "defer"],
  ["grep -rn foo . | head; rm -f $TMPDIR/out", "defer"],
  ["cat .claude/settings.local.json; rm $TMPDIR/x", "defer"],
  ["/usr/local/bin/node $TMPDIR/p.mjs; rm -rf $TMPDIR/p.mjs", "defer"],
  ['echo "read done"; rm -rf $TMPDIR/source', "defer"],
  ["export A=$B; rm -rf $TMPDIR/x", "defer"],
  ["grep -n 'foo$' a.txt > $TMPDIR/out; rm -f $TMPDIR/out", "defer"],
  ['X="$(export $\'T\\x4dPDIR=.\'; rm -rf $TMPDIR/x)"', "deny"],
  ["while read -r line; do echo $line; done < f; rm -rf $TMPDIR/x", "defer"],
]) {
  assert.equal(decide(command, { cwd: onMain, env: temps }), expected, `temp delete: ${command}`);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log("protected-branch-push-check passed");
