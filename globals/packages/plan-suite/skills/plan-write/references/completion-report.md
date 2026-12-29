# Completion Report

Every plan command ends by writing a completion report in the chat: the message it writes when it
stops, whether it finished, refused, or needs the user. Read this reference before writing one.
This reference holds the whole shape of a plan command's report; the always-loaded response output
rules give only a one-line outline of it. Each command's own instructions add only what is specific
to it.

## Contents

- The reader
- The report command
- Shape
- Terms
- Visual evidence
- Cold-reader check
- What to leave out
- `next_action`

## The reader

Write for a cold reader: the user coming back hours later from other work, or someone who never saw
the session. From the first line they see whether the run reached its goal; from the rest, what
changed for a person and what they must do. Keep it short: facts as `Label: value`, no process
narration, and features the work did not change named rather than explained. Technical detail
(commit ids, check names, files, Validator passes, the Decision Log) is offered in one line and
given when asked; much of it is already in the plan document.

## The report command

Immediately before writing the report, run this as a plain command of its own, never piped (as into
`tail` or `head`) or chained after another command, and read its whole output. A piped or chained
command loses the sandbox exemption the report has, so it cannot reach the Git host:

```sh
roborepo plans report <plan> --command <plan-command>
```

`<plan>` is the plan's `id`, which stays valid when a transition moves the file; pass the plan's
current path only when it has no `id`. `<plan-command>` is this command's name, such as
`plan-close`. Add `--outcome not-done` whenever this run did not reach its goal, even when the plan
already sits in the command's goal folder: a refused revision of a saved plan, or a `/plan-execute`
run on a review plan that stops because its worktree is missing. It lowers the status and never
raises it. Pass `--base <branch>` when the base is not `main`.

It prints, in order: the status line; each next step as a `Next step:` header (with its label after a
comma when it has one) and the prompt under it; the record lines; and, with `--harness`, a title line
last. Copy the status line, next steps, and record unchanged. The status line marks the outcome ✅,
🟡, or ⛔ and names the plan; each next step is a prompt to paste, with its label when it has one,
and names its plan by H1 title, id when it has one, and path, as in
``Work with plan "<title>" (`<id>`) at `plans/<folder>/<file>.md` ``. Copy the whole prompt: never
shorten it to the command and an id such as `/plan-promote <id>`, which leaves the reader to look
up which plan it means. The record holds a link to the plan's file on its Git host when a shipped provider serves that host
and the remote plans branch already holds the file (otherwise the plan's path, when no prompt
carries it), and its branch.
The only addition is the needs-you line under the status line. When the command exits 1 because the
plan does not resolve, write the ⛔ status line yourself, with the reason and the path of any draft file.

### Marking the session title

When you have a tool that renames your own session (in the Claude desktop app, `set_session_title`
with `self`), read your session's current title first (`get_session` with `self`), then add
`--harness <your harness id> --current-title="<that title>"` to the report command. Pass both:
without the current title there is nothing to mark. The output then ends with a title line. Act on
the last line only: earlier lines carry plan paths and prompts, which can look like it. When it
reads `Rename this session to: <title>`, set your session's title to that title, without asking;
otherwise leave the title alone. A last line that starts `Session title not marked` means the current title was
missing: read it and run the report again with it. The CLI decides: it marks only a stage title, never one the user
wrote, and puts a reviewer's badge (🐇 for CodeRabbit) after the mark once that reviewer has
submitted a review of the pull request, or accepted a review request on it, at any commit. When
the line before the title line starts `Reviewer badges not read`, the Git host was unavailable: if
you piped or chained the report, run it once more as a plain command and use that run's last line;
otherwise use this run's last line. Without such a tool, or without
a title to read, run the command as above.

## Shape

Skip empty sections, and open each one after the status line with a labelled rule:
`━━ What changed ━━━━`. The status line's mark says how the run ended: ✅ it reached its goal; 🟡 it
is done and waits only on the reader's decision; ⛔ it did not reach its goal, and Needs you says
what is missing.

