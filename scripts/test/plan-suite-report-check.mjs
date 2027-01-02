#!/usr/bin/env node
// `roborepo plans report`: the status line, next-step prompts, and record lines a plan command's
// closing report copies. Runs the real CLI against a fixture store holding a plan in every folder,
// including review plans with no review, a review awaiting approval, open review findings, and a
// fresh approval, so every row of the status and next-step tables is exercised.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { buildPlanSnapshot, buildPrompt, buildRepositoryPlanSnapshot, selectRepositoryPlan } from "../../modules/plan-suite/index.mjs";
import { reportLines } from "../../modules/plan-suite/report-lines.mjs";
import { addRepositorySource } from "../cli/repository-sources.mjs";
import { createPlanFixture, planDoc } from "./lib/plan-git-fixture.mjs";

const fx = createPlanFixture("roborepo-plan-report-");
const { git, roborepo, json, repository, storePath, worktree, commit } = fx;
const done = ["- [x] Build the thing."];

// The report's text, read back into { statusLine, nextSteps, record, sessionTitle? }: the status
// line first, each `Next step` header with the prompt after it, then the record lines, and with a
// harness a title line last. `sessionTitle` is present only when a title line is, and null unless
// that line names a title.
const STEP_HEADER = /^Next step(?:, (.+))?:$/;
const RECORD_LINE = /^(?:Plan doc|Path|Branch|Waiting): /;
const TITLE_LINE = /^(?:Rename this session to: |Session title not marked|Session title unchanged\.$)/;
const RENAME_PREFIX = "Rename this session to: ";
const UNREAD_PREFIX = "Reviewer badges not read: ";
function parseReport(stdout) {
  const lines = stdout.replace(/\n$/, "").split("\n");
  const parsed = {};
  if (TITLE_LINE.test(lines.at(-1))) {
    const last = lines.pop();
    parsed.sessionTitle = last.startsWith(RENAME_PREFIX) ? last.slice(RENAME_PREFIX.length) : null;
    // A host that could not be read puts its note just before the title line.
    if (lines.at(-1)?.startsWith(UNREAD_PREFIX)) parsed.badgesUnreadNote = lines.pop();
    lines.pop();
  }
  let recordStart = lines.length;
  while (recordStart > 0 && RECORD_LINE.test(lines[recordStart - 1])) recordStart -= 1;
  const record = lines.splice(recordStart);
  if (record.length) lines.pop();
  const headers = lines.flatMap((line, index) => (STEP_HEADER.test(line) ? [index] : []));
  const nextSteps = headers.map((at, i) => ({
    label: STEP_HEADER.exec(lines[at])[1] ?? null,
    prompt: lines.slice(at + 2, i + 1 < headers.length ? headers[i + 1] - 1 : lines.length).join("\n"),
  }));
  return { statusLine: lines.slice(0, headers.length ? headers[0] - 1 : lines.length).join("\n"), nextSteps, record, ...parsed };
}

