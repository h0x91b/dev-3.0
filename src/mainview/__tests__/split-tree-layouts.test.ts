import { describe, expect, it } from "vitest";
import { createSplitTree, listPaneIds, splitPane, validateSplitTree, type SplitTree } from "../../shared/split-tree";
import { applySplitLayout, SPLIT_LAYOUT_PRESETS } from "../../shared/split-tree-layouts";

function treeWith(paneCount: number): SplitTree {
	let tree = createSplitTree();
	while (listPaneIds(tree).length < paneCount) {
		tree = splitPane(tree, tree.activePaneId, "horizontal");
	}
	return tree;
}

const COUNTS = [2, 3, 4, 5, 6, 7, 8, 9, 12, 16];

describe("applySplitLayout", () => {
	it("produces a valid tree for every preset and pane count", () => {
		for (const count of COUNTS) {
			const tree = treeWith(count);
			for (const preset of SPLIT_LAYOUT_PRESETS) {
				const laid = applySplitLayout(tree, preset);
				expect(validateSplitTree(laid), `${preset} with ${count} panes`).toEqual({ valid: true, errors: [] });
			}
		}
	});

	it("keeps the same pane ids in the same order", () => {
		for (const count of COUNTS) {
			const tree = treeWith(count);
			const before = listPaneIds(tree);
			for (const preset of SPLIT_LAYOUT_PRESETS) {
				expect(listPaneIds(applySplitLayout(tree, preset))).toEqual(before);
			}
		}
	});

	it("never reuses a split id and never rewinds the ordinal", () => {
		const tree = treeWith(7);
		for (const preset of SPLIT_LAYOUT_PRESETS) {
			const laid = applySplitLayout(tree, preset);
			expect(laid.nextSplitOrdinal).toBeGreaterThanOrEqual(tree.nextSplitOrdinal);
			const ids: string[] = [];
			const walk = (node: SplitTree["root"]): void => {
				if (node.type === "pane") return;
				ids.push(node.id);
				walk(node.first);
				walk(node.second);
			};
			walk(laid.root);
			expect(new Set(ids).size).toBe(ids.length);
			expect(ids.length).toBe(6);
		}
	});
});

