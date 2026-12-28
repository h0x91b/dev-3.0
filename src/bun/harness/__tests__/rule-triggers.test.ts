import { describe, expect, it } from "vitest";
import { ruleTriggers } from "../rules-on-time";

const rules = (command: string) => ruleTriggers("bash", { command }, ["0123456789ab", "seq:7"]).map((each) => `${each.rule}:${each.target}`);

describe("which commands bring their rules", () => {
	it.each([
		["gh pr merge 12 --squash --match-head-commit 34ab", ["merge:12"]],
		['cd /x && GH_TOKEN="$(gh auth token --user me)" /opt/homebrew/bin/gh -R a/b pr merge https://github.com/a/b/pull/7', ["merge:7"]],
		["for n in 1 2; do\n  gh pr merge $n --auto\ndone", ["merge:own"]],
		["out=$(gh pr merge 3 2>&1); echo \"$out\"", ["merge:3"]],
		["bash <<'EOF'\ngh pr merge 4\nEOF\necho ok", ["merge:4"]],
		["gh api -X PUT repos/a/b/pulls/9/merge", ["merge:9"]],
		["gh api graphql -f query='mutation { enablePullRequestAutoMerge(input: {}) { clientMutationId } }'", ["merge:api"]],
		["dev3 pr auto-merge --pr 5", ["merge:5"]],
		["dev3 pr create --title x --auto-merge", ["pr:own", "merge:new x"]],
		['T(){ GH_TOKEN="$(gh auth token)" "$@"; }; T gh pr merge 8', ["merge:8"]],
		["source ./env.sh; h pr merge 6 --squash", ["merge:6"]],
		["~/.dev3.0/bin/dev3 task move --task seq:7 --status=completed", ["completion:own"]],
		["dev3 task move --task seq:5,seq:6 --status completed", ["tasks:seq:5,seq:6"]],
		["dev3 task update --task 0123456789 --title x && dev3 task hibernate --task seq:5", ["tasks:new"]],
	])("holds or answers %s", (command, expected) => expect(rules(command)).toEqual(expected));

	it.each([
		"git commit -m 'gh pr merge 12 now runs once'",
		"grep -rn \"gh pr merge\" src # gh pr merge 3",
		"cat > notes.md <<'EOF'\ngh pr merge 4\nEOF",
		"gh api repos/a/b/pulls/9/merge",
		"gh pr merge --help",
		"echo gh pr merge 3",
		"dev3 task move --status in-progress",
	])("lets %s run", (command) => expect(rules(command)).toEqual([]));
});
