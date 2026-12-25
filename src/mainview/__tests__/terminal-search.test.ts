import { buildSearchLine, findMatches, type SearchLine } from "../terminal-search";

type FakeCell = { c: string; w?: number };

/** A fake buffer line: `c: ""` is an empty cell, `w: 0` a wide-char spacer tail. */
function line(cells: FakeCell[]) {
	return {
		length: cells.length,
		getCell: (x: number) => ({ getChars: () => cells[x].c, getWidth: () => cells[x].w ?? 1 }),
	};
}

const plain = (text: string): SearchLine => buildSearchLine(line([...text].map((c) => ({ c }))));

describe("findMatches", () => {
	it("returns every match on a line and across lines, in buffer order", () => {
		expect(findMatches(["ab ab", "none", "xab"].map(plain), "ab")).toEqual([
			{ row: 0, col: 0, length: 2 },
			{ row: 0, col: 3, length: 2 },
			{ row: 2, col: 1, length: 2 },
		]);
	});

	it("keeps columns right after a wide character and skips its spacer cell", () => {
		const wide = line([{ c: "中", w: 2 }, { c: "", w: 0 }, { c: "x" }, { c: "y" }]);
		expect(findMatches([buildSearchLine(wide)], "xy")).toEqual([{ row: 0, col: 2, length: 2 }]);
		expect(findMatches([buildSearchLine(wide)], "中")).toEqual([{ row: 0, col: 0, length: 2 }]);
	});
});
