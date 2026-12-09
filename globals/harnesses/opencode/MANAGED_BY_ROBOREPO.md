# Managed By Roborepo

Stable OpenCode config is version-controlled in:

this repository.

Prefer editing the repo copy, not ad hoc files in `~/.config/opencode`.

RoboRepo owns the `permissions` and `policies` lists in `opencode.json`, its plugin entry in
`plugins`, and everything under `roborepo/`. Keep `opencode.json` plain JSON: RoboRepo leaves a
file with comments or trailing commas unchanged rather than rewrite it without them.

Models, providers, and sign-ins stay yours.
