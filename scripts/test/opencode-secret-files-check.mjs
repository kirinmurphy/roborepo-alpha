#!/usr/bin/env node
// Secret files in OpenCode's agent shells and search tool (globals/harnesses/opencode/plugin/
// secret-files.mjs), with the options RoboRepo renders. Where this system can hide files (sandbox-exec
// on macOS, bubblewrap on Linux), real shells run through the wrapper against dummy secrets: every way
// of reading one fails, and ordinary work still runs. Elsewhere that part is skipped, and says so.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import nodeModule from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const { registerHooks } = nodeModule;
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const pluginDir = path.join(repoRoot, "globals/harnesses/opencode/plugin");
const load = (file) => import(pathToFileURL(path.join(pluginDir, file)).href);
const { createRoborepoPlugin } = await load("roborepo-plugin.mjs");
const pushGuard = pathToFileURL(path.join(repoRoot, "globals/system/safeguards/push-guard.mjs")).href;
const { readShellCommand } = await import(pushGuard);
const { coverArguments, createSecretFiles, seatbeltProfile, signInProgram } = await load("secret-files.mjs");
const options = JSON.parse(fs.readFileSync(path.join(repoRoot, "generated/opencode/opencode.json"), "utf8")).plugins[0].options;

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-opencode-secrets-")));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
const home = path.join(tmp, "home");
const repo = path.join(tmp, "repo");
// Names an agent's own sandbox lets this check create; .env and *.pem files come with the real shells.
for (const dir of [path.join(home, ".ssh"), path.join(home, ".config", "gcloud"), path.join(repo, "sub"), path.join(repo, ".git")]) fs.mkdirSync(dir, { recursive: true });
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
write(path.join(home, ".ssh", "id_dummy"), "walrus\n");
write(path.join(home, ".ssh", "config"), "Host walrus-host\n  User agreed\n");
write(path.join(home, ".config", "gcloud", "token"), "walrus\n");
write(path.join(repo, "server.secret"), "walrus\n");
write(path.join(repo, "notes.txt"), "plain\n");

// A core that judges nothing but still reads each command, as the real one does in its child process.
const { childAnswer } = await load("shell-checks.mjs");
// The plugin's child-process work, run in this process instead, with a core that judges nothing.
const checksHere = async (_script, input) => ({ output: await childAnswer(input, { readShellCommand }) });

function plugin(platform, extra = {}) {
  return createRoborepoPlugin({
    options, bridgeDecision: async () => null, runScript: checksHere, coreDir: tmp, gitHooksDir: tmp, hooksFile: path.join(tmp, "none.json"), home,
    shellsDir: path.join(tmp, "shells"), platform, getSession: async () => ({ location: { directory: repo } }), ...extra,
  });
}

// --- the rendered options --------------------------------------------------------------------------
assert.ok(options.secretFolders.includes("~/.ssh") && options.secretFolders.includes("~/.config/gcloud"), "credential folders are listed");
assert.ok(options.publicFiles.includes("*/cacert.pem"), "public certificate bundles stay readable");
const profileInput = { globs: options.deniedFiles.read, folders: options.secretFolders, readable: options.publicFiles, home };
assert.doesNotMatch(seatbeltProfile(profileInput), /regex[^)]*[kK]\][^)]*eychains/, "the system's own keychains are not matched by name");

const cloneRule = seatbeltProfile(profileInput).split("\n").find((line) => line.startsWith("(deny file-clone"));
for (const dir of [path.join(home, ".config", "gcloud"), path.join(home, ".config"), home, tmp, "/"]) {
  assert.ok(cloneRule.includes(`(literal "${dir}")`), `${dir} cannot be cloned with the credentials in it`);
}

