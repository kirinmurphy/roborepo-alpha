// What the last wait for CI learned about a pull request (`roborepo delivery ci --wait` or
// `roborepo delivery next`), kept in the state folder so another session can tell that a wait is live,
// and so three things survive a session: the number of heads in a row a check has failed on, when the
// wait at the current head began (counted again after each CI result there), and what an agent
// reported about a check on the base commit.
// One file per repo and pull request.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readJsonState, writeJsonStateAtomic } from "../../scripts/cli/state-paths.mjs";
import { CI_RECORD_STORE_ID, findRetentionStore, measureFileSet } from "../retention/index.mjs";

// One pull request's file name in a per-pull-request store. `repo` is `<host>/<owner>/<name>`.
export const pullRequestFileName = (repo, number) => `${createHash("sha256").update(`${repo}#${number}`).digest("hex").slice(0, 24)}.json`;

// Writes one file of a bounded per-pull-request store. A file that is new to the store is the moment
// to drop the ones nothing has touched within the store's limit. An agent's sandbox may write these
// folders, and so can swap one for a link: writing or pruning through it would change files elsewhere.
export function writePullRequestFile(stateRoot, storeId, fileName, data) {
  const store = findRetentionStore(stateRoot, storeId);
  if (fs.lstatSync(store.target, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`${store.target} is a link, so no record is written there. Remove the link`);
  const file = path.join(store.target, fileName);
  const isNew = !fs.existsSync(file);
  writeJsonStateAtomic(file, data);
  if (isNew) for (const old of measureFileSet({ dirPath: store.target, policy: store.policy }).files) fs.rmSync(old, { force: true });
}

const recordFile = (stateRoot, repo, number) => path.join(findRetentionStore(stateRoot, CI_RECORD_STORE_ID).target, pullRequestFileName(repo, number));

// `{ head, readAt, state, waitStartedAt, checks: { <check key>: { failedHeads, head } }, baseResults:
// { <check label>: { fails, base } } }`, or null. An agent's sandbox may write the file, and its values
// decide whether to act and are printed for agents to read, so a count that is not a whole number, a
// start time that is not a time, and a base result of any other shape count as absent.
export function readCiRecord(stateRoot, repo, number) {
  const record = readJsonState(recordFile(stateRoot, repo, number), null);
  if (typeof record?.head !== "string") return null;
  const checks = Object.entries(record.checks ?? {}).filter(([, check]) => Number.isSafeInteger(check?.failedHeads));
  const baseResults = Object.entries(record.baseResults ?? {}).filter(([, result]) => typeof result?.fails === "boolean" && typeof result.base === "string");
  const waitStartedAt = Number.isFinite(Date.parse(record.waitStartedAt ?? "")) ? record.waitStartedAt : null;
  return { ...record, waitStartedAt, checks: Object.fromEntries(checks), baseResults: Object.fromEntries(baseResults) };
}

// What a wait's rewrite of the record keeps from the one before it: when the wait at `head` began,
// and the base results, which outlive a head. The wait begins now for a head no wait has seen, and
// again once CI gave a result there, so a run restarted hours later gets its own three hours.
export function carriedFields(previous, head, now) {
  const sameHead = previous?.head === head && previous.state === "pending" && previous.waitStartedAt;
  return { waitStartedAt: sameHead ? previous.waitStartedAt : new Date(now).toISOString(), baseResults: previous?.baseResults ?? {} };
}

// Rewrites the record `change` returns from the current one. Does nothing without a record: only a
// wait creates one.
export function changeCiRecord(stateRoot, repo, number, change) {
  const record = readCiRecord(stateRoot, repo, number);
  if (record) writeCiRecord(stateRoot, repo, number, change(record));
}

// A record only informs later runs, so failing to write one never fails the wait.
export function writeCiRecord(stateRoot, repo, number, record) {
  try {
    writePullRequestFile(stateRoot, CI_RECORD_STORE_ID, pullRequestFileName(repo, number), record);
  } catch {
    // An unwritable state folder, as in some sandboxes.
  }
}

// The failure counts after one more read at `head`. Each entry holds the newest head the check failed
// on, so a check rerun at that head is not counted twice. A pass ends the row of failures; a check
// that was skipped, is still running, or is missing says nothing either way.
export function countFailedHeads(previous, head, checks) {
  const counts = { ...previous };
  for (const { key, outcome } of checks) {
    if (outcome === "succeeded") delete counts[key];
    if (outcome !== "failed") continue;
    const before = counts[key];
    counts[key] = { failedHeads: before ? before.failedHeads + (before.head === head ? 0 : 1) : 1, head };
  }
  return counts;
}
