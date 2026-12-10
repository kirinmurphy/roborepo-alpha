# Managed By Roborepo

Stable OpenCode config is version-controlled in:

this repository.

Prefer editing the repo copy, not ad hoc files in `~/.config/opencode`.

In `opencode.json` RoboRepo owns its plugin entry in `plugins` and the rules it wrote in
`permissions` and `policies`. Rules you add there stay: your `permissions` win over RoboRepo's, and
its denied `policies` hold whatever you allow. Everything under `roborepo/` is RoboRepo's.

Keep `opencode.json` plain JSON: RoboRepo leaves a file with comments or trailing commas unchanged
rather than rewrite it without them.

Models, providers, and sign-ins stay yours.
