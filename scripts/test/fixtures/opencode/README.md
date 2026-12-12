# OpenCode fixtures

`config.schema.json` is OpenCode's published config schema (`https://opencode.ai/config.json`),
fetched 2026-12-09, when OpenCode 2.4.6 was current. It is the OpenCode 2 format (`permissions`,
`policies`, `plugins`, `mcp.servers`). `scripts/test/opencode-provider-check.mjs` validates
RoboRepo's rendered `opencode.json` against it, because OpenCode drops a config file it cannot
read whole and falls back to its allow-all defaults.

Refresh it when the provider's tested OpenCode version moves, and rerun that check.
