import { describe, it, expect } from "vitest";
import { parseChangelogCredits } from "../../shared/changelog-credits";

describe("parseChangelogCredits", () => {
	it("handles both lines in any order and strips them from the middle too", () => {
		const text = "Add x.\n\nContributed by @alice (h0x91b/dev-3.0#42)\nSuggested by @bob (h0x91b/dev-3.0#7)\n";
		const { credits, content } = parseChangelogCredits(text);
		expect(credits).toMatchObject({ contributedBy: "alice", suggestedBy: "bob", prRef: "#42", issueRef: "#7" });
		expect(content.trim()).toBe("Add x.");

		const swapped = parseChangelogCredits("Suggested by @bob (h0x91b/dev-3.0#7)\nAdd x.\nContributed by @alice\n");
		expect(swapped.content.trim()).toBe("Add x.");
	});
});
