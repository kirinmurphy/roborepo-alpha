# Why each problem costs tokens

One entry per action `kind` in the report. Use it to explain the problem to someone who has not met
it; the report's own `evidence` supplies the numbers.

The idea behind all of them: a model keeps no memory between calls. Each step of a session sends the
whole conversation so far again, so anything that enters the context is paid for once when it arrives
and again on every later call. Re-read context is usually billed at a lower rate than new input, but it
is most of the volume.

## long_sessions

Every tool call triggers another model call, and that call re-sends everything the session has
gathered. Step 10 carries nine steps of history; step 200 carries 199. The work per step stays the
same while its price climbs, so one long session costs more than two that split the same task.
Compacting replaces the history with a summary, and a fresh session starts without it.

## startup_context

Rules, skill descriptions, tool definitions and memory load before the first message. They are not
paid for once per session: they sit at the front of the context and go out with every call. A
thousand tokens of rules in a session with 200 calls is 200,000 tokens. Trimming pays back in every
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
