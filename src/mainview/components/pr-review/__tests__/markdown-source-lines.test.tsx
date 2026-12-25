import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { MarkdownDocument } from "../markdown";
import { MD_LINE_START_ATTR, resolveMarkdownSelection } from "../markdown-source-lines";

const DOC = [
	"# Title", // 1
	"", // 2
	"First paragraph.", // 3
	"", // 4
	"Second paragraph", // 5
	"spanning two lines.", // 6
	"", // 7
	"- one", // 8
	"- two", // 9
].join("\n");

/** Selects the whole text of one stamped block, the way a drag over it would. */
function selectBlock(element: HTMLElement): Selection {
	const range = document.createRange();
	range.selectNodeContents(element);
	const selection = window.getSelection();
	if (!selection) throw new Error("no selection in this environment");
	selection.removeAllRanges();
	selection.addRange(range);
	return selection;
}

describe("resolveMarkdownSelection", () => {
	function renderDoc(body = DOC) {
		const { container } = render(<MarkdownDocument body={body} sourceLines={{ lineOffset: 1 }} />);
		const host = container.firstElementChild as HTMLElement;
		return { container, host };
	}

	it("maps a selection inside one block onto that block's lines", () => {
		const { container, host } = renderDoc();
		const block = [...container.querySelectorAll<HTMLElement>(`[${MD_LINE_START_ATTR}]`)]
			.find((element) => element.textContent?.startsWith("Second paragraph"))!;

		const anchor = resolveMarkdownSelection(host, selectBlock(block));

		expect(anchor).toMatchObject({ startLine: 5, endLine: 6, side: "newFile" });
		expect(anchor?.text).toContain("Second paragraph");
	});

	it("comments the old side when the selection sits in a removed rich-diff block", () => {
		const { container } = render(
			<div data-diff-kind="removed">
				<MarkdownDocument body={"Gone text."} sourceLines={{ lineOffset: 12 }} />
			</div>,
		);
		const host = container.firstElementChild as HTMLElement;
		const block = container.querySelector<HTMLElement>(`[${MD_LINE_START_ATTR}]`)!;

		expect(resolveMarkdownSelection(host, selectBlock(block))).toMatchObject({
			startLine: 12,
			side: "oldFile",
		});
	});
});
