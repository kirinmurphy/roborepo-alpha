# Why each problem costs tokens

One entry per action `kind` in the report. Use it to explain the problem to someone who has not met
it; the report's own `evidence` supplies the numbers.

The idea behind all of them: a model keeps no memory between calls. Each step of a session sends the
whole conversation so far again, so anything that enters the context is paid for once when it arrives
and again on every later call. A reread costs far less than new text: 2.5% to 10% of its price, by
model. Storing new text for rereading costs more than sending it once: on Claude, a quarter more when it is
kept for 5 minutes and twice as much for 1 hour. What the model writes costs five times as much or more. Rereads are most of the tokens and a smaller part of the cost, so fewer
tokens is not always cheaper.

## long_sessions

Every tool call triggers another model call, and that call re-sends everything the session has
gathered. Step 10 carries nine steps of history; step 200 carries 199. Each
reread is cheap, but there are more of them at every step, so the price of a step climbs while its work
stays the same. Compacting replaces the history with a summary, and a fresh session starts without it.
Neither is free: the summary or the new session's context is new text again, at full price. Splitting a task
pays off once the rereads it avoids cost more than that, so not every split saves.

## startup_context

Rules, skill descriptions, tool definitions and memory load before the first message. They are not
paid for once per session: they sit at the front of the context and go out with every call. A
thousand tokens of rules in a session with 200 calls is 200,000 tokens, stored once and then reread 199
times. At 5% per reread, that costs as much as 11,000 to 12,000 new tokens. Trimming pays back in every
session, even short ones.

## oversized_tool_output

A command or tool that returns a very large result puts all of it in the context, where every later
call carries it. The jump shows up as a spike, and the session stays more expensive from then on. A
log where three lines matter costs as much as one where every line does.

## document_reads

Reading a whole file brings in every line, including the ones nobody needed, and reading the same
file again adds a second copy beside the first. Both copies stay in the context for the rest of the
session. Reading a range or searching first brings in only the part that matters.

## repeated_commands

Running the same command again with nothing changed returns the same answer, so the model pays for
another call and another copy of the output and learns nothing. It usually means the agent is stuck:
it is retrying, not diagnosing.

## redundant_test_runs

A full test suite prints a lot and takes a whole turn. Run again with no edit in between, it can only
repeat the last result. The tokens go to output already in the context.

## repeated_failing_runs

When the full suite fails the same way twice, the second run confirmed what the first one said, at
full-suite size. Rerunning only the failing test gives the same signal in a few lines, and the suite
is needed once more at the end.
