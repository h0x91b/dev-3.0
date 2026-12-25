import { act, renderHook } from "@testing-library/react";
import { type Dispatch } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task, TaskStatus } from "../../shared/types";
import { ATTENTION_BADGES_KEY, readAttentionBadges, writeAttentionBadges } from "../attention-badge-storage";
import { type AppAction, type AppState, MAX_ATTENTION_REASONS, useAppState } from "../state";

const WAITING = "Waiting for your answer";

function task(id: string, status: TaskStatus): Task {
	return { id, projectId: "p1", status } as Task;
}

const read = () => readAttentionBadges(MAX_ATTENTION_REASONS);

const none = () => ({ bellCounts: new Map(), bellReasons: new Map(), questionBells: new Map(), offerBells: new Map() });

function store(value: unknown) {
	localStorage.setItem(ATTENTION_BADGES_KEY, typeof value === "string" ? value : JSON.stringify(value));
}

type BadgeWindow = { result: { current: ReturnType<typeof useAppState> } };

/** One app run: mount, act, unmount. The next call is a restart. */
function run(body: (app: BadgeWindow) => void = () => {}) {
	const app = renderHook(() => useAppState());
	body(app);
	const [state] = app.result.current;
	app.unmount();
	return state;
}

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe("attention badge storage", () => {
	it("round-trips the three maps and removes the key once empty", () => {
		const badges = {
			bellCounts: new Map([["t1", 2]]),
			bellReasons: new Map([["t1", ["Need DB credentials", WAITING]]]),
			questionBells: new Map([["t1", { count: 1, reason: WAITING }]]),
			offerBells: new Map(),
		};
		writeAttentionBadges(badges, none());
		expect(read()).toEqual(badges);

		writeAttentionBadges(none(), badges);
		expect(localStorage.getItem(ATTENTION_BADGES_KEY)).toBeNull();
	});

	it("drops invalid entries and caps the reasons", () => {
		const many = Array.from({ length: MAX_ATTENTION_REASONS + 2 }, (_, index) => `reason ${index}`);
		store({
			version: 1,
			counts: { ok: 7, zero: 0, negative: -1, half: 1.5, text: "2", mixed: 1 },
			reasons: { ok: many, zero: ["orphan"], mixed: [3, "", "kept"] },
			questions: { ok: { count: 0, reason: WAITING }, mixed: { count: 1, reason: 4 }, zero: { count: 1, reason: WAITING } },
		});
		const badges = read();
		expect([...badges.bellCounts]).toEqual([["ok", 7], ["mixed", 1]]);
		expect(badges.bellReasons.get("ok")).toEqual(many.slice(-MAX_ATTENTION_REASONS));
		expect(badges.bellReasons.get("mixed")).toEqual(["kept"]);
		expect(badges.bellReasons.has("zero")).toBe(false);
		expect(badges.questionBells.size).toBe(0);
	});

	it("survives storage that throws", () => {
		const fail = () => {
			throw new Error("denied");
		};
		vi.stubGlobal("localStorage", { getItem: fail, setItem: fail, removeItem: fail });

		const state = run(({ result }) => act(() => result.current[1]({ type: "addBell", taskId: "t1" })));
		expect(state.bellCounts.get("t1")).toBe(1);
	});
});

describe("attention badges across restarts", () => {
	beforeEach(() => {
		run(({ result }) => act(() => {
			result.current[1]({ type: "addBell", taskId: "t1", reason: "Need DB credentials" });
			result.current[1]({ type: "addBell", taskId: "t1", reason: WAITING, source: "question" });
		}));
	});

	it("restores them on the first render without multiplying", () => {
		run();
		const renders: AppState[] = [];
		renderHook(() => {
			const store = useAppState();
			renders.push(store[0]);
			return store;
		}).unmount();
		expect(renders[0].bellCounts.get("t1")).toBe(2);
		expect(renders[0].bellReasons.get("t1")).toEqual(["Need DB credentials", WAITING]);

		const again = run(({ result }) => act(() => result.current[1]({ type: "addBell", taskId: "t1", reason: "Need DB credentials" })));
		expect(again.bellCounts.get("t1")).toBe(3);
		expect(run().bellCounts.get("t1")).toBe(3);
	});

	/** A run whose startup answer arrives after `before` happened. */
	const reconcile = (activeTasks: Task[], before: (dispatch: Dispatch<AppAction>) => void = () => {}) =>
		run(({ result }) => {
			const restored = result.current[0];
			act(() => before(result.current[1]));
			act(() => result.current[1]({ type: "reconcileRestoredBells", restored, activeTasks }));
		});

	it("reconcile drops the badge of a task that is no longer active", () => {
		const state = reconcile([task("t2", "in-progress")]);
		expect(state.bellCounts.size).toBe(0);
		expect(state.bellReasons.size).toBe(0);
		expect(state.questionBells.size).toBe(0);
		expect(localStorage.getItem(ATTENTION_BADGES_KEY)).toBeNull();
	});

	it("removeTask keeps the badge, so a task moved to another project stays unread", () => {
		const state = run(({ result }) => {
			act(() => result.current[1]({ type: "navigate", route: { screen: "project", projectId: "p2" } }));
			act(() => result.current[1]({ type: "removeTask", taskId: "t1", projectId: "p2" }));
		});
		expect(state.bellCounts.get("t1")).toBe(2);
	});
});

