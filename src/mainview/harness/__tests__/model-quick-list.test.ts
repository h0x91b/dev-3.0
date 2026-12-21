import { describe, expect, it } from "vitest";
import { compareVersions, gptClassOf, newestPerGptClass } from "../model-quick-list";

const model = (id: string, name = id) => ({ provider: "openai-codex", id, name });
const ids = (list: { id: string }[]) => list.map((m) => m.id);

describe("gptClassOf", () => {
	it("reads the class and version from ids and display-name spellings", () => {
		expect(gptClassOf(model("gpt-6.3-astra"))).toEqual({ gptClass: "astra", version: [6, 3] });
		expect(gptClassOf(model("opaque", "GPT-6.3-Astra"))).toEqual({ gptClass: "astra", version: [6, 3] });
		expect(gptClassOf(model("opaque", "GPT-6.2 Sol"))).toEqual({ gptClass: "sol", version: [6, 2] });
		expect(gptClassOf(model("opaque", " GPT 6 LUNA "))).toEqual({ gptClass: "luna", version: [6] });
		expect(gptClassOf(model("gpt-5.6-terra"))).toEqual({ gptClass: "terra", version: [5, 6] });
	});

	it("leaves suffixed variants, other classes and other providers' models out", () => {
		expect(gptClassOf(model("gpt-5.6-sol-xhigh", "GPT-5.6 Sol XHigh"))).toBeNull();
		expect(gptClassOf(model("gpt-5.5", "GPT-5.5"))).toBeNull();
		expect(gptClassOf(model("gpt-6-nova", "GPT-6 Nova"))).toBeNull();
		expect(gptClassOf(model("claude-opus-5-5", "Claude Opus 5.5"))).toBeNull();
		expect(gptClassOf(model("solar-1", "Solar"))).toBeNull();
	});
});

describe("compareVersions", () => {
	it("compares numerically, part by part, with a missing minor as .0", () => {
		expect(compareVersions([6, 10], [6, 9])).toBeGreaterThan(0);
		expect(compareVersions([6], [6, 1])).toBeLessThan(0);
		expect(compareVersions([6], [6, 0])).toBe(0);
		expect(compareVersions([7], [6, 99])).toBeGreaterThan(0);
	});
});

describe("newestPerGptClass", () => {
	it("keeps one newest model per class, in Astra, Sol, Terra, Luna order (the user's screenshot)", () => {
		const listed = [
			model("gpt-6.3-astra", "GPT-6.3-Astra"),
			model("gpt-6.2-astra", "GPT-6.2 Astra"),
			model("gpt-6.2-sol", "GPT-6.2 Sol"),
			model("gpt-6.1-sol", "GPT-6.1 Sol"),
			model("gpt-6-luna", "GPT-6 Luna"),
			model("gpt-5.6-terra", "GPT-5.6 Terra"),
			model("gpt-5.6-luna", "GPT-5.6 Luna"),
		];
		expect(ids(newestPerGptClass(listed))).toEqual(["gpt-6.3-astra", "gpt-6.2-sol", "gpt-5.6-terra", "gpt-6-luna"]);
	});

	it("ranks 6.10 above 6.9 and an unversioned minor below .1, whatever the account's order", () => {
		expect(ids(newestPerGptClass([model("gpt-6.9-sol"), model("gpt-6.10-sol"), model("gpt-6-sol")]))).toEqual(["gpt-6.10-sol"]);
		expect(ids(newestPerGptClass([model("gpt-6-luna"), model("gpt-6.1-luna")]))).toEqual(["gpt-6.1-luna"]);
	});

	it("skips classes the account lacks and keeps the account's first model on a version tie", () => {
		expect(ids(newestPerGptClass([model("gpt-6-luna"), model("gpt-6.2-astra")]))).toEqual(["gpt-6.2-astra", "gpt-6-luna"]);
		expect(newestPerGptClass([{ provider: "a", id: "x", name: "GPT-6 Sol" }, { provider: "b", id: "y", name: "GPT-6.0 Sol" }])[0].provider).toBe("a");
	});

	it("takes a Bedrock account's first-listed profile of a class, not the bare id that shares the plain name", () => {
		const bedrock = (id: string, name: string) => ({ provider: "amazon-bedrock", id, name });
		const listed = [
			bedrock("global.openai.gpt-6.2-astra", "GPT-6.2 Astra (Global)"),
			bedrock("us.openai.gpt-6.2-astra", "GPT-6.2 Astra (US)"),
			bedrock("openai.gpt-6.2-astra", "GPT-6.2 Astra"),
		];
		expect(ids(newestPerGptClass(listed))).toEqual(["global.openai.gpt-6.2-astra"]);
	});

	it("is empty for an account without class models", () => {
		expect(newestPerGptClass([model("gpt-5.5"), model("claude-opus-5-5")])).toEqual([]);
	});
});
