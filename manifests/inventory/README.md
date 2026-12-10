# manifests/inventory

The **supplied catalog** — the config items roborepo ships and fans out to the harnesses.
This is the place to *add things*. It is deliberately separate from `manifests/platform/`
(the install/verify/render plumbing) so adding an item can never accidentally disturb how
the installer wires `~/.claude` / `~/.codex`.

## Files

| File | What it holds | How to add an item |
| --- | --- | --- |
| `mcp-presets.json` | MCP server presets offered by `roborepo mcp add` | **Hand-edit.** No add command. `roborepo mcp add` *reads* a preset and writes it into live config; it never writes back here. |
| `agent-permissions.json` | Flat permission behaviors and arbitrary command buckets (`allow` / `ask` / `deny`) | **Hand-edit.** No add command. The renderer (`roborepo config permissions --render`) reads the buckets and generates the `globals/*` blocks; it never writes back here. |
| `package-categories.json` | Valid package presentation categories for onboarding and Config UI | **Hand-edit.** Package configs reference these stable IDs. |
| `retired-packages.json` | Built-in packages removed from the catalog, each with the hooks, MCP servers, and config patches it registered, so `roborepo update` can take them out of installs that applied it | **Hand-edit, when removing a package** that has `hooks`, `mcp`, or `config-patch` resources. `{ id, label, components }`; a hooks component carries its fragment inline as `fragment` and its script basenames as `scripts`. |
| `trusted-package-sources.json` | Vetted third-party GitHub repos, each pinned to a reviewed commit, offered as **trusted** package sources | **Hand-edit, after review.** `{ repo, commit, description }`; `commit` is a full SHA. See [Package Sources](../../docs/internal/package-sources.md#git-sources). |
| `suggested-package-sources.json` | GitHub repos suggested on the Agents page's Remote tab and by `roborepo package source suggested`, which the user can add in one step | **Hand-edit.** Append `{ repo, description }`: `repo` is a `https://github.com/<owner>/<repo>` URL not already listed; `description` is one line saying what it offers. No commit: an added suggestion follows the repo's default branch. `scripts/test/package-source-git-check.mjs` checks the shipped list. |

## Package-owned resources

Optional packages now live under `globals/packages/<package-id>/package.config.json`.
Skill invocation policy, slash-command entrypoints, and skill trigger fixtures are declared inside
the owning package, not in separate inventory manifests. Trigger fixtures live in an optional
`globals/packages/<package-id>/skill-triggers.json`.

`roborepo package dev create` and `roborepo package dev add-skill` write package directories. The remaining
inventory files are hand-edited shared registries.

After editing any file here, run `roborepo doctor` (and `roborepo config permissions --check` /
`roborepo skill render-commands --check` for the rendered ones) to confirm nothing drifted. After
editing a package's `skill-triggers.json`, run `roborepo skill triggers --check`.
