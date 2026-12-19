#!/usr/bin/env bash
# Reusable uninstall building blocks, extracted from uninstall.sh so `roborepo harness
# withdraw <id>` can reuse the same per-capability removal logic uninstall.sh uses, scoped to one
# provider, without executing uninstall.sh's full top-to-bottom sequence. Source this file; do not
# execute. Requires ${repo_root}, ${dry_run}, and ${HOME} to be set by the caller, and
# scripts/lib/manifests-data.sh + scripts/install/state-lib.sh + scripts/install/install-lib.sh
# already sourced (for manifest_rows, harness_detected_rows, cli_state_dir,
# root_config_drift_status, is_builtin_authored, content_matches_repo_source).

# The checkout that performed the last install, recorded in install-state.json. May differ
# from repo_root if the checkout was moved/renamed since install; used so uninstall can still
# reclaim links left by that prior path. Empty if no state file.
recorded_repo="$(read_install_repo 2>/dev/null || true)"

package_managed_bin_path() {
  case "${repo_root}" in
    */lib/node_modules/codethings-roborepo-alpha)
      echo "${repo_root%/lib/node_modules/codethings-roborepo-alpha}/bin/roborepo"
      ;;
    */node_modules/codethings-roborepo-alpha)
      echo "${repo_root%/node_modules/codethings-roborepo-alpha}/bin/roborepo"
      ;;
  esac
}

