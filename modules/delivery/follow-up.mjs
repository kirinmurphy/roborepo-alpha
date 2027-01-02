// The automatic start: whether the session that just answered a message should follow up on its
// branch's pull request, and the claim that keeps two sessions from doing it at once. A harness's
// end-of-turn hook runs this after every answer, so it checks local state first, gives all host reads
// one short limit, and stays silent on any doubt. It speaks only then because agents told along with
// the message followed up before they answered. `roborepo delivery follow-up` is the command around it.
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import { acquireExclusiveLock, releaseExclusiveLock } from "../../scripts/cli/exclusive-lock.mjs";
import { readJsonState } from "../../scripts/cli/state-paths.mjs";
import { readAccountIdentity } from "../forge/agent-identity.mjs";
import { forgeProviderById, hasForgeCapability } from "../forge/index.mjs";
import { openPlanOfCheckout } from "../plan-suite/index.mjs";
import { leadingPlanCommand } from "../plan-suite/session-title.mjs";
import { runGitProcess } from "../repositories/git-exec.mjs";
import { FOLLOW_UP_STORE_ID, findRetentionStore } from "../retention/index.mjs";
import { agentAccount } from "./agent-account.mjs";
import { readCiRecord, writePullRequestFile } from "./ci-record.mjs";
import { ciChecks } from "./ci-status.mjs";
import { localDeliveryTarget, pullRequestsOf } from "./operations.mjs";
import { isProtectedBranch } from "./protected-branches.mjs";
import { PROVIDERS } from "./review-requests.mjs";
import { trustedFeedback } from "./review-threads.mjs";

// How long a session has a pull request after its note, its renewal, or the last read of a CI wait.
const CLAIM_MS = 30 * 60_000;
const ANSWER_MS = 60_000;
const HOST_LIMIT_MS = 3_000;
const LOCK_WAIT_MS = 250;
const ACCOUNTS_MS = 24 * 60 * 60_000;
// How long to leave between tries while an account name is still missing.
const ACCOUNTS_RETRY_MS = 10 * 60_000;
// A check that failed on this many commits in a row has had three fixes that did not work.
export const GIVE_UP_HEADS = 4;
// How many (head, reason) pairs one session's record keeps.
const MAX_NOTES = 50;

const within = (time, limitMs, now) => Number.isFinite(Date.parse(time ?? "")) && now - Date.parse(time) < limitMs;
const digest = (text) => createHash("sha256").update(text).digest("hex").slice(0, 24);

// ---- the records ----

// One file per branch: `{ answer, claim, notes }`. `answer` is what the host last said, `claim` the
// session that has the pull request, and `notes` what each session was already told.
const branchFile = ({ repo, branch }) => `${digest(`${repo}@${branch}`)}.json`;
const accountsFile = (providerId) => `accounts-${digest(providerId)}.json`;
const storeFile = (stateRoot, name) => path.join(findRetentionStore(stateRoot, FOLLOW_UP_STORE_ID).target, name);
const CLAIM_CODE = /^[0-9a-f]{1,32}$/;

// An agent's sandbox may write the record folder, and a note repeats a record's numbers and claim code
// as an instruction. An answer or claim holding anything else there counts as absent.
function readRecord(stateRoot, name) {
  const { answer, claim, ...rest } = readJsonState(storeFile(stateRoot, name), null) ?? {};
  const whole = Number.isSafeInteger;
  const goodAnswer = answer && (answer.number === null || whole(answer.number)) && (answer.threads == null || whole(answer.threads.count));
  const goodClaim = claim && whole(claim.number) && typeof claim.code === "string" && CLAIM_CODE.test(claim.code);
  return { ...rest, ...(goodAnswer && { answer }), ...(goodClaim && { claim }) };
}

// ---- the user's last message ----

// What a session's last message from the user began, kept per session: the end of a turn does not show
// the message, a plan command can move the session to another branch, and a session can run several
// turns for one message.
const turnFile = (sessionId) => `turn-${digest(sessionId)}.json`;
const writeTurn = (stateRoot, sessionId, turn) => writePullRequestFile(stateRoot, FOLLOW_UP_STORE_ID, turnFile(sessionId), turn);

// Null without a record of the message, as when its hook did not run: the message may be a plan command.
function readTurn(stateRoot, sessionId) {
  const { planCommand, told } = readRecord(stateRoot, turnFile(sessionId));
  return typeof planCommand === "boolean" && typeof told === "boolean" ? { planCommand, told } : null;
}

