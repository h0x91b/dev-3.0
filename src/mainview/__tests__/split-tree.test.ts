import { describe, expect, it } from "vitest";
import { activatePane, closePane, createSplitTree, listPaneIds, restoreSplitTree, splitPane, validateSplitTree } from "../../shared/split-tree";

describe("SplitTree", () => {
	it("closes a pane without leaving an empty branch and keeps the last pane", () => {
		const onlyPane = createSplitTree();
		expect(closePane(onlyPane, "pane-1")).toBe(onlyPane);

		const split = splitPane(onlyPane, "pane-1", "vertical");
		const firstActive = activatePane(split, "pane-1");
		const closed = closePane(firstActive, "pane-1");

		expect(closed.root).toEqual({ type: "pane", id: "pane-2" });
		expect(closed.activePaneId).toBe("pane-2");
		expect(listPaneIds(closed)).toEqual(["pane-2"]);
		expect(validateSplitTree(closed)).toEqual({ valid: true, errors: [] });
	});

	it("rejects malformed restores instead of materializing an invalid tree", () => {
		const valid = createSplitTree();
		const malformed = [
			"not-json",
			JSON.stringify({ ...valid, activePaneId: "missing" }),
			JSON.stringify({ ...valid, root: { type: "split", id: "split-1", orientation: "horizontal", ratio: 0.5, first: null, second: valid.root } }),
			JSON.stringify({ ...valid, root: { type: "split", id: "split-1", orientation: "horizontal", ratio: 0.01, first: valid.root, second: valid.root } }),
		];

		for (const serialized of malformed) {
			expect(() => restoreSplitTree(serialized)).not.toThrow();
			expect(restoreSplitTree(serialized)).toBeNull();
		}
	});
});
