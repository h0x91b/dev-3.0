import { describe, expect, it } from "vitest";
import { createSplitTree, getSplitBoundaries, splitPane } from "../../shared/split-tree";

/** pane-1 | pane-2 side by side, then pane-2 split into top/bottom. */
function nestedTree() {
	let tree = createSplitTree();
	tree = splitPane(tree, "pane-1", "horizontal"); // split-1: pane-1 | pane-2
	tree = splitPane(tree, "pane-2", "vertical");   // split-2: pane-2 over pane-3
	return tree;
}

describe("getSplitBoundaries", () => {
	it("names the two panes the boundary actually separates", () => {
		const [outer, inner] = getSplitBoundaries(nestedTree());
		expect([outer.firstPaneId, outer.secondPaneId]).toEqual(["pane-1", "pane-2"]);
		expect([inner.firstPaneId, inner.secondPaneId]).toEqual(["pane-2", "pane-3"]);
	});
});