// Remembers whether the user's message runs a plan command, which does its own wait, and allows one
// note for it. A turn the harness started itself (`wake`) still belongs to the message before it,
// unless it starts with a plan command: a person typed that, and only quoted the harness's own text.
// Writes only a session's first message and a change, so most messages touch no file.
export function recordTurnStart({ prompt, wake, sessionId, stateRoot }) {
  const planCommand = Boolean(leadingPlanCommand(prompt));
  if (!sessionId || (wake && !planCommand)) return;
  const last = readTurn(stateRoot, sessionId);
  if (!last || last.told || last.planCommand !== planCommand) writeTurn(stateRoot, sessionId, { planCommand, told: false });
}

// Reads, changes, and writes one record with no other process in between. `change` gets the record
// and returns the new one, or null to leave it. Returns what `change` returned, or null when another
// process keeps the lock.
function updateRecord(stateRoot, name, change) {
  const lockPath = `${storeFile(stateRoot, name)}.lock`;
  const lock = acquireExclusiveLock(lockPath, LOCK_WAIT_MS);
  if (lock === null) return null;
  try {
    const next = change(readRecord(stateRoot, name));
    if (next) writePullRequestFile(stateRoot, FOLLOW_UP_STORE_ID, name, next);
    return next;
  } finally {
    releaseExclusiveLock(lock, lockPath);
  }
}

export const isWaitLive = (stateRoot, repo, number, now) => within(readCiRecord(stateRoot, repo, number)?.readAt, CLAIM_MS, now);

// ---- the note ----

// The note for a turn that is ending, or null to stay silent. `busy` says the agent is not done.
// `refreshAccounts(cwd)` starts a background run of `refreshAccountNames`. Throws on
// anything it cannot read; the command turns that into silence.
// Tests pass their own `providers`, `reviewers`, `now`, and `limitMs`.
export async function followUpNote({
  sessionId, busy, cwd, stateRoot, packageEnabled, refreshAccounts, providers, reviewers = PROVIDERS, now = Date.now, limitMs = HOST_LIMIT_MS,
}) {
  if (!sessionId || busy) return null;
  const turn = readTurn(stateRoot, sessionId);
  if (!turn || turn.planCommand || turn.told) return null;

  const target = await localDeliveryTarget(cwd, { providers });
  if (await isProtectedBranch(cwd, target.branch, target.remote) || !(await isPushed(cwd, target))) return null;

  const provider = forgeProviderById(target.providerId, { providers });
  if (!hasForgeCapability(provider, "agent-identity")) return null;
  const account = agentAccount({ provider, stateRoot, packageEnabled });
  const names = accountNames({ stateRoot, provider, account, now: now() });
  if (names.stale) refreshAccounts(cwd);
  if (names.logins.length === 0 || names.stale) return null;

  const name = branchFile(target);
  const plan = openPlanOfCheckout(cwd);
  const { answer: known, claim: lastClaim } = readRecord(stateRoot, name);
  const heldElsewhere = (claim, at) => Boolean(claim) && claim.sessionId !== sessionId && within(claim.at, CLAIM_MS, at);
  // Another session has the pull request, as far as the records tell, so there is nothing to ask.
  if (heldElsewhere(lastClaim, now()) || (known?.number && isWaitLive(stateRoot, target.repo, known.number, now()))) return null;
  const fresh = known?.head === target.head && within(known.readAt, ANSWER_MS, now());
  const answer = fresh ? known : await askHost({ cwd, target, host: pullRequestsOf(target, { providers }), account, names, plan, stateRoot, reviewers, limitMs, now });

  const reason = answer.number === null ? null : reasonToAct({ answer, head: target.head, plan, ci: readCiRecord(stateRoot, target.repo, answer.number) });
  // Another session may have been told between the read and here, so the claim decides under the lock.
  let given = null;
  updateRecord(stateRoot, name, (record) => {
    // Another session's later read already stands here, and it speaks for the host better than this one.
    if (Date.parse(record.answer?.readAt) > Date.parse(answer.readAt)) return null;
    const next = { ...record, answer };
    const at = now();
    const claim = record.claim?.number === answer.number ? record.claim : null;
    const key = `${target.head} ${reason?.key}`;
    const told = record.notes?.[sessionId] ?? [];
    if (!reason || heldElsewhere(claim, at) || told.includes(key) || isWaitLive(stateRoot, target.repo, answer.number, at)) return fresh ? null : next;
    // A session keeps its code, so an earlier note it has not acted on yet stays good.
    given = { number: answer.number, code: claim?.sessionId === sessionId ? claim.code : randomBytes(6).toString("hex") };
    return {
      ...next,
      claim: { ...given, sessionId, at: new Date(at).toISOString() },
      notes: { ...record.notes, [sessionId]: [...told, key].slice(-MAX_NOTES) },
    };
  });
  if (!given) return null;
  writeTurn(stateRoot, sessionId, { ...turn, told: true });
  return noteText({ ...given, reason, plan });
}

