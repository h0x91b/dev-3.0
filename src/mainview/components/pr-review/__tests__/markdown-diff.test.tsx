import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { I18nProvider } from "../../../i18n";
import { buildMarkdownDiffBlocks, MarkdownRichDiff, type MarkdownDiffBlock } from "../markdown-diff";
import { installImmediateIntersectionObserver } from "../../../test-utils/immediate-intersection";

const mermaid = vi.hoisted(() => ({
	initialize: vi.fn(),
	render: vi.fn(),
}));

vi.mock("@streamdown/mermaid", () => ({
	createMermaidPlugin: () => ({
		name: "mermaid",
		type: "diagram",
		language: "mermaid",
		getMermaid: (config?: unknown) => {
			if (config) mermaid.initialize(config);
			return mermaid;
		},
	}),
}));

installImmediateIntersectionObserver();

beforeEach(() => {
	vi.clearAllMocks();
	mermaid.render.mockResolvedValue({
		svg: '<svg data-testid="rendered-mermaid" role="graphics-document"></svg>',
		diagramType: "flowchart-v2",
	});
});

describe("buildMarkdownDiffBlocks source lines", () => {
	it("gives every block the line it starts on in its own side of the diff", () => {
		const oldSource = "# Title\n\nintro\n\ngone paragraph\n\ntail\n";
		const newSource = "# Title\n\nintro\n\nfresh paragraph\n\ntail\n";
		const blocks = buildMarkdownDiffBlocks(oldSource, newSource)!;

		const removed = blocks.find((block) => block.kind === "removed")!;
		const added = blocks.find((block) => block.kind === "added")!;
		expect(removed).toMatchObject({ startLine: 5, source: "gone paragraph" });
		expect(added).toMatchObject({ startLine: 5, source: "fresh paragraph" });
		// The leading context group starts at line 1 and covers both blocks.
		expect(blocks[0]).toMatchObject({ kind: "context", startLine: 1 });
	});
});

describe("buildMarkdownDiffBlocks", () => {
	it("marks a replaced paragraph as removed then added", () => {
		const blocks = buildMarkdownDiffBlocks("# Title\n\nold text\n", "# Title\n\nnew text\n");
		expect(blocks?.map((block) => block.kind)).toEqual(["context", "removed", "added"]);
		expect(blocks?.[0].source).toBe("# Title");
		expect(blocks?.[1].source).toBe("old text");
		expect(blocks?.[2].source).toBe("new text");
	});
});

describe("buildMarkdownDiffBlocks row-level changes", () => {
	const changed = (blocks: MarkdownDiffBlock[] | null) => blocks!.filter((block) => block.kind !== "context");

	it("marks one inserted table row instead of repainting the table", () => {
		const blocks = buildMarkdownDiffBlocks(
			"| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n",
			"| a | b |\n|---|---|\n| 1 | 2 |\n| x | y |\n| 3 | 4 |\n",
		);
		expect(changed(blocks)).toHaveLength(1);
		expect(changed(blocks)[0]).toMatchObject({
			kind: "changed",
			startLine: 1,
			tableRows: ["context", "added", "context"],
			source: "| a | b |\n|---|---|\n| 1 | 2 |\n| x | y |\n| 3 | 4 |",
		});
	});
});

function renderDiff(props: Parameters<typeof MarkdownRichDiff>[0]) {
	return render(
		<I18nProvider>
			<MarkdownRichDiff {...props} />
		</I18nProvider>,
	);
}

describe("MarkdownRichDiff", () => {
	it("sanitizes markup on both sides", () => {
		const blocks = buildMarkdownDiffBlocks(
			"<script>alert(1)</script>gone\n",
			"<img src=\"x\" onerror=\"alert(2)\">stays\n",
		) ?? [];
		renderDiff({ blocks });

		const host = screen.getByTestId("markdown-rich-diff");
		expect(host.querySelector("script")).toBeNull();
		expect(host.querySelector("[onerror]")).toBeNull();
	});
});
