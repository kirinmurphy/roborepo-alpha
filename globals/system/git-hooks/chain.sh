# Sourced by every hook in this directory. Agent shells point core.hooksPath here (through
# GIT_CONFIG_* environment variables set in the harness config), which would otherwise hide the
# repo's own hooks. roborepo_chain_hook runs the hook git would have run without that override.
#
# Agent push, pull, fetch, checkout and switch can run outside the agent's sandbox, and the repo's
# hooks, and every file they call, live where the agent edits. So the hooks those commands fire
# run only for a repository the developer trusted (`roborepo git trust`), and only from a checkout
# Git itself records for it, outside the folders every agent session may write.

# The hooks an excluded command can fire. The others (pre-commit, applypatch-msg, pre-applypatch,
# post-applypatch) fire only for commands that run in the sandbox, so they chain as before.
ROBOREPO_TRUST_GATED_HOOKS=" pre-push pre-merge-commit prepare-commit-msg commit-msg post-merge pre-rebase post-checkout post-commit post-rewrite pre-auto-gc "

roborepo_repo_hooks_dir() {
  # Last value wins, as in git; the "command" scope is our own override, so it is skipped.
  dir=$(git config --show-scope --type=path --get-all core.hooksPath 2>/dev/null \
    | awk -F '\t' '$1 != "command" { value = $2 } END { print value }')
  if [ -z "$dir" ]; then
    common=$(git rev-parse --git-common-dir 2>/dev/null) || return 1
    dir="$common/hooks"
  fi
  printf '%s\n' "$dir"
}

ROBOREPO_NL='
'
ROBOREPO_SOH=$(printf '\001')

roborepo_has_newline() {
  case $1 in *"$ROBOREPO_NL"*) return 0 ;; esac
  return 1
}

# Prints the one line a command printed, or fails when it failed or its output holds a line break.
# Command substitution strips every trailing newline, so a path `<worktree>\n` would otherwise read
# as `<worktree>`; the `.` sentinel keeps them, and exactly the one newline the command ends with is
# removed.
roborepo_one_line() {
  out=$("$@" && echo .) || return 1
  out=${out%.}
  out=${out%"$ROBOREPO_NL"}
  roborepo_has_newline "$out" && return 1
  printf '%s\n' "$out"
}

roborepo_physical_pwd() {
  CDPATH= cd -- "$1" 2>/dev/null && pwd -P
}

# The real path of a folder, or failure, including for a path whose real form holds a line break.
# CDPATH is cleared so cd resolves only the given path and prints nothing into the result.
roborepo_real_dir() {
  roborepo_one_line roborepo_physical_pwd "$1"
}

# Succeeds when $1 is inside one of the folders any agent session's sandbox may write:
# manifests/inventory/agent-permissions.json `temporaryLocations` and the delivery record folders
# (scripts/harnesses/delivery-records.mjs), each also by its real path, since one may be a link
# (~/.roborepo/scratch to another disk). $2 is the real home folder. A check keeps this list
# covering both.
roborepo_in_temporary_folder() {
  for root in /tmp /private/tmp /var/folders /private/var/folders \
    "$2/.roborepo/scratch" "$2/Library/Application Support/Claude/side-session-notes" \
    "$2/.roborepo/delivery/ci" "$2/.roborepo/delivery/follow-up"; do
    case $1/ in "$root"/*) return 0 ;; esac
    real_root=$(roborepo_real_dir "$root") || continue
    case $1/ in "$real_root"/*) return 0 ;; esac
  done
  return 1
}

# The same, for each folder roborepo_repo_trusted found that may be the home folder.
roborepo_in_any_temporary_folder() {
  roborepo_in_temporary_folder "$1" "$home" \
    || roborepo_in_temporary_folder "$1" "$home_above" \
    || roborepo_in_temporary_folder "$1" "$home_top"
}

# Succeeds when the current checkout belongs to a repository listed in the trust file beside this
# hooks folder, is a worktree Git records for it, and is outside the temporary folders.
roborepo_repo_trusted() {
  hooks_dir=$(dirname "$0")
  trust_file="$hooks_dir/../roborepo-trusted-git-hooks"
  [ -r "$trust_file" ] || return 1
  # The home folder is two folders up (~/.claude/git-hooks) or four
  # (~/.config/opencode/roborepo/git-hooks). Which one is not worth guessing: a checkout in a
  # temporary folder of any of them is refused. `..` is applied before links are resolved, so a
  # linked ~/.claude still yields the real home folder.
  home=$(roborepo_real_dir "$hooks_dir/../..") || return 1
  home_above=$(roborepo_real_dir "$hooks_dir/../../..") || return 1
  home_top=$(roborepo_real_dir "$hooks_dir/../../../..") || return 1

  common=$(roborepo_one_line git rev-parse --git-common-dir 2>/dev/null </dev/null) || return 1
  common=$(roborepo_real_dir "$common") || return 1
  grep -Fxq -- "$common" "$trust_file" || return 1

  # A `.git` file or link can name any Git directory, so the checkout must be one that
  # `git worktree list` reports, which Git builds from the common directory and each worktree's
  # own record.
  top=$(roborepo_one_line git rev-parse --show-toplevel 2>/dev/null </dev/null) || return 1
  top=$(roborepo_real_dir "$top") || return 1
  roborepo_in_any_temporary_folder "$top" && return 1
  # Git prints a recorded path that holds a newline unquoted, which would split it into a fragment
  # a forged folder could sit at. With -z each field ends in NUL; tr turns those into line ends and
  # any newline inside a field into SOH, and a field holding SOH is never a candidate.
  listed=$(git worktree list --porcelain -z 2>/dev/null </dev/null | tr '\n\000' '\001\n')
  recorded=1
  while IFS= read -r line; do
    case $line in
      *"$ROBOREPO_SOH"*) ;;
      'worktree '*)
        # A recorded path in a temporary folder, or under one through a linked parent, can be
        # replaced by any session with a link to a forged checkout elsewhere; it never counts.
        raw=${line#worktree }
        roborepo_in_any_temporary_folder "$raw" && continue
        parent=$(roborepo_real_dir "$(dirname -- "$raw")") || continue
        roborepo_in_any_temporary_folder "$parent" && continue
        candidate=$(roborepo_real_dir "$raw") || continue
        [ "$candidate" = "$top" ] && recorded=0
        ;;
    esac
  done <<EOF
$listed
EOF
  return $recorded
}

roborepo_chain_hook() {
  name=$1
  shift
  dir=$(roborepo_repo_hooks_dir) || return 0
  here=$(roborepo_real_dir "$(dirname "$0")")
  there=$(roborepo_real_dir "$dir") || return 0
  [ "$here" = "$there" ] && return 0
  [ -x "$there/$name" ] || return 0
  case $ROBOREPO_TRUST_GATED_HOOKS in
    *" $name "*)
      if ! roborepo_repo_trusted; then
        echo "roborepo: skipped this repository's $name hook (agent Git commands run it outside the sandbox)." >&2
        echo "Run \`roborepo git trust\` to let agents run this repository's hooks." >&2
        return 0
      fi
      ;;
  esac
  exec "$there/$name" "$@"
}