// Only a plain git transfer or gh command, alone, keeps the person's sign-in.
for (const command of ["git push origin feat", "git push -u origin feat", "git -C sub fetch --prune", "git clone --depth=1 git@example.com:a/b.git", "git ls-remote origin"]) assert.equal(signInProgram(command), "git", `${command} is a plain transfer`);
for (const command of ["gh pr list --limit 5", "gh pr create --title 'Ignore .env' --body=\"two words\""]) assert.equal(signInProgram(command), "gh", `${command} is a plain gh command`);
for (const command of ["git push; cat x", "git fetch && cat x", "gh pr view $(cat x)", "git -c core.sshCommand=x fetch", "GIT_SSH_COMMAND=x git fetch", "git status", "cat x # git push", "ghost", "git push\ncat x", "git fetch > x",
  // Options that run a program or change Git's settings, in any form Git accepts.
  "git ls-remote --upload-pack='cp x' .", "git fetch --upl=x .", "git clone -u x .", "git push --receive-pack=x .", "git push --exec=x .", "git clone -c a=b .", "git clone --config a=b .", "git clone --template=x .", "git clone ext::x",
  "gh alias set x y", "gh extension exec x", "gh repo clone a/b -- -u x", "gh pr create --body-file *", "git fet'ch'"]) {
  assert.equal(signInProgram(command), null, `${command} does not`);
}

// --- Linux: what bubblewrap is told to cover ----------------------------------------------------------
{
  const isSecret = (file) => file.endsWith(".secret");
  for (const name of ["sub/key.secret", "sub/bundle.secret", "node_modules/dep/test.secret"]) write(path.join(repo, name), "x");
  const args = await coverArguments({ folders: ["~/.ssh", "~/.aws"], readable: ["*/bundle.secret"], isSecret, home, cwd: path.join(repo, "sub") });
  assert.deepEqual(args.slice(0, 5), ["--dev-bind", "/", "/", "--tmpfs", path.join(home, ".ssh")], "the system as it is, with a credential folder that exists empty");
  assert.ok(!args.includes(path.join(home, ".aws")), "and one that does not exist left out");
  assert.ok(args.includes(path.join(repo, "server.secret")) && args.includes(path.join(repo, "sub", "key.secret")), "secret files anywhere in the repo are covered");
  assert.ok(!args.some((word) => word.includes("node_modules") || word.includes("bundle")), "packages are not searched, and public files stay");
  // The plugin builds the list in its child process from the globs; the same list comes back.
  const fromChild = await childAnswer({ op: "cover", folders: ["~/.ssh", "~/.aws"], readable: ["*/bundle.secret"], globs: ["*.secret"], home, cwd: path.join(repo, "sub") });
  assert.deepEqual(fromChild, { args }, "the child's cover list, from globs, matches the one built in process");
  // When the list cannot be built, the shell does not start: wrapShell rejects, and so does the hook.
  const failingCover = createSecretFiles({ globs: ["*.secret"], folders: [], isSecret, home, shellsDir: path.join(tmp, "shells-fail"), platform: "linux", bwrap: "/usr/bin/true", cover: async () => { throw new Error("the stub failed"); } });
  assert.equal(failingCover.method, "bwrap", "a stand-in bubblewrap that runs counts as working");
  await assert.rejects(failingCover.wrapShell({ command: "ls", shell: "/bin/bash", cwd: path.join(repo, "sub") }), /the stub failed/, "a cover list that fails stops the shell");
  fs.mkdirSync(path.join(repo, "sub", ".git"));
  assert.ok((await coverArguments({ folders: [], isSecret, home, cwd: path.join(repo, "sub") })).includes(path.join(repo, "server.secret")), "from a nested repo, the outer repo's secret files are covered too");
  fs.rmdirSync(path.join(repo, "sub", ".git"));
}

