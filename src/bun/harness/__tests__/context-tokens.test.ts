import { describe, expect, it } from "vitest";
import { type CountedMessage, countModel, countRequest, imageTokens, messageParts, sumOf, textTokens, tokensOf } from "../context-tokens";
import { TOKEN_SAMPLES } from "./fixtures/token-samples";

const GPT = countModel("gpt-6.2");
const CLAUDE = countModel("claude-opus-5-5");
const off = (counted: number, reference: number) => Math.abs(counted / reference - 1);

/** A PNG's header is all a size needs. */
const png = (width: number, height: number) => {
	const bytes = Buffer.alloc(33);
	Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes);
	bytes.writeUInt32BE(13, 8);
	bytes.write("IHDR", 12, "latin1");
	bytes.writeUInt32BE(width, 16);
	bytes.writeUInt32BE(height, 20);
	return bytes.toString("base64");
};

describe("text, against the recorded counts of two public tokenizers", () => {
	it.each(TOKEN_SAMPLES)("$name is within 20 %", ({ text, gpt, claude }) => {
		expect(off(textTokens(text, "gpt"), gpt)).toBeLessThan(0.2);
		expect(off(textTokens(text, "claude"), claude)).toBeLessThan(0.2);
	});

	it("a long mix is within 12 %, where four characters a token miss a third of it", () => {
		const { text, gpt, claude } = TOKEN_SAMPLES[TOKEN_SAMPLES.length - 1];
		expect(off(textTokens(text, "gpt"), gpt)).toBeLessThan(0.12);
		expect(off(textTokens(text, "claude"), claude)).toBeLessThan(0.12);
		expect(off(text.length / 4, gpt)).toBeGreaterThan(0.3);
		expect(off(text.length / 4, claude)).toBeGreaterThan(0.3);
	});

	it("counts the characters of a script without spaces one by one", () => {
		expect(textTokens("漢字".repeat(50), "gpt")).toBeGreaterThan(70);
		expect(textTokens("", "gpt")).toBe(0);
	});
});

describe("images, by their pixels", () => {
	it("follows each provider's patches and cap, never the base64 length", () => {
		expect(imageTokens(png(1_024, 1_024), GPT)).toBe(Math.ceil(32 * 32 * 1.2));
		expect(imageTokens(png(8_000, 8_000), GPT)).toBe(12_000);
		expect(imageTokens(png(8_000, 8_000), countModel("gpt-5.2"))).toBe(3_000);
		expect(imageTokens(png(1_092, 1_092), CLAUDE)).toBe(39 * 39);
		expect(imageTokens(png(8_000, 8_000), CLAUDE)).toBe(4_784);
		expect(imageTokens(png(8_000, 8_000), countModel("claude-sonnet-4-5"))).toBe(1_568);
		expect(imageTokens("not an image", GPT)).toBe(1_500);
		expect(imageTokens(undefined, GPT)).toBe(1_500);
	});
});

describe("a request by kind", () => {
	const tool = (name: string, description: string) => ({ name, description, parameters: { type: "object", properties: {} } });
	const system: CountedMessage = { role: "system", timestamp: 1, content: "You are an agent.", sections: { rules: "Never push. ".repeat(50), gone: null }, toolsAdded: [tool("bash", "Runs a command. ".repeat(20)), tool("read", "Reads a file.")] };
	const thinking = (at: number, reasoning: number, signature = "") => ({ role: "assistant", timestamp: at, content: [{ type: "thinking", thinking: "", thinkingSignature: signature }, { type: "text", text: "ok" }], usage: { reasoning } });

	it("counts what the old sum left out: system sections, tool schemas, meter lines, the hidden part of thinking", () => {
		const { kinds, total } = countRequest(
			[system, { role: "user", timestamp: 2, content: `Go <dev3-board at="now">${"card ".repeat(40)}</dev3-board>` }, { role: "custom", customType: "dev3-meter", timestamp: 3, content: "[dev3 meter] message 1" }, thinking(4, 900), { role: "toolResult", timestamp: 5, content: [{ type: "text", text: "done" }, { type: "image", data: png(320, 320) }] }],
			GPT,
		);
		expect(kinds.system).toBeGreaterThan(130);
		expect(kinds.tools).toBeGreaterThan(80);
		expect(kinds.board).toBeGreaterThan(40);
		expect(kinds.meter).toBeGreaterThan(5);
		expect(kinds.reasoning).toBe(900);
		expect(kinds.images).toBe(120);
		// Nothing is in two kinds.
		expect(total).toBe(sumOf(kinds));
		expect(kinds.user).toBeLessThan(10);
	});

	it("counts a tool once however often it is added, and not after its removal", () => {
		const once = countRequest([system], GPT).kinds.tools as number;
		expect(countRequest([system, { role: "system", timestamp: 9, content: "", toolsAdded: system.toolsAdded }], GPT).kinds.tools).toBe(once);
		expect(countRequest([system, { role: "system", timestamp: 9, content: "", toolsRemoved: [{ name: "bash" }] }], GPT).kinds.tools).toBeLessThan(once / 2);
	});

	it("leaves out thinking the provider no longer holds", () => {
		const turns = [{ role: "user", timestamp: 1, content: "a" }, thinking(2, 900), { role: "user", timestamp: 3, content: "b" }, thinking(4, 500)];
		expect(countRequest(turns, GPT).kinds.reasoning).toBe(1_400);
		// Before GPT-5.6 and Claude 4.6, only the running turn's.
		expect(countRequest(turns, countModel("gpt-5.4")).kinds.reasoning).toBe(500);
		expect(countRequest(turns, countModel("claude-sonnet-4-5")).kinds.reasoning).toBe(500);
		// What the newest reply says OpenAI withheld.
		const withheld = [turns[0], thinking(2, 900, '{"id":"rs_1","type":"reasoning"}'), { ...thinking(4, 500), diagnostics: [{ type: "openai_input_transformations", details: { transformations: [{ id: "rs_1" }] } }] }];
		expect(countRequest(withheld, GPT).kinds.reasoning).toBe(500);
	});

	it("names thinking behind a fresh edit as unsure on the models that may drop it, and only there", () => {
		const turns = [{ role: "user", timestamp: 1, content: "a" }, thinking(2, 900), thinking(4, 500)];
		expect(countRequest(turns, GPT, 2)).toMatchObject({ unsureReasoning: 500, kinds: { reasoning: 900 } });
		expect(countRequest(turns, CLAUDE, 2)).toMatchObject({ unsureReasoning: 0, kinds: { reasoning: 1_400 } });
	});

	it("tells a folded topic from the user's words, and agrees with tokensOf on plain content", () => {
		expect(messageParts({ role: "user", content: "[Topic folded by the agent: done" }, GPT).folded).toBeGreaterThan(0);
		expect(messageParts({ role: "compactionSummary", summary: "what happened" }, GPT)).toEqual({ summary: textTokens("what happened", "gpt") + 4 });
		expect(messageParts({ role: "toolResult", content: "plain words" }, GPT).results).toBe(tokensOf("plain words", GPT) + 4);
	});
});
