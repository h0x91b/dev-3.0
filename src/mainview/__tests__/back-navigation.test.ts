import { describe, it, expect, beforeEach, vi } from "vitest";
import { registerBackLayer, closeTopBackLayer, createBackPressHandler, DEFAULT_EXIT_WINDOW_MS, __resetBackLayersForTests, type BackPressDeps } from "../back-navigation";

beforeEach(() => {
	__resetBackLayersForTests();
});

// ── Layer stack ──────────────────────────────────────────────────────

describe("back-layer stack", () => {
	it("closes the most recently registered layer first", () => {
		const closedOrder: string[] = [];
		registerBackLayer(() => closedOrder.push("bottom"));
		registerBackLayer(() => closedOrder.push("top"));

		expect(closeTopBackLayer()).toBe(true);
		expect(closedOrder).toEqual(["top"]);
	});
});

// ── Back press handler ───────────────────────────────────────────────

function createDeps(overrides: Partial<BackPressDeps> = {}) {
	const deps = {
		closeTopLayer: vi.fn(() => false),
		routeBack: vi.fn(() => false),
		showExitToast: vi.fn(),
		armSentinel: vi.fn(),
		scheduleRearm: vi.fn(),
		...overrides,
	};
	return deps;
}

describe("createBackPressHandler", () => {
	it("falls through to route back when no layer is open", () => {
		const deps = createDeps({ routeBack: vi.fn(() => true) });
		const handle = createBackPressHandler(deps);

		expect(handle()).toBe("route-back");
		expect(deps.armSentinel).toHaveBeenCalledOnce();
		expect(deps.showExitToast).not.toHaveBeenCalled();
	});

	it("arms double-back-to-exit at the root: toast, no immediate re-arm, delayed re-arm scheduled", () => {
		const deps = createDeps();
		const handle = createBackPressHandler(deps);

		expect(handle()).toBe("exit-armed");
		expect(deps.showExitToast).toHaveBeenCalledOnce();
		// The sentinel must stay consumed so a second press exits natively…
		expect(deps.armSentinel).not.toHaveBeenCalled();
		// …and the guard is restored after the window closes.
		expect(deps.scheduleRearm).toHaveBeenCalledWith(deps.armSentinel, DEFAULT_EXIT_WINDOW_MS);
	});
});

// ── Sentinel state ───────────────────────────────────────────────────

