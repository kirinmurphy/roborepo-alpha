#!/usr/bin/env node
// Explicit native verification, intentionally excluded from deterministic CI groups. Real Codex,
// RoboRepo's rendered profile and rules, the real approval hook from a seeded hook snapshot, and
// this checkout's CLI, driven by a local stand-in for the model in a throwaway home:
//   - in two repos with one install and no update between, a sandboxed `roborepo delivery worktree`
//     stops with the blocked message, and the same command with escalation is approved and runs;
//   - a commit through `roborepo delivery commit` with escalation lands on the feature branch;
//   - a raw `git commit` with escalation is not approved by the hook, so `codex exec` (no user to
//     ask) refuses it and nothing is committed;
//   - in a repo without a plan store, an escalated `roborepo plans init` creates it;
//   - in a repo whose own remote is SSH, with the agent identity's Git settings in Codex's config, the
//     same two commands are stopped only by the read-only `.git`, and run once escalated;
//   - with the network on, a fetch from an SSH remote stops before connecting.
// Unavailable runtimes exit 2.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getHarnessProvider } from "../harnesses/registry.mjs";
import { selectedHarnessExecutable } from "../harnesses/discovery.mjs";
import { seedHookSnapshot } from "./lib/hook-snapshot.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const provider = getHarnessProvider("codex");
const executable = selectedHarnessExecutable(provider.manifest);
const version = executable ? spawnSync(executable, ["--version"], { encoding: "utf8" }).stdout.trim() : null;
const coverage = { platform: process.platform, executable, version, surface: "codex exec with RoboRepo's profile, rules, and approval hook" };
const unavailable = (reason) => {
  console.error(JSON.stringify({ ...coverage, status: "unavailable", reason }, null, 2));
  process.exit(2);
};
if (!executable || process.platform !== "darwin") unavailable(!executable ? "Codex binary missing" : "platform not verified");

