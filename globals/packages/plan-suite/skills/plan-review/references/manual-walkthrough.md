# Walk the human through the open checks

Open `## Not tested` entries are settled one at a time, in conversation, before approval is
requested. A list handed over at the end makes the human keep the count, run everything unprompted,
and report results from memory. The walkthrough keeps the count for them and reads results itself
wherever a result can be read.

The human still performs every action an agent may not. What changes is who compares the result
with the expectation: for a check with an observable result, the agent does.

`## Post-merge checks` entries are not part of the walkthrough: they need the merge, and `/plan-close`
settles them.

## Sort the entries first

Retry each `Blocked:` entry and run every check an agent can (step 5) before starting, so the
walkthrough holds only what needs the human. Then give each remaining entry one kind:

| Kind | The entry asks for | Who acts | Who judges |
| --- | --- | --- | --- |
| Run | A command or workflow with output an agent can read | The human runs it | The agent, from the output |
| Observe | An action in a UI or another system | The human performs it | The agent where the aftermath is readable; otherwise the human, answering one yes/no question |
| Judge | Look, feel, wording, or any other human judgment | The human | The human, in their own words |

A `Blocked:` entry still refused after the retry is a Run check: the human may run the command
themselves instead of allowing the tool.

Order the walkthrough Run, then Observe, then Judge, and keep checks that share setup next to each
other. State the total before the first check, and mirror the list in the harness's task list where
it has one.

## One check per turn

Present one check, or two that share the same setup, then stop and wait. Each check shows:

1. its position (`Check 3 of 7`) and what it proves, in one sentence;
2. the expected result, written before the human acts. An entry that gives none gets one now,
   derived from the plan's acceptance criteria, never from the output once it arrives;
3. the action, by kind:
   - **Run:** one runnable command, in the form the harness lets the human run in place (in Claude
     Code, a single-line shell block or a command staged in the terminal panel). Do the setup an
     agent may do first, so the human runs one command, not a recipe.
   - **Observe:** start the server, open the page, and prepare the state yourself; leave the human
     the one action only they may take, named by the control they click and where it is.
   - **Judge:** show the thing to judge (open the page, or put the screenshot or text in the
     conversation) and ask the specific question the entry poses.

Then read the result:

- **Run:** read the output through the harness (the terminal panel, or the command's returned
  output). Where the harness shows none, ask the human to paste it. Never judge from "it worked".
- **Observe:** read the aftermath yourself when it exists: the file written, the API response, the
  log line, the page's contents. Ask the human only for what cannot be read, as a yes/no question
  that quotes the expected result.
- **Judge:** take the human's answer as given.

## Record each result as it lands

Save the plan after every check, so an interrupted walkthrough resumes at the first open entry
instead of starting over.

| Result | Record |
| --- | --- |
| Run or Observe, the result the agent read matches the expectation | Checked, ending `— Run by the user <date> at <commit>: <command or action> → <what the agent read>` |
| Observe answered by the human, or Judge, and the answer confirms the expected result | Checked, ending `— Confirmed by the user <date>: "<their answer>"` |
| The result, read or reported, does not match | The entry stays open. Record a finding, fix it as in step 5, then repeat this check and every earlier check the fix could have changed |
| The result is unclear | The entry stays open. Say what was expected and what was seen, and ask; never round an unclear result up to a pass |
| The human skips or defers it | The entry stays open; move to the next check and name it again at the end |

`Run by the user` is evidence the agent read, so it needs both halves: the human performed the
action, and the agent read the result itself. A result the human only describes is `Confirmed by
the user`, quoted. A Judge check is never cleared from output, a screenshot, or the agent's own
reading.

A fix that changes implementation moves the reviewed commit: finish step 5's checks for it before
continuing, and rerun the checks already cleared at the earlier commit when the fix touches what
they cover.

## Finish

When the last check is settled, report the tally in one line (cleared, failed and fixed, skipped)
and return to step 6. Skipped or open entries keep `### Result` pending and are named as what blocks
approval. The human's own feedback beyond the listed checks is welcome at any point and is handled
as step 6b describes; the walkthrough only settles the checks the plan made explicit.
