import { describe, expect, it } from "vitest";
import type { TFunction } from "../../i18n";
import { harnessAccountNaming } from "../HarnessAccountName";

const t = ((_key: string, vars?: Record<string, string>) => `${vars?.provider} API key`) as unknown as TFunction;

describe("harnessAccountNaming (review 2705 W2)", () => {
	it("lets a single kind that starts with the label stand in for it, at a word boundary only", () => {
		expect(harnessAccountNaming(t, "ChatGPT", [{ provider: "openai", type: "oauth" }])).toEqual({ name: "ChatGPT (OpenAI)", kind: null });
		expect(harnessAccountNaming(t, "chatgpt", [{ provider: "openai-codex", type: "oauth" }])).toEqual({ name: "ChatGPT (Codex)", kind: null });
		expect(harnessAccountNaming(t, "ChatGPT (Codex)", [{ provider: "openai-codex", type: "oauth" }])).toEqual({ name: "ChatGPT (Codex)", kind: null });
		expect(harnessAccountNaming(t, "Chat", [{ provider: "openai", type: "oauth" }])).toEqual({ name: "Chat", kind: "ChatGPT (OpenAI)" });
	});

	it("keeps any other label as typed, with every kind beside it", () => {
		expect(harnessAccountNaming(t, "Work", [{ provider: "openai", type: "oauth" }])).toEqual({ name: "Work", kind: "ChatGPT (OpenAI)" });
		expect(harnessAccountNaming(t, "ChatGPT", [{ provider: "openai", type: "oauth" }, { provider: "openai", type: "api_key" }])).toEqual({
			name: "ChatGPT",
			kind: "ChatGPT (OpenAI) · OpenAI API key",
		});
		expect(harnessAccountNaming(t, "Work", [])).toEqual({ name: "Work", kind: null });
		expect(harnessAccountNaming(t, "Work", undefined)).toEqual({ name: "Work", kind: null });
	});
});
