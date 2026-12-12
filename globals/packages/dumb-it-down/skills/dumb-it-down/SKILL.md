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

The answer uses the same layout as the plan commands' completion reports, so the reader can jump
straight to the part they need. It starts with a headline line, and each section after it opens
with a labelled rule: `━━ <Section> ━━━━`. Never use `===` or `---` as dividers: under a line of
text, markdown turns them into headings. Skip a section that would be empty, but keep the order.

| Section | Holds |
| --- | --- |
| Headline (no rule) | 💡 and the point in one or two plain sentences: what is happening and why it matters to the reader |
| The big picture | The goal the original detail served, and each moving part in plain words with the job it does. Holistic first, details later |
| How it fits together | One analogy per hard-to-picture relationship (what depends on, waits for, or owns what; why one change ripples elsewhere), or a diagram |
| Back to the original | The original point, restated in the new terms, so the reader can connect it to what was said before |
| Terms (skip if familiar) | One line per term the reader may not know: `` `term`: plain meaning ``. Every name kept from the original appears here |
| Go deeper | One line offering more depth on a specific part, if a deeper layer exists |
| Needs you | Only when the original asked the reader to decide or do something: that same request, as an action. It comes last, so the reply ends on what the reader must do |

Format inside the sections:

- **Analogies** are a two-column table when they map several parts (`Real thing | In the
  analogy`), followed by one line on where the analogy breaks down, if the gap would mislead.
- **Diagrams** go in How it fits together when the relationships form a sequence or have more than
  two connected parts. Use the inline visual tool where the harness has one; otherwise a fenced
  Mermaid block or a numbered step list.
- **Bullets** hold one idea each, about twenty words at most. **Bold** only the one claim the
  reader must not miss.

A skeleton:

```text
💡 <The point, in plain words, and why it matters to you.>

━━ The big picture ━━━━
- <Goal the details served>
- <Part>: <what it is and its job>

━━ How it fits together ━━━━
| Real thing | In the analogy |
| --- | --- |
| <part> | <everyday counterpart> |
Where it breaks down: <one line>

━━ Back to the original ━━━━
<The original point in the new terms.>

━━ Terms (skip if familiar) ━━━━
- `<term>`: <plain meaning>

━━ Go deeper ━━━━
Want more on <specific part>?

━━ Needs you ━━━━
- <The decision or action the original asked for, in plain words>
```

## Rules

- **Plain words in the body, real names in Terms.** Use the plain words in the sections. Keep a
  real name in `code` only when the reader will need it to act or search, and give it a line
  under Terms.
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
- **Keep decisions visible.** If the original asked the reader to decide or do something, that
  same request goes under Needs you, in plain words.

## Check before sending

- Could someone who saw only this reply, not the earlier one, explain the point to a colleague?
- Does every section open with its `━━` rule, in the order above, with empty ones skipped?
- Is every term either in Terms or gone?
- Does each analogy map back to the real parts, by name?
- Is anything stated that the original did not support? Remove it or verify it.