# True if a symlink at ${path} is one this repo manages: it targets the current repo_root,
# the recorded prior checkout, or the machine-local skill cache. Dangling links into a prior
# checkout or cache are also managed.
is_managed_link() {
  local path="$1"
  [[ -L "${path}" ]] || return 1

  local current
  current="$(readlink "${path}")"
  case "${current}" in
    "${repo_root}"/*) return 0 ;;
  esac
  if [[ -n "${recorded_repo}" ]]; then
    case "${current}" in
      "${recorded_repo}"/*) return 0 ;;
    esac
  fi
  case "${current}" in
    */$(cli_state_dirname)/skills/*) return 0 ;;
  esac
  # Dangling: link present but target missing -> stale link from a prior checkout path.
  [[ ! -e "${path}" ]] && return 0
  return 1
}

remove_repo_symlink() {
  local path="$1"
  is_managed_link "${path}" || return 0

  if [[ "${dry_run}" -eq 1 ]]; then
    echo "unlink: ${path}"
  else
    rm "${path}"
    echo "unlink: ${path}"
  fi
}

remove_file_if_repo_symlink() {
  local path="$1"
  local expected="$2"
  [[ -L "${path}" ]] || return 0
  # Match the exact current target, or reclaim any managed/dangling link at this path.
  if [[ "$(readlink "${path}")" != "${expected}" ]]; then
    is_managed_link "${path}" || return 0
  fi

  if [[ "${dry_run}" -eq 1 ]]; then
    echo "unlink: ${path}"
  else
    rm "${path}"
    echo "unlink: ${path}"
  fi
}

# is_builtin_authored and content_matches_repo_source come from install-lib.sh (sourced by the
# caller) — single source of truth instead of two hand-kept-in-sync copies.

# Defense-in-depth for rm -rf call sites: every path uninstall deletes must resolve (after symlink
# resolution) under a known harness home (~/.claude, ~/.codex, or any provider the registry adds
# later — from harness_detected_rows, whose home path is always the resolved manifest location
# regardless of whether that provider is currently present). content_matches_repo_source already
# makes deletion content-safe; this makes it path-safe too, so a future manifest-row bug can never
# point a delete at an arbitrary path. Aborts uninstall rather than silently skipping — a path
# outside every known home reaching here means the manifest itself is wrong and needs a human to
# look at it.
assert_under_harness_home() {
  local target="$1"
  local resolved home_path
  resolved="$(cd "$(dirname "${target}")" 2>/dev/null && pwd)/$(basename "${target}")" || resolved="${target}"
  while IFS=$'\t' read -r _id home_path _present _display_name _root_config_path _confidence; do
    [[ -z "${home_path}" ]] && continue
    case "${resolved}" in
      "${home_path}"/*) return 0 ;;
    esac
  done < <(harness_detected_rows)
  echo "abort: refusing to delete outside harness home: ${target} (resolved: ${resolved})" >&2
  exit 1
}

# Restore the user's pre-install original for a link target, if install persisted one to
# ~/.roborepo/backups/pre-install/<harness>/<basename>. Only restores into a now-vacant slot (the
# caller has already reclaimed roborepo's symlink/copy), so it never clobbers a user's own file left
# in place. Mirrors remove_root_config's restore arm for link rows.
restore_pre_install_link_backup() {
  local home_abs="$1"
  local harness="$2"
  [[ -n "${harness}" ]] || return 0

  local backup="${HOME}/$(cli_state_dirname)/backups/pre-install/${harness}/$(basename "${home_abs}")"
  [[ -e "${backup}" ]] || return 0
  [[ ! -e "${home_abs}" && ! -L "${home_abs}" ]] || return 0

  if [[ "${dry_run}" -eq 1 ]]; then
    echo "restore (link backup): ${backup} -> ${home_abs}"
  else
    mkdir -p "$(dirname "${home_abs}")"
    mv "${backup}" "${home_abs}"
    echo "restore (link backup): ${backup} -> ${home_abs}"
  fi
}

# Reclaim a managed `link` target left by install, in three passes:
#   1) a roborepo symlink (managed mode) -> remove it (is_managed_link gated).
#   2) a REAL file/dir byte-identical to the repo source (adopt-mode copy, or a legacy materialized
#      link) -> remove it. Content-matched so native/user-modified content is never deleted.
#   3) restore the user's pre-install original, if install persisted one.
# A real, content-DIVERGENT target (the user edited the copy, or it is genuinely theirs) is left in
# place by both (1) and (2) — we remove only what roborepo itself put there.
reclaim_link_target() {
  local src_rel="$1"
  local home_abs="$2"
  local harness="$3"
  local flags="${4:-}"
  local src="${repo_root}/${src_rel}"

  remove_repo_symlink "${home_abs}"

  # An `owned` row is a file only RoboRepo writes, so it is removed even when an older render left
  # content that no longer matches the repo source. No pre-install original exists to restore.
  if [[ ",${flags}," == *",owned,"* ]]; then
    # Through an old parent link into the checkout, the file is the repo's own: drop the link only.
    unlink_parent_repo_link "${home_abs}" && return 0
    if [[ -f "${home_abs}" && ! -L "${home_abs}" ]]; then
      assert_under_harness_home "${home_abs}"
      [[ "${dry_run}" -eq 1 ]] || rm -f "${home_abs}"
      echo "remove (owned file): ${home_abs}"
    fi
    return 0
  fi

  if [[ -e "${home_abs}" && ! -L "${home_abs}" ]] && content_matches_repo_source "${src}" "${home_abs}"; then
    # Defense-in-depth: content_matches_repo_source already guards against deleting user/native
    # content (any byte divergence returns false), but a manifest-row bug could still point home_abs
    # somewhere unexpected. Assert it resolves under a harness home before the rm -rf ever runs.
    assert_under_harness_home "${home_abs}"
    if [[ "${dry_run}" -eq 1 ]]; then
      echo "remove (repo copy): ${home_abs}"
    else
      rm -rf "${home_abs}"
      echo "remove (repo copy): ${home_abs}"
    fi
  fi

  restore_pre_install_link_backup "${home_abs}" "${harness}"
}

# Reclaim a rendered_rules target (CLAUDE.md / AGENTS.md):
#   1) Remove a symlink into the checkout.
#   2) Remove only Roborepo managed blocks from normal files, then restore the user's pre-install
#      backup if one was saved.
reclaim_rendered_rules_target() {
  local home_abs="$1"
  local harness="$2"

  remove_repo_symlink "${home_abs}"

  if [[ -e "${home_abs}" && ! -L "${home_abs}" ]]; then
    if grep -Eq "BEGIN managed:builtin-code-style" "${home_abs}" 2>/dev/null; then
      if command -v node >/dev/null 2>&1; then
        if [[ "${dry_run}" -eq 1 ]]; then
          node "${repo_root}/scripts/cli/rules-render.mjs" --remove-managed --dry-run "${harness}"
        else
          node "${repo_root}/scripts/cli/rules-render.mjs" --remove-managed "${harness}"
        fi
      else
        echo "skip: cannot remove managed rules blocks without node: ${home_abs}" >&2
      fi
      return 0
    fi
  fi

  restore_pre_install_link_backup "${home_abs}" "${harness}"
}

# Path to the repo's bare starter for a harness's root_config file, or empty if none exists. The
# starter is the clean baseline (no roborepo hooks/MCP/perms) we fall back to when the user had no
# config of their own before install — so uninstall leaves a working, roborepo-free file instead of
# deleting it outright.
starter_for_root_config() {
  local home_abs="$1"
  local base; base="$(basename "${home_abs}")"
  case "${base}" in
    settings.json) echo "${repo_root}/globals/harnesses/claude/settings.starter.json" ;;
    config.toml)   echo "${repo_root}/globals/harnesses/codex/config.starter.toml" ;;
    *)             echo "" ;;
  esac
}

remove_root_config() {
  local home_abs="$1"
  local harness="${2:-}"
  local src_rel="${3:-}"
  [[ -f "${home_abs}" ]] || return 0

  # The person and the harness write to this file too, so RoboRepo's settings are taken out of it and
  # theirs stay. Exit 3 means the provider cannot do that; the whole-file checks below then decide.
  if [[ -n "${harness}" && -n "${src_rel}" ]] && command -v node >/dev/null 2>&1; then
    local args=(root-config "${harness}" "${home_abs}" "${src_rel}") status=0
    [[ "${dry_run}" -eq 1 ]] && args+=(--dry-run)
    node "${repo_root}/scripts/cli/uninstall-harness-config.mjs" "${args[@]}" || status=$?
    [[ "${status}" -eq 3 ]] || return 0
  fi

  # Drift gate: a root_config file is
  # mutable and may have been hand-edited or written by a native harness flow after roborepo's own
  # last write. If the recorded sidecar hash no longer matches on-disk content, the file has drifted
  # and we do not know which parts are safe to touch — leave it in place and report the path rather
  # than deleting user-modified content (even though is_builtin_authored below would still match the
  # roborepo markers the user's edit sits on top of). Only "clean"/"unwritten"/"missing" fall
  # through to the content-based removal logic; for "unwritten" (no sidecar recorded) removal relies
  # on is_builtin_authored/content match alone.
  if [[ -n "${harness}" ]] && [[ "$(root_config_drift_status "${harness}" "${home_abs}")" == "drifted" ]]; then
    echo "skip drifted root_config (edited since roborepo last wrote it): ${home_abs}"
    return 0
  fi

  local pre_install_backup=""
  if [[ -n "${harness}" ]]; then
    pre_install_backup="${HOME}/$(cli_state_dirname)/backups/pre-install/${harness}/$(basename "${home_abs}")"
  fi

  if [[ -n "${pre_install_backup}" && -f "${pre_install_backup}" ]]; then
    # User had their own config before install — restore it verbatim.
    if [[ "${dry_run}" -eq 1 ]]; then
      echo "restore (root_config): ${pre_install_backup} -> ${home_abs}"
    else
      mv "${pre_install_backup}" "${home_abs}"
      echo "restore (root_config): ${pre_install_backup} -> ${home_abs}"
    fi
    return 0
  fi

  local starter; starter="$(starter_for_root_config "${home_abs}")"
  local remove_config=0
  if is_builtin_authored "${home_abs}"; then
    remove_config=1
  elif [[ -n "${src_rel}" ]] && content_matches_repo_source "${repo_root}/${src_rel}" "${home_abs}"; then
    remove_config=1
  elif [[ -n "${starter}" && -f "${starter}" ]] && content_matches_repo_source "${starter}" "${home_abs}"; then
    remove_config=1
  fi

  if [[ "${remove_config}" -eq 1 ]]; then
    # No pre-install backup means roborepo created this root config on a clean machine. Remove it
    # instead of resetting to a starter so uninstall leaves no builtin-authored file behind.
    if [[ "${dry_run}" -eq 1 ]]; then
      echo "remove (root_config): ${home_abs}"
    else
      rm -f "${home_abs}"
      echo "remove (root_config): ${home_abs}"
    fi
    return 0
  fi

  echo "skip user-owned root_config: ${home_abs}"
}

# Delegates to the Claude provider's mcp.remove adapter (scripts/harnesses/claude/index.mjs),
# ported from this function's own former inline bash+node — see
# scripts/test/harness-mcp-remove-characterization-check.mjs for the pinned behavior. Codex has no
# mcp.remove adapter yet (asymmetric: Codex stores MCP servers in config.toml
# [mcp_servers.*] tables, not migrated to a provider adapter), so this
# stays Claude-only, matching the original function.
remove_mcp_servers() {
  command -v node >/dev/null 2>&1 || return 0
  local dry_run_flag="false"
  [[ "${dry_run}" -eq 1 ]] && dry_run_flag="true"
  HOME_DIR="${HOME}" DRY_RUN="${dry_run_flag}" node -e '
import(process.argv[1] + "/scripts/harnesses/claude/index.mjs").then(async ({ claudeProvider }) => {
  const result = claudeProvider.adapters.mcp.remove({
    homePath: process.env.HOME_DIR + "/.claude",
    dryRun: process.env.DRY_RUN === "true",
  });
  for (const warning of result.warnings) console.log("mcp remove: " + warning);
  for (const path of result.paths) console.log("mcp prune (" + path + "): pruned");
  if (!result.ok) process.exit(1);
}).catch((err) => {
  console.error(err?.stack || String(err));
  process.exit(1);
});
' "${repo_root}" || true
}

# Strip package-injected hooks and permissions from ~/.claude/settings.json after the backup
# restore/reset above. Packages merge hooks directly into settings.json
# via mergeHooks; remove_root_config restores the pre-install backup verbatim, which can contain
# those hooks from a previous install cycle ("poisoned backup"). This pass removes whatever the
# package enablers put in, leaving only the user's genuine pre-install content.
#
# Delegates to the Claude provider's hooks.write adapter (removal semantics — scripts/harnesses/
# claude/hooks-withdraw.mjs), ported from this function's own former inline bash+node — see
# scripts/test/harness-hooks-write-remove-characterization-check.mjs for the pinned behavior.
# Claude-only: hooks.write has no Codex implementation (Codex hooks live in a separate hooks.json
# sidecar, not migrated to a provider adapter).
strip_package_hooks() {
  local settings="${HOME}/.claude/settings.json"
  [[ -f "${settings}" ]] || return 0
  command -v node >/dev/null 2>&1 || return 0

  local dry_run_flag="false"
  [[ "${dry_run}" -eq 1 ]] && dry_run_flag="true"
  HOME_DIR="${HOME}" DRY_RUN="${dry_run_flag}" node -e '
import(process.argv[1] + "/scripts/harnesses/claude/index.mjs").then(async ({ claudeProvider }) => {
  const result = claudeProvider.adapters.hooks.write({
    homePath: process.env.HOME_DIR + "/.claude",
    dryRun: process.env.DRY_RUN === "true",
  });
  for (const warning of result.warnings) console.log("strip: " + warning);
  if (result.changed) console.log("strip: removed package hooks/permissions from " + result.paths[0]);
  if (!result.ok) process.exit(1);
}).catch((err) => {
  console.error(err?.stack || String(err));
  process.exit(1);
});
' "${repo_root}" || true
}

# What applied packages registered in harness files: hooks and their scripts, config settings, MCP
# servers. Runs first, while the state that records them is still there. An optional harness id scopes
# it to one provider, for withdraw.
remove_package_registrations() {
  command -v node >/dev/null 2>&1 || return 0
  local args=(packages)
  [[ -n "${1:-}" ]] && args+=(--harness "$1")
  [[ "${dry_run}" -eq 1 ]] && args+=(--dry-run)
  node "${repo_root}/scripts/cli/uninstall-harness-config.mjs" "${args[@]}" || true
}

# The worktree-cleanup hook a person can have RoboRepo install in a repo (`git worktrees hook install`).
remove_repo_hooks() {
  command -v node >/dev/null 2>&1 || return 0
  local args=(repo-hooks)
  [[ "${dry_run}" -eq 1 ]] && args+=(--dry-run)
  node "${repo_root}/scripts/cli/uninstall-harness-config.mjs" "${args[@]}" || true
}

# Folders install makes in a harness home, removed once nothing is left in them.
remove_empty_harness_dirs() {
  local home_path="$1" name
  for name in skills commands hooks rules; do
    remove_empty_dir "${home_path}/${name}"
  done
}

# Settings a harness keeps in its background service rather than a file (OpenCode's service
# environment), removed through each provider's hostService adapter. An optional harness id scopes
# it to one provider, for withdraw.
remove_host_service_settings() {
  command -v node >/dev/null 2>&1 || return 0
  local args=(remove)
  [[ "${dry_run}" -eq 1 ]] && args+=(--dry-run)
  [[ -n "${1:-}" ]] && args+=("$1")
  node "${repo_root}/scripts/cli/harness-host-service.mjs" "${args[@]}" || true
}

# The list of repositories whose own hooks agent Git commands may run (`roborepo git trust`). It
# sits beside the agent Git hooks in the harness home, which uninstall and withdraw remove.
remove_trusted_git_hooks() {
  local home_path="$1"
  local file="${home_path}/roborepo-trusted-git-hooks"
  [[ -e "${file}" ]] || return 0
  if [[ "${dry_run}" -eq 1 ]]; then
    echo "remove: ${file}"
  else
    rm -f "${file}"
    echo "remove: ${file}"
  fi
}

remove_install_backups() {
  local dir file home_path
  while IFS=$'\t' read -r _id home_path _present _display_name _root_config_path _confidence; do
    [[ -z "${home_path}" ]] && continue
    dir="${home_path}"
    [[ -d "${dir}" ]] || continue
    # Only names install gives a backup (timestamped_path), never a person's own "x_original_y".
    for file in "${dir}"/*_original_[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9][0-9][0-9]*; do
      [[ -e "${file}" ]] || continue
      if [[ "${dry_run}" -eq 1 ]]; then
        echo "remove (backup): ${file}"
      else
        rm -rf "${file}"
        echo "remove (backup): ${file}"
      fi
    done
  done < <(harness_detected_rows)

  local pre_install_dir="${HOME}/$(cli_state_dirname)/backups/pre-install"
  if [[ -d "${pre_install_dir}" ]]; then
    if [[ "${dry_run}" -eq 1 ]]; then
      echo "remove (pre-install backups): ${pre_install_dir}/"
    else
      rm -rf "${pre_install_dir}"
      echo "remove (pre-install backups): ${pre_install_dir}/"
    fi
  fi
}

remove_preset_state() {
  local presets_dir
  presets_dir="$(cli_state_dir)/presets"
  [[ -d "${presets_dir}" ]] || return 0
  if [[ "${dry_run}" -eq 1 ]]; then
    echo "remove: ${presets_dir}/"
  else
    rm -rf "${presets_dir}"
    echo "remove: ${presets_dir}/"
  fi
}

remove_rules_state() {
  local rules_dir
  rules_dir="$(cli_state_dir)/rules"
  [[ -d "${rules_dir}" ]] || return 0
  if [[ "${dry_run}" -eq 1 ]]; then
    echo "remove: ${rules_dir}/"
  else
    rm -rf "${rules_dir}"
    echo "remove: ${rules_dir}/"
  fi
}

remove_path() {
  local path="$1"
  local label="${2:-remove}"
  [[ -e "${path}" || -L "${path}" ]] || return 0
  if [[ "${dry_run}" -eq 1 ]]; then
    echo "${label}: ${path}"
  else
    rm -rf "${path}"
    echo "${label}: ${path}"
  fi
}

# Removes ${path} like remove_path, except when the workspace is ${path} itself or sits below it.
# Then only the siblings along the way to the workspace are removed, and the folders that lead to
# it are kept, so a default uninstall never deletes user-authored workspace content.
remove_path_keeping_workspace() {
  local path="${1%/}"
  local workspace="${2%/}"
  local child
  if [[ -z "${workspace}" ]] || { [[ "${workspace}" != "${path}" ]] && [[ "${workspace}" != "${path}/"* ]]; }; then
    remove_path "${path}" "remove"
    return 0
  fi
  [[ "${workspace}" == "${path}" ]] && return 0
  [[ -d "${path}" && ! -L "${path}" ]] || return 0
  for child in "${path}"/* "${path}"/.[!.]* "${path}"/..?*; do
    [[ -e "${child}" || -L "${child}" ]] || continue
    remove_path_keeping_workspace "${child}" "${workspace}"
  done
}

# True when ${path} is the workspace, or a real folder whose entries all lead only to it: what
# remove_path_keeping_workspace leaves behind on purpose.
holds_only_workspace() {
  local path="${1%/}"
  local workspace="${2%/}"
  local child
  [[ -n "${workspace}" ]] || return 1
  [[ "${path}" == "${workspace}" ]] && return 0
  [[ "${workspace}" == "${path}/"* && -d "${path}" && ! -L "${path}" ]] || return 1
  for child in "${path}"/* "${path}"/.[!.]* "${path}"/..?*; do
    [[ -e "${child}" || -L "${child}" ]] || continue
    holds_only_workspace "${child}" "${workspace}" || return 1
  done
  return 0
}

remove_empty_dir() {
  local path="$1"
  [[ -d "${path}" ]] || return 0
  if [[ "${dry_run}" -eq 1 ]]; then
    find "${path}" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null | grep -q . || echo "rmdir: ${path}"
  else
    rmdir "${path}" 2>/dev/null && echo "rmdir: ${path}" || true
  fi
}

# Resolves the effective workspace root the same way scripts/cli/roots.mjs does: an explicit
# workspace-root.json override wins, otherwise the nested <stateRoot>/workspace default. Cleanup
# must not assume the nested placement — a relocated workspace lives at a path the user chose.
cli_workspace_dir() {
  local state_dir override
  state_dir="$(cli_state_dir)"
  if [[ -n "${ROBOREPO_WORKSPACE_ROOT:-}" ]]; then
    echo "${ROBOREPO_WORKSPACE_ROOT/#\~/${HOME}}"
    return 0
  fi
  override="${state_dir}/workspace-root.json"
  if [[ -f "${override}" ]]; then
    local resolved
    # Deliberately tolerant: a malformed override must not make uninstall fall back to the nested
    # default and then delete a directory the user never pointed at.
    resolved="$(sed -n 's/.*"workspaceRoot"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "${override}" 2>/dev/null | head -1)"
    if [[ -n "${resolved}" ]]; then
      echo "${resolved/#\~/${HOME}}"
      return 0
    fi
  fi
  echo "${state_dir}/workspace"
}

# True when the workspace sits inside the state root (the default placement). Only a nested
# workspace is ever eligible for deletion; a relocated one is left alone unconditionally.
workspace_is_nested() {
  local state_dir workspace
  state_dir="$(cli_state_dir)"
  workspace="$(cli_workspace_dir)"
  [[ "${workspace}" == "${state_dir}/"* ]]
}

# Selectively removes builtin-owned machine state. Deliberately enumerates what it deletes instead
# of removing the state root wholesale: the default workspace lives at <stateRoot>/workspace, so a
# recursive delete of the root destroys user-authored content no matter how the UI copy reads.
#
# ROBOREPO_UNINSTALL_DELETE_WORKSPACE=1 opts into removing a NESTED workspace as well. A relocated
# workspace is never removed, even with the flag: roborepo did not create that location and must
# not take responsibility for it.
remove_runtime_state() {
  local state_dir workspace
  state_dir="$(cli_state_dir)"
  workspace="$(cli_workspace_dir)"

  remove_path "${state_dir}/command-overrides.json" "remove"
  remove_path "${state_dir}/enabled-packages.json" "remove"
  remove_path "${state_dir}/applied-packages.json" "remove"
  # Package sources and the managed package store (lock, catalog caches, installed copies). A path
  # source's folder is never under here, so this removes no user-authored package.
  remove_path "${state_dir}/package-sources.json" "remove"
  # `workspace use` accepts any folder, including one inside the package store, so this removal
  # keeps a workspace that sits there.
  remove_path_keeping_workspace "${state_dir}/packages" "${workspace}"
  remove_path "${state_dir}/telemetry" "remove"
  remove_path "${state_dir}/telemetry-backups" "remove"
  remove_path "${state_dir}/backups" "remove"
  remove_path "${state_dir}/presets" "remove"
  remove_path "${state_dir}/rules" "remove"
  remove_path "${state_dir}/config-state" "remove"
  remove_path "${state_dir}/harnesses" "remove"
  remove_path "${state_dir}/repositories" "remove"
  remove_path "${state_dir}/usage" "remove"
  # Shell-command logs a removed observation package wrote here. Agent-generated records of what
  # ran, not user content, so uninstall still clears any that an older install left behind.
  remove_path "${state_dir}/capture" "remove"
  # roborepo's own log of the config writes it made (scripts/cli/write-log.mjs).
  remove_path "${state_dir}/logs" "remove"
  remove_path "${state_dir}/portal" "remove"
  remove_path "${state_dir}/skills" "remove"
  # Package-runtime assets (see scripts/cli/package-runtime-assets.mjs packageRuntimeAssetDestination).
  # The CLI's projection cleanup prunes individual files it can attribute to a package, but it runs
  # on package disable and leaves the package-runtime/ directory itself; uninstall owns the whole tree.
  remove_path "${state_dir}/package-runtime" "remove"
  # The agent bot's gh login (its token in hosts.yml), CA bundle copy, and Git include, written by
  # `roborepo git github setup`. Removing it does not revoke the token on GitHub. A workspace placed
  # inside it is kept, as in the package store above.
  remove_path_keeping_workspace "${state_dir}/github-agent" "${workspace}"
  remove_path "${state_dir}/install-state.json" "remove"
  remove_path "${state_dir}/app-root.json" "remove"
  # The copy of the permission manifest and hook-loaded modules that installed hooks read
  # (scripts/cli/hook-snapshot.mjs).
  remove_path "${state_dir}/hook-snapshot" "remove"
  remove_path "${state_dir}/initialization.json" "remove"
  remove_path "${state_dir}/experimental.json" "remove"
  # Logs and settings of the Runtime service, worktree cleanup, browser checks (with the Playwright copy
  # they install), opened terminals, skill reads, and a dismissed offer.
  local name
  for name in developer-runtime worktree-cleanup browser terminal-launch skill-visibility agent-identity; do
    remove_path_keeping_workspace "${state_dir}/${name}" "${workspace}"
  done
  # Agents' temporary files and the records of CI waits and pull request follow-ups, which RoboRepo
  # deletes by age anyway. The permission render makes these folders under the home folder even when
  # the state folder is elsewhere.
  for name in scratch delivery; do
    remove_path_keeping_workspace "${state_dir}/${name}" "${workspace}"
    remove_path_keeping_workspace "${HOME}/$(cli_state_dirname)/${name}" "${workspace}"
  done

  if [[ "${ROBOREPO_UNINSTALL_DELETE_WORKSPACE:-0}" -eq 1 ]] && workspace_is_nested; then
    remove_path "${workspace}" "remove (workspace, explicitly requested)"
    # The pointer describes a path that no longer exists, so it goes with the tree it named.
    remove_path "${state_dir}/workspace-root.json" "remove"
  elif [[ -e "${workspace}" ]]; then
    echo "preserve: ${workspace} (workspace)"
  fi

  # Only succeeds when nothing is left — preserves the state root whenever the workspace (or any
  # unrecognized user content) still lives inside it.
  remove_empty_dir "${state_dir}"
  remove_empty_dir "${HOME}/$(cli_state_dirname)"

  # Per-port PID files live under ${state_dir}/portal (removed above); a sandbox override is one file.
  if [[ -n "${ROBOREPO_PORTAL_PID_PATH:-}" ]]; then
    remove_path "${ROBOREPO_PORTAL_PID_PATH}" "remove"
  fi
}

remove_durable_install_backups() {
  remove_path "${HOME}/.cli-backups" "remove (install backups)"
}

cli_process_pids() {
  local process_root="${ROBOREPO_UNINSTALL_PROCESS_ROOT:-${repo_root}}"
  ps -ax -o pid=,command= 2>/dev/null | awk -v process_root="${process_root}" '
    index($0, process_root "/scripts/cli/main.mjs web") > 0 ||
    index($0, process_root "/scripts/install/main.sh") > 0 ||
    index($0, process_root "/scripts/cli/main.mjs mcp apply") > 0 ||
    index($0, process_root "/scripts/cli/main.mjs bundle apply --selected") > 0 ||
    index($0, process_root "/scripts/cli/main.mjs bundle apply --default") > 0 {
      print $1
    }
  '
}

# True when ${pid} is running a roborepo portal. A PID file outlives a portal that crashed or was
# killed, and the OS reuses PIDs, so a stale file can name an unrelated process. Matched on the
# entry point rather than the process root: a portal started from another checkout or the npm
# package shares this state root and is still ours to stop.
is_portal_pid() {
  local pid="$1"
  ps -o command= -p "${pid}" 2>/dev/null | grep -q '/scripts/cli/main\.mjs web'
}

stop_cli_processes() {
  local pids=()
  local pid
  local state_dir
  state_dir="$(cli_state_dir)"
  for path in "${ROBOREPO_PORTAL_PID_PATH:-}" "${state_dir}"/portal/server-*.pid; do
    if [[ -f "${path}" ]]; then
      pid="$(tr -cd '0-9' < "${path}" 2>/dev/null || true)"
      [[ -n "${pid}" && "${pid}" != "$$" ]] && is_portal_pid "${pid}" && pids+=("${pid}")
    fi
  done
  while IFS= read -r pid; do
    [[ -n "${pid}" && "${pid}" != "$$" ]] && pids+=("${pid}")
  done < <(cli_process_pids || true)
  [[ ${#pids[@]} -gt 0 ]] || return 0

  if [[ "${dry_run}" -eq 1 ]]; then
    echo "stop processes: ${pids[*]}"
    return 0
  fi

  kill "${pids[@]}" 2>/dev/null || true
  sleep 0.2
  local live=()
  for pid in "${pids[@]}"; do
    kill -0 "${pid}" 2>/dev/null && live+=("${pid}") || true
  done
  [[ ${#live[@]} -eq 0 ]] || kill -TERM "${live[@]}" 2>/dev/null || true
  echo "stop processes: ${pids[*]}"
}

# True if the CLI entry at ${path} belongs to the npm package rather than to the shell installer.
#
# WHY THIS EXISTS: npm's global bin can be any prefix, and on a machine whose npm prefix is
# ~/.local (nvm, Homebrew, or an explicit `npm config set prefix`) it is the SAME path the shell
# installer uses. Those two owners need different treatment: the shell installer's link is ours to
# delete, while npm's belongs to `npm uninstall -g` and deleting it by hand would leave npm's
# metadata claiming a package whose binary is gone.
#
# Reporting an npm-owned binary as a remnant is worse than cosmetic. The remnant check's nonzero
# exit is what `uninstallExecute` (scripts/cli/uninstall.mjs) gates the npm handoff on, so flagging
# it here suppressed the very `npm uninstall` that removes it — the binary survived every run.
is_npm_owned_cli() {
  local path="$1"
  [[ -L "${path}" ]] || return 1
  case "$(readlink "${path}")" in
    */node_modules/*) return 0 ;;
  esac
  return 1
}

check_no_active_remnants() {
  local failed=0 path pid
  local state_dir package_bin
  state_dir="$(cli_state_dir)"
  package_bin="$(package_managed_bin_path)"

  # Not in the loop below: an npm-owned binary here is expected mid-uninstall and is removed by the
  # npm handoff, not by us. A shell-installer-owned one at the same path is still a real remnant.
  local cli_entry="${HOME}/.local/bin/roborepo"
  if [[ -e "${cli_entry}" || -L "${cli_entry}" ]] && ! is_npm_owned_cli "${cli_entry}"; then
    echo "remnant: ${cli_entry}" >&2
    failed=1
  fi

  for path in \
    "${state_dir}/install-state.json" \
    "${state_dir}/app-root.json" \
    "${state_dir}/hook-snapshot" \
    "${state_dir}/presets" \
    "${state_dir}/rules" \
    "${state_dir}/command-overrides.json" \
    "${state_dir}/enabled-packages.json" \
    "${state_dir}/applied-packages.json" \
    "${state_dir}/package-sources.json" \
    "${state_dir}/packages" \
    "${state_dir}/github-agent" \
    "${state_dir}/telemetry" \
    "${state_dir}/telemetry-backups" \
    "${state_dir}/backups" \
    "${HOME}/.cli-backups" \
    "${state_dir}/initialization.json" \
    "${state_dir}/portal" \
    "${ROBOREPO_PORTAL_PID_PATH:-}"; do
    if [[ -n "${package_bin}" && "${path}" == "${package_bin}" ]]; then
      continue
    fi
    if [[ -e "${path}" || -L "${path}" ]] && ! holds_only_workspace "${path}" "$(cli_workspace_dir)"; then
      echo "remnant: ${path}" >&2
      failed=1
    fi
  done

  # The state root is only a remnant when something OTHER than the preserved workspace is left in
  # it. Managed uninstall deliberately keeps the workspace, so the root legitimately survives; a
  # blanket "state dir exists" check would report every correct preserve-by-default run as unclean.
  if [[ -d "${state_dir}" ]]; then
    local workspace leftover
    workspace="$(cli_workspace_dir)"
    while IFS= read -r leftover; do
      [[ -n "${leftover}" ]] || continue
      # A nested workspace we deliberately preserved, or a folder kept only because it leads to it.
      holds_only_workspace "${leftover}" "${workspace}" && continue
      # The pointer to a preserved relocated workspace. It is kept on purpose so a reinstall can
      # still find that workspace, so it is not a remnant either — but only while the workspace it
      # names actually exists; a dangling pointer IS leftover state.
      if [[ "${leftover}" == "${state_dir}/workspace-root.json" && -e "${workspace}" ]]; then
        continue
      fi
      echo "remnant: ${leftover}" >&2
      failed=1
    done < <(find "${state_dir}" -mindepth 1 -maxdepth 1 2>/dev/null)
  fi

  while IFS= read -r pid; do
    [[ -n "${pid}" && "${pid}" != "$$" ]] || continue
    echo "remnant process: ${pid}" >&2
    failed=1
  done < <(cli_process_pids || true)

  local profile
  for profile in "${HOME}/.zshrc" "${HOME}/.bashrc" "${HOME}/.bash_profile" "${HOME}/.profile"; do
    [[ -f "${profile}" ]] || continue
    if grep -Fq "${repo_root}/shell/" "${profile}" || grep -Fqx "# Harness config global commands" "${profile}"; then
      echo "remnant: ${profile} contains roborepo shell wiring" >&2
      failed=1
    fi
  done

  while IFS=$'\t' read -r _h kind src_rel home_abs flags; do
    case "${kind}" in
      managed_copy|link)
        if [[ ",${flags}," == *",owned,"* && -e "${home_abs}" ]]; then
          echo "remnant: ${home_abs}" >&2
          failed=1
        elif [[ -L "${home_abs}" ]] && is_managed_link "${home_abs}"; then
          echo "remnant: ${home_abs}" >&2
          failed=1
        elif [[ "${src_rel}" != "-" && -e "${home_abs}" && ! -L "${home_abs}" ]] \
          && content_matches_repo_source "${repo_root}/${src_rel}" "${home_abs}"; then
          echo "remnant: ${home_abs}" >&2
          failed=1
        fi
        ;;
      hook_fragment|managed_files)
        command -v node >/dev/null 2>&1 || continue
        local remnant
        while IFS= read -r remnant; do
          [[ -n "${remnant}" ]] || continue
          echo "remnant: ${remnant}" >&2
          failed=1
        done < <(node "${repo_root}/scripts/cli/shared-target-rows.mjs" remnants "${kind}" "${_h}" "${src_rel}" "${home_abs}")
        ;;
      root_config)
        # A drifted root_config is left in place on purpose by remove_root_config (the user edited
        # it after roborepo's last write), so it is NOT a remnant even though is_builtin_authored
        # still matches the markers underneath the edit. Only a "clean" authored file — roborepo's
        # own untouched write that removal should have deleted — counts. Post-uninstall the sidecar
        # is already gone, so drift reports "unwritten" for the deliberately-kept file and it is
        # correctly not flagged; the standalone --check-clean run (sidecar present) still catches a
        # genuinely-clean leftover.
        if is_builtin_authored "${home_abs}" \
          && [[ "$(root_config_drift_status "${_h}" "${home_abs}")" == "clean" ]]; then
          echo "remnant: ${home_abs} contains builtin-authored content" >&2
          failed=1
        fi
        ;;
      rendered_rules)
        if is_builtin_authored "${home_abs}"; then
          echo "remnant: ${home_abs} contains builtin-authored content" >&2
          failed=1
        fi
        ;;
    esac
  done < <(manifest_rows)

  local skills_home entry home_path
  while IFS=$'\t' read -r _id home_path _present _display_name _root_config_path _confidence; do
    [[ -z "${home_path}" ]] && continue
    skills_home="${home_path}/skills"
    [[ -d "${skills_home}" ]] || continue
    for entry in "${skills_home}"/*; do
      [[ -e "${entry}" || -L "${entry}" ]] || continue
      if [[ -e "${entry}/.builtin-managed" ]] || is_builtin_skill_link "${entry}"; then
        echo "remnant: ${entry}" >&2
        failed=1
      fi
    done
  done < <(harness_detected_rows)

  local commands_home command_file
  while IFS=$'\t' read -r _id home_path _present _display_name _root_config_path _confidence; do
    [[ -z "${home_path}" ]] && continue
    commands_home="${home_path}/commands"
    [[ -d "${commands_home}" ]] || continue
    for command_file in "${commands_home}"/*.md; do
      [[ -f "${command_file}" ]] || continue
      if grep -Fq "Generated by scripts/build/render-slash-commands.mjs; do not edit directly." "${command_file}" \
        && grep -Eq "Owned by package: [a-z0-9][a-z0-9-]*" "${command_file}"; then
        echo "remnant: ${command_file}" >&2
        failed=1
      fi
    done
  done < <(harness_detected_rows)

  if [[ "${failed}" -eq 0 ]]; then
    echo "ok: no active roborepo remnants"
  fi
  return "${failed}"
}

# Per-skill global skill links: not in manifest, so manifest_rows won't remove them. Every managed
# harness skill link points into the machine-local cache, dangling or not.
is_builtin_skill_link() {
  local link="$1"
  [[ -L "${link}" ]] || return 1
  case "$(readlink "${link}")" in
    */$(cli_state_dirname)/skills/*) return 0 ;;
  esac
  return 1
}

# Remove builtin-managed skills: cache entries carrying the '.builtin-managed' marker, plus
# symlinks that point into the builtin-managed cache. Never touches a user's native skill (a real
# dir without the marker).
remove_skill_links() {
  local skills_home="$1"
  [[ -d "${skills_home}" ]] || return 0
  local entry
  for entry in "${skills_home}"/*; do
    if [[ -L "${entry}" ]]; then
      if is_builtin_skill_link "${entry}"; then
        if [[ "${dry_run}" -eq 1 ]]; then
          echo "remove: ${entry}"
        else
          rm -f "${entry}"
          echo "remove: ${entry}"
        fi
      fi
    elif [[ -e "${entry}/.builtin-managed" ]]; then
      if [[ "${dry_run}" -eq 1 ]]; then
        echo "remove: ${entry}"
      else
        rm -rf "${entry}"
        echo "remove: ${entry}"
      fi
    fi
  done
}

remove_shell_wiring() {
  local profile line tmp
  line='export PATH="${HOME}/.local/bin:${PATH}"'

  for profile in "${HOME}/.zshrc" "${HOME}/.bashrc" "${HOME}/.bash_profile" "${HOME}/.profile"; do
    [[ -f "${profile}" ]] || continue
    if grep -Fq "${repo_root}/shell/" "${profile}" \
      || { [[ -n "${recorded_repo}" ]] && grep -Fq "${recorded_repo}/shell/" "${profile}"; } \
      || grep -Fqx "# Harness config global commands" "${profile}" \
      || grep -Fqx "# Harness config shell helpers" "${profile}"; then
      if [[ "${dry_run}" -eq 1 ]]; then
        echo "prune: would remove roborepo shell wiring from ${profile}"
        continue
      fi
      tmp="$(mktemp "${TMPDIR:-/tmp}/cli-profile.XXXXXX")"
      # Drop roborepo wiring lines and their marker comments. Both marker strings are written
      # verbatim by the installer (shell-snippets.sh -> "# Harness config shell helpers" before
      # its `source` lines; install-global-commands.sh -> "# Harness config global commands"
      # before the PATH export) and are removed unconditionally — a user is not expected to have
      # authored these exact strings. Dropping the marker regardless of what follows also cleans
      # up comments orphaned by earlier uninstall runs that pruned the wiring line but not the
      # marker. The installer writes a blank line before each marker, which goes with it; blank lines
      # elsewhere are left untouched. The PATH line is dropped only right after its marker: without one
      # the person wrote it themselves, and the installer found it already there.
      #
      # Wiring lines are matched against the current checkout, the recorded prior checkout, and
      # any `source ".../shell/..."` line whose target no longer exists. Keying only on repo_root
      # left a dangling `source` behind whenever the checkout had moved (or was already deleted)
      # since the wiring was written — uninstall reported success and "no active remnants" while
      # every new shell errored on the missing file. The dangling-target test is what makes this
      # safe to generalize: a user's own `source` line points at a file that exists, so it is
      # never touched; only a path roborepo can no longer account for is pruned.
      awk -v repo_root="${repo_root}" -v recorded_repo="${recorded_repo}" -v path_line="${line}" '
        # `close` is a reserved word in the awk shipped with macOS, so the end index is named
        # quote_end here rather than the more obvious close.
        function wiring_target(l,   rest, quote_end) {
          if (index(l, "source \"") != 1) return ""
          rest = substr(l, 9)
          quote_end = index(rest, "\"")
          if (quote_end == 0) return ""
          return substr(rest, 1, quote_end - 1)
        }
        $0 == path_line && after_marker { after_marker = 0; next }
        { after_marker = 0 }
        index($0, "source \"" repo_root "/shell/") == 1 { next }
        recorded_repo != "" && index($0, "source \"" recorded_repo "/shell/") == 1 { next }
        {
          target = wiring_target($0)
          if (target != "" && target ~ /\/shell\// && system("test -e \"" target "\"") != 0) next
        }
        $0 == "# Harness config shell helpers" { held = 0; next }
        $0 == "# Harness config global commands" { held = 0; after_marker = 1; next }
        held { print ""; held = 0 }
        $0 == "" { held = 1; next }
        { print }
        END { if (held) print "" }
      ' "${profile}" > "${tmp}"
      if [[ -s "${tmp}" ]]; then
        # Written in place, so the profile keeps its permissions, and a linked dotfile stays a link.
        cat "${tmp}" > "${profile}"
        rm -f "${tmp}"
        echo "prune: removed roborepo shell wiring from ${profile}"
      else
        # Nothing but RoboRepo's lines: the installer created it.
        rm -f "${tmp}" "${profile}"
        echo "remove: ${profile} (held only roborepo shell wiring)"
      fi
    fi
  done
}
