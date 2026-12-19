## Wait for CI in the Background

This harness wakes an idle session when a background command it started ends, so a wait for CI costs
no tokens. Instead of waiting in the turn (Follow CI), start `roborepo delivery ci --wait` with the
shell tool's background option and the default timeout. Say in one line what you will do when the wait
ends, then end the turn.

When it wakes the session, act on the state. On `pending`, start the wait again, until 3 hours have
passed at that commit. A headless session, or one whose shell tool has no background option, waits in
the turn.
