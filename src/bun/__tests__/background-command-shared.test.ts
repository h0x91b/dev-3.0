import { describe, expect, it } from "vitest";
import { commandGist, commandName, commandTitle } from "../../shared/background-command";
import { approvalWords } from "../harness/approval-view";

describe("a background command's name", () => {
	it.each([
		["an ordinary one", "bun run build:prod", "bun run build:prod"],
		["the reported one", 'export GH_TOKEN="$(gh auth token --user "someone")"; R=a/b; cd /tmp/a && gh run watch 525 -R "$R"; echo done', 'gh run watch 525 -R "$R"; echo done'],
		["comments, a failed setup and a prefix", "# don't wait\ncd x || exit 1\nA='1; 2' B=$(date) sleep \\\n 5", "sleep 5"],
		["setup and nothing else", "export A=1; cd /tmp", "export A=1; cd /tmp"],
		["none at all", " \n", "bash"],
	])("without a title is what it runs: %s", (_case, command, gist) => {
		expect(commandGist(command)).toBe(gist);
	});

	it("is one bounded line that hides a credential and shows what would be invisible", () => {
		expect(commandTitle("Deploy\n with API_KEY=abc123 \u202Enow")).toBe("Deploy with API_KEY=[redacted] ⟨U+202E⟩now");
		expect(commandGist("curl -H 'Authorization: Bearer abc123' x")).not.toContain("abc123");
		expect(commandTitle("word ".repeat(90))).toHaveLength(100);
		expect(commandName({ title: commandTitle(null), command: "make" })).toBe("make");
	});
});

it("an approval shows the command whole, with the title apart from it, and hides no part of a title it cannot show whole", () => {
	const words = (title: string, over = {}) => approvalWords({ id: "c", name: "bash", arguments: { command: "rm -rf build", background: true, title, ...over } });
	expect(words("Tidy up")).toEqual({ title: "Tidy up", detail: expect.stringContaining('"command": "rm -rf build"') });
	expect(words("Tidy up").detail).not.toContain("Tidy up");
	for (const odd of [words("Tidy\nup"), words("Tidy up", { background: false })]) expect(odd).toEqual({ detail: expect.stringContaining("Tidy") });
});