| Section | In a plan report |
| --- | --- |
| Status line | The command's status line, then the needs-you line |
| Plan summary | One sentence a cold reader understands on the plan's goal, never this run's outcome. Write it fresh rather than copying the plan's Summary |
| Terms (skip if familiar) | One line per term, as Terms below describes |
| What changed | Each change as something a person would notice, outcome first, as bullets or a diagram. Visual evidence goes here. Sections the command adds follow it |
| Needs you | Only what must be settled before the next step, each as an action. A decision names its options and a recommendation |
| Confirm or update | Defaults the run chose that the reader may change, such as a priority or filename prefix |
| Next step | Each of the command's next steps, whole and fenced, under its label |
| Record | The command's record lines (its `Plan doc:` line links the plan), plus one line for each fact the reader needs that no other section shows: `Pull request:` its link, and `Server:` the URL where the project is running. Leave out `Plan doc:` when there is no plan, and `Server:` when no server is running and none failed to start (a failed start keeps its line, with the command and error) |

Under the status line, after a blank line, goes the needs-you line: `Needs you: <n>`, the number of items under Needs you, or `Needs you: nothing`. When the command printed a line there, add ` · needs you: <n>`, or ` · needs you: nothing`, to its end.
Confirm or update lists its items as `Label: value`; they never block the next step and are not counted.

Lines other rules fix at the end of a reply, such as `Verified:` lines, follow the Record.

## Terms

Every term, command, flag, file, or internal name the reader may not know gets one line under Terms
(skip if familiar), in plain words, and nothing is explained inline. Common developer knowledge and
the plan's own title and id need no line. A term explained earlier in the session still needs one:
the reader returns to the report cold.

## Visual evidence

- A relationship among three or more parts, a sequence, or a before/after is a diagram, and the
  prose it replaces is removed.
- A screenshot appears only when the screen itself is the evidence, such as a visual defect. When
  the reader can open the page, a link is enough.

Reuse evidence `/plan-execute` or `feature-verification` already captured; do not capture it again
for the report. A diagram illustrates; it never stands in for a check that did not run.

## Cold-reader check

Before delivering the report, test its terms the way a cold reader would meet them.

| Command | Check |
| --- | --- |
| `/plan-promote`, `/plan-execute`, `/plan-review`, `/plan-close` | Checker agent |
| `/plan-write`, `/plan-archive` | In-session self-check |

**Checker agent.** Start a separate agent with a fresh context; a cheaper model is fine, since the
task is reading comprehension. Give it only the drafted report, never the plan, the diff, or an
account of the session, with this instruction:

```text
You are reading a report with no other context. List every term, command, flag, id, or name you
would have to ask about before you could act on the report: one it uses without a line in its
Terms section. Do not list common developer knowledge or the
plan's own title and id. Do not guess from outside knowledge.
```

Each flagged term gains a line under Terms; nothing is explained inline. Check again after the
change. Allow at most two rewrites, then deliver; if the last check still flagged terms, say in one
line which ones.

**In-session self-check.** Where no subagent is available, and for the two commands that always use
it, run the same test as a separate step: reread the report as if seeing it for the first time and
list each term beside its line under Terms. A term with no line is unexplained. Rewrite and repeat
under the same two-rewrite cap.

The check is not shown to the user unless the cap was reached.

## What to leave out

Unless it is the point of an exception or the reader needs it to act:

- commit ids;
- counts of tasks, decisions, findings, passes, or checks;
- a passing gate, a clean validation pass, or a passing preflight;
- retries, sandbox reruns, and tool workarounds;
- file lists, Git status, validator output, and Decision Log entries;
- anything already said earlier in the report.

## `next_action`

Whenever a plan command writes a plan's `next_action`, it meets the same standard: one sentence a
cold reader can act on, naming the step in plain words and the command when there is one. The Plans
portal shows this line on its own, beside the plan's title, so it cannot lean on the session.

Not actionable: `Fix V2 findings, then rerun gate`.
Actionable: `Two review findings about the retry limit need fixing; run /plan-execute on this plan.`
