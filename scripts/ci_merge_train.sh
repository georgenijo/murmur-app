#!/usr/bin/env bash
# Runs in the merge-train workflow's disposable checkout.
set -euo pipefail

repo=$GITHUB_REPOSITORY
branch="train/$GITHUB_RUN_ID"
run_url="$GITHUB_SERVER_URL/$repo/actions/runs/$GITHUB_RUN_ID"
pr_numbers=${PR_NUMBERS:-}

comment_skip() {
  local pr=$1 reason=$2
  printf 'Skipped #%s. %s\n' "$pr" "$reason"
  timeout 30s gh api --method POST "repos/$repo/issues/$pr/comments" \
    -f body="Skipped by [merge train]($run_url). $reason" > /dev/null
}

if [[ -z ${pr_numbers//[[:blank:]]/} ]]; then
  candidates=$(timeout 30s gh api --paginate \
    "repos/$repo/issues?state=open&labels=merge-train&sort=created&direction=asc&per_page=100" \
    --jq '.[] | select(has("pull_request")) | .number')
  mapfile -t prs < <(printf '%s' "$candidates" | sed '/^$/d')
elif [[ $pr_numbers =~ ^[[:blank:]]*[1-9][0-9]*([[:blank:]]+[1-9][0-9]*)*[[:blank:]]*$ ]]; then
  read -ra prs <<< "$pr_numbers"
else
  echo 'Expected space-separated positive PR numbers.' >&2
  exit 2
fi

timeout 60s git fetch --no-tags origin '+refs/heads/main:refs/remotes/origin/main'
git switch --detach origin/main
git config user.name 'github-actions[bot]'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'

included=()
declare -A seen=()
body=$'Merge this PR with a merge commit after ci-pass and human review.\n\nConstituent PRs:\n'
for pr in "${prs[@]}"; do
  [[ -z ${seen[$pr]:-} ]] || continue
  seen[$pr]=1

  pr_json=$(timeout 30s gh api "repos/$repo/pulls/$pr")
  head=$(jq -r --arg repo "$repo" '
    select(.state == "open" and .draft == false and .base.ref == "main"
      and .head.repo.full_name == $repo) | .head.sha
  ' <<< "$pr_json")
  if [[ -z $head ]]; then
    echo "Skipped #$pr. Expected an open, non-draft PR into main from this repository."
    continue
  fi

  # Order by check ID so a newer pending run takes precedence over an older green run.
  checks=$(timeout 30s gh api --paginate --slurp \
    "repos/$repo/commits/$head/check-runs?check_name=ci-pass&filter=all&per_page=100")
  result=$(jq -r '[.[].check_runs[] | select(.app.slug == "github-actions")]
    | max_by(.id) | .conclusion // .status // "missing"' <<< "$checks")
  if [[ $result != success ]]; then
    comment_skip "$pr" "The latest ci-pass on \`$head\` is $result. Re-run the train after CI passes."
    continue
  fi

  timeout 60s git fetch --no-tags origin "$head"
  if ! git -c core.hooksPath=/dev/null merge --no-ff --no-edit -m "Merge #$pr into train" "$head"; then
    if [[ -z $(git ls-files --unmerged) ]]; then
      echo "Could not merge #$pr. Git reported no conflicting paths." >&2
      exit 1
    fi
    git merge --abort
    comment_skip "$pr" 'This PR conflicts with the train assembled so far. Resolve the conflict before retrying together.'
    continue
  fi

  included+=("#$pr")
  body+="- #$pr (\`$head\`)"$'\n'
done

if [[ $(git rev-parse HEAD) == "$(git rev-parse origin/main)" ]]; then
  echo 'No eligible changes to put on a train.' | tee -a "$GITHUB_STEP_SUMMARY"
  exit 0
fi

title="Merge train: ${included[*]}"
head=$(git rev-parse HEAD)
commit_url="$GITHUB_SERVER_URL/$repo/commit/$head/checks"
printf '## %s\n\n%s\n[Train head checks](%s)\n' \
  "$title" "$body" "$commit_url" >> "$GITHUB_STEP_SUMMARY"
timeout 60s git push origin "HEAD:refs/heads/$branch"

if pr_url=$(timeout 30s gh api --method POST "repos/$repo/pulls" \
  -f base=main -f head="$branch" -f title="$title" -f body="$body" --jq .html_url 2>&1); then
  printf '\n[Train PR](%s)\n' "$pr_url" | tee -a "$GITHUB_STEP_SUMMARY"
elif [[ $pr_url == *'GitHub Actions is not permitted to create or approve pull requests'* ]]; then
  compare_url="$GITHUB_SERVER_URL/$repo/compare/main...$branch?expand=1"
  printf '\nThe repository requires a human to [open the train PR](%s). Copy the title and constituent list above.\n' \
    "$compare_url" | tee -a "$GITHUB_STEP_SUMMARY"
else
  printf '%s\n' "$pr_url" >&2
  exit 1
fi

# Bot-created PRs cannot start their own regular CI without human approval.
timeout 30s gh workflow run ci.yml --repo "$repo" --ref "$branch"
