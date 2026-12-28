#!/usr/bin/env bash
set -euo pipefail
tag=${1:?expected T3 stable tag}
[[ $tag =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || exit 2
[[ ${GITHUB_ACTIONS:-} == true && ${GITHUB_REPOSITORY:-} == 19wburnett/t4 ]] || exit 2
git config --local user.name 'github-actions[bot]'
git config --local user.email '41898282+github-actions[bot]@users.noreply.github.com'
git fetch --no-tags https://github.com/pingdotgg/t3code.git "refs/tags/$tag"
upstream=$(git rev-parse --verify 'FETCH_HEAD^{commit}')
if git merge-base --is-ancestor "$upstream" HEAD; then
  echo "T4 already includes T3 Code $tag." >> "$GITHUB_STEP_SUMMARY"
  exit 0
fi
# Reject unrelated tags and rewritten history since T3 v0.1.18.
git merge-base --is-ancestor 54edf6af83e72fefa86c2977afdd762b9075101c "$upstream"
git merge --no-commit --no-ff "$upstream" || {
  test -f "$(git rev-parse --git-path MERGE_HEAD)"
  test -n "$(git ls-files -u)"
}
# T4 owns its CI and publishing credentials. Never import upstream automation.
git restore --source=HEAD --staged --worktree -- .github
if [[ -n $(git ls-files -u) ]]; then
  echo "T3 Code $tag needs conflict resolution" >> "$GITHUB_STEP_SUMMARY"
  git diff --name-only --diff-filter=U >> "$GITHUB_STEP_SUMMARY"
  exit 1
fi
duplicates=$(git ls-files 'apps/server/src/persistence/*Migrations/[0-9]*_*.ts' |
  grep -E '/[0-9]+_[^.]+\.ts$' | sed -E 's@/([0-9]+)_.*@/\1@' | sort | uniq -d)
if [[ -n $duplicates ]]; then
  echo "Duplicate database migrations: $duplicates" >&2
  exit 1
fi
echo "T3 Code $tag merged into $(git rev-parse --short HEAD)" >> "$GITHUB_STEP_SUMMARY"
printf 'tag=%s\nupstream=%s\ntree=%s\n' "$tag" "$upstream" "$(git write-tree)" >> "$GITHUB_OUTPUT"
