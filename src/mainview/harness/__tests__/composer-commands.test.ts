import { describe, expect, it } from "vitest";
import { completeSuggestion, composerSuggestions, formatTokens, formatTokensDown, matchModel, parseComposerCommand, suggestionToken } from "../composer-commands";

const skills = [
	{ name: "tdd", description: "Test first", source: "global" as const },
	{ name: "compact-notes", description: "", source: "global" as const },
];

describe("composer commands", () => {
	it("reads the / token at the caret: at the start, or after whitespace anywhere in the message", () => {
		expect(suggestionToken("/co", 3)).toEqual({ start: 0, end: 3, query: "co" });
		expect(suggestionToken("/skill:td", 9)).toEqual({ start: 0, end: 9, query: "skill:td" });
		expect(suggestionToken("/compact now", 12)).toBeNull();
		const text = "проверь /better-u здесь";
		expect(suggestionToken(text, text.indexOf("u здесь") + 1)).toEqual({ start: 8, end: 17, query: "better-u" });
		expect(suggestionToken("hi\n/co", 6)).toEqual({ start: 3, end: 6, query: "co" });
		expect(suggestionToken("a /tdd and\n  /bet", 17)).toEqual({ start: 13, end: 17, query: "bet" });
		// Caret inside the token: the token runs on past it.
		expect(suggestionToken("use /bet-ui now", 8)).toEqual({ start: 4, end: 11, query: "bet" });
	});

	it("never reads a slash inside a URL or a path", () => {
		const at = (text: string, marker: string) => suggestionToken(text, text.indexOf(marker) + marker.length);
		expect(at("see https://example.com/docs", "https:/")).toBeNull();
		expect(at("see https://example.com/docs", "/docs")).toBeNull();
		expect(at("open src/main", "src/ma")).toBeNull();
		expect(at("open ./src", "./sr")).toBeNull();
		expect(at("run /usr/bin/env", "/usr")).toBeNull();
		expect(at("run /usr/bin/env", "/bin")).toBeNull();
		expect(at("and/or", "and/")).toBeNull();
		expect(at("a //co", "//co")).toBeNull();
	});

	it("completes only the token, keeps the rest of the draft, and puts the caret after it", () => {
		const text = "проверь /better-u здесь";
		const token = suggestionToken(text, text.indexOf("u здесь") + 1)!;
		expect(completeSuggestion(text, token, "/skill:better-ui ")).toEqual({ text: "проверь /skill:better-ui здесь", caret: 25 });
		const end = "line one\nask /td";
		expect(completeSuggestion(end, suggestionToken(end, end.length)!, "/skill:tdd ")).toEqual({ text: "line one\nask /skill:tdd ", caret: end.length + 8 });
		const inside = "use /bet-ui now";
		expect(completeSuggestion(inside, suggestionToken(inside, 8)!, "/skill:better-ui ")).toEqual({ text: "use /skill:better-ui now", caret: 21 });
		const beforeLine = "ask /td\nnext";
		expect(completeSuggestion(beforeLine, suggestionToken(beforeLine, 7)!, "/skill:tdd ")).toEqual({ text: "ask /skill:tdd \nnext", caret: 15 });
		expect(completeSuggestion("/us", suggestionToken("/us", 3)!, "/usage")).toEqual({ text: "/usage", caret: 6 });
	});

	it("puts commands before skills, prefix matches first, and skill: narrows to skills", () => {
		expect(composerSuggestions("comp", skills).map((item) => item.label)).toEqual(["/compact", "/skill:compact-notes"]);
		expect(composerSuggestions("skill:", skills).map((item) => item.label)).toEqual(["/skill:tdd", "/skill:compact-notes"]);
		expect(composerSuggestions("notes", skills).map((item) => item.label)).toEqual(["/skill:compact-notes"]);
		expect(composerSuggestions("usage", skills)[0]).toMatchObject({ insert: "/usage" });
		expect(composerSuggestions("compact", skills)[0]).toMatchObject({ insert: "/compact " });
	});

	it("offers /reload-skills by its name or by what it reloads, and parses its hyphen", () => {
		expect(composerSuggestions("reload", skills)[0]).toMatchObject({ insert: "/reload-skills" });
		expect(composerSuggestions("skills", skills)[0]).toMatchObject({ insert: "/reload-skills" });
		expect(parseComposerCommand("/reload-skills")).toEqual({ name: "reload-skills", args: "" });
		expect(parseComposerCommand("/reload-skillset")).toBeNull();
	});

	it("offers only skills inside a message: the composer's own commands run only as a whole message", () => {
		expect(composerSuggestions("comp", skills, { commands: false }).map((item) => item.label)).toEqual(["/skill:compact-notes"]);
		expect(composerSuggestions("", skills, { commands: false }).map((item) => item.label)).toEqual(["/skill:tdd", "/skill:compact-notes"]);
		expect(composerSuggestions("usage", skills, { commands: false })).toEqual([]);
	});

	it("offers one row per name, the project's over a global one, and the replaced one only once global: is typed", () => {
		const both = [
			{ name: "video-x", description: "", source: "global" as const },
			{ name: "ideation", description: "", source: "project" as const },
			{ name: "research", description: "p", source: "project" as const },
			{ name: "research", description: "g", source: "global" as const, shadowed: true as const },
		];
		const labels = (query: string) => composerSuggestions(query, both).map((item) => item.label);
		expect(labels("ide")).toEqual(["/skill:ideation", "/skill:video-x"]);
		expect(labels("rese")).toEqual(["/skill:research"]);
		expect(labels("project:")).toEqual(["/skill:project:ideation", "/skill:project:research"]);
		expect(labels("skill:global:re")).toEqual(["/skill:global:research"]);
		expect(composerSuggestions("rese", both)[0]).toMatchObject({ source: "project", description: "p" });
		expect(labels("skill:")).toEqual(["/skill:video-x", "/skill:ideation", "/skill:research"]);
		expect(labels("global:")).toEqual(["/skill:global:video-x", "/skill:global:research"]);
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