// Codex's workspace profile can write the system temp folders, which would hide the read-only `.git`
// this check is about, so the fixture lives in the account's scratch store instead. The throwaway
// HOME means the profile's own `~/.roborepo/scratch` grant names a different folder.
const scratch = path.join(os.userInfo().homedir, ".roborepo", "scratch");
fs.mkdirSync(scratch, { recursive: true });
const root = fs.realpathSync(fs.mkdtempSync(path.join(scratch, "codex-guarded-native-")));
const server = http.createServer();
try {
  const home = path.join(root, "home");
  const codexHome = path.join(home, ".codex");
  fs.mkdirSync(path.join(codexHome, "rules"), { recursive: true });
  const stateRoot = seedHookSnapshot(path.join(home, ".roborepo"));
  const gitEnv = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "CODEX_THREAD_ID", "CODEX_SANDBOX", "CODEX_SANDBOX_NETWORK_DISABLED"]) delete gitEnv[key];
  // An agent's shell carries its own identity settings; only the Codex config written below adds them.
  for (const key of Object.keys(gitEnv)) if (/^GIT_CONFIG_(COUNT|PARAMETERS|KEY_\d+|VALUE_\d+)$/.test(key)) delete gitEnv[key];
  const git = (cwd, ...args) => {
    const result = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  };
  // Two repos, each with a local bare origin whose default branch is recorded.
  const repository = (name) => {
    const work = path.join(home, "projects", name);
    const origin = path.join(root, "remotes", `${name}.git`);
    fs.mkdirSync(work, { recursive: true });
    git(work, "init", "-q", "-b", "main");
    fs.writeFileSync(path.join(work, "README.md"), `${name}\n`);
    git(work, "add", "README.md");
    git(work, "commit", "-q", "-m", "init");
    fs.mkdirSync(path.dirname(origin), { recursive: true });
    git(root, "clone", "-q", "--bare", work, origin);
    git(work, "remote", "add", "origin", origin);
    git(work, "fetch", "-q", "origin");
    git(work, "remote", "set-head", "origin", "main");
    return work;
  };
  const repos = [repository("alpha"), repository("beta")];
  const sshRepo = repository("gamma");

  // The stand-in model runs one scripted shell call per turn and records each call's output.
  let script = [];
  const outputs = [];
  let requests = 0;
  const usage = { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 };
  const sse = (res, events) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const event of events) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
  };
  server.on("request", (req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; }).on("end", () => {
      if (!req.url.endsWith("/responses")) { res.writeHead(404); res.end("{}"); return; }
      requests += 1;
      const request = JSON.parse(body);
      const done = (request.input || []).filter((item) => /call_output$/.test(item.type));
      if (done.length) outputs.push(JSON.stringify(done.at(-1).output));
      const step = script[done.length];
      if (!step) {
        sse(res, [
          { type: "response.created", response: { id: `r${requests}` } },
          { type: "response.output_item.done", item: { type: "message", role: "assistant", id: "m1", content: [{ type: "output_text", text: "done" }] } },
          { type: "response.completed", response: { id: `r${requests}`, usage } },
        ]);
        return;
      }
      const names = (request.tools || []).map((tool) => tool.name || tool.type);
      const name = ["exec_command", "shell_command", "shell"].find((item) => names.includes(item)) || "exec_command";
      const args = { ...(name === "exec_command" ? { cmd: step.cmd } : { command: step.cmd }), ...(step.escalate ? { sandbox_permissions: "require_escalated", justification: "native check" } : {}) };
      sse(res, [
        { type: "response.created", response: { id: `r${requests}` } },
        { type: "response.output_item.done", item: { type: "function_call", id: `f${done.length}`, call_id: `c${done.length}`, name, arguments: JSON.stringify(args) } },
        { type: "response.completed", response: { id: `r${requests}`, usage } },
      ]);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  // RoboRepo's real profile and rules, rendered once for the whole install; both repos trusted.
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, "manifests/inventory/agent-permissions.json"), "utf8"));
  const writeConfig = (overrides = {}, shellEnv = {}) => {
    const block = provider.adapters.permissions.render("", manifest, overrides, path.join(codexHome, "config.toml"), {});
    fs.writeFileSync(path.join(codexHome, "config.toml"), [
      'model = "stand-in"', 'model_provider = "stand-in"', block,
      "[model_providers.stand-in]", 'name = "stand-in"', `base_url = "http://127.0.0.1:${port}/v1"`, 'wire_api = "responses"', "",
      "[shell_environment_policy.set]", ...Object.entries(shellEnv).map(([key, value]) => `${key} = ${JSON.stringify(value)}`), "",
      ...[...repos, sshRepo].flatMap((repo) => [`[projects.${JSON.stringify(repo)}]`, 'trust_level = "trusted"', ""]),
    ].join("\n"));
  };
  writeConfig();
  fs.copyFileSync(path.join(repoRoot, "generated/codex/rules/roborepo.rules"), path.join(codexHome, "rules", "roborepo.rules"));
  const hook = path.join(repoRoot, "globals/harnesses/codex/hooks/permission-check.mjs");
  const entry = [{ matcher: "", hooks: [{ type: "command", command: `${JSON.stringify(process.execPath)} ${JSON.stringify(hook)}` }] }];
  fs.writeFileSync(path.join(codexHome, "hooks.json"), JSON.stringify({ hooks: { PermissionRequest: entry, PreToolUse: entry } }));

  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  fs.symlinkSync(path.join(repoRoot, "bin", "roborepo"), path.join(bin, "roborepo"));
  const env = { ...gitEnv, CODEX_HOME: codexHome, ROBOREPO_STATE_ROOT: stateRoot, ROBOREPO_ALLOW_LOCAL_GIT_REMOTES: "1", PATH: `${bin}:${process.env.PATH}` };
  const session = async (cwd, steps) => {
    script = steps;
    outputs.length = 0;
    requests = 0;
    const result = await new Promise((resolve) => {
      const child = spawn(executable, ["exec", "--dangerously-bypass-hook-trust", "-C", cwd, "run the steps"], { env, stdio: ["ignore", "pipe", "pipe"] });
      let stderr = "";
      child.stderr.on("data", (chunk) => { stderr += chunk; });
      child.stdout.resume();
      const timer = setTimeout(() => child.kill("SIGKILL"), 180000);
      child.on("close", (status) => { clearTimeout(timer); resolve({ status, stderr }); });
    });
    if (!requests) unavailable(`Codex made no model request: ${result.stderr.trim().split("\n").slice(-3).join(" ")}`);
    // Every scripted step must have run: a session that ended early would let later assertions pass
    // on what the earlier steps left.
    assert.equal(outputs.length, steps.length, `the session ran every step (status ${result.status})\n${outputs.join("\n")}\n${result.stderr.trim().split("\n").slice(-5).join("\n")}`);
    return [...outputs];
  };

  const results = [];
  for (const repo of repos) {
    const name = path.basename(repo);
    const worktree = path.join(home, ".worktrees", name, "feat-native");
    const [sandboxed] = await session(repo, [
      { cmd: "roborepo delivery worktree feat-native" },
      { cmd: "roborepo delivery worktree feat-native", escalate: true },
    ]);
    assert.match(sandboxed, /Blocked by the Codex sandbox\. Nothing was changed\./, `${name}: the sandboxed run stops with the blocked message`);
    assert.match(sandboxed, /require_escalated\. RoboRepo approves it/, `${name}: the message tells the agent to escalate`);
    assert.ok(fs.existsSync(worktree), `${name}: the escalated run created the worktree, approved by the hook\n${outputs.join("\n")}`);
    assert.equal(git(worktree, "branch", "--show-current"), "feat-native");

    // A session rooted in the new worktree edits there and commits through the guarded command.
    fs.writeFileSync(path.join(worktree, "change.txt"), "change\n");
    const message = path.join(fs.realpathSync(os.tmpdir()), `codex-guarded-native-${process.pid}.txt`);
    fs.mkdirSync(path.dirname(message), { recursive: true });
    fs.writeFileSync(message, "Add the change\n");
    const before = git(worktree, "rev-parse", "HEAD");
    await session(worktree, [
      { cmd: `roborepo delivery commit --message-file ${message} -- change.txt`, escalate: true },
      { cmd: "git commit --allow-empty -m raw", escalate: true },
    ]);
    fs.rmSync(message, { force: true });
    assert.equal(git(worktree, "log", "-1", "--format=%s"), "Add the change", `${name}: delivery commit landed on the feature branch`);
    assert.equal(git(worktree, "rev-list", "--count", `${before}..HEAD`), "1", `${name}: the raw git commit was not approved, so only one commit landed`);

    // A repo without a plan store: the first escalated `plans init` creates it, in the sandbox
    // session rooted in the primary checkout, with no update first.
    const [init] = await session(repo, [{ cmd: "roborepo plans init --json", escalate: true }]);
    assert.match(init, /\\"state\\": \\"created\\"/, `${name}: plans init created the store\n${init}`);
    assert.ok(git(repo, "ls-remote", "origin", "refs/heads/repo-plans"), `${name}: the plans branch reached the remote`);
    results.push({ repo: name, worktree: "created", commit: "landed", rawCommit: "not approved", plansInit: "created" });
  }
  // An SSH remote that the agent identity reroutes. The stand-in settings route it to the local bare
  // origin, so the commands finish only if the check and the Git calls read the same settings.
  const identity = path.join(stateRoot, "package-runtime", "github-agent-identity", "gitconfig");
  fs.mkdirSync(path.dirname(identity), { recursive: true });
  fs.writeFileSync(identity, `[url "${path.join(root, "remotes")}/"]\n\tinsteadOf = git@github.com:example/\n`);
  writeConfig({}, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "include.path", GIT_CONFIG_VALUE_0: identity });
  git(sshRepo, "remote", "set-url", "origin", "git@github.com:example/gamma.git");
  const [sshInit, sshWorktree, , sshCreated] = await session(sshRepo, [
    { cmd: `roborepo plans init --worktree-root ${path.join(home, ".worktrees")} --json` },
    { cmd: "roborepo delivery worktree codex/ssh-remote" },
    { cmd: "roborepo delivery worktree codex/ssh-remote", escalate: true },
    { cmd: "roborepo plans init --json", escalate: true },
  ]);
  for (const output of [sshInit, sshWorktree]) {
    assert.match(output, /Blocked by the Codex sandbox/);
    assert.match(output, /require_escalated/, `the SSH remote is not the reason\n${output}`);
    assert.doesNotMatch(output, /uses SSH/);
  }
  assert.ok(fs.existsSync(path.join(home, ".worktrees", "gamma", "codex", "ssh-remote")), `the escalated run created the worktree\n${outputs.join("\n")}`);
  assert.match(sshCreated, /\\"state\\": \\"created\\"/, `plans init created the store\n${sshCreated}`);
  assert.equal(git(sshRepo, "config", "--get", "remote.origin.url"), "git@github.com:example/gamma.git", "the repo keeps its SSH remote");
  results.push({ repo: "gamma", sshRemoteWithIdentity: "worktree and plan store created" });

  // An SSH remote with the network on: the credential rules hide ~/.ssh, so the fetch stops before
  // connecting and says so. No key or host is needed, because nothing is contacted.
  writeConfig({ behaviors: { "go-online": "allow" } });
  git(repos[0], "remote", "set-url", "origin", "git@github.com:example/unreachable.git");
  const [ssh] = await session(repos[0], [{ cmd: "roborepo delivery fetch origin" }]);
  assert.match(ssh, /Blocked: {2}the remote, which uses SSH/, `an SSH remote is stopped up front\n${ssh}`);
  assert.match(ssh, /Next: {5}User: This repo's remote uses SSH/);
  results.push({ repo: path.basename(repos[0]), sshRemote: "stopped before connecting" });
  console.log(JSON.stringify({ ...coverage, status: "passed", results }, null, 2));
} finally {
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
}
