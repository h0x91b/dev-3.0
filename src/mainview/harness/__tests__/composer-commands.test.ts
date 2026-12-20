import { describe, expect, it } from "vitest";
import { composerSuggestions, formatTokens, formatTokensDown, matchModel, parseComposerCommand, suggestionQuery } from "../composer-commands";

const skills = [
	{ name: "tdd", description: "Test first", source: "agents" as const },
	{ name: "compact-notes", description: "", source: "agents" as const },
];

describe("composer commands", () => {
	it("reads a / token only at the start of the message, up to the caret", () => {
		expect(suggestionQuery("/co", 3)).toBe("co");
		expect(suggestionQuery("/skill:td", 9)).toBe("skill:td");
		expect(suggestionQuery("/compact now", 12)).toBeNull();
		expect(suggestionQuery(" /co", 4)).toBeNull();
		expect(suggestionQuery("hi\n/co", 6)).toBeNull();
	});

	it("puts commands before skills, prefix matches first, and skill: narrows to skills", () => {
		expect(composerSuggestions("comp", skills).map((item) => item.label)).toEqual(["/compact", "/skill:compact-notes"]);
		expect(composerSuggestions("skill:", skills).map((item) => item.label)).toEqual(["/skill:tdd", "/skill:compact-notes"]);
		expect(composerSuggestions("notes", skills).map((item) => item.label)).toEqual(["/skill:compact-notes"]);
		expect(composerSuggestions("usage", skills)[0]).toMatchObject({ insert: "/usage" });
		expect(composerSuggestions("compact", skills)[0]).toMatchObject({ insert: "/compact " });
	});

	it("parses a whole message that is a command, and nothing else", () => {
		expect(parseComposerCommand("  /compact keep the plan\nand tests ")).toEqual({ name: "compact", args: "keep the plan\nand tests" });
		expect(parseComposerCommand("/usage")).toEqual({ name: "usage", args: "" });
		expect(parseComposerCommand("/skill:tdd go")).toBeNull();
		expect(parseComposerCommand("/compacting")).toBeNull();
		expect(parseComposerCommand("run /usage")).toBeNull();
	});

	it("matches a model exactly first, then by a unique part, and says when it is ambiguous or unknown", () => {
		const models = [
			{ provider: "openai-codex", id: "gpt-6.3-astra", name: "GPT-6.3 Astra" },
			{ provider: "openai-codex", id: "gpt-6.3-astra-mini", name: "GPT-6.3 Astra Mini" },
			{ provider: "anthropic", id: "claude-opus-5-5", name: "Claude Opus 5.5" },
		];
		expect(matchModel(models, "gpt-6.3-astra")).toEqual({ provider: "openai-codex", id: "gpt-6.3-astra" });
		expect(matchModel(models, "OPUS")).toEqual({ provider: "anthropic", id: "claude-opus-5-5" });
		expect(matchModel(models, "astra")).toBe("many");
		expect(matchModel(models, "llama")).toBe("none");
	});

	it("formats token counts compactly, rolling over to M before it would read 1000k", () => {
		expect([800, 1_250, 12_400, 999_400, 999_600, 1_500_000].map(formatTokens)).toEqual(["800", "1.3k", "12k", "999k", "1.0M", "1.5M"]);
		// A limit never reads higher than it is: 217,600 on a 272k model is 217k, not 218k (review 2718 delta N1).
		expect([800, 1_250, 12_800, 217_600, 999_600, 1_550_000].map(formatTokensDown)).toEqual(["800", "1.2k", "12k", "217k", "999k", "1.5M"]);
	});
});
