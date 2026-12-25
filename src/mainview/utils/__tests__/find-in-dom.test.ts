import { collectJoinedFindRanges } from "../find-in-dom";

function cellOf(html: string): HTMLElement {
	const cell = document.createElement("div");
	cell.innerHTML = html;
	document.body.appendChild(cell);
	return cell;
}

describe("collectJoinedFindRanges", () => {
	afterEach(() => {
		document.body.innerHTML = "";
	});

	it("matches a query that spans several syntax spans", () => {
		const cell = cellOf('<span>const</span><span> </span><span>foo</span><span>(bar)</span>');

		const ranges = collectJoinedFindRanges(cell, "const foo(bar", "[data-operator]");

		expect(ranges).toHaveLength(1);
		expect(ranges[0].toString()).toBe("const foo(bar");
	});

	it("keeps ranges on the original text when lowercasing changes its length", () => {
		const cell = cellOf('<span>const city = "İstanbul";</span>');

		const ranges = collectJoinedFindRanges(cell, 'bul"', "[data-operator]");

		expect(ranges).toHaveLength(1);
		expect(ranges[0].toString()).toBe('bul"');
	});
});
