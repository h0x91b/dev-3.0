import { describe, expect, it } from "vitest";
import type { GhosttyLiveOptions, LiveParserCore, NativeSemanticState, NativeTextProjection } from "../ghostty-live";
import { LiveParserPipeline, type LiveParserPipelineOptions } from "../live-parser";
import type { ParserStateSnapshot } from "../parser-state";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const last = <T>(items: T[]): T | undefined => items[items.length - 1];

function emptyState(title = ""): NativeSemanticState {
	return {
		activeBuffer: "normal",
		title,
		dimensions: { cols: 80, rows: 24 },
		cursor: { x: 0, y: 0, visible: true, style: "block", blink: false },
		modes: {
			applicationCursorKeys: false,
			applicationKeypad: false,
			bracketedPaste: false,
			focusEvents: false,
			insert: false,
			mouseTracking: "none",
			origin: false,
			reverseWraparound: false,
			synchronizedOutput: false,
			wraparound: true,
		},
		screen: [],
		scrollback: [],
		scrollbackLength: 0,
	};
}

class FakeCore implements LiveParserCore {
	readonly applied: string[] = [];
	ingestError: Error | null = null;
	inspectError: Error | null = null;
	disposed = false;
	/** Mutating this makes the next inspected screen differ byte-wise. */
	title = "";
	cols = 80;
	rows = 24;
	private pendingResponses: string[] = [];

	ingest(data: Uint8Array): void {
		if (this.ingestError) throw this.ingestError;
		const text = decoder.decode(data);
		this.applied.push(`output:${text}`);
		// Model Ghostty answering a cursor-position query with exactly one reply.
		let index = text.indexOf("\x1b[6n");
		while (index >= 0) {
			this.pendingResponses.push("\x1b[5;7R");
			index = text.indexOf("\x1b[6n", index + 1);
		}
	}

	resize(cols: number, rows: number): void {
		this.cols = cols;
		this.rows = rows;
		this.applied.push(`resize:${cols}x${rows}`);
	}

	readResponses(): string[] {
		return this.pendingResponses.splice(0, this.pendingResponses.length);
	}

	inspect(): NativeSemanticState {
		if (this.inspectError) throw this.inspectError;
		const state = emptyState(this.title);
		state.dimensions = { cols: this.cols, rows: this.rows };
		return state;
	}

	project(): NativeTextProjection {
		if (this.inspectError) throw this.inspectError;
		const state = this.inspect();
		return {
			activeBuffer: state.activeBuffer,
			dimensions: state.dimensions,
			viewport: state.screen.map((line) => line.text),
			history: state.scrollback.map((line) => line.text),
			historyTotal: state.scrollbackLength,
		};
	}

	dispose(): void {
		this.disposed = true;
	}
}

interface Harness {
	pipeline: LiveParserPipeline;
	core: FakeCore;
	replies: string[];
	snapshots: ParserStateSnapshot[];
	runScheduled: () => void;
	/** Delays the pipeline asked for, in order — the persistence cadence evidence. */
	timerDelays: number[];
	/** Fire every armed persistence timer; returns how many fired. */
	runTimers: () => number;
}

async function makeHarness(overrides: Partial<LiveParserPipelineOptions> = {}): Promise<Harness> {
	const core = new FakeCore();
	const replies: string[] = [];
	const snapshots: ParserStateSnapshot[] = [];
	const tasks: Array<() => void> = [];
	const timerDelays: number[] = [];
	const timers = new Map<number, () => void>();
	let nextHandle = 1;
	const pipeline = await LiveParserPipeline.create({
		sessionId: "s1",
		cols: 80,
		rows: 24,
		writeReply: (reply) => replies.push(reply),
		persistState: (snapshot) => {
			snapshots.push(snapshot);
		},
		createCore: (_options: GhosttyLiveOptions) => Promise.resolve(core),
		schedule: (fn) => tasks.push(fn),
		setTimer: (fn, ms) => {
			const handle = nextHandle++;
			timers.set(handle, fn);
			timerDelays.push(ms);
			return handle;
		},
		clearTimer: (handle) => {
			timers.delete(handle as number);
		},
		memory: () => ({ rssBytes: 1, heapUsedBytes: 1 }),
		...overrides,
	});
	return {
		pipeline,
		core,
		replies,
		snapshots,
		timerDelays,
		runScheduled: () => {
			while (tasks.length > 0) tasks.shift()?.();
		},
		runTimers: () => {
			let fired = 0;
			while (timers.size > 0) {
				const [handle, fn] = [...timers][0];
				timers.delete(handle);
				fn();
				fired++;
				if (fired > 100) break;
			}
			return fired;
		},
	};
}

