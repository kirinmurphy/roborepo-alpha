// Everything said on one GitHub pull request, for the `pull-requests` capability's reviewThreads:
// inline review threads, reviews, and conversation comments, each with its author's standing in the
// repo. It filters nothing: who may be listened to is decided in modules/delivery/review-threads.mjs.
// Also the writes on one thread (reviewThread, replyToThread, resolveThread), each made as whatever
// account `options.env` signs in.
import { GitHubError, graphql, unreadable } from "./client.mjs";

const REMARK = "id body createdAt url authorAssociation viewerDidAuthor author { login }";
const PAGE = "pageInfo { hasNextPage endCursor }";
const LISTS = {
  reviewThreads: `reviewThreads(first: 50, after: $after) { ${PAGE} nodes { id isResolved path line comments(first: 10) { ${PAGE} nodes { ${REMARK} } } } }`,
  reviews: `reviews(first: 50, after: $after) { ${PAGE} nodes { ${REMARK} } }`,
  comments: `comments(first: 50, after: $after) { ${PAGE} nodes { ${REMARK} } }`,
};
const THREAD_COMMENTS = `query($thread: ID!, $after: String) { node(id: $thread) { ... on PullRequestReviewThread { comments(first: 50, after: $after) { ${PAGE} nodes { ${REMARK} } } } } }`;
const listQuery = (name) => `query($owner: String!, $name: String!, $number: Int!, $after: String) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { author { login } ${LISTS[name]} } } }`;

// One comment can hold 64 KiB of text, so a page can pass runGh's usual limit.
const PAGE_MAX_BYTES = 64 * 1024 * 1024;
const MAX_PAGES = 40;

// The nodes of one paged list from `after` on. `read(after)` resolves to its connection.
async function everyPage(read, after = null) {
  const nodes = [];
  let cursor = after;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const connection = await read(cursor);
    if (!connection) throw unreadable();
    nodes.push(...connection.nodes);
    if (!connection.pageInfo.hasNextPage) return nodes;
    cursor = connection.pageInfo.endCursor;
  }
  throw new GitHubError("unavailable", "GitHub lists more review comments than RoboRepo reads");
}

const remark = (node) => ({
  id: node.id, author: node.author?.login ?? null, association: node.authorAssociation ?? null,
  viewerDidAuthor: node.viewerDidAuthor === true, body: node.body ?? "", createdAt: node.createdAt, url: node.url,
});

export async function githubReviewThreads(cwd, repo, number, options = {}) {
  const [host, owner, name] = repo.split("/");
  const query = (text, variables) => graphql(cwd, host, text, variables, { ...options, maxBuffer: PAGE_MAX_BYTES });
  let author = null;
  const list = (key) => everyPage(async (after) => {
    const pr = (await query(listQuery(key), { owner, name, number, after }))?.repository?.pullRequest;
    author = pr?.author?.login ?? author;
    return pr?.[key];
  });
  const [threadNodes, reviewNodes, commentNodes] = await Promise.all([list("reviewThreads"), list("reviews"), list("comments")]);
  const threads = [];
  for (const thread of threadNodes) {
    const { nodes, pageInfo } = thread.comments;
    const rest = pageInfo.hasNextPage
      ? await everyPage(async (after) => (await query(THREAD_COMMENTS, { thread: thread.id, after }))?.node?.comments, pageInfo.endCursor)
      : [];
    threads.push({
      id: thread.id, url: nodes[0]?.url ?? null, path: thread.path, line: thread.line ?? null, resolved: thread.isResolved === true,
      comments: [...nodes, ...rest].map(remark),
    });
  }
  return {
    author, threads,
    // A review with no text only wraps its inline comments, which the threads already hold.
    reviews: reviewNodes.map(remark).filter((review) => review.body.trim() !== ""),
    comments: commentNodes.map(remark),
  };
}

const THREAD = "query($thread: ID!) { node(id: $thread) { ... on PullRequestReviewThread { id isResolved pullRequest { number repository { nameWithOwner } } } } }";
const REPLY = "mutation($thread: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $thread, body: $body }) { comment { url } } }";
const RESOLVE = "mutation($thread: ID!) { resolveReviewThread(input: { threadId: $thread }) { thread { isResolved } } }";

// { id, number, repo: "owner/name" (lowercased), resolved } for a review thread, or null when the id
// names anything else or nothing.
export async function githubReviewThread(cwd, repo, threadId, options = {}) {
  const [host] = repo.split("/");
  let node;
  try {
    node = (await graphql(cwd, host, THREAD, { thread: threadId }, options))?.node;
  } catch (error) {
    // GitHub answers an id that names nothing with a NOT_FOUND GraphQL error.
    if (/could not resolve to a node/i.test(error.ghStderr ?? error.message)) return null;
    throw error;
  }
  if (!node?.id || !node.pullRequest) return null;
  return { id: node.id, number: node.pullRequest.number, repo: String(node.pullRequest.repository?.nameWithOwner ?? "").toLowerCase(), resolved: node.isResolved === true };
}

export async function githubReplyToThread(cwd, repo, threadId, body, options = {}) {
  const [host] = repo.split("/");
  const url = (await graphql(cwd, host, REPLY, { thread: threadId, body }, options))?.addPullRequestReviewThreadReply?.comment?.url;
  if (!url) throw unreadable();
  return { url };
}

export async function githubResolveThread(cwd, repo, threadId, options = {}) {
  const [host] = repo.split("/");
  const resolved = (await graphql(cwd, host, RESOLVE, { thread: threadId }, options))?.resolveReviewThread?.thread?.isResolved;
  if (resolved !== true) throw unreadable();
  return { resolved };
}
