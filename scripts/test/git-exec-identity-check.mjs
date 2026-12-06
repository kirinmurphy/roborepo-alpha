// runGitProcess drops GIT_CONFIG_* env by default. `keepAgentGitConfig` keeps only the pairs RoboRepo
// renders into agent shells (core.hooksPath, and include.path naming the agent identity's gitconfig),
// renumbered; the wrapper's own hooksPath override still wins over a pair that sets it.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { agentGitConfigPaths, defaultRunGit, defaultRunGitSync, isLocalGitRemote, runGitProcess, runGitProcessSync } from "../../modules/repositories/git-exec.mjs";
import { githubProvider } from "../../modules/forge/providers/github/index.mjs";
import { collectGitContext } from "../../modules/developer-runtime/git.mjs";
import { fakeManifest, fakeProvider } from "./fixtures/forge-fake-provider/index.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-git-identity-"));
const home = path.join(root, "home");
fs.mkdirSync(home);
const saved = { ...process.env };

const AGENT_GITCONFIG = path.join("package-runtime", "github-agent-identity", "gitconfig");

function setPairs(pairs) {
  for (const key of Object.keys(process.env)) {
    if (/^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+)$/.test(key)) delete process.env[key];
  }
  process.env.GIT_CONFIG_COUNT = String(pairs.length);
  pairs.forEach(([key, value], i) => {
    process.env[`GIT_CONFIG_KEY_${i}`] = key;
    process.env[`GIT_CONFIG_VALUE_${i}`] = value;
  });
}

