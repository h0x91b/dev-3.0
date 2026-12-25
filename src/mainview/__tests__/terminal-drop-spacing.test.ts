import { describe, it, expect } from "vitest";
import { spaceDroppedPaths, type DropSpacingLine } from "../terminal-drop-spacing";

/** A line whose cells come from `text`; a wide char occupies two cells. */
function line(text: string): DropSpacingLine {
	const cells: { chars: string; width: number }[] = [];
	for (const ch of text) {
		const width = ch.codePointAt(0)! > 0xffff ? 2 : 1;
		cells.push({ chars: ch, width });
		if (width === 2) cells.push({ chars: "", width: 0 });
	}
	return { getCell: (x) => (cells[x] ? { getChars: () => cells[x].chars, getWidth: () => cells[x].width } : undefined) };
}

describe("spaceDroppedPaths", () => {
	it("adds a space on both sides when the cursor sits after typed text", () => {
		expect(spaceDroppedPaths("/tmp/a.png", line("look at"), 7)).toBe(" /tmp/a.png ");
	});

	it("never touches spaces inside the dropped text", () => {
		expect(spaceDroppedPaths("/tmp/a.png /tmp/b.png", line("x"), 1)).toBe(" /tmp/a.png /tmp/b.png ");
	});
});
