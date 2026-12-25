import { describe, expect, it } from "vitest";
import { createClientPaneLayout, focusPane, reconcileClientPaneLayout, validateClientPaneLayout, zoomPane } from "../../shared/native-terminal-client-layout";

process.cwd();

function panes(count: number): string[] {
	return Array.from({ length: count }, (_, index) => `pane-${index + 1}`);
}

describe("createClientPaneLayout", () => {
	it("drops duplicate and empty ids while preserving first-occurrence order", () => {
		const layout = createClientPaneLayout(["pane-2", "", "pane-1", "pane-2", "pane-1"]);
		expect(layout.paneIds).toEqual(["pane-2", "pane-1"]);
		expect(layout.focusedPaneId).toBe("pane-2");
	});
});

describe("reconcileClientPaneLayout — focus", () => {
	it("moves focus to the next surviving pane when the focused pane is removed", () => {
		const layout = focusPane(createClientPaneLayout(panes(6)), "pane-3");
		const next = reconcileClientPaneLayout(layout, ["pane-1", "pane-2", "pane-4", "pane-5", "pane-6"]);
		expect(next.focusedPaneId).toBe("pane-4");
	});

	it("skips other removed panes to reach the nearest survivor", () => {
		const layout = focusPane(createClientPaneLayout(panes(6)), "pane-3");
		const next = reconcileClientPaneLayout(layout, ["pane-1", "pane-2", "pane-5", "pane-6"]);
		expect(next.focusedPaneId).toBe("pane-5");
	});
});

describe("reconcileClientPaneLayout — zoom", () => {
	it("clears zoom when the zoomed pane is removed but keeps a surviving focus", () => {
		const focused = focusPane(createClientPaneLayout(panes(3)), "pane-1");
		const zoomed = zoomPane(focused, "pane-3");
		const next = reconcileClientPaneLayout(zoomed, ["pane-1", "pane-2"]);
		expect(next.zoomedPaneId).toBeNull();
		expect(next.focusedPaneId).toBe("pane-1");
	});
});

describe("reconcileClientPaneLayout — reorder & no-op", () => {
	it("preserves focus and zoom across a pure reorder", () => {
		const layout = zoomPane(focusPane(createClientPaneLayout(panes(3)), "pane-2"), "pane-2");
		const next = reconcileClientPaneLayout(layout, ["pane-3", "pane-1", "pane-2"]);
		expect(next.paneIds).toEqual(["pane-3", "pane-1", "pane-2"]);
		expect(next.focusedPaneId).toBe("pane-2");
		expect(next.zoomedPaneId).toBe("pane-2");
	});
});

describe("two clients reconcile independently over the same shared pane set", () => {
	it("evolves each client's focus and zoom from its own prior state", () => {
		const shared = panes(4);
		const clientA = zoomPane(focusPane(createClientPaneLayout(shared), "pane-2"), "pane-2");
		const clientB = focusPane(createClientPaneLayout(shared), "pane-4");

		const nextShared = ["pane-1", "pane-3", "pane-4"]; // pane-2 removed + reordered
		const nextA = reconcileClientPaneLayout(clientA, nextShared);
		const nextB = reconcileClientPaneLayout(clientB, nextShared);

		expect(nextA.paneIds).toEqual(nextShared);
		expect(nextB.paneIds).toEqual(nextShared);

		// A lost its focused+zoomed pane-2 → focus falls back, zoom clears.
		expect(nextA.focusedPaneId).toBe("pane-3");
		expect(nextA.zoomedPaneId).toBeNull();

		// B kept its independent focus, untouched by A's reconciliation.
		expect(nextB.focusedPaneId).toBe("pane-4");
		expect(nextB.zoomedPaneId).toBeNull();
	});
});

describe("validateClientPaneLayout", () => {
	it("rejects a dangling focus, dangling zoom, duplicates, and focus on empty", () => {
		expect(validateClientPaneLayout({ paneIds: ["a"], focusedPaneId: "b", zoomedPaneId: null }).valid).toBe(false);
		expect(validateClientPaneLayout({ paneIds: ["a"], focusedPaneId: "a", zoomedPaneId: "z" }).valid).toBe(false);
		expect(validateClientPaneLayout({ paneIds: ["a", "a"], focusedPaneId: "a", zoomedPaneId: null }).valid).toBe(false);
		expect(validateClientPaneLayout({ paneIds: [], focusedPaneId: "a", zoomedPaneId: null }).valid).toBe(false);
		expect(validateClientPaneLayout("nope").valid).toBe(false);
	});
});