// True when the local commit is the one last pushed to the branch's remote.
async function isPushed(cwd, { remote, branch, head }) {
  const pushed = await runGitProcess(cwd, ["rev-parse", "--verify", "--quiet", `refs/remotes/${remote}/${branch}`]);
  return pushed.ok && pushed.stdout.trim() === head;
}

// What the host says about the branch's pull request, as facts that stay true for a minute whatever
// the local records do. A failed read is an answer too (no pull request), so a host that is down
// costs its limit once a minute and not on every message.
async function askHost({ cwd, target, host, account, names, plan, stateRoot, reviewers, limitMs, now }) {
  const deadline = now() + limitMs;
  const options = () => {
    const timeoutMs = deadline - now();
    if (timeoutMs <= 0) throw new Error("the host took too long");
    return { timeoutMs, env: account ? account.env : names.userEnv };
  };
  const { repo, branch, head } = target;
  const none = { head, readAt: new Date(now()).toISOString(), number: null };
  const read = async () => {
    const found = await host.findPullRequests(cwd, repo, branch, options());
    const [pr] = found;
    if (found.length !== 1 || !Number.isSafeInteger(pr.number) || pr.isCrossRepository !== false || pr.headRefOid !== head) return none;
    if (!names.logins.includes(pr.author?.toLowerCase())) return none;
    const ci = await host.pullRequestChecks(cwd, repo, pr.number, options());
    if (ci.state !== "OPEN" || ci.head !== head) return none;
    const answer = {
      ...none, number: pr.number, conflict: ci.mergeable === "conflicting",
      checks: ciChecks(ci.checks, reviewers).map(({ key, outcome }) => ({ key, outcome })), threads: null,
    };
    const othersFirst = reasonToAct({ answer, head, plan, ci: readCiRecord(stateRoot, repo, pr.number) });
    if (othersFirst || plan || !account) return answer;
    return { ...answer, threads: waitingThreads(await host.reviewThreads(cwd, repo, pr.number, options()), reviewers) };
  };
  return withLimit(read(), limitMs).catch(() => none);
}

// The provider's calls get their own limits; this one holds even if a call ignores its limit.
async function withLimit(work, limitMs) {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("the host took too long")), limitMs); });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

// The unresolved threads that wait on the agent: how many, and the id of the newest comment in them.
function waitingThreads(conversation, reviewers) {
  const waiting = trustedFeedback(conversation, { reviewers }).threads.filter((thread) => !thread.answered);
  const newest = waiting.flatMap((thread) => thread.comments).filter((remark) => !remark.own)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)).at(-1);
  return { count: waiting.length, newest: newest?.id ?? null };
}

// The first reason to act, as `{ key, text }`, or null. `key` tells one occasion from the next at one
// head. `ci` is what CI waits recorded for this pull request.
function reasonToAct({ answer, head, plan, ci }) {
  const { conflict, checks, threads } = answer;
  // A wait has judged this head, and there is nothing in its CI for this branch to fix.
  const settled = ci?.head === head && ["base-failure", "no-checks"].includes(ci.state);
  const worthFixing = (check) => check.outcome === "failed" && !((ci?.checks?.[check.key]?.failedHeads ?? 0) >= GIVE_UP_HEADS);
  if (!settled && checks.some(worthFixing)) return { key: "failed", text: "a CI check failed" };
  if (conflict) return { key: "conflict", text: "it conflicts with its base branch" };
  if (!settled && checks.some((check) => check.outcome === "running")) return { key: "running", text: "CI is still running" };
  if (!plan && threads?.count > 0) {
    return { key: `comments ${threads.newest}`, text: `${threads.count} review thread${threads.count === 1 ? " is" : "s are"} waiting for an answer` };
  }
  return null;
}

// A hook's note reads as an instruction, so it holds only RoboRepo's own words and numbers: no
// check name, comment, or other text from the host.
function noteText({ number, code, reason, plan }) {
  return `RoboRepo: pull request ${number}, from this branch, needs a follow-up: ${reason.text}. `
    + "The user has your answer to their message, so follow up now. "
    + `Load the pr-followup skill and begin with \`roborepo delivery follow-up --claim ${code}\`; if it exits 1, do what the skill says for a refused claim.${planLimit(plan)} `
    // On a plan in review/ the follow-up changes nothing, and `delivery next` could merge the base in.
    + `The follow-up ends on a CI result, not on pending: ${plan?.lifecycle === "review" ? "while `roborepo delivery ci --wait` returns pending" : "while `roborepo delivery next` answers wait-again"}, run it again. `
    + "Your last message repeats that answer first, with any question you asked the user, then reports the follow-up. "
    + "Do this even when the app watches the pull request: it does not report a pass. Do not start in plan mode, or when the user has said to leave the pull request alone.";
}

