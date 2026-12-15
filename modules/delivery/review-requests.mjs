// `roborepo delivery request-review`: asks each automated reviewer installed on the current pull
// request for a review once per head commit, asking again when the last request did not start one,
// and reports how the reviewer answered. Reviewer providers (modules/delivery/reviewers/) are pure
// readers of the conversation; every host call
// goes through the forge provider's `pull-requests` capability, so nothing here names a reviewer
// or a Git host.
import { setTimeout as sleep } from "node:timers/promises";
import { currentPullRequest, pullRequestsOf, requireUnchangedTarget } from "./operations.mjs";
import { coderabbitReviewer } from "./reviewers/coderabbit.mjs";

export const PROVIDERS = Object.freeze([coderabbitReviewer]);

// A reviewer's first comment lands seconds after a pull request opens, so a pull request younger
// than this gets a wait for it before a provider is judged absent.
const RECENT_PULL_REQUEST_MS = 60_000;

// Reads until `done` holds or the wait runs out, returning the last read. The first value is
// checked before any sleep, so an answer already present costs no wait.
async function readUntil(read, first, done, waitMs, pollMs) {
  const deadline = Date.now() + waitMs;
  let value = first;
  while (!done(value) && Date.now() < deadline) {
    await sleep(Math.max(0, Math.min(pollMs, deadline - Date.now())));
    value = await read();
  }
  return value;
}

function headCommittedAt(conversation, head) {
  const commit = conversation.commits.find((entry) => entry.oid === head);
  if (!commit?.committedAt) throw new Error(`The pull request's commits do not include the pushed head ${head}`);
  return commit.committedAt;
}

function outcomeLine(provider, outcome, replyWaitMs) {
  const lines = {
    started: "review started",
    "rate-limited": `rate-limited. Re-request it later with ${JSON.stringify(provider.requestText)}`,
    refused: "request not completed. Check the pull request",
    pending: `no answer within ${Math.round(replyWaitMs / 1000)} s. Check the pull request`,
  };
  return `${provider.label}: ${lines[outcome]}`;
}

// The badges of every reviewer whose review is active at the pull request's head commit, for a
// session title. Read-only: posts nothing and waits for nothing. Any refusal (no single open pull
// request at the pushed head) or host failure gives no badges, since a badge is never worth failing
// the caller over.
export async function reviewBadges(cwd, { providers = PROVIDERS } = {}) {
  try {
    const { pr, target } = await currentPullRequest(cwd);
    const conversation = await pullRequestsOf(target).readConversation(cwd, target.repo, pr.number);
    // Null when the host's commit list leaves the head out (a very long pull request). A review
    // submitted on the head still counts then; only an accepted request needs the time.
    const committedAt = conversation.commits.find((entry) => entry.oid === target.head)?.committedAt ?? null;
    return providers
      .filter((provider) => provider.badge && provider.reviewActive?.(conversation, { head: target.head, headCommittedAt: committedAt }))
      .map((provider) => provider.badge);
  } catch {
    return [];
  }
}

// Returns one line per provider that applies; an empty list means no reviewer is installed.
// The CLI passes no options; tests pass their own providers and short waits.
export async function requestReviews(cwd, { providers = PROVIDERS, commentWaitMs = 20_000, replyWaitMs = 60_000, pollMs = 2_000 } = {}) {
  const { pr, target } = await currentPullRequest(cwd);
  const host = pullRequestsOf(target);
  const read = () => host.readConversation(cwd, target.repo, pr.number);
  let conversation = await read();
  const committedAt = headCommittedAt(conversation, target.head);
  const assess = (provider, current) => provider.assess(current.comments, committedAt, Date.now());
  if (Date.now() - Date.parse(conversation.createdAt) < RECENT_PULL_REQUEST_MS) {
    conversation = await readUntil(read, conversation,
      (current) => providers.every((provider) => assess(provider, current).state !== "absent"), commentWaitMs, pollMs);
  }

  const lines = [];
  for (const provider of providers) {
    const assessment = assess(provider, conversation);
    if (assessment.state === "absent") continue;
    // `needed` and `retry` both post; `requested` reports the earlier request's outcome.
    const already = assessment.state === "requested";
    // A retry's earlier request stays visible after the new one posts, so only a newer request
    // answers this run, and until it shows the outcome is pending.
    const earlierAt = assessment.state === "retry" ? Date.parse(assessment.requestedAt) : -Infinity;
    if (!already) {
      await requireUnchangedTarget(cwd, target);
      await host.comment(cwd, target.repo, pr.number, provider.requestText);
      conversation = await read();
    }
    // The request's own time, as the host recorded it, bounds which reply answers it.
    const requestedAt = (current) => {
      const now = assess(provider, current);
      const at = now.state === "requested" || now.state === "retry" ? now.requestedAt : null;
      return at && Date.parse(at) > earlierAt ? at : null;
    };
    const outcome = (current) => {
      const at = requestedAt(current);
      return at ? provider.classifyReply(current.comments, at) : "pending";
    };
    conversation = await readUntil(read, conversation, (current) => outcome(current) !== "pending", replyWaitMs, pollMs);
    lines.push(`${already ? "already requested: " : ""}${outcomeLine(provider, outcome(conversation), replyWaitMs)}`);
  }
  return lines;
}
