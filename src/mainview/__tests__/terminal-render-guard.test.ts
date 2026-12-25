import { describe, it, expect, vi } from "vitest";
import {
	installRenderGuard,
	DEFAULT_CHECK_INTERVAL_MS,
	DEFAULT_STALL_MS,
	DEFAULT_SYNC_OUTPUT_TIMEOUT_MS,
	type GuardableRenderer,
} from "../terminal-render-guard";

/** A renderer whose paint the test controls, plus the vendor loop's own contract. */
function makeHarness(opts: { visible?: boolean } = {}) {
	const painted: number[] = [];
	let throwWith: Error | null = null;
	const renderer: GuardableRenderer = {
		render() {
			if (throwWith) throw throwWith;
			painted.push(1);
		},
	};
	let clock = 1_000;
	const timer: { fire: (() => void) | null } = { fire: null };
	let visible = opts.visible ?? true;
	const frameErrors: Array<{ error: string; consecutive: number }> = [];
	const stalls: number[] = [];

	const guard = installRenderGuard(renderer, {
		onFrameError: (error, consecutive) => frameErrors.push({ error: String(error), consecutive }),
		onStalled: (ms) => stalls.push(ms),
		now: () => clock,
		isVisible: () => visible,
		setInterval: (fn) => {
			timer.fire = fn;
			return 1;
		},
		clearInterval: () => {
			timer.fire = null;
		},
	});

	return {
		guard,
		frameErrors,
		stalls,
		painted,
		/** One frame from the vendor's loop. Returns false if it propagated a throw. */
		frame(): boolean {
			try {
				renderer.render({}, false, 0, {}, 1);
				return true;
			} catch {
				return false;
			}
		},
		crashWith(err: Error | null) {
			throwWith = err;
		},
		advance(ms: number) {
			clock += ms;
		},
		setVisible(v: boolean) {
			visible = v;
		},
		tick() {
			timer.fire?.();
		},
		isWatching: () => timer.fire !== null,
	};
}

/** Checks at the real cadence, the way an unthrottled timer fires. */
function runChecks(h: ReturnType<typeof makeHarness>, forMs: number) {
	for (let at = 0; at < forMs; at += DEFAULT_CHECK_INTERVAL_MS) {
		h.advance(DEFAULT_CHECK_INTERVAL_MS);
		h.tick();
	}
}

describe("installRenderGuard – surviving a bad frame", () => {
	it("does not let a throwing frame escape, so the vendor loop lives", () => {
		const h = makeHarness();
		h.crashWith(new Error("RuntimeError: Out of bounds memory access"));

		expect(h.frame()).toBe(true);
		expect(h.frameErrors[0]).toMatchObject({ consecutive: 1 });
	});
});

describe("installRenderGuard – noticing a loop that stopped", () => {
	it("reports a visible pane that painted nothing for too long", () => {
		const h = makeHarness();
		h.frame();
		runChecks(h, DEFAULT_STALL_MS);

		expect(h.stalls).toHaveLength(1);
		expect(h.stalls[0]).toBeGreaterThanOrEqual(DEFAULT_STALL_MS);
	});

	it("never blames a hidden window, which legitimately paints nothing", () => {
		const h = makeHarness();
		h.frame();
		h.setVisible(false);
		h.advance(DEFAULT_STALL_MS * 10);
		h.tick();

		expect(h.stalls).toEqual([]);
	});
});

describe("installRenderGuard – DEC mode 2026 synchronized output", () => {
	function makeSyncHarness() {
		let syncActive = false;
		let painted = 0;
		let clock = 1_000;
		const buffer = {
			getMode: (mode: number) => (mode === 2026 ? syncActive : false),
		};
		const renderer: GuardableRenderer = {
			render() {
				painted += 1;
			},
		};
		const guard = installRenderGuard(renderer, {
			onFrameError: vi.fn(),
			onStalled: vi.fn(),
			now: () => clock,
			setInterval: () => 1,
			clearInterval: () => {},
		});
		return {
			guard,
			setSync(active: boolean) {
				syncActive = active;
			},
			advance(ms: number) {
				clock += ms;
			},
			frame(forceAll = false) {
				renderer.render(buffer, forceAll, 0, {}, 1);
			},
			painted: () => painted,
		};
	}

	it("falls back to painting after the safety timeout if mode 2026 stays unclosed", () => {
		const h = makeSyncHarness();
		h.setSync(true);
		h.frame();
		h.advance(DEFAULT_SYNC_OUTPUT_TIMEOUT_MS - 1);
		h.frame();
		expect(h.painted()).toBe(0);

		h.advance(1);
		h.frame();
		expect(h.painted()).toBe(1);
	});
});
