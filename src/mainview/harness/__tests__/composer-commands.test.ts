import { describe, expect, it } from "vitest";
import { completeSuggestion, matchModel, parseComposerCommand, suggestionToken } from "../composer-commands";

describe("composer commands", () => {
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
});
