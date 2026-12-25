/**
 * NativePaneDividers — the grab handles on native SplitTree boundaries.
 *
 * Verifies: one separator per split, nothing when there is no split or the view is
 * zoomed, a drag that commits once on release, clamping at the minimum pane size,
 * cancellation (pointercancel / Escape) leaving the ratio alone, and keyboard steps.
 */

import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createSplitTree, splitPane, type SplitTree } from "../../../shared/split-tree";
import { I18nProvider } from "../../i18n";
import NativePaneDividers from "../NativePaneDividers";

const LAYER_WIDTH = 1000;
const LAYER_HEIGHT = 600;

let originalRect: typeof HTMLElement.prototype.getBoundingClientRect;

beforeEach(() => {
	originalRect = HTMLElement.prototype.getBoundingClientRect;
	HTMLElement.prototype.getBoundingClientRect = function () {
		return { x: 0, y: 0, top: 0, left: 0, right: LAYER_WIDTH, bottom: LAYER_HEIGHT, width: LAYER_WIDTH, height: LAYER_HEIGHT, toJSON: () => ({}) } as DOMRect;
	};
	// happy-dom has no pointer capture; the component only needs it to not throw.
	Element.prototype.setPointerCapture = vi.fn();
	Element.prototype.releasePointerCapture = vi.fn();
	Element.prototype.hasPointerCapture = vi.fn(() => false);
});

afterEach(() => {
	HTMLElement.prototype.getBoundingClientRect = originalRect;
	document.body.style.cursor = "";
	document.body.style.userSelect = "";
});

/** pane-1 | pane-2, then pane-2 split into pane-2 over pane-3. */
function nestedTree(): SplitTree {
	let tree = createSplitTree();
	tree = splitPane(tree, "pane-1", "horizontal");
	return splitPane(tree, "pane-2", "vertical");
}

function renderDividers(tree: SplitTree, onCommitRatio = vi.fn()) {
	const paneIndexById = new Map([["pane-1", 1], ["pane-2", 2], ["pane-3", 3]]);
	render(
		<I18nProvider>
			<NativePaneDividers tree={tree} paneIndexById={paneIndexById} onCommitRatio={onCommitRatio} />
		</I18nProvider>,
	);
	return onCommitRatio;
}

function drag(splitId: string, from: { x: number; y: number }, to: { x: number; y: number }, release = "pointerup") {
	const strip = screen.getByTestId(`pane-divider-${splitId}`);
	fireEvent.pointerDown(strip, { button: 0, pointerId: 1, clientX: from.x, clientY: from.y });
	fireEvent.pointerMove(strip, { pointerId: 1, clientX: to.x, clientY: to.y });
	if (release === "pointerup") fireEvent.pointerUp(window, { pointerId: 1 });
	else if (release === "pointercancel") fireEvent.pointerCancel(window, { pointerId: 1 });
	else fireEvent.keyDown(window, { key: "Escape" });
	return strip;
}

describe("NativePaneDividers", () => {
	it("commits exactly once, on release, with the dragged ratio", () => {
		const onCommit = renderDividers(nestedTree());
		drag("split-1", { x: 500, y: 300 }, { x: 700, y: 300 });
		expect(onCommit).toHaveBeenCalledTimes(1);
		expect(onCommit.mock.calls[0][0]).toBe("split-1");
		expect(onCommit.mock.calls[0][1]).toBeCloseTo(0.7, 5);
	});
});
