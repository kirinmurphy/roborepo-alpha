#!/usr/bin/env node
// Conformance check for the in-process bridge (globals/system/safeguards/bridge.mjs) against a stub
// host: a harness whose hooks are code modules hands the bridge its own events. The bridge must
// allow only what the core allows, and deny whenever the core cannot answer: a child that crashes,
// one that hangs past the time limit, and an event the bridge cannot read.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const safeguards = path.join(repoRoot, "globals/system/safeguards");
const { bridgeDecision, runNodeScript } = await import(pathToFileURL(path.join(safeguards, "bridge.mjs")).href);

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-safeguard-bridge-")));
const gitEnv = {
  GIT_CONFIG_GLOBAL: path.join(tmp, "gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
};
fs.writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, "");
// The child inherits this process's environment, as a host's child would.
Object.assign(process.env, gitEnv, { ROBOREPO_STATE_ROOT: path.join(tmp, "state"), ROBOREPO_TEMP_ROOTS: path.join(tmp, "scratch") });
// Repository-selecting Git variables from the caller (a hook, an alternate index) would point the
// fixture's git at another repository or index.
for (const name of ["GIT_CONFIG_COUNT", "GH_CONFIG_DIR", "GH_TOKEN", "GITHUB_TOKEN", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_NAMESPACE", "GIT_PREFIX"]) delete process.env[name];

function gitOk(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: process.env });
  assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
}
const remote = path.join(tmp, "remote.git");
const work = path.join(tmp, "work");
gitOk(tmp, "init", "-q", "--bare", "-b", "main", remote);
gitOk(tmp, "init", "-q", "-b", "main", work);
gitOk(work, "commit", "-q", "--allow-empty", "-m", "init");
gitOk(work, "remote", "add", "origin", remote);
gitOk(work, "push", "-q", "origin", "main");
gitOk(work, "remote", "set-head", "origin", "main");
// The guard refuses a push into a folder on this machine, whose receiving hooks would run, so
// origin gets a hosted address once the fixtures' real transfers are done. The guard reads only the
// remote-tracking refs, never the remote itself.
gitOk(work, "remote", "set-url", "origin", "https://example.invalid/remote.git");
gitOk(work, "switch", "-q", "-c", "feat");

// The stub host: events are { tool, args }, and the host's plugin bridge maps them to requests.
function toRequest(event) {
  if (typeof event?.tool !== "string") throw new Error("event has no tool");
  if (event.tool === "bash") return { kind: "shell", command: event.args.command, cwd: work, sandboxBypassRequested: false };
  if (event.tool === "write") return { kind: "file-write", filePath: event.args.filePath, cwd: work };
  return null;
}
const options = (overrides = {}) => ({
  toRequest,
  context: {
    gitHooksDir: path.join(repoRoot, "globals/system/git-hooks"),
    backstopWired: true,
    shellIdentity: "none",
    temporaryLocationsFor: "stub",
    harnessHomes: [],
  },
  harness: "Stub Host",
  acceptsAsk: true,
  timeLimitMs: 5000,
  ...overrides,
});
const bash = (command) => ({ tool: "bash", args: { command } });

// A safeguards folder whose push guard is replaced, to stand in for a broken core.
function brokenCore(name, pushGuard) {
  const dir = path.join(tmp, name);
  fs.cpSync(safeguards, dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "push-guard.mjs"), pushGuard);
  return dir;
}