describe("LiveParserPipeline", () => {
	it("ingests only on the scheduled drain, never in the callback, and keeps output/resize order", async () => {
		const h = await makeHarness();
		h.pipeline.onOutput(encoder.encode("hello"));
		expect(h.core.applied).toEqual([]); // callback did only bounded enqueueing
		h.runScheduled();
		expect(h.core.applied).toEqual(["output:hello"]);
		{
			const h = await makeHarness();
			h.pipeline.onOutput(encoder.encode("a"));
			h.pipeline.onResize(120, 40);
			h.pipeline.onOutput(encoder.encode("b"));
			h.runScheduled();
			expect(h.core.applied).toEqual(["output:a", "resize:120x40", "output:b"]);
		}
	});

	it("contains a parser failure (real or injected): failed verdict persisted, host-facing calls never throw", async () => {
		const h = await makeHarness();
		h.core.ingestError = new Error("boom");
		h.pipeline.onOutput(encoder.encode("x"));
		expect(() => h.runScheduled()).not.toThrow();
		expect(h.pipeline.healthStatus).toBe("failed");
		expect(last(h.snapshots)?.health.status).toBe("failed");
		expect(last(h.snapshots)?.health.error).toContain("boom");
		// Further callback traffic is a bounded no-op.
		h.pipeline.onOutput(encoder.encode("y"));
		h.runScheduled();
		expect(h.core.applied).toEqual([]);
		{
			const h = await makeHarness({ fault: "ingest" });
			h.pipeline.onOutput(encoder.encode("x"));
			h.runScheduled();
			expect(h.pipeline.healthStatus).toBe("failed");
			expect(last(h.snapshots)?.health.error).toContain("injected parser fault");
		}
	});
});

describe("LiveParserPipeline persistence budget", () => {
	it("keeps the last good artifact when a later replacement fails", async () => {
		let clock = 0;
		let fail = false;
		const h = await makeHarness({
			now: () => clock,
			persistState: () => {
				if (fail) throw new Error("disk full");
			},
		});
		h.pipeline.onOutput(encoder.encode("first"));
		h.runScheduled();
		h.runTimers();
		expect(h.pipeline.sinkState("semantic")).toBe("ready");

		fail = true;
		h.core.title = "changed";
		h.pipeline.onOutput(encoder.encode("second"));
		h.runScheduled();
		h.runTimers();
		// A failed replacement must not demote a sink that already has a good artifact.
		expect(h.pipeline.sinkState("semantic")).toBe("ready");
		void clock;
	});
});

describe("LiveParserPipeline fatal lifecycle and independent sinks", () => {
	it("settles each sink independently when one durable write is blocked", async () => {
		let releaseSemantic: () => void = () => {};
		const projections: number[] = [];
		const h = await makeHarness({
			persistState: () => new Promise<void>((resolve) => (releaseSemantic = resolve)),
			persistProjection: (projection) => void projections.push(projection.watermarkSeq),
		});
		h.pipeline.onOutput(encoder.encode("first"));
		h.runScheduled();

		let settled = false;
		const flush = h.pipeline.flushAndWait().then(() => {
			settled = true;
		});
		await Promise.resolve();
		await Promise.resolve();

		expect(h.pipeline.sinkState("compact")).toBe("ready");
		expect(h.pipeline.sinkState("semantic")).toBe("pending");
		expect(projections).toHaveLength(1);
		expect(settled).toBe(false);

		releaseSemantic();
		await flush;
		expect(h.pipeline.sinkState("semantic")).toBe("ready");
		expect(settled).toBe(true);
	});
});