describe("completion offer bells", () => {
	const OFFER = "Branch merged. Is this task done?";
	const raiseOffer = { type: "addBell", taskId: "t1", reason: OFFER, source: "offer" } as const;
	const settleOffer = { type: "removeBellReason", taskId: "t1", reason: OFFER } as const;
	const reasons = Array.from({ length: MAX_ATTENTION_REASONS }, (_, index) => `reason ${index}`);

	it("counts a replayed offer once beside a full list of reasons", () => {
		run(({ result }) => act(() => {
			result.current[1](raiseOffer);
			for (const reason of reasons) result.current[1]({ type: "addBell", taskId: "t1", reason });
		}));
		const restored = run();
		expect(restored.bellCounts.get("t1")).toBe(5);
		expect(restored.bellReasons.get("t1")).toEqual(reasons);

		const state = run(({ result }) => {
			act(() => result.current[1](raiseOffer));
			act(() => result.current[1](settleOffer));
		});
		expect(state.bellCounts.get("t1")).toBe(5);
		expect(state.bellReasons.get("t1")).toEqual(reasons);
		expect(state.offerBells.size).toBe(0);
	});

	it("keeps the reason until both of two offers that share it settle", () => {
		const state = run(({ result }) => {
			act(() => result.current[1](raiseOffer));
			act(() => result.current[1](raiseOffer));
			act(() => result.current[1](settleOffer));
			expect(result.current[0].bellCounts.get("t1")).toBe(1);
			expect(result.current[0].bellReasons.get("t1")).toEqual([OFFER]);
			act(() => result.current[1](settleOffer));
		});
		expect(state.bellCounts.size).toBe(0);
		expect(state.bellReasons.size).toBe(0);
		expect(state.offerBells.size).toBe(0);
	});
});

describe("attention badges across windows", () => {
	const send = (app: BadgeWindow, action: AppAction) => act(() => app.result.current[1](action));

	/** Two windows that both restored a badge on t1. */
	function twoWindows(): [BadgeWindow, BadgeWindow] {
		run(({ result }) => act(() => result.current[1]({ type: "addBell", taskId: "t1" })));
		return [renderHook(useAppState), renderHook(useAppState)];
	}

	it("does not bring back a badge read in the other window", () => {
		const [firstWindow, secondWindow] = twoWindows();
		send(firstWindow, { type: "clearBell", taskId: "t1" });
		send(secondWindow, { type: "addBell", taskId: "u" });

		expect([...read().bellCounts]).toEqual([["u", 1]]);
		expect(secondWindow.result.current[0].bellCounts.has("t1")).toBe(true);
	});

	it("saves a bell again after a write that failed", () => {
		const real = localStorage;
		let full = true;
		vi.stubGlobal("localStorage", {
			getItem: (key: string) => real.getItem(key),
			removeItem: (key: string) => real.removeItem(key),
			setItem: (key: string, value: string) => {
				if (full) {
					full = false;
					throw new Error("quota");
				}
				real.setItem(key, value);
			},
		});
		const app = renderHook(useAppState);
		send(app, { type: "addBell", taskId: "t1" });
		expect(read().bellCounts.size).toBe(0);

		send(app, { type: "addBell", taskId: "t2" });
		expect([...read().bellCounts.keys()]).toEqual(["t1", "t2"]);
	});
});