try {
  // The bridge allows only what the core allows.
  assert.equal((await bridgeDecision(bash("git push origin feat"), options()))?.decision, "allow", "a verified push is allowed");
  assert.equal((await bridgeDecision(bash("git push origin main"), options()))?.decision, "deny", "a protected push is denied");
  assert.equal((await bridgeDecision(bash("git push --all origin"), options()))?.decision, "ask", "an unverifiable push asks");
  assert.equal(await bridgeDecision(bash("ls"), options()), null, "a command the core defers is left to the host");
  assert.equal(await bridgeDecision({ tool: "read", args: {} }, options()), null, "an event RoboRepo does not judge is left to the host");
  assert.equal((await bridgeDecision({ tool: "write", args: { filePath: path.join(work, "a.txt") } }, options()))?.decision, "allow", "a write in the checkout is allowed");
  // A host that cannot ask gets a deny for the core's ask, and the reason says why.
  const noAsk = await bridgeDecision(bash("git push --all origin"), options({ acceptsAsk: false }));
  assert.equal(noAsk.decision, "deny", "an ask becomes a deny where the host cannot ask");
  assert.match(noAsk.reason, /Stub Host cannot ask you to confirm it/, "the deny names the host");
  // Without a wired backstop the core never verifies a push.
  assert.equal((await bridgeDecision(bash("git push origin feat"), options({ context: { ...options().context, backstopWired: false } })))?.decision, "ask", "an unwired backstop asks");

  // Every failure denies.
  const malformed = await bridgeDecision({ nonsense: true }, options());
  assert.equal(malformed.decision, "deny", "an event the bridge cannot read is denied");
  assert.match(malformed.reason, /^roborepo: could not read this Stub Host event/, "the reason names RoboRepo");
  const symbolThrown = await bridgeDecision(bash("x"), options({ toRequest: () => { throw Symbol("odd"); } }));
  assert.equal(symbolThrown.decision, "deny", "a thrown value a template string cannot format still denies");
  const crashed = await bridgeDecision(bash("git push origin feat"), options({ coreDir: brokenCore("crash", "export function decideShellRequest() { process.exit(3) }\nexport function environmentShellsActAsBot() { return false }\n") }));
  assert.equal(crashed.decision, "deny", "a core that crashes is denied");
  assert.match(crashed.reason, /exited with 3/, "the reason says the core exited");
  const thrown = await bridgeDecision(bash("git push origin feat"), options({ coreDir: brokenCore("throw", "throw new Error('broken')\n") }));
  assert.equal(thrown.decision, "deny", "a core that throws on load is denied");
  const silent = await bridgeDecision(bash("git push origin feat"), options({ coreDir: brokenCore("silent", "export function decideShellRequest() { return { decision: 'maybe' } }\nexport function environmentShellsActAsBot() { return false }\n") }));
  assert.equal(silent.decision, "deny", "a core with no readable decision is denied");
  const started = Date.now();
  const hung = await bridgeDecision(bash("git push origin feat"), options({ timeLimitMs: 300, coreDir: brokenCore("hang", "export function decideShellRequest() { for (;;) {} }\nexport function environmentShellsActAsBot() { return false }\n") }));
  assert.equal(hung.decision, "deny", "a core that hangs past the limit is denied");
  if (process.platform !== "win32") {
    // A core waiting on a subprocess (as it waits on git) takes that subprocess down with it.
    const pidFile = path.join(tmp, "waited-on.pid");
    const waiting = await bridgeDecision(bash("git push origin feat"), options({ timeLimitMs: 1000, coreDir: brokenCore("waits", `import { execFileSync } from 'node:child_process'\nexport function decideShellRequest() { execFileSync('/bin/sh', ['-c', 'echo $$ > ${pidFile}; exec sleep 30']) }\nexport function environmentShellsActAsBot() { return false }\n`) }));
    assert.equal(waiting.decision, "deny", "a core waiting on a subprocess past the limit is denied");
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    await new Promise((done) => setTimeout(done, 200));
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }, "the subprocess the core waited on is stopped with it");
  }
  assert.match(hung.reason, /ran past its 300 ms limit/, "the reason names the limit");
  assert.ok(Date.now() - started < 5000, "the hung core was stopped at its limit");
  const missing = await bridgeDecision(bash("git push origin feat"), options({ coreDir: path.join(tmp, "no-such-core") }));
  assert.equal(missing.decision, "deny", "a missing core is denied");
  // A request JSON cannot carry denies rather than rejecting.
  const circular = { kind: "shell", command: "git push origin feat", cwd: work };
  circular.self = circular;
  const unserializable = await bridgeDecision(bash("x"), options({ toRequest: () => circular }));
  assert.equal(unserializable.decision, "deny", "a request that cannot be serialized is denied");
  // A relative file path resolves against the request's cwd, not the host's folder.
  const relative = await bridgeDecision({ tool: "write", args: {} }, options({ toRequest: () => ({ kind: "file-write", filePath: "notes.txt", cwd: work }) }));
  assert.equal(relative?.decision, "allow", "a relative path inside the checkout is judged inside it");
  // The cwd is joined, not resolved, so a `..` after a link leaving the checkout lands outside it.
  fs.mkdirSync(path.join(tmp, "elsewhere", "deep"), { recursive: true });
  fs.symlinkSync(path.join(tmp, "elsewhere", "deep"), path.join(work, "out"));
  const escaped = await bridgeDecision({ tool: "write", args: {} }, options({ toRequest: () => ({ kind: "file-write", filePath: "out/../x.txt", cwd: work }) }));
  assert.equal(escaped, null, "a relative `..` after a link out of the checkout is judged outside it, which this fixture leaves to the host");
  // An empty path is no path: it is left to the host, never judged as the request's folder.
  const empty = await bridgeDecision({ tool: "write", args: {} }, options({ toRequest: () => ({ kind: "file-write", filePath: "", cwd: work }) }));
  assert.equal(empty, null, "an empty file path is left to the host");
  // A path Node refuses outright makes spawn throw synchronously; that denies too, never rejects.
  const unspawnable = await bridgeDecision(bash("git push origin feat"), options({ coreDir: `${tmp}/bad\0path` }));
  assert.equal(unspawnable.decision, "deny", "a core that cannot be started is denied");
  assert.match(unspawnable.reason, /could not start/, "the reason says the core could not start");

  // runNodeScript: any host work that grows with what an agent sends runs in a child, under a limit.
  const script = (name, body) => { const file = path.join(tmp, `${name}.mjs`); fs.writeFileSync(file, body); return file; };
  const echoed = await runNodeScript(script("echo", "import fs from 'node:fs'\nprocess.stdout.write(fs.readFileSync(0, 'utf8'))\n"), { a: [1] }, { name: "the echo" });
  assert.deepEqual(echoed, { output: { a: [1] } }, "the child's JSON comes back as output");
  const spun = await runNodeScript(script("spin", "for (;;) {}\n"), {}, { name: "the spinner", timeLimitMs: 300 });
  assert.match(spun.error, /the spinner ran past its 300 ms limit/, "a child past the limit gives an error naming it");
  assert.match(spun.advice, /split it into simpler commands/, "and says to split the command");
  const garbled = await runNodeScript(script("garble", "process.stdout.write('not json')\n"), {}, { name: "the garbler" });
  assert.match(garbled.error, /the garbler printed no readable answer/, "output that is not JSON is an error");
  const failed = await runNodeScript(script("fail", "process.exit(4)\n"), {}, { name: "the failure" });
  assert.match(failed.error, /exited with 4/, "a non-zero exit is an error");

  // `env` reaches the child: the core reads the bot identity from the agent shell's variables the
  // host passes, not from the host's own environment.
  const stateRoot = process.env.ROBOREPO_STATE_ROOT;
  fs.mkdirSync(path.join(stateRoot, "package-runtime", "github-agent-identity"), { recursive: true });
  fs.writeFileSync(path.join(stateRoot, "package-runtime", "github-agent-identity", "gitconfig"), "");
  const botDir = path.join(stateRoot, "github-agent", "gh");
  const asBot = options({ context: { ...options().context, shellIdentity: "environment" } });
  const ghApi = bash("gh api repos/o/r/issues");
  assert.equal((await bridgeDecision(ghApi, asBot))?.decision, "deny", "without the identity in the shell's variables, gh api is refused");
  assert.equal(await bridgeDecision(ghApi, { ...asBot, env: { GH_CONFIG_DIR: botDir } }), null, "GH_CONFIG_DIR passed only through env makes the core treat the shell as the bot");
  process.env.GH_TOKEN = "host-token";
  try {
    assert.equal((await bridgeDecision(ghApi, { ...asBot, env: { GH_CONFIG_DIR: botDir } }))?.decision, "deny", "a host token the shell inherits keeps the shell acting as its owner");
    assert.equal(await bridgeDecision(ghApi, { ...asBot, env: { GH_CONFIG_DIR: botDir, GH_TOKEN: "" } }), null, "a token the shell clears through env reads as unset");
  } finally {
    delete process.env.GH_TOKEN;
  }

  // A harness home outside the home folder's top level (~/.config/opencode) is guarded as itself,
  // not as ~/opencode: a temporary location inside it is ignored, and a write there defers.
  const fakeHome = path.join(tmp, "home");
  const opencodeHome = path.join(fakeHome, ".config", "opencode");
  fs.mkdirSync(path.join(opencodeHome, "tmp"), { recursive: true });
  fs.mkdirSync(path.join(fakeHome, "scratchy"), { recursive: true });
  const snapshot = path.join(stateRoot, "hook-snapshot", "manifests", "inventory");
  fs.mkdirSync(snapshot, { recursive: true });
  fs.writeFileSync(path.join(snapshot, "agent-permissions.json"), JSON.stringify({
    behaviors: ["repo-write-boundary", "read-files", "write-files", "read-scope", "write-scope"].map((id) => ({ id, bucket: id === "repo-write-boundary" ? "ask" : "allow" })),
    temporaryLocations: [{ id: "t", harnesses: ["stub"], paths: ["~/.config/opencode/tmp", "~/scratchy"] }],
  }));
  const homed = (overrides = {}) => options({ env: { HOME: fakeHome, TMPDIR: path.join(tmp, "system-tmp"), ROBOREPO_TEMP_ROOTS: "" }, context: { ...options().context, harnessHomes: [opencodeHome] }, ...overrides });
  const unsandboxedDelete = (target) => ({ tool: "bash", args: { command: `rm ${target}` } });
  const unsandboxedRequest = (event) => ({ kind: "shell", command: event.args.command, cwd: work, sandboxBypassRequested: true });
  assert.equal((await bridgeDecision(unsandboxedDelete(path.join(opencodeHome, "tmp", "x")), homed({ toRequest: unsandboxedRequest })))?.decision, "ask", "a temporary location inside a nested harness home is not temporary to the push guard");
  assert.equal(await bridgeDecision(unsandboxedDelete(path.join(fakeHome, "scratchy", "x")), homed({ toRequest: unsandboxedRequest })), null, "an ordinary temporary location still is");
  const inWork = unsandboxedDelete(path.join(work, "a.txt"));
  assert.equal((await bridgeDecision(inWork, homed({ toRequest: unsandboxedRequest })))?.decision, "ask", "a request that names no session folder asks about a delete in its checkout");
  assert.equal((await bridgeDecision(inWork, homed({ toRequest: (event) => ({ ...unsandboxedRequest(event), sessionCwd: work }) })))?.decision, "deny", "one that does is sent back to the sandbox");
  const writeTo = (filePath) => ({ tool: "write", args: { filePath } });
  assert.equal(await bridgeDecision(writeTo(path.join(opencodeHome, "tmp", "x")), homed()), null, "a write inside a nested harness home defers, never allowed as temporary");
  assert.equal((await bridgeDecision(writeTo(path.join(fakeHome, "scratchy", "x")), homed()))?.decision, "allow", "a write to an ordinary temporary location is allowed");

  console.log("safeguard bridge: allows only what the core allows, denies on a crash, a hang, a missing core, and an unreadable event, and reads the shell environment the host passes");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