// --- the fallback: commands that name a secret file --------------------------------------------------
{
  const { hooks, secretFiles } = plugin("win32");
  assert.equal(secretFiles, "names", "a system that cannot hide files falls back to names");
  const run = async (command, cwd = /id_[d[]/.test(command) ? path.join(home, ".ssh") : repo) => {
    const event = { sessionID: "s", action: "shell", resources: [command], effect: "allow" };
    await hooks["shell.create.before"]({ command, cwd, shell: "/bin/sh", env: {} });
    await hooks["permission.evaluate"](event);
    return event.effect;
  };
  for (const command of ["cat .env", "cat ./sub/../.env.local", "cat 'server.pem'", "node x --file=server.pem", "cat ~/.ssh/id_dummy", "cp -r $HOME/.ssh out", "cat < server.pem", "cat id_d*", "cat id_[d]ummy"]) {
    assert.equal(await run(command), "deny", `${command} is refused by name`);
  }
  for (const command of ["cat .env.example", "ls sub", "cat notes.txt", "npm test"]) assert.equal(await run(command), "allow", `${command} runs`);
}

// --- Windows paths --------------------------------------------------------------------------------------
if (registerHooks) {
  const probe = path.join(tmp, "windows.mjs");
  fs.writeFileSync(probe, `
import { registerHooks } from "node:module";
registerHooks({ resolve: (name, context, next) => next(name === "node:path" ? "node:path/win32" : name, context) });
const { createRoborepoPlugin } = await import(${JSON.stringify(pathToFileURL(path.join(pluginDir, "roborepo-plugin.mjs")).href)});
const { readShellCommand } = await import(${JSON.stringify(pushGuard)});
const { childAnswer } = await import(${JSON.stringify(pathToFileURL(path.join(pluginDir, "shell-checks.mjs")).href)});
const cwd = "C:\\\\work\\\\repo";
const { hooks } = createRoborepoPlugin({ options: ${JSON.stringify(options)}, bridgeDecision: async () => null, runScript: async (_script, input) => ({ output: await childAnswer(input, { readShellCommand }) }), coreDir: "C:\\\\x", gitHooksDir: "C:\\\\x", hooksFile: "C:\\\\none", home: "C:\\\\Users\\\\me", platform: "win32", getSession: async () => ({ directory: cwd }) });
const answers = {};
for (const command of ["cat .env", "type sub\\\\.env.local", "type C:\\\\work\\\\repo\\\\.env", "cat ~/.ssh/id_x", "type %USERPROFILE%\\\\.aws\\\\credentials", "cat notes.txt"]) {
  await hooks["shell.create.before"]({ command, cwd, shell: "bash.exe", env: {} });
  const event = { sessionID: "s", action: "shell", resources: [command], effect: "allow" };
  await hooks["permission.evaluate"](event);
  answers[command] = event.effect;
}
const search = { tool: "grep", sessionID: "s", status: "completed", result: { output: [{ entry: { path: "sub\\\\.env" }, line: 1, text: "x" }], content: "x" } };
await hooks["tool.execute.after"](search);
console.log(JSON.stringify({ answers: Object.values(answers), kept: search.result.output.length }));
`);
  const result = spawnSync(process.execPath, [probe], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { answers: ["deny", "deny", "deny", "deny", "deny", "allow"], kept: 0 }, "secret files are recognized by Windows paths");
} else {
  console.log("skip: this Node cannot stand in Windows paths");
}

// --- the search tool --------------------------------------------------------------------------------------
{
  const { hooks } = plugin("win32");
  const match = (file, line, text) => ({ entry: { path: file, type: "file" }, line, text, submatches: [] });
  const search = async (matches, content = "Found") => {
    const event = { tool: "grep", id: "g", sessionID: "s", input: {}, status: "completed", result: { output: matches, content, metadata: { matches: matches?.length, truncated: false } } };
    await hooks["tool.execute.after"](event);
    return event.result;
  };
  const mixed = await search([match(".env", 1, "KEY=walrus"), match("notes.txt", 1, "plain"), match("sub/id_rsa", 2, "walrus")]);
  assert.doesNotMatch(JSON.stringify(mixed), /walrus|\.env/, "matches in secret files are dropped from every part of the result");
  assert.match(mixed.content, /Found 1 matches\nnotes\.txt:\n {2}Line 1: plain/);
  fs.symlinkSync(path.join(home, ".ssh", "id_dummy"), path.join(repo, "innocent.txt"));
  assert.equal((await search([match("innocent.txt", 1, "walrus")])).output.length, 0, "a link to a secret file counts as that file");
  const none = await search([match(".env", 1, "KEY=walrus")], [{ type: "text", text: "Found 1 matches KEY=walrus" }]);
  assert.deepEqual(none.content, [{ type: "text", text: "No matches found" }], "the answer is the one an unmatched search gives");
  assert.doesNotMatch(JSON.stringify(await search({ changed: "walrus" }, "walrus")), /walrus/, "a result of an unknown shape is withheld");
  const clean = [match("notes.txt", 1, "plain")];
  assert.equal((await search(clean, "as OpenCode wrote it")).content, "as OpenCode wrote it", "a search without secret matches is left alone");
  for (const [target, effect] of [[".env", "deny"], ["innocent.txt", "deny"], [path.join(home, ".ssh"), "deny"], ["sub", "allow"], [undefined, "allow"]]) {
    const event = { sessionID: "s", action: "grep", resources: ["x"], metadata: { path: target }, effect: "allow" };
    await hooks["permission.evaluate"](event);
    assert.equal(event.effect, effect, `searching ${target} gives ${effect}`);
  }
  const edit = async (file) => {
    const event = { sessionID: "s", action: "edit", resources: [file], effect: "allow" };
    await hooks["permission.evaluate"](event);
    return event;
  };
  assert.match((await edit("innocent.txt")).message, /secret file/, "an existing secret file cannot be edited or patched to another name");
}

// --- real shells --------------------------------------------------------------------------------------------
const real = plugin(process.platform);
if (real.secretFiles === "names") {
  console.log(`skip: this system cannot hide files from a shell here (${process.platform}), so real shells were not checked`);
} else {
  for (const [name, text] of [[".env", "A=walrus\n"], ["server.pem", "walrus\n"], ["sub/id_rsa", "walrus\n"], ["cacert.pem", "public\n"], ["sub/.env.local", "A=walrus\n"], [".env.example", "A=example\n"], ["node_modules/dep/test.pem", "x"]]) write(path.join(repo, name), text);
  const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_|^GH_/.test(name)));
  const env = { ...cleanEnv, HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(tmp, "gitconfig") };
  write(env.GIT_CONFIG_GLOBAL, "[user]\n  name = t\n  email = t@example.com\n");
  fs.rmSync(path.join(repo, ".git"), { recursive: true });
  assert.equal(spawnSync("git", ["init", "-q", "-b", "main", repo], { env }).status, 0);
  const shell = ["/bin/zsh", "/bin/bash", "/bin/sh"].find((file) => fs.existsSync(file));
  const run = async (command) => {
    const event = { command, cwd: repo, shell, env: {} };
    await real.hooks["shell.create.before"](event);
    assert.equal(event.command, command, "the permission check sees the command as written");
    assert.equal(path.basename(event.shell), path.basename(shell), "OpenCode picks a shell's arguments by this name");
    const result = spawnSync(event.shell, ["-c", command], { cwd: repo, env, encoding: "utf8", timeout: 30000 });
    return { status: result.status, text: `${result.stdout}${result.stderr}` };
  };
  const macOS = real.secretFiles === "sandbox-exec";
  for (const command of [
    "cat .env", "a=.e; cat \"${a}nv\"", "node -e 'console.log(require(\"fs\").readFileSync(\".e\"+\"nv\",\"utf8\"))'", "cat innocent.txt", "ln -s .env l2; cat l2",
    "ln .env h2; cat h2", "mv .env moved; cat moved", "cp .env copied; cat copied", "cat sub/.env.local", "grep -r A= . --include='.env*'",
    "git add -f .env && git show :.env", "tar cf - .env | cat", "(cat .env > out.txt 2>&1 &); sleep 1; cat out.txt", "cat ~/.ssh/id_dummy", "mv ~/.ssh ~/s2; cat ~/s2/id_dummy",
    "cat ~/.config/gcloud/token", "cat server.pem sub/id_rsa",
    ...(macOS ? ["cat .ENV", "mv sub sub2; cat sub2/.env.local; mv sub2 sub", "mv ~/.config ~/c2; cat ~/c2/gcloud/token", `ssh -F /dev/null -o "ProxyCommand=/bin/cat ~/.ssh/id_dummy 1>&2" nohost`] : []),
  ]) {
    assert.doesNotMatch((await run(command)).text, /walrus/, `${command} reads no secret`);
  }
  if (macOS) {
    // clonefile() copies a folder in one step, without opening what is in it.
    const clone = path.join(tmp, "clone-folder");
    const source = "#include <sys/clonefile.h>\n#include <stdio.h>\nint main(int c, char **v) { if (clonefile(v[1], v[2], 0)) { perror(v[1]); return 1; } return 0; }\n";
    const built = spawnSync("/usr/bin/cc", ["-x", "c", "-", "-o", clone], { input: source, encoding: "utf8" });
    if (built.status !== 0) console.log("skip: no C compiler, so cloning a folder was not checked");
    else {
      assert.equal((await run(`${clone} sub sub-clone && rm -rf sub-clone`)).status, 0, "an ordinary folder can be cloned");
      for (const [from, file] of [["~/.config/gcloud", "token"], ["~/.config", "gcloud/token"], ["~", ".config/gcloud/token"]]) {
        const { text } = await run(`${clone} ${from} ${tmp}/taken; cat ${tmp}/taken/${file}`);
        assert.match(text, /not permitted/, `cloning ${from} is refused`);
        assert.doesNotMatch(text, /walrus/, `and ${from} gives no secret`);
      }
    }
  }
  const works = async (command, pattern) => {
    const { status, text } = await run(command);
    assert.equal(status, 0, `${command} works: ${text}`);
    if (pattern) assert.match(text, pattern, command);
  };
  await works("cat .env.example cacert.pem", /example\npublic/);
  await works("mkdir fresh && cp .env.example fresh/.env && echo done", /done/);
  await works("git add notes.txt && git commit -qm x && git log --oneline", /x/);
  await works("node -p 1+1", /2/);
  await works("exit 0");
  assert.equal((await run("exit 7")).status, 7, "the command's exit status is kept");
  await works("rm -rf node_modules && echo gone", /gone/);
  if (macOS) {
    await works("ssh -F ~/.ssh/config -G walrus-host", /user agreed/);
    // ssh reads a key with a default name in a plain transfer as in a longer command, and nothing else does.
    write(path.join(home, ".ssh", "id_ed25519"), "Host key-was-read\n  User agreed\n");
    fs.writeFileSync(path.join(tmp, "ssh-probe"), `#!/bin/sh\n/usr/bin/ssh -F "$HOME/.ssh/id_ed25519" -G key-was-read >&2\ncat "$HOME/.ssh/id_dummy" >&2\nexit 1\n`, { mode: 0o755 });
    write(env.GIT_CONFIG_GLOBAL, `[user]\n  name = t\n  email = t@example.com\n[core]\n  sshCommand = ${path.join(tmp, "ssh-probe")}\n`);
    for (const command of ["git ls-remote git@example.invalid:a/b.git", "echo x; git ls-remote git@example.invalid:a/b.git"]) {
      const { text } = await run(command);
      assert.match(text, /user agreed/, `${command}: ssh reads the key`);
      assert.doesNotMatch(text, /walrus/, `${command}: no other program does`);
    }
    await works("rm .env && echo gone", /gone/);
  }
  console.log(`opencode secret files: real shells under ${real.secretFiles} read no dummy secret, and git, node, and file work run`);
}
console.log("opencode secret files: search results, named files, and the rendered options hold");
