#!/bin/sh
# Installed by hand into the private folder; the daily task starts that copy, never one from a checkout.
# It downloads origin/main from GitHub, so no worktree, branch or PR can reach the keys.
#   ./analytics.sh [--date D] [--refresh]   daily report, from the newest main
#   ./analytics.sh render --date D          rebuild with notes, no GA calls   (the revision of the last daily run)
#   ./analytics.sh probe --from D ...       one question to GA                (the same)
set -eu
umask 077
home="$(cd "$(dirname "$0")" && pwd)"
repo="$home/code.git"
[ -f "$home/local.mjs" ] || { echo "no local.mjs beside this launcher: see docs/agents/analytics-guide.md"; exit 2; }
[ -d "$repo" ] || git init -q --bare "$repo"
mode=daily; case "${1:-}" in render|probe) mode="$1"; shift;; esac
next=refs/used
if [ "$mode" = daily ] || ! git -C "$repo" rev-parse -q --verify "$next" >/dev/null; then
  git -C "$repo" fetch -q --no-tags --depth 1 https://github.com/h0x91b/dev-3.0.git +refs/heads/main:refs/main || { echo "cannot download origin/main"; exit 2; }
  next=refs/main
fi
commit="$(git -C "$repo" rev-parse "$next")"
code="$(mktemp -d "${TMPDIR:-/tmp}/dev3-analytics.XXXXXX")"
trap 'rm -rf "$code"' EXIT
git -C "$repo" archive "$commit:scripts/product-analytics" > "$code/code.tar" || { echo "no scripts/product-analytics in $commit"; exit 2; }
tar -x -C "$code" -f "$code/code.tar"
# The code proves itself on synthetic people before it is given the private folder.
env -u DEV3_ANALYTICS_HOME node --no-warnings "$code/selftest.mjs" >/dev/null || { echo "self-test of $commit failed"; exit 2; }
git -C "$repo" update-ref refs/used "$commit"
echo "code: origin/main $commit"
export DEV3_ANALYTICS_HOME="$home" DEV3_ANALYTICS_COMMIT="$commit"
case "$mode" in
  daily) sh "$code/daily.sh" "$@";;
  render) node --no-warnings "$code/run.mjs" --render-only "$@";;
  probe) node --no-warnings "$code/probe.mjs" "$@";;
esac