// What an automatic follow-up may do on an open plan's branch, as a sentence to append, or "".
function planLimit(plan) {
  return {
    active: " This branch belongs to an open plan in active/: settle CI and conflicts only, and leave review comments to the plan commands.",
    review: " This branch belongs to an open plan in review/: push nothing. Wait for CI if it is still running, then report a failure or conflict and name /plan-review, which fixes it. On a pass, say only that CI passed.",
  }[plan?.lifecycle] ?? "";
}

// ---- the claim ----

// The code of an error thrown when the follow-up record or its lock cannot be written, as inside a
// sandbox that does not grant the record folder. It is not a refusal: nobody else has the pull request.
export const RECORD_UNWRITABLE = "RECORD_UNWRITABLE";
const UNWRITABLE_CODES = new Set(["EPERM", "EACCES", "EROFS"]);

// Runs one record update, rethrowing a filesystem refusal as RECORD_UNWRITABLE with the original
// code in `cause`.
function recordWrite(update) {
  try {
    return update();
  } catch (error) {
    if (!UNWRITABLE_CODES.has(error?.code)) throw error;
    throw Object.assign(new Error(`Could not write the follow-up record (${error.code})`), { code: RECORD_UNWRITABLE, cause: error });
  }
}

// Renews the claim `code` names for another 30 minutes, when the follow-up it was given for begins.
// Throws a refusal when another session has the pull request by now, or a CI wait is live on it, and
// a RECORD_UNWRITABLE error when the record cannot be written. The plan can have moved since the
// note, so `limit` says what the follow-up may do as of now. The refusal over a CI wait says it too:
// the session that ran the wait goes on from its result.
export async function renewClaim({ cwd, code, stateRoot, providers, now = Date.now }) {
  const target = await localDeliveryTarget(cwd, { providers });
  // Read first, so a plan store that cannot be read refuses without renewing the claim.
  const limit = planLimit(openPlanOfCheckout(cwd));
  let refusal = "another process is updating this branch's follow-up record; try again";
  const renewed = recordWrite(() => updateRecord(stateRoot, branchFile(target), (record) => {
    const at = now();
    if (!record.claim) refusal = "no follow-up was given for this branch";
    else if (record.claim.code !== code) refusal = `another session follows up on pull request ${record.claim.number}`;
    else if (isWaitLive(stateRoot, target.repo, record.claim.number, at)) refusal = `a CI wait is already watching pull request ${record.claim.number}${limit && `.${limit}`}`;
    else return { ...record, claim: { ...record.claim, at: new Date(at).toISOString() } };
    return null;
  }));
  if (!renewed) throw new Error(refusal);
  return { number: renewed.claim.number, limit };
}

// ---- the account names ----

// The logins whose pull requests count: the agent's account, when agents have one, and the user's
// own. `stale` asks for a fresh read; the names are kept for a day and belong to one sign-in.
function accountNames({ stateRoot, provider, account, now }) {
  const known = readRecord(stateRoot, accountsFile(provider.id));
  const adapter = provider.adapters.agentIdentity;
  const signedIn = account ? adapter.readStoredLogin(stateRoot).user : null;
  const complete = known.user && (!account || known.agent);
  const fresh = within(known.readAt, complete ? ACCOUNTS_MS : ACCOUNTS_RETRY_MS, now) && (known.signedIn ?? null) === (signedIn ?? null);
  return {
    stale: !fresh,
    logins: [known.user, account && known.agent].filter(Boolean).map((login) => login.toLowerCase()),
    userEnv: adapter.userEnv(),
  };
}

// Reads both account names from the host and keeps them. The hook starts this in the background, so
// it may take longer than a turn can wait.
export async function refreshAccountNames({ cwd, stateRoot, packageEnabled, providers, now = Date.now }) {
  const { providerId } = await localDeliveryTarget(cwd, { providers });
  const provider = forgeProviderById(providerId, { providers });
  const adapter = provider.adapters.agentIdentity;
  const account = agentAccount({ provider, stateRoot, packageEnabled });
  const signedIn = account ? adapter.readStoredLogin(stateRoot).user : null;
  // Written before the slow reads too, so the messages sent meanwhile do not each start another run.
  const keep = (names) => updateRecord(stateRoot, accountsFile(providerId), () => ({ ...names, signedIn, readAt: new Date(now()).toISOString() }));
  keep({ user: null, agent: null });
  const identity = account ? await readAccountIdentity({ provider, cwd, stateDir: stateRoot, packageEnabled: true }) : null;
  const user = identity?.userLogin ?? await adapter.readLogin({ cwd, env: adapter.userEnv() }).catch(() => null);
  keep({ user, agent: identity?.botLogin ?? null });
}