try {
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  process.env.HOME = home;
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  const stateRoot = path.join(root, "state");
  process.env.ROBOREPO_STATE_ROOT = stateRoot;
  runGitProcessSync(repo, ["init", "-q"]);

  // The identity's gitconfig, at the rendered `~/.roborepo/...` path and under the state root.
  for (const base of [path.join(home, ".roborepo"), stateRoot]) {
    fs.mkdirSync(path.join(base, path.dirname(AGENT_GITCONFIG)), { recursive: true });
    fs.writeFileSync(path.join(base, AGENT_GITCONFIG), "[roborepo]\n\tincluded = 1\n");
  }
  const otherInclude = path.join(root, "other.gitconfig");
  fs.writeFileSync(otherInclude, "[roborepo]\n\tother = 1\n");

  const get = (key, options) => runGitProcess(repo, ["config", "--get", key], options);
  const getSync = (key, options) => runGitProcessSync(repo, ["config", "--get", key], options);
  const keep = { keepAgentGitConfig: true };

  // An unrecognized pair sits between the allowed ones, so the kept pairs must be renumbered.
  setPairs([
    ["core.sshCommand", "ssh -i /tmp/key"],
    ["core.hooksPath", path.join(root, "agent-hooks")],
    ["credential.helper", "store"],
    ["include.path", "~/.roborepo/package-runtime/github-agent-identity/gitconfig"],
    ["include.path", otherInclude],
    ["roborepo.test", "1"],
  ]);

  assert.equal((await get("roborepo.included")).ok, false, "the default strips the GIT_CONFIG_* pairs");
  assert.equal(getSync("roborepo.included").ok, false, "the sync default strips the pairs");

  assert.equal((await get("roborepo.included", keep)).stdout.trim(), "1", "the rendered include.path pair survives");
  assert.equal(getSync("roborepo.included", keep).stdout.trim(), "1");
  assert.equal((await get("core.sshCommand", keep)).ok, false, "a core.sshCommand pair is dropped even with the option");
  assert.equal((await get("credential.helper", keep)).ok, false, "a credential.helper pair is dropped even with the option");
  assert.equal(getSync("credential.helper", keep).ok, false);
  assert.equal((await get("roborepo.other", keep)).ok, false, "include.path naming another file is dropped");
  assert.equal((await get("roborepo.test", keep)).ok, false, "any other pair is dropped");

  // core.hooksPath survives as a pair, but the wrapper's `-c core.hooksPath=/dev/null` outranks it.
  assert.equal((await get("core.hooksPath")).stdout.trim(), "/dev/null");
  assert.equal((await get("core.hooksPath", keep)).stdout.trim(), "/dev/null", "-c core.hooksPath=/dev/null outranks the env pair");
  assert.equal(getSync("core.hooksPath", keep).stdout.trim(), "/dev/null");
  const origins = (await runGitProcess(repo, ["config", "--show-origin", "--get-all", "core.hooksPath"], keep)).stdout;
  assert.match(origins, /agent-hooks/, "the core.hooksPath pair is kept");

  // The include.path pair expanded under the state root is accepted too.
  setPairs([["include.path", path.join(stateRoot, AGENT_GITCONFIG)]]);
  assert.equal((await get("roborepo.included", keep)).stdout.trim(), "1", "the expanded state-root path is accepted");
  // A relative state root names the same absolute file the CLI renders.
  process.env.ROBOREPO_STATE_ROOT = path.relative(process.cwd(), stateRoot);
  assert.equal((await get("roborepo.included", keep)).stdout.trim(), "1", "a relative state root still accepts the absolute include");
  process.env.ROBOREPO_STATE_ROOT = stateRoot;

  // An inherited count far past the pairs that exist must not stall the call before Git starts.
  process.env.GIT_CONFIG_COUNT = "999999999999";
  const started = Date.now();
  assert.equal((await get("roborepo.included", keep)).stdout.trim(), "1", "an oversized count still keeps the pair");
  assert.ok(Date.now() - started < 5000, "an oversized count is bounded by the pairs that exist");
  setPairs([["include.path", path.join(stateRoot, AGENT_GITCONFIG)]]);

  // GIT_CONFIG_PARAMETERS stays stripped even with the option, except the settings a sandbox sets
  // so Git can use its proxy (as the Claude sandbox does), in either quoting form Git writes.
  process.env.GIT_CONFIG_PARAMETERS = "'roborepo.params'='1'";
  assert.equal((await get("roborepo.params", keep)).ok, false);
  process.env.GIT_CONFIG_PARAMETERS = [
    "'http.proxyAuthMethod=basic'",
    "'credential.http://127.0.0.1:52569.helper='",
    "'roborepo.params=1'",
    "'credential.helper=store'",
    "'http.https://example.com.proxy'='http://it'\\''s'",
  ].join(" ");
  assert.equal((await get("http.proxyAuthMethod")).ok, false, "the default strips the sandbox's proxy settings too");
  assert.equal((await get("http.proxyAuthMethod", keep)).stdout.trim(), "basic", "the sandbox's proxy auth method is kept");
  assert.equal(getSync("http.proxyAuthMethod", keep).stdout.trim(), "basic");
  assert.equal((await get("http.https://example.com.proxy", keep)).stdout.trim(), "http://it's", "a URL-scoped proxy with a quote survives");
  const helpers = (await runGitProcess(repo, ["config", "--get-regexp", "^credential\\."], keep)).stdout;
  assert.match(helpers, /^credential\.http:\/\/127\.0\.0\.1:52569\.helper ?$/m, "the empty helper reset for the proxy is kept");
  assert.doesNotMatch(helpers, /store/, "a credential helper is never added");
  assert.equal((await get("roborepo.params", keep)).ok, false, "any other parameter is dropped");
  // Git writes `!` as '\!' in the parameters it passes to child processes; read them from Git itself.
  const gitWritten = runGitProcessSync(repo, [
    "-c", "alias.params=!printenv GIT_CONFIG_PARAMETERS",
    "-c", "http.https://p.example.proxy=http://u!p@proxy",
    "params",
  ]).stdout.trim();
  assert.match(gitWritten, /\\!/, "Git escapes the exclamation mark");
  process.env.GIT_CONFIG_PARAMETERS = gitWritten;
  assert.equal((await get("http.https://p.example.proxy", keep)).stdout.trim(), "http://u!p@proxy", "a proxy with `!` survives");
  // A URL-scoped key whose subsection contains `=` keeps its whole name.
  process.env.GIT_CONFIG_PARAMETERS = "'http.https://a=b@p.example.proxy'='http://proxy'";
  assert.equal((await get("http.https://a=b@p.example.proxy", keep)).stdout.trim(), "http://proxy", "a key with `=` stays whole");
  process.env.GIT_CONFIG_PARAMETERS = "'http.proxyAuthMethod=basic' 'unterminated";
  assert.equal((await get("http.proxyAuthMethod", keep)).ok, false, "a malformed value keeps nothing");
  delete process.env.GIT_CONFIG_PARAMETERS;

  // The kept includes come from every forge provider with an agent account, not from GitHub alone.
  const withFake = agentGitConfigPaths({ manifests: [githubProvider.manifest, fakeProvider.manifest] });
  for (const id of ["github-agent-identity", fakeManifest.agent.packageId]) {
    assert.ok(withFake.has(`~/.roborepo/package-runtime/${id}/gitconfig`), `${id}'s rendered include is kept`);
    assert.ok(withFake.has(path.join(stateRoot, "package-runtime", id, "gitconfig")), `${id}'s include under the state root is kept`);
  }
  assert.ok(![...agentGitConfigPaths()].some((entry) => entry.includes(fakeManifest.agent.packageId)), "the shipped list has no fake provider");

  // --- A repository's own config never makes these calls run a program ----------------------------
  //
  // Every program-running key below is set in the repository's local config, a file it includes, or
  // its worktree config, and points at a probe that records that it ran. Plain Git runs the probes;
  // the runner must not.
  {
    setPairs([]);
    const markers = path.join(root, "markers");
    fs.mkdirSync(markers);
    const ran = () => fs.readdirSync(markers).sort();
    const reset = () => { for (const name of ran()) fs.rmSync(path.join(markers, name)); };
    const script = (name, body) => {
      const file = path.join(root, name);
      fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
      return file;
    };
    // Records its first argument, then passes its input through, as a filter must.
    const probe = script("probe.sh", `: > "${markers}/$1"\nshift\nexec cat "$@"`);
    const gpgProbe = script("gpg-probe.sh", `: > "${markers}/gpg"\nexit 1`);
    // Stands in for gpg when the fixture creates its signed commit.
    const signer = script("signer.sh", `cat > /dev/null\nprintf '\\n[GNUPG:] SIG_CREATED \\n' >&2\nprintf -- '-----BEGIN PGP SIGNATURE-----\\n\\nfixture\\n-----END PGP SIGNATURE-----\\n'`);
    Object.assign(process.env, { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" });
    const plain = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" });
    const ok = (cwd, ...args) => {
      const result = plain(cwd, ...args);
      assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
      return result.stdout;
    };
    let clock = Date.now() / 1000 + 60;
    // A changed timestamp makes Git re-read the file, which is when it runs a clean filter.
    const touch = (dir, ...files) => { for (const file of files) fs.utimesSync(path.join(dir, file), clock, clock += 60); };

    const work = path.join(root, "programs");
    ok(root, "init", "-q", "-b", "main", work);
    const files = { "a.txt": "one\ntwo\nthree\nfour\nfive\n", "notes.md": "notes\n", "out.log": "log\n", "x.late": "late\n", "y.eq": "eq\n" };
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(work, name), text);
    fs.writeFileSync(path.join(work, ".gitattributes"), "*.txt filter=probe diff=probe merge=probe\n*.md filter=included\n*.log filter=perworktree\n*.late filter=late\n*.eq filter=a=b\n");
    ok(work, "add", ".");
    ok(work, "commit", "-q", "-m", "init");
    ok(work, "switch", "-q", "-c", "side");
    fs.writeFileSync(path.join(work, "a.txt"), "one on side\ntwo\nthree\nfour\nfive\n");
    ok(work, "commit", "-q", "-am", "side");
    ok(work, "switch", "-q", "main");
    fs.writeFileSync(path.join(work, "a.txt"), "one\ntwo\nthree\nfour\nfive on main\n");
    ok(work, "commit", "-q", "-am", "main");
    ok(work, "-c", `gpg.program=${signer}`, "commit", "-q", "-S", "--allow-empty", "-m", "signed");

    const included = path.join(root, "included.gitconfig");
    fs.writeFileSync(included, `[filter "included"]\n\tclean = ${probe} included\n`);
    for (const [key, value] of [
      ["filter.probe.clean", `${probe} clean`],
      ["filter.probe.smudge", `${probe} smudge`],
      ["filter.probe.required", "true"],
      ["filter.a=b.clean", `${probe} equals`],
      ["diff.probe.textconv", `${probe} textconv`],
      ["diff.external", `${probe} extdiff`],
      ["merge.probe.driver", `${probe} merge %A`],
      ["core.fsmonitor", `${probe} fsmonitor`],
      ["gpg.program", gpgProbe],
      ["log.showSignature", "true"],
      ["commit.gpgSign", "true"],
      ["include.path", included],
      ["extensions.worktreeConfig", "true"],
    ]) ok(work, "config", key, value);
    ok(work, "config", "--worktree", "filter.perworktree.clean", `${probe} perworktree`);
    const tracked = Object.keys(files);

    // The fixture is armed: plain Git runs the probes for the same reads.
    touch(work, ...tracked);
    plain(work, "status", "--porcelain");
    for (const name of ["clean", "equals", "fsmonitor", "included", "perworktree"]) assert.ok(ran().includes(name), `plain git status runs the ${name} probe`);
    reset();
    plain(work, "log", "-1");
    assert.deepEqual(ran(), ["gpg"], "plain git log runs a local gpg.program on a signed commit when log.showSignature is set");
    reset();

    touch(work, ...tracked);
    const status = await defaultRunGit(work, ["status", "--porcelain"]);
    assert.equal(status.ok, true, status.error);
    assert.equal(status.stdout, "", "with the filters off, unchanged files read as clean");
    assert.deepEqual(ran(), [], "status runs no filter, fsmonitor, included or worktree-config program");
    touch(work, ...tracked);
    assert.equal(defaultRunGitSync(work, ["status", "--porcelain"]).ok, true);
    assert.deepEqual(ran(), [], "the sync runner is guarded the same way");

    // A file the including config pulls in can change without the config's own timestamp moving.
    fs.appendFileSync(included, `[filter "late"]\n\tclean = ${probe} late\n`);
    touch(work, ...tracked);
    assert.equal((await defaultRunGit(work, ["status", "--porcelain"])).ok, true);
    assert.deepEqual(ran(), [], "a filter added to an included file is neutralized on the next call");

    fs.writeFileSync(path.join(work, "notes.md"), "notes, edited\n");
    fs.writeFileSync(path.join(work, "a.txt"), "one\ntwo\nthree, edited\nfour\nfive on main\n");
    const diff = runGitProcessSync(work, ["diff", "HEAD"]);
    assert.match(diff.stdout, /\+three, edited/, "diff shows the built-in text diff");
    for (const args of [["diff", "--stat", "HEAD"], ["-c", "color.ui=false", "diff", "HEAD"], ["show", "HEAD~1"], ["log", "-p", "-2"], ["log", "-1"]]) {
      assert.equal(runGitProcessSync(work, args).ok, true, `git ${args.join(" ")}`);
    }
    assert.deepEqual(ran(), [], "diff, show and log run no textconv, external diff, or signature program");
    ok(work, "checkout", "-q", "--", "a.txt", "notes.md");
    reset();

    // A merge whose file both sides changed would call the local merge driver, check files out
    // through the smudge filter, and sign the merge commit.
    const merged = runGitProcessSync(work, ["merge", "--no-edit", "side"], { timeoutMs: 30_000 });
    assert.equal(merged.ok, true, `${merged.error}\n${merged.stderr}`);
    assert.equal(fs.readFileSync(path.join(work, "a.txt"), "utf8"), "one on side\ntwo\nthree\nfour\nfive on main\n", "the built-in merge combined both sides");
    assert.equal(runGitProcessSync(work, ["commit", "-q", "--allow-empty", "-m", "unsigned"], { keepAgentGitConfig: true }).ok, true);
    assert.deepEqual(ran(), [], "merge and commit run no merge driver, filter, or signing program");

    // The listing is reused until the repository's config changes; a key added later still counts.
    const later = path.join(root, "later");
    ok(root, "init", "-q", "-b", "main", later);
    fs.writeFileSync(path.join(later, ".gitattributes"), "*.txt filter=probe\n");
    fs.writeFileSync(path.join(later, "a.txt"), "a\n");
    ok(later, "add", ".");
    ok(later, "commit", "-q", "-m", "init");
    assert.equal((await defaultRunGit(later, ["status", "--porcelain"])).ok, true);
    ok(later, "config", "filter.probe.clean", `${probe} clean`);
    touch(later, "a.txt");
    assert.equal((await defaultRunGit(later, ["status", "--porcelain"])).ok, true);
    assert.deepEqual(ran(), [], "a filter added after the first call is neutralized");
    ok(later, "config", "--unset", "filter.probe.clean");

    // Runtime polls every few seconds, so the listing must not be paid on every read: a `git` on
    // PATH that records each call shows one listing for a run of reads, and another only after the
    // repository's config changes.
    {
      const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
      const shimDir = path.join(root, "counting-git");
      const calls = path.join(root, "git-calls.log");
      fs.mkdirSync(shimDir);
      fs.writeFileSync(path.join(shimDir, "git"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${calls}"\nexec "${realGit}" "$@"\n`, { mode: 0o755 });
      const listings = () => fs.readFileSync(calls, "utf8").split("\n").filter((line) => line.includes("config --show-scope")).length;
      const savedPath = process.env.PATH;
      process.env.PATH = `${shimDir}${path.delimiter}${savedPath}`;
      try {
        // Touch the config so the first read below lists it afresh.
        ok(later, "config", "roborepo.probe", "1");
        for (let i = 0; i < 5; i += 1) assert.equal((await defaultRunGit(later, ["status", "--porcelain"])).ok, true);
        assert.equal(listings(), 1, "five reads of an unchanged repository list its config once");
        ok(later, "config", "roborepo.probe", "2");
        assert.equal(defaultRunGitSync(later, ["status", "--porcelain"]).ok, true);
        assert.equal(listings(), 2, "a config change is listed again on the next read");
      } finally {
        process.env.PATH = savedPath;
      }
    }

    // A driver from the developer's global config is theirs, and keeps working (Git LFS lives there).
    const globalConfig = path.join(root, "global.gitconfig");
    fs.writeFileSync(globalConfig, `[filter "probe"]\n\tclean = ${probe} global\n`);
    process.env.GIT_CONFIG_GLOBAL = globalConfig;
    touch(later, "a.txt");
    assert.equal((await defaultRunGit(later, ["status", "--porcelain"])).ok, true);
    assert.deepEqual(ran(), ["global"], "a filter from global config still runs");
    process.env.GIT_CONFIG_GLOBAL = "/dev/null";
    reset();

    // The plan store fetches and pushes through this runner, so the programs a transfer runs are
    // covered too: the upload and receive programs, the ssh command, a proxy command, a credential
    // helper, and `ext::`, a remote URL that is a shell command.
    {
      const bare = path.join(root, "transport.git");
      const transport = path.join(root, "transport");
      ok(root, "init", "-q", "--bare", "-b", "main", bare);
      ok(root, "clone", "-q", bare, transport);
      ok(transport, "commit", "-q", "--allow-empty", "-m", "init");
      ok(transport, "push", "-q", "origin", "HEAD:main");
      const upload = script("upload-probe.sh", `: > "${markers}/uploadpack"\nexec git upload-pack "$@"`);
      const receive = script("receive-probe.sh", `: > "${markers}/receivepack"\nexec git receive-pack "$@"`);
      // Exits at once: Git would otherwise wait on it for a protocol answer.
      const extProbe = script("ext-probe.sh", `: > "${markers}/ext"\nexit 1`);
      for (const [key, value] of [
        ["remote.origin.uploadpack", upload],
        ["remote.origin.receivepack", receive],
        ["core.sshCommand", `${probe} ssh`],
        ["core.gitProxy", `${probe} proxy`],
        ["credential.helper", `!${probe} credential`],
        ["protocol.ext.allow", "always"],
        ["core.alternateRefsCommand", `${probe} alternates`],
        ["remote.shell.url", `ext::${extProbe}`],
      ]) ok(transport, "config", key, value);

      // An alternate object store makes a fetch list the alternate's refs with a configured command.
      fs.writeFileSync(path.join(transport, ".git", "objects", "info", "alternates"), `${path.join(work, ".git", "objects")}\n`);

      // Armed: plain Git runs the local upload program and the alternates command on a fetch, and
      // the ext command on a listing.
      plain(transport, "fetch", "-q", "origin");
      plain(transport, "ls-remote", "shell");
      assert.deepEqual(ran(), ["alternates", "ext", "uploadpack"], "plain git runs the local transport programs");
      reset();

      // RoboRepo's own transfers refuse a local repository: its hooks would run on the receiving
      // side, where nothing here can switch them off. This fixture's origin is one.
      const receiving = path.join(bare, "hooks", "pre-receive");
      fs.writeFileSync(receiving, `#!/bin/sh\n: > "${markers}/pre-receive"\n`, { mode: 0o755 });
      for (const args of [["fetch", "-q", "origin"], ["push", "-q", "origin", "HEAD:main"], ["ls-remote", "origin"], ["pull", "-q", "origin", "main"], ["fetch", "-q", bare], ["push", "-q", `file://${bare}`, "HEAD:main"]]) {
        const refused = runGitProcessSync(transport, args, { timeoutMs: 20_000 });
        assert.equal(refused.ok, false, `git ${args.join(" ")} to a local repository is refused`);
        assert.match(refused.error, /is the local repository .*whose own hooks would run/);
      }
      // A hosted address rewritten to a local one, or a local push address, is refused the same way.
      ok(transport, "remote", "add", "hosted", "https://example.invalid/acme/repo.git");
      ok(transport, "config", `url.${bare}.insteadOf`, "https://example.invalid/acme/repo.git");
      assert.match(runGitProcessSync(transport, ["fetch", "-q", "hosted"]).error, /is the local repository/, "insteadOf to a local path is refused");
      ok(transport, "config", "--unset", `url.${bare}.insteadOf`);
      ok(transport, "config", "remote.hosted.pushurl", bare);
      assert.match(runGitProcessSync(transport, ["push", "-q", "hosted", "HEAD:main"]).error, /is the local repository/, "a local pushurl is refused");
      ok(transport, "remote", "remove", "hosted");
      // A group of remotes is fetched member by member in child processes, which the address
      // check and the upload-program flag do not reach; so is `--all`.
      ok(transport, "remote", "add", "member", bare);
      ok(transport, "remote", "add", "front", "https://example.invalid/acme/repo.git");
      ok(transport, "config", "remote.member.uploadpack", upload);
      ok(transport, "config", "remotes.front", "member");
      for (const args of [["fetch", "-q", "front"], ["-c", "gc.auto=0", "fetch", "--prune", "front"], ["fetch", "-q", "--all"], ["fetch", "--multiple", "front", "member"]]) {
        const refused = runGitProcessSync(transport, args, { timeoutMs: 20_000 });
        assert.equal(refused.ok, false, `git ${args.join(" ")} is refused`);
        assert.match(refused.error, /one named remote at a time/);
      }
      ok(transport, "config", "--unset", "remotes.front");
      for (const name of ["member", "front"]) ok(transport, "remote", "remove", name);
      // A name that is no remote at all is Git's to reject, not a "local repository".
      const unknown = runGitProcessSync(transport, ["fetch", "-q", "no-such-remote"], { timeoutMs: 20_000 });
      assert.equal(unknown.ok, false);
      assert.doesNotMatch(unknown.error, /local repository/, "an unknown remote name fails as Git reports it");
      // But Git resolves a name in more ways than `git remote` lists, and each of these reaches
      // the local repository: a rewrite rule, a folder of that name, and the two legacy files.
      const refusedAsLocal = (label, args = ["push", "backup", "HEAD:refs/heads/main"]) => {
        for (const run of [args, ["fetch", "-q", "backup"]]) {
          const result = runGitProcessSync(transport, run, { timeoutMs: 20_000 });
          assert.equal(result.ok, false, `${label}: git ${run.join(" ")} is refused`);
          assert.match(result.error, /is the local repository/, label);
        }
      };
      ok(transport, "config", `url.${bare}.insteadOf`, "backup");
      refusedAsLocal("an insteadOf rule for a bare name");
      ok(transport, "config", "--unset", `url.${bare}.insteadOf`);
      ok(transport, "clone", "-q", "--bare", bare, path.join(transport, "backup"));
      refusedAsLocal("a folder named like the remote");
      fs.rmSync(path.join(transport, "backup"), { recursive: true });
      ok(transport, "clone", "-q", "--bare", bare, path.join(transport, "backup.git"));
      refusedAsLocal("a folder named like the remote plus .git");
      fs.rmSync(path.join(transport, "backup.git"), { recursive: true });
      fs.mkdirSync(path.join(transport, ".git", "remotes"), { recursive: true });
      fs.writeFileSync(path.join(transport, ".git", "remotes", "backup"), `URL: ${bare}\nPull: refs/heads/*:refs/remotes/backup/*\n`);
      refusedAsLocal("a legacy .git/remotes file");
      fs.rmSync(path.join(transport, ".git", "remotes"), { recursive: true });
      fs.mkdirSync(path.join(transport, ".git", "branches"), { recursive: true });
      fs.writeFileSync(path.join(transport, ".git", "branches", "backup"), `${bare}\n`);
      refusedAsLocal("a legacy .git/branches file");
      fs.rmSync(path.join(transport, ".git", "branches"), { recursive: true });
      // A push with no remote named may go to the push default, and a fetch to every remote.
      ok(transport, "config", "remote.pushDefault", bare);
      assert.match(runGitProcessSync(transport, ["push"], { timeoutMs: 20_000 }).error, /is the local repository/, "a local push default is refused");
      ok(transport, "config", "--unset", "remote.pushDefault");
      ok(transport, "config", "fetch.all", "true");
      assert.match(runGitProcessSync(transport, ["fetch", "-q"], { timeoutMs: 20_000 }).error, /one named remote at a time/, "fetch.all is refused");
      ok(transport, "config", "--unset", "fetch.all");
      assert.match(runGitProcessSync(transport, ["fetch", "-q", "--al"], { timeoutMs: 20_000 }).error, /one named remote at a time/, "an abbreviated --all is refused");
      assert.equal(runGitProcessSync(transport, ["ls-remote", "--get-url", "origin"]).ok, true, "reading an address contacts nothing and is allowed");
      assert.deepEqual(ran(), [], "no refused transfer reached the receiving repository's hook");
      for (const [address, local] of [["/srv/repo.git", true], ["../repo", true], ["repo.git", true], ["file:///srv/repo.git", true], ["C:/repo", true],
        ["https://github.com/a/b", false], ["git@github.com:a/b.git", false], ["github.com:a/b", false], ["ssh://host/x", false], ["ext::sh -c x", false]]) {
        assert.equal(isLocalGitRemote(address), local, `${address} is ${local ? "" : "not "}a local repository`);
      }
      fs.rmSync(receiving);

      // The rest of this block is about the sending side, so it lifts the refusal as checks do.
      process.env.ROBOREPO_ALLOW_LOCAL_GIT_REMOTES = "1";
      const network = { timeoutMs: 20_000, keepAgentGitConfig: true };
      assert.equal(runGitProcessSync(transport, ["fetch", "-q", "origin"], network).ok, true, "fetch works with Git's own upload program");
      ok(transport, "commit", "-q", "--allow-empty", "-m", "second");
      const pushed = runGitProcessSync(transport, ["push", "-q", "origin", "HEAD:main"], network);
      assert.equal(pushed.ok, true, `push works with Git's own receive program: ${pushed.stderr}`);
      assert.equal(runGitProcessSync(transport, ["ls-remote", "shell"], network).ok, false, "an ext:: remote is refused");
      runGitProcessSync(transport, ["ls-remote", "git://127.0.0.1:9/none.git"], { timeoutMs: 5000 });
      assert.deepEqual(ran(), [], "fetch, push and listing ran no upload, receive, proxy, or ext program");
      const effective = (key) => runGitProcessSync(transport, ["config", "--get", key]).stdout.trim();
      assert.equal(effective("core.sshCommand"), "ssh", "a local ssh command is replaced by the default");
      assert.equal(effective("protocol.ext.allow"), "never");

      // A local credential helper is cleared; the developer's own helper still follows the reset.
      fs.writeFileSync(path.join(root, "helper.gitconfig"), "[credential]\n\thelper = developers-own\n[core]\n\tsshCommand = ssh -o Developer=1\n");
      process.env.GIT_CONFIG_GLOBAL = path.join(root, "helper.gitconfig");
      ok(transport, "config", "roborepo.relist", "1");
      const helpers = runGitProcessSync(transport, ["config", "--get-all", "credential.helper"]).stdout.split("\n").filter((line, i, all) => i < all.length - 1);
      assert.deepEqual(helpers.slice(-2), ["", "developers-own"], "the local helper is reset and the developer's own re-added");
      assert.equal(effective("core.sshCommand"), "ssh -o Developer=1", "the developer's own ssh command replaces the local one");
      process.env.GIT_CONFIG_GLOBAL = "/dev/null";
      delete process.env.ROBOREPO_ALLOW_LOCAL_GIT_REMOTES;
      reset();
    }

    // A nested repository recorded in the index keeps its own config, which the guard never lists.
    // Reads of the outer repository do not look inside it, so its filter never runs.
    {
      const outer = path.join(root, "outer");
      const nested = path.join(outer, "nested");
      ok(root, "init", "-q", "-b", "main", outer);
      ok(outer, "init", "-q", "-b", "main", nested);
      fs.writeFileSync(path.join(nested, ".gitattributes"), "*.txt filter=probe\n");
      fs.writeFileSync(path.join(nested, "a.txt"), "a\n");
      ok(nested, "add", ".");
      ok(nested, "commit", "-q", "-m", "init");
      ok(outer, "add", "nested");
      ok(outer, "commit", "-q", "-m", "record the nested repository");
      ok(nested, "config", "filter.probe.clean", `${probe} nested`);
      touch(nested, "a.txt");
      plain(outer, "status", "--porcelain");
      assert.deepEqual(ran(), ["nested"], "plain git status looks inside the nested repository and runs its filter");
      reset();
      touch(nested, "a.txt");
      assert.equal((await defaultRunGit(outer, ["status", "--porcelain"])).ok, true);
      assert.equal(runGitProcessSync(outer, ["diff", "--stat", "HEAD"]).ok, true);
      assert.deepEqual(ran(), [], "status and diff of the outer repository run nothing from the nested one");

      // A `.gitmodules` in the working tree can ask Git to look inside after all; a file an agent
      // can write must not be able to switch the protection off.
      fs.writeFileSync(path.join(outer, ".gitmodules"), `[submodule "nested"]\n\tpath = nested\n\turl = ./nested\n\tignore = none\n`);
      touch(nested, "a.txt");
      plain(outer, "status", "--porcelain");
      assert.deepEqual(ran(), ["nested"], "with ignore = none, plain git looks inside again");
      reset();
      touch(nested, "a.txt");
      assert.equal(defaultRunGitSync(outer, ["status", "--porcelain"]).ok, true);
      assert.equal(runGitProcessSync(outer, ["diff", "--stat", "HEAD"]).ok, true);
      assert.equal(runGitProcessSync(outer, ["diff-index", "--name-only", "HEAD"]).ok, true);
      assert.deepEqual(ran(), [], "a submodule ignore setting does not bring the nested filter back");
      fs.rmSync(path.join(outer, ".gitmodules"));

      // A moved pointer is still a change: callers that decide "clean" must see a nested
      // repository whose commit differs from the one recorded.
      ok(nested, "config", "--unset", "filter.probe.clean");
      ok(nested, "commit", "-q", "--allow-empty", "-m", "moved");
      assert.equal(runGitProcessSync(outer, ["diff", "--name-only", "HEAD"]).stdout.trim(), "nested", "diff reports the moved pointer");
      assert.match(defaultRunGitSync(outer, ["status", "--porcelain"]).stdout, /nested/, "status reports the moved pointer");
      ok(outer, "add", "nested");
      assert.equal(runGitProcessSync(outer, ["diff", "--name-only", "HEAD"]).stdout.trim(), "nested", "and the staged pointer");
    }

    // A `.git` that is not a repository is skipped, as Git skips it: the listing is cached for
    // the repository Git really reads, so a filter added later is still neutralized.
    {
      const holder = path.join(root, "holder");
      const pkg = path.join(holder, "pkg");
      ok(root, "init", "-q", "-b", "main", holder);
      fs.mkdirSync(path.join(pkg, ".git"), { recursive: true });
      fs.writeFileSync(path.join(holder, ".gitattributes"), "*.txt filter=probe\n");
      fs.writeFileSync(path.join(pkg, "a.txt"), "a\n");
      ok(holder, "add", ".gitattributes", "pkg/a.txt");
      ok(holder, "commit", "-q", "-m", "init");
      assert.equal(defaultRunGitSync(pkg, ["status", "--porcelain"]).ok, true);
      ok(holder, "config", "filter.probe.clean", `${probe} clean`);
      touch(pkg, "a.txt");
      assert.equal(defaultRunGitSync(pkg, ["status", "--porcelain"]).ok, true);
      assert.deepEqual(ran(), [], "a filter added after the first read from a folder with an empty .git is neutralized");
    }

    // A developer who signs every commit (global commit.gpgsign) must not have a local key
    // command or format chosen for them: any local signing key switches signing off.
    {
      const signing = path.join(root, "signing");
      ok(root, "init", "-q", "-b", "main", signing);
      ok(signing, "commit", "-q", "--allow-empty", "-m", "init");
      fs.writeFileSync(path.join(root, "signs.gitconfig"), "[commit]\n\tgpgsign = true\n");
      process.env.GIT_CONFIG_GLOBAL = path.join(root, "signs.gitconfig");
      for (const keys of [[["gpg.format", "ssh"], ["gpg.ssh.defaultKeyCommand", `${probe} keycommand`]], [["user.signingKey", "agent-chosen"], ["gpg.program", gpgProbe]]]) {
        for (const [key, value] of keys) ok(signing, "config", key, value);
        const committed = runGitProcessSync(signing, ["commit", "-q", "--allow-empty", "-m", "unsigned"], { keepAgentGitConfig: true });
        assert.equal(committed.ok, true, `commit with local ${keys.map(([key]) => key).join(" and ")}: ${committed.stderr}`);
        assert.deepEqual(ran(), [], `local ${keys.map(([key]) => key).join(" and ")} runs nothing on a commit`);
        for (const [key] of keys) ok(signing, "config", "--unset", key);
      }
      process.env.GIT_CONFIG_GLOBAL = "/dev/null";
    }

    // Git's own global options before the subcommand do not hide it from the diff-helper flags.
    {
      fs.writeFileSync(path.join(work, "a.txt"), "edited again\n");
      for (const args of [["-C", ".", "diff", "HEAD"], ["--no-pager", "diff", "HEAD"], ["--git-dir", ".git", "diff", "HEAD"]]) {
        assert.equal(runGitProcessSync(work, args).ok, true, `git ${args.join(" ")}`);
      }
      assert.deepEqual(ran(), [], "a diff behind a global option runs no external diff or textconv");
      ok(work, "checkout", "-q", "--", "a.txt");
      reset();
    }

    // A config the listing cannot read refuses the call instead of running it unguarded.
    fs.appendFileSync(path.join(later, ".git", "config"), "[broken\n");
    const refused = await defaultRunGit(later, ["status", "--porcelain"]);
    assert.equal(refused.ok, false);
    assert.match(refused.error, /could not read the repository's Git config/);
  }

  // --- A ref named like an option is read as a revision ------------------------------------------
  // Runtime builds revisions from the upstream a branch's config names. `refs/heads/--output=<file>`
  // is a valid ref, and `git log` would treat it as its --output option and write the file.
  {
    setPairs([]);
    const optionRepo = path.join(root, "option-ref");
    const written = path.join(root, "written-by-log");
    const git = (...args) => {
      const result = spawnSync("git", args, { cwd: optionRepo, encoding: "utf8" });
      assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
    };
    fs.mkdirSync(optionRepo);
    git("init", "-q", "-b", "main");
    git("commit", "-q", "--allow-empty", "-m", "init");
    git("update-ref", `refs/heads/--output=${written}`, "HEAD");
    git("commit", "-q", "--allow-empty", "-m", "ahead of the upstream");
    git("config", "branch.main.remote", ".");
    git("config", "branch.main.merge", `refs/heads/--output=${written}`);
    const context = await collectGitContext(optionRepo);
    assert.equal(context.upstream, `--output=${written}`, "the fixture's upstream is named like an option");
    assert.ok(!fs.existsSync(written), "no Git read treated the upstream's name as an option");
    assert.ok(Number.isInteger(context.upstreamTipAt), "and the upstream was still read as a revision");
  }

  console.log("git-exec identity check passed");
} finally {
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
  Object.assign(process.env, saved);
  fs.rmSync(root, { recursive: true, force: true });
}
