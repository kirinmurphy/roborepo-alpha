---
name: dumb-it-down
description: >
  Re-explain an earlier explanation that landed as too verbose, too complex, or leaning on context
  the reader never got. Fills in the missing background, restates it in plain terms for a reader
  with some technical skill but no depth in this domain, and uses analogies for relationships that
  are hard to picture. Trigger on /dumb-it-down, "dumb it down", "explain that simpler", "ELI5",
  "I don't follow", "what does that mean", "too much jargon", or "I'm missing context". Skip when
  the user asks for more technical depth, a shorter version of something they already understood,
  a rewrite of a document for an audience, or a first explanation of a new topic.
---

# Dumb It Down

The reader asked because an explanation failed them, not because they lack ability. They usually
know how software works in general; what they lack is this domain's background and the context the
earlier answer assumed. Close that gap. Do not repeat the original in fewer words.

## Workflow

1. **Find the target.** Default to the most recent explanation in the conversation. If the user
   quoted or named a part, use only that part.
2. **Find what was assumed.** List what the original relied on but never said:
   - terms, file names, flags, or internal names used before being introduced;
   - background facts a domain insider knows (what a thing is for, why it exists);
   - the goal the details served, and how the pieces relate to each other.
   Every item on this list must be answered in the rewrite.
3. **Write the rewrite** in the shape below.
4. **Check it** against the rules before sending.

## Shape of the answer

1. **The point, in one or two sentences.** What is happening and why it matters to the reader,
   with no unexplained terms.
2. **The missing background.** Only what the reader needs to follow the rest: what each moving
   part is, in plain words, and what job it does. Holistic first, details later.
3. **An analogy** for each relationship that is hard to picture: what depends on what, what waits
   for what, what owns what, why one change ripples elsewhere. Map the analogy back explicitly
   ("the waiter is the API; the kitchen is the database") and say where it breaks down if the gap
   would mislead.
4. **The original point, restated** in the new terms, so the reader can connect it to what was
   said before.
5. **One line offering more depth** on a specific part, if a deeper layer exists.

Use a small diagram or a short step list when the relationships form a sequence or more than two
connected parts. Use the inline visual tool where the harness has one.

## Rules

- **Define on first use.** Every technical term gets a plain-words gloss the first time it
  appears, or is replaced by the plain words. Keep the real name in `code` only when the reader
  will need it to act or search.
- **Lead with why.** Purpose before mechanism: what the thing is for comes before how it works.
- **One analogy per relationship.** Pick everyday systems (a restaurant, a post office, a
  library, plumbing). Do not stack several analogies on one idea; do not use an analogy for
  something a plain sentence already explains.
- **Stay accurate.** Simplify by leaving out detail, never by saying something false. If a
  simplification hides a caveat that matters for the reader's next decision, state the caveat in
  one line.
- **No condescension.** No "simply", "just", "obviously", or "as you know". Assume the reader is
  capable and missing context.
- **Shorter than the original or not much longer.** Adding background is expected; repeating
  mechanism, rejected alternatives, or process narration is not.
- **Keep decisions visible.** If the original asked the reader to decide or do something, the
  rewrite ends with that same request, in plain words.

## Check before sending

- Could someone who saw only this reply, not the earlier one, explain the point to a colleague?
- Is every term either glossed or gone?
- Does each analogy map back to the real parts, by name?
- Is anything stated that the original did not support? Remove it or verify it.
