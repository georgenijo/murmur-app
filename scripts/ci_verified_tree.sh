#!/usr/bin/env bash
# Decide whether a push to main re-tests a tree that already passed CI (#923).
#
# A merge of an up-to-date PR, or a squash of one, produces a commit whose tree
# is identical to the PR head that `ci-pass` just verified. When that holds and
# the head already contained the pre-merge main, write `verified=true` to
# $GITHUB_OUTPUT so CI can reuse the Linux and frontend verification. Any other
# case, including every API failure, writes `verified=false`, so admin merges
# over pending or red checks, merges of stale branches, and direct pushes still
# run the full suite.
#
# A verified push also writes `native_verified`. The macOS job may be skipped
# only when that is `true`, which takes one of two proofs:
#   - `rust-macos` itself succeeded on the PR head (the same tree), and the push
#     changes no input to the macOS dependency cache, which only main saves; or
#   - the push changes only files the macOS job never reads, and `ci-pass`
#     succeeded on the pre-merge main, so that job's inputs already passed.
# PR CI skips `rust-macos` for shared Rust changes, so those still run on main.
#
# Requires: GH_TOKEN, REPO (owner/name), SHA (the pushed commit), and a checkout
# of SHA in the working directory.
set -uo pipefail

native_verified=false

# Frontend files the Rust sources embed or read. tests/test_ci_verified_tree.py
# finds every such reference and fails when one is missing here.
RUST_READS='^app/src/(lib/(fixtures/|settings\.ts$|keyIdContract\.json$)|components/overlay/overlay-geometry\.fixture\.json$)'

verdict() {
  {
    echo "verified=$1"
    echo "native_verified=$native_verified"
  } >> "${GITHUB_OUTPUT:-/dev/stdout}"
  echo "verified=$1: $2"
  echo "native_verified=$native_verified"
  exit 0
}

# The conclusion of the latest GitHub Actions check with this name on a commit.
conclusion() {
  gh api "repos/$REPO/commits/$1/check-runs?check_name=$2&filter=latest" \
    --jq '[.check_runs[] | select(.app.slug == "github-actions")] | sort_by(.completed_at) | last | .conclusion // empty'
}

native_already_checked() {
  local base=$1 head=$2 changed
  changed=$(git diff --name-only --no-renames "$base" "$SHA" --) || return 1
  [ -n "$changed" ] || return 1
  if [ "$(conclusion "$head" rust-macos)" = "success" ]; then
    ! grep -qE '(^|/)Cargo\.(toml|lock)$|/\.cargo/|^\.github/|^scripts/' <<<"$changed"
    return
  fi
  ! grep -vE '^(app/src|app/public|app/visual-tests|docs|site)/|^(CHANGELOG|README)\.md$' <<<"$changed" >/dev/null \
    && ! grep -qE "$RUST_READS" <<<"$changed" \
    && [ "$(conclusion "$base" ci-pass)" = "success" ]
}

pr_json=$(gh api "repos/$REPO/commits/$SHA/pulls" \
  --jq "[.[] | select(.merge_commit_sha == \"$SHA\" and .base.ref == \"main\")][0] // empty") \
  || verdict false "could not look up the PR for $SHA"
[ -n "$pr_json" ] || verdict false "$SHA is not the merge commit of a PR into main"

pr_number=$(jq -r .number <<<"$pr_json")
head_sha=$(jq -r .head.sha <<<"$pr_json")

merged_tree=$(git rev-parse "$SHA^{tree}") \
  || verdict false "could not read the tree of $SHA"
head_tree=$(gh api "repos/$REPO/git/commits/$head_sha" --jq .tree.sha) \
  || verdict false "could not read the tree of PR #$pr_number head $head_sha"
[ "$merged_tree" = "$head_tree" ] \
  || verdict false "tree differs from PR #$pr_number head $head_sha (stale branch or conflict resolution)"

# PR CI tests the head merged with the base of that moment, not the head alone.
# Only when the pre-merge main is an ancestor of the head did every such test
# merge equal the head tree; main never rewinds, since force pushes are blocked.
base_sha=$(gh api "repos/$REPO/commits/$SHA" --jq '.parents[0].sha') \
  || verdict false "could not read the parent of $SHA"
ancestry=$(gh api "repos/$REPO/compare/$base_sha...$head_sha" --jq .status) \
  || verdict false "could not compare main $base_sha with PR #$pr_number head $head_sha"
case "$ancestry" in
  ahead|identical) ;;
  *) verdict false "PR #$pr_number head $head_sha was not up to date with main $base_sha ($ancestry)" ;;
esac

ci_pass=$(conclusion "$head_sha" ci-pass) \
  || verdict false "could not read ci-pass for PR #$pr_number head $head_sha"
[ "$ci_pass" = "success" ] \
  || verdict false "ci-pass on PR #$pr_number head $head_sha is '${ci_pass:-missing}'"

native_already_checked "$base_sha" "$head_sha" && native_verified=true

verdict true "tree $merged_tree already passed ci-pass on PR #$pr_number head $head_sha"
