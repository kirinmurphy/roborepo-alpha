## Wait for CI in the Background

This harness wakes a session when a background command ends. After a push, start
`roborepo delivery next` with the shell tool's background option, the shell tool's own `timeout` set
to `7200000` (2 hours, its maximum: left out, the shell tool can stop the wait after 10 minutes), and
no `--timeout`, so the command's 90-minute default ends first. Say in one line what you will do next,
then end the turn. If the shell tool stopped the wait before it printed a `next:` line, start it
again. A headless session, or a shell tool without that option, waits in the turn.
