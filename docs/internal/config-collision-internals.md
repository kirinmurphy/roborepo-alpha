# Config Collision Internals

Implementation notes for root-config drift and collision handling, for people changing the
installers. User-facing behavior is in
[Config Collision Handling](../user/reference/config-collision-handling.md).

## Install Paths

All three install paths (`presets.mjs` JS bundle-apply,
`install-lib.sh` bash direct-installer, `install-windows.ps1` PowerShell) implement the drift check. On
Windows both the `Invoke-RootConfigPreflight` collision resolver and the later
`Export-UserConfig` write path are drift-aware, so a clean baseline change is not wrongly prompted as
a collision.

In the full `scripts/install/main.sh` flow, the JS bundle apply (`presets.mjs` `copyItem`) runs
before the bash `export_user_config`, so it decides what happens to a drifted root config first.
Both paths must apply the same policy table, and staging skips a candidate identical to one already
staged so the two passes do not stage twice.

## Uninstall

Uninstall takes RoboRepo's settings out of a root config and keeps the rest, drifted or not, through
`scripts/cli/uninstall-harness-config.mjs`:

1. `packages` undoes each applied package from its recorded registrations: hooks and their scripts,
   config patches, MCP servers. It runs first, while that state still exists.
2. `root-config` calls the provider's `rootConfig.withdraw(current, { ours, original, applied })`. `ours` is what
   RoboRepo renders into an empty config; `original` is the pre-install backup; `applied` is that backup
   as RoboRepo changed it, which tells a value the person deleted from one RoboRepo removed. The result is
   the original, without the person's later deletions, plus everything in the current file that is not
   RoboRepo's. An original that was not plain JSON is not used: RoboRepo never writes to such a file, so the
   person has rewritten it since. Entries that point into `~/.roborepo/workspace` are the person's. An empty result deletes the file. The backup is then deleted, so a later install makes its own.
3. `repo-hooks` removes the `post-merge` cleanup hook, by its marker, from each checkout in the registry.

A file the provider cannot read (an `opencode.json` with comments) is left with a warning. A provider
without `withdraw`, or a machine without Node, falls back to the hash: `remove_root_config` then deletes
only a file that is `clean`, or never written and recognizably RoboRepo's. `harness withdraw <id>` uses
steps 1 and 2 for one harness.

## Drift View

`roborepo config root inspect` (terminal) and the `/agents` portal
drift chip both render from one shared producer, `config.mjs::buildRootConfigView()`, which maps each
harness to a single state: `not-installed`, `unwritten`, `in-sync`, or `drifted`. A drifted root config
is merged on the next apply under `keep` and `overwrite` alike (backup first), so there is no staged
state: `presets.mjs` and `install-lib.sh` remove any `*_update_TIMESTAMP` sibling an earlier release
left beside the file.

`harness-write-guard.mjs` refuses harness-config writes when the state root is in a temporary
directory but `HOME` is not. It runs in `writeRootConfig`, at package enable/disable/reconcile and
bundle apply, and as the installer's first check in `main.sh`.

## Tests

Run:

```sh
./scripts/test/test-install-collisions.sh
./scripts/test/test-cli.sh
node scripts/test/root-config-state-check.mjs
```

These tests use temporary home directories and cover collision policies, backup behavior, rendered
rules, package toggles, and uninstall restoration. `test-install-collisions.sh` includes root-config
drift regression coverage:

- `test_root_config_drift_silent_update_vs_real_collision` — a baseline change updates silently, a
  real user edit is treated as a collision.
- `test_root_config_keep_policy_does_not_record_false_clean` — `keep` policy must not record a write
  for a file it left untouched.
- `test_uninstall_preserves_drifted_root_config` /
  `test_uninstall_check_clean_tolerates_drifted_root_config` — uninstall cleans a drifted root config
  and keeps the user's settings, and `--check-clean` passes afterwards.
  `uninstall-leaves-nothing-check.mjs` compares whole homes before install and after uninstall.
- `test_windows_installer_root_collision_dedup_and_drift` — the Windows installer's collision menu is
  a single shared helper, and its preflight is drift-aware (structural assertions; no PowerShell on
  the host).
- `test_full_install_drifted_root_config_honors_policy` — runs the full `main.sh` flow with stub
  harness binaries and checks `keep`, `overwrite`, and `abort` against a drifted root config.

`root-config-state-check.mjs` unit-tests the hash sidecar directly; `root-config-view-check.mjs`
unit-tests the per-harness drift *view* (`not-installed` / `unwritten` / `in-sync` / `drifted`) that both `roborepo config root inspect` and the `/agents` portal drift chip render
from. Both are wired into `test-cli.sh`.
