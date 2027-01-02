#!/bin/sh
# The daily cycle up to sending. Started by analytics.sh from the private folder. Prints about 1k tokens.
code="$(cd "$(dirname "$0")" && pwd)"
[ -n "$DEV3_ANALYTICS_HOME" ] && [ -f "$DEV3_ANALYTICS_HOME/local.mjs" ] || { echo "no private folder: this code has no access to GA, see docs/agents/analytics-guide.md"; exit 2; }
cd "$DEV3_ANALYTICS_HOME" || exit 2
umask 077
mkdir -p queue notes data
echo "== undelivered =="; ls queue
# A release list that cannot be refreshed is not worth failing for.
if gh api repos/h0x91b/dev-3.0/releases --paginate --jq '.[]|select(.tag_name|test("^v[0-9.]+$"))|{tag:.tag_name,published:.published_at}' 2>/dev/null | jq -s . > data/releases.json.new && [ "$(jq length data/releases.json.new)" -gt 50 ]
then mv data/releases.json.new data/releases.json; else rm -f data/releases.json.new; echo "release list not refreshed"; fi
echo "== run =="; node --no-warnings "$code/run.mjs" "$@"; status=$?
last="$(ls notes/*.json 2>/dev/null | tail -1)"
echo "== latest notes: $last =="; [ -n "$last" ] && cat "$last"
exit $status
