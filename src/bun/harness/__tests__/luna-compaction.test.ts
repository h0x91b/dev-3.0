import { describe, expect, it } from "vitest";
import { fitsLuna, newestLuna } from "../luna-compaction";

const active = { id: "gpt-6.3-astra", provider: "openai", api: "openai-responses", baseUrl: "https://example.test" };
const luna = { ...active, id: "gpt-6-luna" };

describe("Luna compaction route", () => {
	it("selects the newest listed GPT-6 Luna numerically", () => {
		const latest = { ...luna, id: "gpt-6.10-luna" };
		expect(newestLuna(active, [luna, latest, { ...luna, id: "gpt-6.9-luna" }])).toBe(latest);
		expect(newestLuna(active, [luna])).toBe(luna);
	});

	it("never changes provider, API, endpoint or model family to find a substitute", () => {
		expect(newestLuna(active, [
			{ ...luna, provider: "openai-codex" }, { ...luna, api: "openai-decisions" }, { ...luna, baseUrl: "https://elsewhere.test" },
			...["gpt-5.6-luna", "gpt-7-luna", "gpt-6.3-sol", "gpt-6-luna-preview"].map((id) => ({ ...luna, id })),
		])).toBeUndefined();
		const virtual = { ...luna, api: "pi-virtual" };
		expect(newestLuna({ ...active, api: "pi-virtual" }, [virtual])).toBeUndefined();
	});

	it("budgets the serialized input, estimation margin and output separately", () => {
		const model = { contextWindow: 272_000, maxTokens: 128_000 };
		expect(fitsLuna(model, 94_624)).toBe(true);
		expect(fitsLuna(model, 230_000)).toBe(false);
		expect(fitsLuna({ ...model, maxTokens: 8192 }, 94_624)).toBe(false);
		expect(fitsLuna({ ...model, contextWindow: 20_000 }, 1)).toBe(false);
	});
});
