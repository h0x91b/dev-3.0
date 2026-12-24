import { act, renderHook } from "@testing-library/react";
import { type Dispatch, StrictMode } from "react";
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

	it.each([
		["broken JSON", "{"],
		["another version", { version: 2, counts: { t1: 1 }, reasons: {}, questions: {} }],
		["a missing map", { version: 1, counts: { t1: 1 }, reasons: {} }],
		["a non-object", "7"],
	])("ignores the whole value on %s", (_label, value) => {
		store(value);
		expect(read().bellCounts.size).toBe(0);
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

	it("writes nothing on a StrictMode mount, and still writes a real change", () => {
		const newer = JSON.stringify({ version: 2 });
		store(newer);
		const app = renderHook(() => useAppState(), { wrapper: StrictMode });
		expect(localStorage.getItem(ATTENTION_BADGES_KEY)).toBe(newer);

		act(() => app.result.current[1]({ type: "addBell", taskId: "t1" }));
		expect(read().bellCounts.get("t1")).toBe(1);
		app.unmount();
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

	it("reconcile takes only the questions share off a task that stopped waiting", () => {
		const state = reconcile([task("t1", "in-progress")]);
		expect(state.bellCounts.get("t1")).toBe(1);
		expect(state.bellReasons.get("t1")).toEqual(["Need DB credentials"]);
		expect(state.questionBells.size).toBe(0);
		expect(run().bellCounts.get("t1")).toBe(1);
	});

	it("reconcile drops a questions badge whose card dev3 never got to move before it stopped", () => {
		run(({ result }) => act(() => result.current[1]({ type: "addBell", taskId: "t2", reason: WAITING, source: "question", beforeMoveOf: null })));
		const state = reconcile([task("t1", "user-questions"), task("t2", "in-progress")]);
		expect(state.bellCounts.has("t2")).toBe(false);
	});

	it("reconcile keeps the maps of a task still waiting", () => {
		run(({ result }) => {
			const before = result.current[0];
			act(() => result.current[1]({ type: "reconcileRestoredBells", restored: before, activeTasks: [task("t1", "user-questions")] }));
			expect(result.current[0]).toBe(before);
		});
	});

	it.each([
		["inactive", []],
		["no longer waiting", [task("t1", "in-progress")]],
	])("reconcile leaves a badge raised after the restore, task %s", (_label, activeTasks) => {
		const state = reconcile(activeTasks, (dispatch) => {
			dispatch({ type: "clearBell", taskId: "t1" });
			dispatch({ type: "addBell", taskId: "t1", reason: WAITING, source: "question" });
		});
		expect(state.bellCounts.get("t1")).toBe(1);
		expect(state.bellReasons.get("t1")).toEqual([WAITING]);
		expect(state.questionBells.size).toBe(1);
	});

	it("reconcile drops every untouched reasonless badge of an inactive task", () => {
		run(({ result }) => act(() => {
			result.current[1]({ type: "addBell", taskId: "t2" });
			result.current[1]({ type: "addBell", taskId: "t3" });
		}));
		expect(reconcile([]).bellCounts.size).toBe(0);
	});

	it("reconcile leaves a reasonless badge raised after the restore", () => {
		run(({ result }) => act(() => result.current[1]({ type: "addBell", taskId: "t2" })));
		const state = reconcile([], (dispatch) => {
			dispatch({ type: "clearBell", taskId: "t2" });
			dispatch({ type: "addBell", taskId: "t2" });
		});
		expect(state.bellCounts.get("t2")).toBe(1);
	});

	it("removeTask keeps the badge, so a task moved to another project stays unread", () => {
		const state = run(({ result }) => {
			act(() => result.current[1]({ type: "navigate", route: { screen: "project", projectId: "p2" } }));
			act(() => result.current[1]({ type: "removeTask", taskId: "t1", projectId: "p2" }));
		});
		expect(state.bellCounts.get("t1")).toBe(2);
	});

	it("opening a restored task clears its badge for good", () => {
		run(({ result }) => act(() => result.current[1]({ type: "navigate", route: { screen: "task", projectId: "p1", taskId: "t1" } })));
		expect(run().bellCounts.size).toBe(0);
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

	it("leaves another version's value alone when it is the only bell", () => {
		const newer = JSON.stringify({ version: 2 });
		store(newer);
		run(({ result }) => act(() => result.current[1](raiseOffer)));
		expect(localStorage.getItem(ATTENTION_BADGES_KEY)).toBe(newer);
	});

	it("is not restored on its own, only raised again by the replay", () => {
		run(({ result }) => act(() => result.current[1](raiseOffer)));
		expect(localStorage.getItem(ATTENTION_BADGES_KEY)).toBeNull();
		expect(run().bellCounts.size).toBe(0);
		expect(run(({ result }) => act(() => result.current[1](raiseOffer))).bellCounts.get("t1")).toBe(1);
	});

	it("gives an offer reason no slot under the cap", () => {
		run(({ result }) => {
			act(() => {
				result.current[1](raiseOffer);
				for (const reason of reasons) result.current[1]({ type: "addBell", taskId: "t1", reason });
			});
			expect(result.current[0].bellReasons.get("t1")).toEqual([OFFER, ...reasons]);

			act(() => result.current[1](settleOffer));
			expect(result.current[0].bellCounts.get("t1")).toBe(5);
			expect(result.current[0].bellReasons.get("t1")).toEqual(reasons);
		});
		expect(run().bellReasons.get("t1")).toEqual(reasons);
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

	it.each([
		["opening the task", [
			{ type: "navigate", route: { screen: "task", projectId: "p1", taskId: "t1" } },
			{ type: "navigate", route: { screen: "dashboard" } },
		]],
		["clearBell", [{ type: "clearBell", taskId: "t1" }]],
	] as const)("leaves no offer marker behind after %s", (_label, clear) => {
		run(({ result }) => {
			act(() => result.current[1](raiseOffer));
			for (const action of clear) act(() => result.current[1](action));
			act(() => result.current[1]({ type: "addBell", taskId: "t1", reason: "R" }));
		});
		expect(read().bellCounts.get("t1")).toBe(1);
		expect(read().bellReasons.get("t1")).toEqual(["R"]);
	});

	it("stays out of storage while the task's other bells are kept", () => {
		const state = run(({ result }) => act(() => {
			result.current[1]({ type: "addBell", taskId: "t1", reason: "Need DB credentials" });
			result.current[1](raiseOffer);
		}));
		expect(state.bellCounts.get("t1")).toBe(2);
		expect(read().bellCounts.get("t1")).toBe(1);
		expect(read().bellReasons.get("t1")).toEqual(["Need DB credentials"]);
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

	it("counts a bell both windows raised once", () => {
		const [firstWindow, secondWindow] = twoWindows();
		send(firstWindow, { type: "addBell", taskId: "x", reason: "same push" });
		send(secondWindow, { type: "addBell", taskId: "x", reason: "same push" });

		expect(read().bellCounts.get("x")).toBe(1);
	});

	it("does not bring back a read badge when an offer lands on a full list", () => {
		const offer = { type: "addBell", taskId: "t1", reason: "Branch merged", source: "offer" } as const;
		run(({ result }) => act(() => {
			for (let index = 0; index < MAX_ATTENTION_REASONS; index++) result.current[1]({ type: "addBell", taskId: "t1", reason: `reason ${index}` });
		}));
		const firstWindow = renderHook(useAppState);
		const secondWindow = renderHook(useAppState);
		send(firstWindow, { type: "clearBell", taskId: "t1" });
		send(secondWindow, { type: "addBell", taskId: "u" });
		send(secondWindow, offer);
		expect(read().bellCounts.has("t1")).toBe(false);

		send(secondWindow, { type: "removeBellReason", taskId: "t1", reason: offer.reason });
		expect([...read().bellCounts]).toEqual([["u", 1]]);
		expect(run().bellCounts.has("t1")).toBe(false);
	});

	/** Two windows that both restored an attention bell and a questions bell on t1. */
	function twoBellWindows(): [BadgeWindow, BadgeWindow] {
		run(({ result }) => act(() => {
			result.current[1]({ type: "addBell", taskId: "t1", reason: "Need DB credentials" });
			result.current[1]({ type: "addBell", taskId: "t1", reason: WAITING, source: "question" });
		}));
		return [renderHook(useAppState), renderHook(useAppState)];
	}

	it.each([
		["the questions share leaves", { type: "updateTask", task: task("t1", "in-progress") }],
		["a reason is withdrawn", { type: "removeBellReason", taskId: "t1", reason: "Need DB credentials" }],
	] as const)("keeps a read badge gone when %s in a stale window", (_label, action) => {
		const [firstWindow, secondWindow] = twoBellWindows();
		send(firstWindow, { type: "navigate", route: { screen: "task", projectId: "p1", taskId: "t1" } });
		send(secondWindow, action);

		expect(secondWindow.result.current[0].bellCounts.get("t1")).toBe(1);
		expect(localStorage.getItem(ATTENTION_BADGES_KEY)).toBeNull();
	});

	it("saves a read task again on a new bell, with the stale window's whole entry", () => {
		const [firstWindow, secondWindow] = twoBellWindows();
		send(firstWindow, { type: "clearBell", taskId: "t1" });
		send(secondWindow, { type: "addBell", taskId: "t1", reason: "CI failed" });

		expect(read().bellCounts.get("t1")).toBe(3);
	});

	it("compares with its latest save, not with what it started from", () => {
		const secondWindow = renderHook(useAppState);
		send(secondWindow, { type: "addBell", taskId: "x" });
		const firstWindow = renderHook(useAppState);
		send(firstWindow, { type: "clearBell", taskId: "x" });
		send(secondWindow, { type: "addBell", taskId: "y" });

		expect([...read().bellCounts.keys()]).toEqual(["y"]);
	});

	it("does not mistake its own offer bell for a change to the stored entry", () => {
		const [firstWindow, secondWindow] = twoBellWindows();
		send(firstWindow, { type: "removeBellReason", taskId: "t1", reason: "Need DB credentials" });
		send(secondWindow, { type: "addBell", taskId: "t1", reason: "Branch merged", source: "offer" });
		send(secondWindow, { type: "addBell", taskId: "u" });

		expect(read().bellCounts.get("t1")).toBe(1);
		expect(read().bellReasons.get("t1")).toEqual([WAITING]);
	});

	it("still overwrites the stored entry with its own change to that task", () => {
		const [firstWindow, secondWindow] = twoWindows();
		send(firstWindow, { type: "addBell", taskId: "t1" });
		expect(read().bellCounts.get("t1")).toBe(2);

		send(secondWindow, { type: "clearBell", taskId: "t1" });
		expect(localStorage.getItem(ATTENTION_BADGES_KEY)).toBeNull();
	});

	it("keeps entries only storage has", () => {
		const app = renderHook(useAppState);
		writeAttentionBadges({ ...none(), bellCounts: new Map([["z", 3]]) }, none());
		send(app, { type: "addBell", taskId: "t1" });

		expect([...read().bellCounts]).toEqual([["z", 3], ["t1", 1]]);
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

	it("skips the write when the stored value would not change", () => {
		const badges = run(({ result }) => act(() => result.current[1]({ type: "addBell", taskId: "t1" })));
		const stored = localStorage.getItem(ATTENTION_BADGES_KEY);
		const setItem = vi.fn();
		const removeItem = vi.fn();

		vi.stubGlobal("localStorage", { getItem: () => stored, setItem, removeItem });
		writeAttentionBadges(badges, none());
		vi.stubGlobal("localStorage", { getItem: () => null, setItem, removeItem });
		writeAttentionBadges(none(), none());

		expect(setItem).not.toHaveBeenCalled();
		expect(removeItem).not.toHaveBeenCalled();
	});
});
