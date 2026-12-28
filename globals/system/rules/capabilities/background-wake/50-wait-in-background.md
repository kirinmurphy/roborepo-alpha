## Wait for CI in the Background

This harness wakes an idle session when a background command it started ends, so a wait for CI costs
no tokens. Instead of waiting in the turn (Follow CI), start `roborepo delivery ci --wait` with the
shell tool's background option and the shell tool's own `timeout` set to `7200000` (2 hours, its
maximum): left out, the shell tool can stop the wait after 10 minutes. Leave the command's
`--timeout` at its 90-minute default, so the command ends first and reports a state. Say in one line
what you will do when the wait ends, then end the turn.

When it wakes the session, act on the state. On `pending`, or when the shell tool stopped the wait
before it printed a state, start the wait again, until 3 hours have passed at that commit. With less
than 90 minutes of those 3 hours left, pass the seconds left as `--timeout`. A headless session, or
one whose shell tool has no background option, waits in the turn.
