#!/usr/bin/env bash
set -euo pipefail

# Internal skill linking for this repo.
#
# INTERNAL layer (repo-only firewall, NEVER global, NEVER exported):
#   local/skills/<name>  ->  .claude/skills/<name>, .codex/skills/<name>
#                            (../../local/skills/<name>)
#   The repo dotdirs are project-scope only; Claude Code auto-loads <repo>/.claude/skills/
#   and Codex reads <repo>/.codex/skills/ when an agent works inside this repo. These are
#   not symlinked to global and have no path into the export tool — the separation is structural.
#
# SHARED layer (global, per-harness native dirs):
#   globals/system/skills/<name>  ->  ~/.claude/skills/<name>  AND  ~/.codex/skills/<name>
#   install-harness.sh (one script, called once per detected harness id) handles shared skill
#   linking at install time by enumerating globals/system/skills/* and linking per-skill into that
#   harness's native dir. This build script does NOT manage shared skill links — they are a
#   runtime install concern, not a build/repo-structure concern. See install-lib.sh:link_global_skills.
#
# Idempotent: creates what's missing, prunes symlinks whose source is gone, leaves correct
# links untouched. Run after adding/removing a skill, or anytime to heal drift. Use --check
# to verify only (no changes), exit non-zero if out of sync.
#
# The source of truth for "what is a skill" is list_source_skills() in skill-lib.sh
# (folder with a SKILL.md, not itself a symlink). No hardcoded skill list here.
#
# Safety: prune only ever removes a SYMLINK whose target points back into the layer's source
# (../../agents/skills/<name> or ../../local/skills/<name>). It never touches real files or
# directories (e.g. .claude/settings.local.json).

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "${repo_root}"

# shellcheck source=scripts/build/skill-lib.sh
source "${repo_root}/scripts/build/skill-lib.sh"
# provides repo_internal_skill_dirs. Optional: sandboxed test harnesses copy only scripts/cli/ and
# scripts/build/, so this file may legitimately be absent — the fallback below covers that case.
# shellcheck source=scripts/lib/manifests-data.sh
[[ -f "${repo_root}/scripts/lib/manifests-data.sh" ]] && source "${repo_root}/scripts/lib/manifests-data.sh"

check_only=0
quiet=0
# --check  : verify only, no changes, non-zero exit if out of sync
# --quiet  : suppress per-link "+ linked" / "- pruned" lines; keep errors + the summary
for arg in "$@"; do
  case "${arg}" in
    --check) check_only=1 ;;
    --quiet|-q) quiet=1 ;;
    *) echo "usage: $0 [--check] [--quiet|-q]" >&2; exit 2 ;;
  esac
done

created=0
missing=0
pruned=0
orphans=0
total=0

# link_layer <src_dir> <expected_prefix> <harness_dir_1> [<harness_dir_2> ...]
#   src_dir        : where skill sources live (relative to repo root), e.g. "skills"
#   expected_prefix: the symlink target prefix, e.g. "../../skills"
#   harness_dir_*  : per-harness skills dirs to populate, e.g. ".claude/skills" ".codex/skills"
link_layer() {
  local src_dir="$1"; shift
  local expected_prefix="$1"; shift
  local harness_dirs=("$@")

  local name link expected
  while IFS= read -r name; do
    [[ -n "${name}" ]] || continue
    total=$((total + 1))

    for hdir in "${harness_dirs[@]}"; do
      link="${hdir}/${name}"
      expected="${expected_prefix}/${name}"

      if [[ -L "${link}" && "$(readlink "${link}")" == "${expected}" ]]; then
        continue
      fi

      if [[ -e "${link}" && ! -L "${link}" ]]; then
        echo "fail: ${link} exists and is not a symlink — refusing to touch" >&2
        missing=$((missing + 1))
        continue
      fi

      if [[ ${check_only} -eq 1 ]]; then
        echo "missing: ${link} -> ${expected}"
        missing=$((missing + 1))
        continue
      fi

      mkdir -p "${hdir}"
      ln -sfn "${expected}" "${link}"
      [[ "${quiet}" -eq 0 ]] && echo "  + linked ${link}"
      created=$((created + 1))
    done
  done < <(list_source_skills "${src_dir}")
}

# prune_layer <src_dir> <expected_prefix> <harness_dir_1> [<harness_dir_2> ...]
#   Removes per-harness skill symlinks of this layer whose <src_dir>/<name> source is gone.
prune_layer() {
  local src_dir="$1"; shift
  local expected_prefix="$1"; shift
  local harness_dirs=("$@")

  local hdir link target name
  for hdir in "${harness_dirs[@]}"; do
    [[ -d "${hdir}" ]] || continue

    for link in "${hdir}"/*; do
      [[ -L "${link}" ]] || continue  # only symlinks; never real files/dirs

      target="$(readlink "${link}")"
      case "${target}" in
        "${expected_prefix}/"*) ;;     # a link this layer manages
        *) continue ;;                 # points elsewhere — not ours, leave it
      esac

      name="$(basename "${link}")"
      [[ -f "${src_dir}/${name}/SKILL.md" ]] && continue  # source still exists — keep

      if [[ ${check_only} -eq 1 ]]; then
        echo "orphan: ${link} -> ${target} (no source)"
        orphans=$((orphans + 1))
        continue
      fi

      rm "${link}"
      [[ "${quiet}" -eq 0 ]] && echo "  - pruned ${link} (source gone)"
      pruned=$((pruned + 1))
    done
  done
}

# INTERNAL layer (repo-only): one project-scope skills dir per harness that supports skills.
#
# Derived from the provider registry rather than a literal .claude/.codex pair, so a newly
# registered provider gets its repo-local skills without editing this script. The dir name comes
# from the provider's own home path (~/.codex -> .codex), not from its id, since a provider's
# home directory is not required to be named after it.
#
# repo_internal_skill_dirs (scripts/lib/manifests-data.sh) is the single definition, shared with
# scripts/doctor.sh so the script that creates these links and the script that verifies them can
# never disagree about which dirs should exist. When that lib is absent (sandboxed test harness),
# fall back to the historical pair rather than failing the link step.
if declare -F repo_internal_skill_dirs >/dev/null 2>&1; then
  read -r -a internal_skill_dirs <<< "$(repo_internal_skill_dirs)"
else
  internal_skill_dirs=(".claude/skills" ".codex/skills")
fi

link_layer  "local/skills" "../../local/skills" "${internal_skill_dirs[@]}"
prune_layer "local/skills" "../../local/skills" "${internal_skill_dirs[@]}"

if [[ ${check_only} -eq 1 ]]; then
  if [[ ${missing} -gt 0 || ${orphans} -gt 0 ]]; then
    echo "${total} skills checked, ${missing} missing, ${orphans} orphaned link(s)" >&2
    exit 1
  fi
  echo "${total} skills checked, all per-harness links present, no orphans"
  exit 0
fi

echo "${total} skills, ${created} link(s) created, ${pruned} pruned"
[[ ${missing} -gt 0 ]] && exit 1
exit 0
