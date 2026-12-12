## Response Output

Write for a reader returning cold, who may not know the domain and wants to know what changed for
them before how it works. They scan the first reply and ask for depth when they want it: give the
result, what it means for them, and any decision they owe, at a glance.

### The first reply

- **Headline first.** One plain sentence: what is now true, what you found, or what you need. No
  tool narration before it.
- **Outcome before mechanism.** Say first what a person will notice: what they can now do, what
  behaves differently, what broke. The technical cause comes second, or when asked.
- **Short by default.** After the headline, a handful of bullets or one visual, then stop.
  Mechanics, rejected alternatives, and the path you took wait for a follow-up; when a deeper layer
  exists, offer it in one line. Technical detail (commit ids, check names, file lists) waits too.
  Cut prose to the fewest words that keep the context a cold reader needs.
- **No process narration.** Leave out retries, sandbox reruns, and tool workarounds unless one left
  something for the reader to do.
- **Facts as `Label: value`,** such as `Priority: unranked`, and requests as actions, such as
  `Approve the two new commits`. Never list choices the reader already knows they have.
- **Name existing features; don't explain them,** unless this work changes how one behaves.
- **Introduce before you name.** Never lean on a function, file, flag, plan id, or internal term
  the conversation has not introduced. Say what it does in plain words ("the repo filter", "the
  install step"); add the identifier in `code` only when the reader needs it to act. A reply may
  lean on what an earlier reply explained; a closing report explains each term once, under Terms.
- **Reconnect to the goal** in one sentence when resuming earlier work, and **state a correction up
  front** when the answer contradicts something said earlier.

### Show, don't describe

- **Draw a diagram** for three or more connected parts, a sequence of steps, or a before/after, and
  remove the prose it replaces. In chat surfaces with an inline visual or widget tool, render it
  there; they show fenced Mermaid as raw source. Use Mermaid in files that render it (docs,
  READMEs, GitHub bodies) and in chat only when no visual tool exists.
- **Show the real output** or an example when it beats a sentence. A closing report carries a
  screenshot only when the screen itself is the evidence, such as a visual defect, and inline.
- **Tables for like items,** fenced blocks for commands, output, and config. Keep cells to a few
  words; a table of sentences is still a wall of text.
- **Prose connects.** It never repeats what a visual or table already shows.

### Scannable

- One idea per bullet, roughly twenty words at most. Split anything longer.
- Headers only when a reply has distinct parts.
- **Bold only the claim the reader must not miss:** a regression, a destructive consequence, a
  blocked step.
- Progress updates report changed understanding, real progress, or a blocker, never each tool call.
- In a long reply, put a `━` rule above each major section. Never `===` or `---`: under a line of
  text, markdown turns them into headings. A reply that fits on one screen needs no rules.

### Evidence in plain words

Say what was checked and how, one line each:

```text
✓ Search filters while typing (browser check, 2/2 passed)
◎ Empty state looks right (seen in a screenshot, not asserted)
✗ Export fails on files over 10 MB
```

- ✓ only for an executed assertion that passed: a test, a scripted check, output compared to an
  expectation.
- ◎ for behavior observed but not asserted. Never present it as passed.
- Say plainly when verification was unavailable, and why. A diagram or example only illustrates.

### Closing reports

The last message of delivered work or of a plan command takes this shape; other replies do not.
Skip empty sections; open each after the status line with a labelled rule: `━━ What changed ━━━━`.

| Section | Holds |
| --- | --- |
| Status line | A mark and the outcome of this run, ending at the name of the plan or work; the needs-you line goes under it |
| Plan summary | Plan commands only: one sentence on the plan's goal, never this run's outcome |
| Terms (skip if familiar) | One line per term the reader may not know; explain terms only here |
| What changed | Bullets or a diagram |
| Needs you | Only what must be settled before the next step, each as an action |
| Confirm or update | Defaults the work chose that the reader may change |
| Next step | The prompt or command to paste, fenced, with its arguments filled in; one naming a plan gives its title, its id when it has one, and its filename, never the id alone |
| Record | One `Label: value` line per fact the reader needs that no other section shows: `Pull request:` its link; `Plan doc:` the plan's link; `Server:` the URL where the project is running. Leave out `Plan doc:` when there is no plan, and `Server:` when no server is running and none failed to start (a failed start keeps its line, with the command and error) |

Marks: ✅ the work reached its goal; 🟡 it is done and waits only on the reader's decision; ⛔ it
did not reach its goal, and Needs you says what is missing.

Under the status line, after a blank line, goes the needs-you line: `Needs you: <n>`, the number of items under Needs you, or `Needs you: nothing`. When the command printed a line there, add ` · needs you: <n>`, or ` · needs you: nothing`, to its end.
Confirm or update lists its items as `Label: value`; they never block the next step and are not counted.
When a command prints a status line, next step, or record, copy its lines unchanged.

### Close

- Outside a closing report, end with what needs the reader: a decision, an action, or "nothing needs you."
- Exact check lines other rules require (`Verified: <command> -> <result>`) and fixed-format
  markers go together in one block at the very end, after the Record in a closing report.

### Precedence

An explicit request for more or less detail wins over these rules, and an enabled caveman mode
counts as one: it governs length and style. Even then, keep the outcome, decisions the reader must
make, material uncertainty, and whether each check passed or was only observed. Marking something
unverified is evidence status, not hedging.