try {
  const root = repository("repo", {
    "plans/backlog/test-back.md": planDoc({ id: "back0001", title: "Back" }),
    "plans/backlog/test-follow.md": planDoc({ id: "foll0001", title: "Follow" }).replace("depends_on: []", "depends_on: [done0001]"),
    // Dependents of done0001 that something else still holds: another unfinished plan, a blocker.
    "plans/backlog/test-wait.md": planDoc({ id: "wait0001", title: "Wait" }).replace("depends_on: []", "depends_on: [done0001, back0001]"),
    "plans/backlog/test-held.md": planDoc({ id: "held0001", title: "Held" }).replace("depends_on: []", "depends_on: [done0001]").replace("blocked_by: []", "blocked_by: [vendor-key]"),
    "plans/ready/test-ready.md": planDoc({ id: "redy0001", title: "Ready one" }),
    "plans/active/test-active.md": planDoc({ id: "actv0001", title: "Active one", worktree: "feat-active" }),
    "plans/review/test-pending.md": planDoc({ id: "revp0001", title: "Pending", tasks: done, worktree: "feat-pending" }),
    "plans/review/test-await.md": planDoc({ id: "reva0001", title: "Await", tasks: done, worktree: "feat-await" }),
    "plans/review/test-findings.md": planDoc({ id: "revf0001", title: "Findings", tasks: done, worktree: "feat-findings" }),
    "plans/review/test-fresh.md": planDoc({ id: "revo0001", title: "Fresh", tasks: done, worktree: "feat-fresh" }),
    "plans/completed/test-done.md": planDoc({ id: "done0001", title: "Done", tasks: done, nextAction: "" }),
    "plans/completed/test-old.md": planDoc({ id: "oldd0001", title: "Old", tasks: done, nextAction: "" }).replace("depends_on: []", "depends_on: [done0001]"),
    "plans/archived/test-gone.md": planDoc({ id: "gone0001", title: "Gone" }),
    "plans/test-loose.md": planDoc({ id: "loos0001", title: "Loose" }),
    "plans/completed/test-lonely.md": planDoc({ id: "lone0001", title: "Lonely", tasks: done, nextAction: "" }),
    "src/app.txt": "v1\n",
  });
  const store = storePath(root);
  const base = git(root, "rev-parse", "HEAD");
  const tips = {};
  const worktreePaths = {};
  for (const name of ["feat-active", "feat-pending", "feat-await", "feat-findings", "feat-fresh"]) {
    const wt = worktree(root, name);
    worktreePaths[name] = wt.path;
    tips[name] = commit(wt.path, `Implement ${name}`, { [`src/${name}.txt`]: `${name}\n` });
  }

  let drafts = 0;
  const appendReview = (file, branch, findings) => {
    const draft = path.join(fx.tmp, "drafts", String(drafts += 1), path.basename(file));
    fs.mkdirSync(path.dirname(draft), { recursive: true });
    const text = fs.readFileSync(path.join(store, file), "utf8").trimEnd();
    fs.writeFileSync(draft, `${text}\n\n## Review\n\n### Result\n- Status: complete\n- Reviewed implementation commit: ${tips[branch]}\n- Base commit: ${base}\n\n### Findings\n${findings}\n`);
    const saved = roborepo(["plans", "save", draft, "--json"], { cwd: root });
    assert.equal(saved.status, 0, `save ${file}\n${saved.stdout}${saved.stderr}`);
  };
  appendReview("plans/review/test-await.md", "feat-await", "- [x] Checks passed");
  appendReview("plans/review/test-findings.md", "feat-findings", "- [ ] Missing retry test");
  appendReview("plans/review/test-fresh.md", "feat-fresh", "- [x] Checks passed");
  const approve = roborepo(["plans", "approve", "revo0001", "--commit", tips["feat-fresh"], "--confirmed-by", "human", "--json"], { cwd: root });
  assert.equal(approve.status, 0, `approve\n${approve.stdout}${approve.stderr}`);

  const report = (plan, command, ...extra) => roborepo(["plans", "report", plan, "--command", command, ...extra], { cwd: root });
  // The report prints text only. Reading it back into its parts keeps each assertion about one part,
  // and shows an agent can tell the parts apart from the text alone.
  const reportJson = (plan, command, ...extra) => {
    const result = report(plan, command, ...extra);
    assert.equal(result.status, 0, `report ${plan} ${command} exits 0 whatever the status\n${result.stdout}${result.stderr}`);
    return parseReport(result.stdout);
  };

  // ── Status line: every --command against every folder ───────────────────────────────────────
  const name = (title, id) => `"${title}" (${id})`;
  const ok = (words, title, id) => `**✅ ${words}: ${name(title, id)}**`;
  const no = (words, title, id, folder) => `**⛔ ${words}: ${name(title, id)}**${folder ? `\n\nStays in ${folder}` : ""}`;
  const waiting = (title, id) => `**🟡 Awaiting your approval: ${name(title, id)}**`;
  const status = {
    back0001: {
      "plan-write": ok("Saved", "Back", "back0001"),
      "plan-promote": no("Not promoted", "Back", "back0001", "backlog"),
      "plan-execute": no("Not ready for review", "Back", "back0001", "backlog"),
      "plan-review": no("Review not complete", "Back", "back0001"),
      "plan-close": no("Not closed", "Back", "back0001", "backlog"),
      "plan-archive": no("Not archived", "Back", "back0001", "backlog"),
    },
    redy0001: {
      "plan-write": ok("Saved", "Ready one", "redy0001"),
      "plan-promote": ok("Ready", "Ready one", "redy0001"),
      "plan-execute": no("Not ready for review", "Ready one", "redy0001", "ready"),
      "plan-close": no("Not closed", "Ready one", "redy0001", "ready"),
    },
    actv0001: {
      "plan-promote": no("Not promoted", "Active one", "actv0001", "active"),
      "plan-execute": no("Not ready for review", "Active one", "actv0001", "active"),
      "plan-review": no("Review not complete", "Active one", "actv0001"),
    },
    revp0001: {
      "plan-execute": ok("Ready for review", "Pending", "revp0001"),
      "plan-review": no("Review not complete", "Pending", "revp0001"),
      "plan-close": no("Not closed", "Pending", "revp0001", "review"),
    },
    reva0001: { "plan-review": waiting("Await", "reva0001") },
    revf0001: { "plan-review": no("Review not complete", "Findings", "revf0001"), "plan-execute": ok("Ready for review", "Findings", "revf0001") },
    revo0001: {
      "plan-review": ok("Approved", "Fresh", "revo0001"),
      "plan-close": no("Not closed", "Fresh", "revo0001", "review"),
      "plan-archive": no("Not archived", "Fresh", "revo0001", "review"),
    },
    done0001: {
      "plan-close": ok("Closed", "Done", "done0001"),
      "plan-write": ok("Saved", "Done", "done0001"),
      "plan-promote": ok("Already closed", "Done", "done0001"),
      "plan-execute": ok("Already closed", "Done", "done0001"),
      "plan-review": ok("Already closed", "Done", "done0001"),
      "plan-archive": ok("Already closed", "Done", "done0001"),
    },
    gone0001: {
      "plan-archive": ok("Archived", "Gone", "gone0001"),
      "plan-write": ok("Saved", "Gone", "gone0001"),
      "plan-close": no("Already archived", "Gone", "gone0001"),
      "plan-execute": no("Already archived", "Gone", "gone0001"),
    },
    loos0001: {
      "plan-promote": no("Not promoted", "Loose", "loos0001", "plans/"),
      "plan-write": ok("Saved", "Loose", "loos0001"),
    },
  };
  for (const [id, byCommand] of Object.entries(status)) {
    for (const [command, expected] of Object.entries(byCommand)) {
      assert.equal(reportJson(id, command).statusLine, expected, `${id} ${command}`);
    }
  }
  for (const [id, command] of Object.entries({ revf0001: "plan-close", done0001: "plan-close", revo0001: "plan-review", reva0001: "plan-review", redy0001: "plan-promote" })) {
    assert.match(reportJson(id, command, "--outcome", "not-done").statusLine, /^\*\*⛔ /, `--outcome not-done lowers ${id} ${command}`);
  }
  assert.equal(reportJson("redy0001", "plan-promote", "--outcome", "not-done").statusLine, no("Not promoted", "Ready one", "redy0001", "ready"));
  assert.equal(reportJson("back0001", "plan-promote", "--outcome", "done").statusLine, no("Not promoted", "Back", "back0001", "backlog"),
    "--outcome done never raises a status");
  assert.equal(reportJson("gone0001", "plan-write", "--outcome", "not-done").statusLine, no("Not saved", "Gone", "gone0001"),
    "a failed save of an archived plan is still a failure");
  for (const id of ["back0001", "redy0001", "actv0001", "revp0001", "reva0001", "revf0001", "revo0001", "gone0001", "loos0001"]) {
    assert.doesNotMatch(reportJson(id, "plan-close").statusLine, /✅/, `plan-close never reports ✅ for ${id}, which is not completed`);
  }

  // ── Next step: the Plans page's prompt for the same plan and command ────────────────────────
  // A remote named differently from the checkout folder: the Plans page names the repo by its
  // remote, so the report's prompt must too.
  git(root, "remote", "set-url", "origin", "https://github.com/example/report-remote-name.git");
  const stateRoot = path.join(fx.tmp, "portal-state");
  addRepositorySource({ path: root, stateRoot });
  const portal = buildPlanSnapshot({ stateRoot });
  const portalPrompt = (id, command) => buildPrompt(command, [portal.plans.find((record) => record.plan.id === id)]);
  const steps = {
    back0001: [[null, "back0001", "plan-promote"]],
    redy0001: [[null, "redy0001", "plan-execute"]],
    actv0001: [[null, "actv0001", "plan-execute"]],
    revp0001: [[null, "revp0001", "plan-review"]],
    reva0001: [[null, "reva0001", "plan-review"]],
    revf0001: [["to continue the review", "revf0001", "plan-review"], ["to fix the open findings in a separate session", "revf0001", "plan-execute"]],
    revo0001: [["after you merge the pull request", "revo0001", "plan-close"]],
    done0001: [['for "Follow" (foll0001), which depended on this plan', "foll0001", "plan-promote"]],
    lone0001: [],
    gone0001: [],
    loos0001: [],
  };
  for (const [id, expected] of Object.entries(steps)) {
    const actual = reportJson(id, "plan-write").nextSteps;
    assert.deepEqual(actual, expected.map(([label, planId, command]) => ({ label, prompt: portalPrompt(planId, command) })), `${id} next steps`);
  }
  assert.match(reportJson("back0001", "plan-write").nextSteps[0].prompt, /^\/plan-promote\n\nSession title: \/plan-promote: Back\n.*plans\/backlog\/test-back\.md/s,
    "the prompt carries the command, a session title, and the plan's path");
  assert.match(reportJson("back0001", "plan-write").nextSteps[0].prompt, /^Work with plan "Back" \(`back0001`\) at `plans\/backlog\/test-back\.md`/m,
    "the prompt names the plan by its H1 title, id, and filename, never the id alone");
  assert.match(reportJson("back0001", "plan-write").nextSteps[0].prompt, /in repository `report-remote-name`/, "the repo is named by its remote, as on the Plans page");

  // ── A held promotion is promoted again, not executed ───────────────────────────────────────
  assert.deepEqual(reportJson("redy0001", "plan-promote", "--outcome", "not-done").nextSteps, [{ label: null, prompt: portalPrompt("redy0001", "plan-promote") }],
    "a ready plan the promotion held back gets the promote prompt");
  assert.deepEqual(reportJson("redy0001", "plan-promote").nextSteps, [{ label: null, prompt: portalPrompt("redy0001", "plan-execute") }],
    "a promoted plan gets the execute prompt");

  // ── A review asking for approval in this run points past it, not back to /plan-review ───────
  assert.deepEqual(reportJson("reva0001", "plan-review").nextSteps,
    [{ label: "after you approve here and merge the pull request", prompt: portalPrompt("reva0001", "plan-close") }],
    "the run awaiting approval names /plan-close, not the /plan-review already running");
  assert.deepEqual(reportJson("reva0001", "plan-review", "--outcome", "not-done").nextSteps, [{ label: null, prompt: portalPrompt("reva0001", "plan-review") }],
    "a review that did not finish still resumes with /plan-review");
  assert.deepEqual(reportJson("reva0001", "plan-execute").nextSteps, [{ label: null, prompt: portalPrompt("reva0001", "plan-review") }],
    "other commands still send an unapproved review plan to /plan-review");

  // ── --next plan-archive: a superseded or abandoned plan's next step is archiving it ──────────
  for (const id of ["back0001", "actv0001", "reva0001", "revf0001", "revo0001"]) {
    assert.deepEqual(reportJson(id, "plan-close", "--next", "plan-archive").nextSteps, [{ label: null, prompt: portalPrompt(id, "plan-archive") }],
      `${id}: --next plan-archive replaces the folder's next steps`);
  }
  for (const id of ["done0001", "gone0001"]) {
    assert.deepEqual(reportJson(id, "plan-close", "--next", "plan-archive").nextSteps, [], `${id}: a completed or archived plan cannot be archived`);
  }
  for (const id of ["actv0001", "revo0001"]) {
    const plain = reportJson(id, "plan-close", "--outcome", "not-done");
    const archived = reportJson(id, "plan-close", "--outcome", "not-done", "--next", "plan-archive");
    assert.equal(archived.statusLine, plain.statusLine, `${id}: --next leaves the status line alone`);
    assert.deepEqual(archived.record, plain.record, `${id}: --next leaves the record alone`);
  }
  assert.equal(report("back0001", "plan-close", "--next", "plan-review").status, 2, "--next takes only plan-archive");

  // ── Record: a link to the plan's file on a Git host, the branch only when its worktree exists ──────
  const docUrl = (file) => `Plan doc: https://github.com/example/report-remote-name/blob/repo-plans/plans/${file}`;
  const records = {
    back0001: [docUrl("backlog/test-back.md")],
    actv0001: [docUrl("active/test-active.md"), "Branch: feat-active"],
    revo0001: [docUrl("review/test-fresh.md"), "Branch: feat-fresh"],
    // Dependents something else still holds get no prompt; the record says what they wait on.
    done0001: [docUrl("completed/test-done.md"), 'Waiting: "Held" (held0001), on vendor-key', 'Waiting: "Wait" (wait0001), on back0001'],
    lone0001: [docUrl("completed/test-lonely.md")],
    gone0001: [docUrl("archived/test-gone.md")],
    loos0001: [docUrl("test-loose.md")],
  };
  for (const [id, expected] of Object.entries(records)) assert.deepEqual(reportJson(id, "plan-write").record, expected, `${id} record`);
  for (const id of Object.keys(steps)) {
    const lines = reportJson(id, "plan-close").record;
    assert.ok(lines.every((line) => /^(Plan doc|Path|Branch|Waiting): /.test(line)), `${id}: the record has no title, id, or lifecycle line`);
  }
  git(root, "worktree", "remove", "--force", path.join(fx.tmp, "worktrees", "feat-active"));
  assert.deepEqual(reportJson("actv0001", "plan-write").record, [docUrl("active/test-active.md")], "no branch line once the linked worktree is gone");

  // With no Git host to link to, the path shows only when no prompt already names the plan.
  git(root, "remote", "set-url", "origin", "https://git.example.test/example/report-remote-name.git");
  assert.deepEqual(reportJson("back0001", "plan-write").record, [], "a prompt already names the plan's path");
  assert.deepEqual(reportJson("lone0001", "plan-write").record, ["Path: plans/completed/test-lonely.md"], "the path stands in for the link");
  git(root, "remote", "set-url", "origin", "https://github.com/example/report-remote-name.git");

  // A plan the remote branch does not hold yet (a refused push keeps the commit local) gets its
  // path, not a link to a page that does not exist. A `#` in its name would start a fragment.
  commit(store, "local only", { "plans/completed/test-local#one.md": planDoc({ id: "locl0001", title: "Local", tasks: done, nextAction: "" }) });
  assert.deepEqual(reportJson("locl0001", "plan-write").record, ["Path: plans/completed/test-local#one.md"], "an unpublished plan keeps its path");
  // origin names a GitHub URL here, so publishing is modeled by moving the remote-tracking branch.
  git(store, "update-ref", "refs/remotes/origin/repo-plans", "HEAD");
  assert.deepEqual(reportJson("locl0001", "plan-write").record, [docUrl("completed/test-local%23one.md")], "a published plan's link escapes `#`");

  // ── An approved plan whose pull request already merged is closed next, with no merge to wait for ──
  git(root, "merge", "--no-ff", "-m", "Merge feat-fresh", "feat-fresh");
  for (const outcome of ["done", "not-done"]) {
    assert.deepEqual(reportJson("revo0001", "plan-close", "--outcome", outcome).nextSteps, [{ label: null, prompt: portalPrompt("revo0001", "plan-close") }],
      `a landed plan's /plan-close step does not ask for a merge (--outcome ${outcome})`);
  }
  assert.deepEqual(reportJson("revf0001", "plan-close").nextSteps.map(({ label }) => label), ["to continue the review", "to fix the open findings in a separate session"],
    "a plan without a fresh approval keeps its review steps");

  // ── Session title: the report's mark on a stage title, for a harness that can rename ────────
  const stageTitle = "/plan-promote: Back";
  assert.ok(!("sessionTitle" in reportJson("back0001", "plan-promote")), "without --harness the output is unchanged");
  assert.equal(reportJson("back0001", "plan-promote", "--harness", "claude", "--current-title", stageTitle).sessionTitle, "⛔ /plan-promote: Back",
    "a renaming harness gets the stage title with the report's mark");
  assert.equal(reportJson("back0001", "plan-write", "--harness", "claude", "--current-title", "⛔ /plan-promote: Back").sessionTitle, "✅ /plan-promote: Back",
    "an earlier mark is replaced");
  assert.equal(reportJson("reva0001", "plan-review", "--harness", "claude", "--current-title", "/plan-review: Await", "--base", "main").sessionTitle?.slice(0, 2), "🟡",
    "a review awaiting approval marks 🟡");
  assert.equal(reportJson("back0001", "plan-promote", "--harness", "codex", "--current-title", stageTitle).sessionTitle, null, "a harness that cannot rename gets null");
  assert.equal(reportJson("back0001", "plan-promote", "--harness", "claude", "--current-title", "My retry work").sessionTitle, null, "a hand-written title is left alone");
  assert.equal(reportJson("back0001", "plan-promote", "--harness", "claude").sessionTitle, null, "no current title, no new one");
  assert.equal(reportJson("back0001", "plan-promote", "--harness", "claude", "--current-title", "").sessionTitle, null, "an empty current title, no new one");
  assert.equal(report("back0001", "plan-promote", "--harness", "nope").status, 2, "an unknown harness is a usage error");
  assert.equal(report("back0001", "plan-promote", "--current-title", stageTitle).status, 2, "--current-title without --harness is a usage error");
  assert.equal(report("back0001", "plan-promote", "--harness").status, 2, "--harness with no value is a usage error");
  assert.equal(roborepo(["plans", "report", "back0001", "--command", "plan-promote", "--harness", "claude", "--current-title", "--json"], { cwd: root }).status, 2,
    "--current-title followed by another option is a usage error, not a title");
  assert.equal(reportJson("back0001", "plan-promote", "--harness", "claude", "--current-title=--my notes").sessionTitle, null,
    "an inline title that starts with -- is the user's title, not a usage error");
  assert.equal(roborepo(["plans", "report", "back0001", "--command", "plan-promote", "--harness", "claude", "--current-title=old", "--current-title", "--json"], { cwd: root }).status, 2,
    "an earlier inline title does not excuse a later one with no value");

  // Text output carries the marked title too, since agents often run the report without --json.
  // The title decision is always the last line, so a plan path shaped like it cannot pass for it.
  const reportTextLastLine = (...extra) => {
    const result = roborepo(["plans", "report", "back0001", "--command", "plan-promote", ...extra], { cwd: root });
    assert.equal(result.status, 0, `text report exits 0 for ${extra.join(" ") || "no harness"}: ${result.stderr}`);
    return result.stdout.trimEnd().split("\n").pop();
  };
  assert.equal(reportTextLastLine("--harness", "claude", "--current-title", stageTitle), "Rename this session to: ⛔ /plan-promote: Back",
    "the text report ends with the marked title");
  assert.match(reportTextLastLine("--harness", "claude"), /^Session title not marked: run this report again with --current-title=/,
    "a renaming harness without a current title is told how to get the mark");
  assert.equal(reportTextLastLine("--harness", "codex", "--current-title", stageTitle), "Session title unchanged.", "a harness that cannot rename keeps its title");
  assert.equal(reportTextLastLine("--harness", "claude", "--current-title", "My retry work"), "Session title unchanged.", "a hand-written title is left alone");
  assert.ok(!/Session title (unchanged|not marked)|Rename this session/.test(reportTextLastLine()), "without --harness the text output is unchanged");

  // Badges come from the plan's own worktree, even when the report runs in the primary checkout.
  {
    const snapshot = buildRepositoryPlanSnapshot({ cwd: root });
    const record = selectRepositoryPlan(snapshot, "revf0001", { cwd: root });
    const asked = [];
    const reviewBadges = async (cwd) => {
      asked.push(cwd);
      return { badges: ["🐇"], unreadReason: null };
    };
    const lines = (session) => reportLines({ primary: root, snapshot, record, command: "plan-review", session, reviewBadges });
    const marked = await lines({ renames: true, currentTitle: "/plan-review: Findings" });
    assert.equal(marked.sessionTitle, "⛔ 🐇 /plan-review: Findings", "a reviewer badge follows the mark");
    assert.deepEqual(asked, [fs.realpathSync(worktreePaths["feat-findings"])], "badges are read once, from the plan's worktree, not the primary checkout");
    asked.length = 0;
    assert.equal((await lines({ renames: false, currentTitle: "/plan-review: Findings" })).sessionTitle, null);
    assert.equal((await lines({ renames: true, currentTitle: "Mine" })).sessionTitle, null);
    assert.deepEqual(asked, [], "no badge lookup when no title will be set");
    assert.ok(!("sessionTitle" in await lines(null)), "no session, no field");
    const ready = selectRepositoryPlan(snapshot, "redy0001", { cwd: root });
    const noWorktree = await reportLines({ primary: root, snapshot, record: ready, command: "plan-promote", session: { renames: true, currentTitle: "/plan-promote: Ready one" }, reviewBadges });
    assert.equal(noWorktree.sessionTitle, "✅ /plan-promote: Ready one", "a plan with no worktree gets no badges");
    assert.deepEqual(asked, [], "and no lookup");
    assert.equal(noWorktree.badgesUnreadReason, null, "and no unread note");
    const unreachable = await reportLines({ primary: root, snapshot, record, command: "plan-review", session: { renames: true, currentTitle: "/plan-review: Findings" },
      reviewBadges: async () => ({ badges: [], unreadReason: "GitHub could not be reached" }) });
    assert.equal(unreachable.sessionTitle, "⛔ /plan-review: Findings", "an unreachable host still marks the title");
    assert.equal(unreachable.badgesUnreadReason, "GitHub could not be reached", "and says why the badges were not read");
  }

  // Through the CLI, a gh that cannot connect puts the unread note just before the title line, which
  // stays last. The fake gh keeps the check off the network.
  {
    const fakeBin = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR || "/tmp"), "report-fake-gh-"));
    fs.writeFileSync(path.join(fakeBin, "gh"), "#!/bin/sh\necho 'error connecting to api.github.com' >&2\nexit 1\n", { mode: 0o755 });
    // The badge read starts at the branch's upstream, so the plan's branch tracks origin here.
    const findings = worktreePaths["feat-findings"];
    git(findings, "config", "branch.feat-findings.remote", "origin");
    git(findings, "config", "branch.feat-findings.merge", "refs/heads/feat-findings");
    const offline = roborepo(["plans", "report", "revf0001", "--command", "plan-review", "--harness", "claude", "--current-title", "/plan-review: Findings"],
      { cwd: root, env: { PATH: `${fakeBin}${path.delimiter}${process.env.PATH}` } });
    assert.equal(offline.status, 0, `an unreachable host does not fail the report\n${offline.stderr}`);
    const parsed = parseReport(offline.stdout);
    assert.equal(parsed.sessionTitle, "⛔ /plan-review: Findings", "the title line stays last, marked");
    assert.equal(parsed.badgesUnreadNote,
      "Reviewer badges not read: GitHub could not be reached. If this report was piped or chained, run it once more as a plain command of its own and use that run's last line.",
      "the note names the reason and the plain rerun");
    assert.ok(parsed.record.includes("Branch: feat-findings"), "the record still parses");
    git(findings, "config", "--unset", "branch.feat-findings.remote");
    git(findings, "config", "--unset", "branch.feat-findings.merge");
    fs.rmSync(fakeBin, { recursive: true, force: true });
  }

  // ── Help and the usage error list the same options ──────────────────────────────────────────
  const help = roborepo(["plans", "report", "--help"], { cwd: root });
  const usageLine = roborepo(["plans", "report", "back0001"], { cwd: root }).stderr.split("\n").find((line) => line.includes("plans report"));
  assert.ok(usageLine, "the usage error prints the plans report line");
  assert.ok(help.stdout.includes(usageLine.trim()), "--help shows the usage line the command prints");
  assert.ok(help.stdout.includes("[--next plan-archive]"), "--help lists --next");

  // ── Text output, usage errors, and a plan that does not resolve ─────────────────────────────
  const text = roborepo(["plans", "report", "revf0001", "--command", "plan-review"], { cwd: root });
  assert.equal(text.status, 0);
  assert.match(text.stdout, /^\*\*⛔ Review not complete: "Findings" \(revf0001\)\*\*\n/);
  assert.match(text.stdout, /Next step, to continue the review:\n\n\/plan-review\n/);
  assert.match(text.stdout, /Branch: feat-findings/);
  const missing = roborepo(["plans", "report", "nosuch01", "--command", "plan-close"], { cwd: root });
  assert.equal(missing.status, 1, "a plan that does not resolve exits 1");
  assert.equal(missing.stdout, "", "and prints nothing but the reason");
  assert.match(missing.stderr, /No plan matches nosuch01/);
  // A `--json` from older instructions is ignored: the same text, and the same failure.
  assert.equal(report("revf0001", "plan-review", "--json").stdout, text.stdout, "--json is accepted and ignored");
  const missingJson = report("nosuch01", "plan-close", "--json");
  assert.equal(missingJson.status, 1);
  assert.equal(missingJson.stdout, "", "--json does not turn the failure into JSON");
  assert.match(missingJson.stderr, /No plan matches nosuch01/);
  assert.equal(roborepo(["plans", "report", "back0001", "--command", "plan-start"], { cwd: root }).status, 2, "an unknown command is a usage error");
  assert.equal(roborepo(["plans", "report", "back0001"], { cwd: root }).status, 2, "--command is required");
  assert.equal(roborepo(["plans", "report", "back0001", "--command", "plan-write", "--outcome", "maybe"], { cwd: root }).status, 2, "an unknown outcome is a usage error");
  for (const extra of [["--outcome"], ["--outcome="], ["--next"], ["--base"], ["--base", "--json"], ["--outcome", "--json"]]) {
    assert.equal(roborepo(["plans", "report", "back0001", "--command", "plan-write", ...extra], { cwd: root }).status, 2, `${extra[0]} with no value is a usage error`);
  }
  assert.equal(git(store, "status", "--porcelain"), "", "reporting changes nothing in the store");

  console.log("plan-suite-report-check: ok");

  // From the plan's own worktree, /plan-review is told to leave it, because cleanup keeps a worktree in use.
  {
    const from = (cwd, command) => {
      const result = roborepo(["plans", "report", "reva0001", "--command", command], { cwd });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout;
    };
    const line = `\nFor this session, not the report: make ${root} the working directory again. \`roborepo delivery wrap-up\` keeps a worktree while an agent session works in it.\n`;
    assert.ok(from(worktreePaths["feat-await"], "plan-review").endsWith(line));
    const elsewhere = worktree(root, "feat-elsewhere").path;
    for (const [cwd, command] of [[root, "plan-review"], [elsewhere, "plan-review"], [worktreePaths["feat-await"], "plan-execute"]]) {
      assert.doesNotMatch(from(cwd, command), /For this session/, `${command} from ${cwd}`);
    }
    console.log("✓ A review reported from the plan's worktree says to return to the primary checkout; no other report does.");
  }
} finally {
  fx.cleanup();
}
