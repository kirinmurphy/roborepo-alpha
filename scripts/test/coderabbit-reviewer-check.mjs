#!/usr/bin/env node
// The CodeRabbit reviewer provider on conversation comments recorded from real pull requests: when
// CodeRabbit applies, whether this identity already asked at the current head, and how a reply to
// `@coderabbitai review` is classified.
import assert from "node:assert/strict";
import fs from "node:fs";
import { coderabbitReviewer as reviewer } from "../../modules/delivery/reviewers/coderabbit.mjs";

const fixtures = JSON.parse(fs.readFileSync(new URL("./fixtures/coderabbit-comments.json", import.meta.url), "utf8"));
const pr = (number) => fixtures[`pr${number}`];

// Applies only once CodeRabbit's summary comment is there, whatever its visible wording.
assert.deepEqual(reviewer.assess([], "2026-11-23T18:15:59Z"), { state: "absent" }, "no comment at all");
const withoutCodeRabbit = pr(91).comments.filter((comment) => comment.author !== "coderabbitai");
assert.deepEqual(reviewer.assess(withoutCodeRabbit, pr(91).headCommittedAt), { state: "absent" }, "only other people's comments");
assert.ok(!pr(83).comments[0].body.includes("fewer than 10 stars"), "PR 83's summary lacks the stars sentence");
assert.deepEqual(reviewer.assess(pr(83).comments, pr(83).headCommittedAt), { state: "needed" }, "a summary without the stars sentence");
assert.match(pr(91).comments[0].body, /Draft PR not reviewed/);
assert.deepEqual(reviewer.assess(pr(91).comments, pr(91).headCommittedAt), { state: "needed" }, "a draft's summary comment");
for (const number of [97, 101]) assert.deepEqual(reviewer.assess(pr(number).comments, pr(number).headCommittedAt), { state: "needed" });
const impostor = [{ ...pr(97).comments[0], author: "someone-else" }];
assert.deepEqual(reviewer.assess(impostor, pr(97).headCommittedAt), { state: "absent" }, "the marker counts only from CodeRabbit");
console.log("✓ CodeRabbit applies once its summary comment is present, drafts and short summaries included.");

// A request by this identity after the head commit counts; an older one, or one by someone else,
// does not. It is `requested` when it started a review or is still inside its 60-second reply wait,
// and `retry` when it was rate-limited, refused, or went unanswered for the whole wait.
assert.deepEqual(reviewer.assess(pr(94).comments, pr(94).headCommittedAt), { state: "retry", requestedAt: "2026-11-27T20:08:29Z" }, "a rate-limited request");
assert.ok(Date.parse(pr(95).headCommittedAt) > Date.parse("2026-11-27T19:25:50Z"), "PR 95's last commit followed its request");
assert.deepEqual(reviewer.assess(pr(95).comments, pr(95).headCommittedAt), { state: "needed" }, "a request older than the head");
assert.deepEqual(reviewer.assess(pr(84).comments, "2026-11-24T00:00:00Z"), { state: "needed" }, "the person's own request, read as the bot");
const asPerson = pr(84).comments.map((comment) => ({ ...comment, viewerDidAuthor: comment.author === "kirinmurphy" }));
assert.deepEqual(reviewer.assess(asPerson, "2026-11-24T00:00:00Z"), { state: "requested", requestedAt: "2026-11-24T05:33:29Z" });
const refusedReply = pr(94).comments.map((comment) => ({ ...comment, body: comment.body.replace("Review rate limited.", "Reviews are paused for this branch.") }));
assert.deepEqual(reviewer.assess(refusedReply, pr(94).headCommittedAt), { state: "retry", requestedAt: "2026-11-27T20:08:29Z" }, "a refused request");
const askedAt = "2026-11-29T14:30:00Z";
const unanswered = [...pr(97).comments, { author: "codethings-agents", viewerDidAuthor: true, createdAt: askedAt, body: "@coderabbitai review" }];
const after = (ms) => Date.parse(askedAt) + ms;
assert.deepEqual(reviewer.assess(unanswered, pr(97).headCommittedAt, after(59_000)), { state: "requested", requestedAt: askedAt }, "unanswered at 59 s: still waiting");
assert.deepEqual(reviewer.assess(unanswered, pr(97).headCommittedAt, after(60_000)), { state: "retry", requestedAt: askedAt }, "unanswered at 60 s: ask again");
assert.deepEqual(reviewer.assess(asPerson, "2026-11-24T00:00:00Z", Date.parse("2027-01-01T00:00:00Z")), { state: "requested", requestedAt: "2026-11-24T05:33:29Z" }, "a started review stays requested");
console.log("✓ A request counts only when this identity posted it after the head commit, and is retried unless it started or is still waiting.");

// Replies.
assert.equal(reviewer.classifyReply(pr(95).comments, "2026-11-27T19:25:50Z"), "started", "Action performed");
assert.equal(reviewer.classifyReply(pr(84).comments, "2026-11-24T05:33:29Z"), "started");
assert.equal(reviewer.classifyReply(pr(94).comments, "2026-11-27T20:08:29Z"), "rate-limited", "Review rate limited");
const unknown = pr(94).comments.map((comment) => ({ ...comment, body: comment.body.replace("Review rate limited.", "Reviews are paused for this branch.") }));
assert.equal(reviewer.classifyReply(unknown, "2026-11-27T20:08:29Z"), "refused", "an unknown Action not completed reply");
assert.equal(reviewer.classifyReply(pr(94).comments, "2026-11-27T20:39:43Z"), "started", "only replies after the request count");
assert.equal(reviewer.classifyReply(pr(97).comments, "2026-11-29T14:20:00Z"), "pending", "no reply yet");
const unmarked = pr(95).comments.map((comment) => ({ ...comment, body: comment.body.replace("CodeRabbit review command invocation", "something else") }));
assert.equal(reviewer.classifyReply(unmarked, "2026-11-27T19:25:50Z"), "pending", "a reply without the command marker is not an answer");
const fromSomeoneElse = pr(95).comments.map((comment) => ({ ...comment, author: comment.author === "coderabbitai" ? "mallory" : comment.author }));
assert.equal(reviewer.classifyReply(fromSomeoneElse, "2026-11-27T19:25:50Z"), "pending", "a marker posted by anyone else is ignored");
console.log("✓ Replies classify as started, rate-limited, refused, or pending.");

// The title badge: CodeRabbit accepted this identity's newest request since the head commit. A
// request still waiting, rate-limited, or refused, an older one, and no CodeRabbit at all show none.
assert.equal(reviewer.badge, "🐇");
assert.equal(reviewer.reviewActive(asPerson, "2026-11-24T00:00:00Z"), true, "a request answered with Action performed");
assert.equal(reviewer.reviewActive(pr(94).comments, pr(94).headCommittedAt), false, "a rate-limited request");
assert.equal(reviewer.reviewActive(refusedReply, pr(94).headCommittedAt), false, "a refused request");
assert.equal(reviewer.reviewActive(unanswered, pr(97).headCommittedAt), false, "a request with no reply yet");
assert.equal(reviewer.reviewActive(pr(95).comments, pr(95).headCommittedAt), false, "a started review older than the head commit");
assert.equal(reviewer.reviewActive(pr(84).comments, "2026-11-24T00:00:00Z"), false, "a request someone else posted");
assert.equal(reviewer.reviewActive([], pr(97).headCommittedAt), false, "CodeRabbit absent");
console.log("✓ The badge shows only for a review CodeRabbit accepted at the current head.");
