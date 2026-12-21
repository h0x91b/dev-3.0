import { describe, expect, it } from "vitest";
import { clipBoardsWhole } from "../../shared/clip-boards-whole";

const clipPrompt = (text: string, max = 8_000) => clipBoardsWhole(text, max);

const board = (rows: number) => [
	'<dev3-board at="2026-12-21T10:42:00.000Z" project="QA" live="100" finished-24h="0">',
	"Board state as of this message.",
	"",
	...Array.from({ length: rows }, (_, i) => `<seq:${1000 + i}>  P2  Agent is Working  Review the offline example ${i}  moved 41m ago`),
	"</dev3-board>",
].join("\n");

describe("clipBoardsWhole", () => {
	it("leaves a prompt inside the cap untouched", () => {
		expect(clipPrompt("short", 10)).toBe("short");
	});

	it("clips plain text as before", () => {
		expect(clipPrompt("x".repeat(20), 10)).toBe(`${"x".repeat(9)}…`);
	});

	// The live view cut a 11.8k board at 8,000 characters, and its lost closing tag showed as raw XML.
	it("keeps a whole board past the cap, alone or after a short comment", () => {
		const whole = board(100);
		expect(whole.length).toBeGreaterThan(8_000);
		expect(clipPrompt(whole)).toBe(whole);
		const comment = `A comment on a screenshot\n<reviews>\n<review>fix the margin</review>\n</reviews>\n\n${whole}`;
		expect(clipPrompt(comment)).toBe(comment);
	});

	it("clips only the text around boards, and keeps every board whole", () => {
		const text = `${"a".repeat(9_000)}\n\n${board(100)}\n\n${"b".repeat(50)}\n\n${board(3)}`;
		const clipped = clipPrompt(text);
		expect(clipped.startsWith(`${"a".repeat(7_999)}…`)).toBe(true);
		expect(clipped).toContain(board(100));
		expect(clipped.endsWith(board(3))).toBe(true);
		expect(clipped).not.toContain("b".repeat(50));
	});

	it("does not treat a board quoted mid-line as a block", () => {
		const text = `${"a".repeat(9_000)} see <dev3-board at="x"> … </dev3-board> here`;
		expect(clipPrompt(text, 100)).toBe(`${"a".repeat(99)}…`);
	});
});
