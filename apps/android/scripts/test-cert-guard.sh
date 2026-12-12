#!/usr/bin/env bash
set -euo pipefail

parent=068dafc17784fdbaf819a7237cdd64dbcd466c7a
parent_tree=6d986c320372f3b63c554c0d785665fb7b2bf26e
tag=android-v0.6.0
tag_object=1480c93597ba66395f62774b31332e6b8eb5be5c
old=aab4ba8b1dd5cd0ae522639b302bff62a42e8566
old_tree=88e0821e3c99861138d406b473554884a93cead2
export LC_ALL=C

fail() { echo "::error::test-cert-$1-rejected"; exit 1; }
case "${1-}" in
  dispatch)
    [[ ${GITHUB_EVENT_NAME-} == workflow_dispatch && ${GITHUB_REPOSITORY-} == markbang/bangent &&
       ${GITHUB_REF-} == refs/heads/wt/r16-test-cert-confirmed && ${GITHUB_RUN_ATTEMPT-} == 1 &&
       ${GITHUB_WORKFLOW_REF-} == "markbang/bangent/.github/workflows/android-emulator-qa.yml@$GITHUB_REF" &&
       ${GITHUB_WORKFLOW_SHA-} == "${GITHUB_SHA-}" && ${QA_SHA-} =~ ^[a-f0-9]{40}$ &&
       $QA_SHA == "$GITHUB_SHA" && ${QA_TREE-} =~ ^[a-f0-9]{40}$ ]] || fail dispatch
    ;;
  checkout)
    [[ $(git rev-parse HEAD) == "$QA_SHA" && $(git rev-parse 'HEAD^{tree}') == "$QA_TREE" &&
       $(git rev-list --parents -n 1 HEAD) == "$QA_SHA $parent" &&
       $(git rev-parse 'HEAD^1^{tree}') == "$parent_tree" && -z $(git status --porcelain) ]] || fail checkout
    expected=(
      .github/workflows/android-emulator-qa.yml
      .github/workflows/android-test-cert-rehearsal.yml
      apps/android/scripts/reading-fixture.mjs
      apps/android/scripts/test-cert-build.sh
      apps/android/scripts/test-cert-guard.sh
      apps/android/scripts/test-cert-install.py
      apps/android/scripts/test-cert-rehearsal-smoke.py
      apps/android/scripts/test-cert-rehearsal.py
      apps/android/scripts/test-cert-startup.py
    )
    [[ $(git diff-tree -r --no-commit-id --name-only --no-renames "$parent" HEAD) == "$(printf '%s\n' "${expected[@]}")" ]] || fail overlay
    ;;
  tag)
    [[ $(git rev-parse FETCH_HEAD) == "$tag_object" && $(git cat-file -t FETCH_HEAD) == tag &&
       $(git rev-parse 'FETCH_HEAD^{commit}') == "$old" && $(git rev-parse 'FETCH_HEAD^{tree}') == "$old_tree" ]] || fail tag
    [[ $(git cat-file tag FETCH_HEAD | sed -n '3p') == "tag $tag" ]] || fail tag
    ;;
  *) fail guard-mode ;;
esac
