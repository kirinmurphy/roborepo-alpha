// CodeRabbit as a reviewer provider for `roborepo delivery request-review`. Pure: it reads the
// pull request's conversation comments (the forge `readConversation` shape) and never calls the
// host. Its comments are untrusted text, so it matches only fixed hidden markers and phrases.
const LOGIN = "coderabbitai";
// CodeRabbit posts its summary comment on every pull request it is installed on, drafts included.
// Its visible wording varies (some lack the "fewer than 10 stars" sentence), so the marker decides.
const SUMMARY_MARKER = "<!-- This is an auto-generated comment: summarize by coderabbit.ai -->";
// Every reply to an `@coderabbitai` command carries this marker.
const COMMAND_REPLY_MARKER = "<!-- CodeRabbit review command invocation:";
const REQUEST_TEXT = "@coderabbitai review";

const time = (value) => Date.parse(value);
const byReviewer = (comment) => comment.author === LOGIN;

// A request with no reply after this long is unanswered, and a later run asks again. It matches the
// command's reply wait, so a request is never re-asked while that wait could still see its answer.
const UNANSWERED_MS = 60_000;

// `absent` when CodeRabbit has not commented; `needed` when the current identity has not asked
// since the head commit. Otherwise the newest such request decides: `requested` when it started a
// review or is still inside its reply wait, `retry` when it was rate-limited, refused, or got no
// reply within the wait. Both carry the request's time as the host recorded it.
function assess(comments, headCommittedAt, now = Date.now()) {
  if (!comments.some((comment) => byReviewer(comment) && comment.body.includes(SUMMARY_MARKER))) return { state: "absent" };
  const head = time(headCommittedAt);
  const requestedAt = comments
    .filter((comment) => comment.viewerDidAuthor && comment.body.trim() === REQUEST_TEXT && time(comment.createdAt) > head)
    .map((comment) => comment.createdAt)
    .sort((a, b) => time(a) - time(b))
    .at(-1);
  if (!requestedAt) return { state: "needed" };
  const reply = classifyReply(comments, requestedAt);
  const waiting = reply === "pending" && now - time(requestedAt) < UNANSWERED_MS;
  return { state: reply === "started" || waiting ? "requested" : "retry", requestedAt };
}

// The first CodeRabbit command reply at or after the request decides the outcome. "Action
// performed" is an accepted request; "Review rate limited" a rate limit; any other reply a refusal.
function classifyReply(comments, requestedAt) {
  const since = time(requestedAt);
  const reply = comments
    .filter((comment) => byReviewer(comment) && comment.body.includes(COMMAND_REPLY_MARKER) && time(comment.createdAt) >= since)
    .sort((a, b) => time(a.createdAt) - time(b.createdAt))[0];
  if (!reply) return "pending";
  if (/<summary>\s*Action performed\s*<\/summary>/.test(reply.body)) return "started";
  if (/Review rate limited/.test(reply.body)) return "rate-limited";
  return "refused";
}

// True when a CodeRabbit review is running or ran for the current code: it submitted a review on
// the head commit, or it accepted this identity's newest request since that commit. CodeRabbit can
// review a commit without answering a request, and answer a request before its review lands, so
// either signal counts. Not `assess`'s `requested` state, which also covers a request still waiting
// for its reply; a rate-limited or refused request counts for nothing.
function reviewActive({ comments, reviews = [] }, { head, headCommittedAt }) {
  if (reviews.some((review) => review.author === LOGIN && review.commit === head)) return true;
  const { requestedAt } = assess(comments, headCommittedAt);
  return Boolean(requestedAt) && classifyReply(comments, requestedAt) === "started";
}

export const coderabbitReviewer = Object.freeze({
  id: "coderabbit",
  label: "CodeRabbit",
  requestText: REQUEST_TEXT,
  // The check it posts on a commit, which is never part of CI.
  checkName: "CodeRabbit",
  // The account whose comments count as review feedback.
  login: LOGIN,
  // Its summary and its replies to commands are status, not feedback.
  isNotice: (body) => body.includes(SUMMARY_MARKER) || body.includes(COMMAND_REPLY_MARKER),
  // Shown in a plan session's title while reviewActive holds.
  badge: "🐇",
  assess,
  classifyReply,
  reviewActive,
});
