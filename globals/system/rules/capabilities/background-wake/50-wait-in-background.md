## Wait for CI in the Background

This harness wakes a session when a background command ends. After a push, start
`roborepo delivery next` with the shell tool's background option and no `--timeout`, say in one line
what you will do next, then end the turn. A headless session, or a shell tool without that option, waits in the turn.
