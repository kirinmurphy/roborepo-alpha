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

// `absent` when CodeRabbit has not commented; `requested` with the newest request time when the
// current identity asked for a review after the head commit; otherwise `needed`.
function assess(comments, headCommittedAt) {
  if (!comments.some((comment) => byReviewer(comment) && comment.body.includes(SUMMARY_MARKER))) return { state: "absent" };
  const head = time(headCommittedAt);
  const requests = comments
    .filter((comment) => comment.viewerDidAuthor && comment.body.trim() === REQUEST_TEXT && time(comment.createdAt) > head)
    .map((comment) => comment.createdAt)
    .sort((a, b) => time(a) - time(b));
  return requests.length > 0 ? { state: "requested", requestedAt: requests.at(-1) } : { state: "needed" };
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

export const coderabbitReviewer = Object.freeze({
  id: "coderabbit",
  label: "CodeRabbit",
  requestText: REQUEST_TEXT,
  assess,
  classifyReply,
});
