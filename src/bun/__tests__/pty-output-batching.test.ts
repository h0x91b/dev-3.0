/**
 * PTY output batching: leading-edge flush and broadcast backpressure (seq 1470,
 * unconditional since seq 1575 — the flag that gated them is gone).
 *
 * The tests drive the server's real WebSocket handlers with a fake client, the
 * same channel remote mode proxies to a browser. The behaviour that matters:
 * a lone echo is never held back, a burst still costs at most one extra frame,
 * a saturated socket is throttled instead of blasted, and nothing is ever lost
 * or reordered on any of those paths.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return {
		...actual,
		accessSync: vi.fn(),
		existsSync: vi.fn(() => true),
		writeFileSync: vi.fn(),
		mkdirSync: vi.fn(),
		lstatSync: vi.fn(() => { throw new Error("ENOENT"); }),
		statSync: vi.fn(() => ({ isFile: () => true })),
		readlinkSync: vi.fn(() => { throw new Error("EINVAL"); }),
		realpathSync: vi.fn((p: string) => p),
		unlinkSync: vi.fn(),
		symlinkSync: vi.fn(),
	};
});

vi.mock("../spawn", () => ({ spawn: vi.fn(), spawnSync: vi.fn() }));

import { spawn, spawnSync } from "../spawn";
import {
	PTY_BACKPRESSURE_HIGH_WATER_BYTES,
	PTY_BACKPRESSURE_LOW_WATER_BYTES,
	PTY_BATCH_INTERVAL_MAX_MS,
} from "../pty-backpressure";

// The PTY server's WebSocket handlers are part of the unit under test; intercept
// the config `Bun.serve` is handed at module load.
interface WsHandlers {
	open(ws: unknown): void;
	close(ws: unknown): void;
}
let wsHandlers: WsHandlers;
const bun = globalThis as unknown as { Bun: { serve: (config: unknown) => unknown } };
const stubServe = bun.Bun.serve;
bun.Bun.serve = (config: unknown) => {
	const websocket = (config as { websocket?: WsHandlers }).websocket;
	if (websocket) wsHandlers = websocket;
	return stubServe(config);
};

const pty = await import("../pty-server");
const { createSession, destroySession, hasSession } = pty;

const BATCH_MS = 16;

/** A viewer of the session: every frame the server pushed it, in order. */
class FakeClient {
	readonly sent: string[] = [];
	readonly data: { url: URL };
	/** What this socket claims it still owes the far end. */
	buffered = 0;

	constructor(sessionId: string) {
		this.data = { url: new URL(`http://localhost/?session=${sessionId}`) };
	}

	sendText(text: string): void {
		this.sent.push(text);
	}

	getBufferedAmount(): number {
		return this.buffered;
	}
}

const mockSpawn = vi.mocked(spawn);
const mockSpawnSync = vi.mocked(spawnSync);

let emit: (data: string) => void;
const activeSessions: string[] = [];

/** A tmux-backed session with one attached viewer, ready to receive output. */
function startSession(taskId: string): FakeClient {
	activeSessions.push(taskId);
	createSession(taskId, "proj-1", "/tmp/cwd", "bash", {});
	const client = new FakeClient(taskId);
	wsHandlers.open(client);
	return client;
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.clearAllMocks();
	mockSpawnSync.mockReturnValue({ exitCode: 0, stdout: new Uint8Array(0) } as never);
	mockSpawn.mockImplementation(((_cmd: unknown, opts: { terminal?: { data?: unknown } }) => {
		const onData = opts?.terminal?.data as ((t: unknown, d: string) => void) | undefined;
		if (onData) emit = (data: string) => onData(null, data);
		return {
			pid: 100,
			terminal: { close: vi.fn(), resize: vi.fn(), write: vi.fn() },
			kill: vi.fn(),
			exited: new Promise(() => {}),
		};
	}) as never);
});

afterEach(() => {
	for (const id of activeSessions) {
		if (hasSession(id)) destroySession(id);
	}
	activeSessions.length = 0;
	vi.useRealTimers();
});

describe("leading-edge flush", () => {
	it("holds the message rate to two frames per window under a continuous stream, losing and reordering nothing", () => {
		const client = startSession("task-batch-rate-1");

		// 4 ms between chunks for a second: unbatched that is 250 frames.
		let expected = "";
		for (let ms = 0; ms < 1000; ms += 4) {
			emit(`${ms}|`);
			expected += `${ms}|`;
			vi.advanceTimersByTime(4);
		}
		vi.advanceTimersByTime(PTY_BATCH_INTERVAL_MAX_MS);

		expect(client.sent.join("")).toBe(expected);
		// TWO per window, not one: the leading edge opens each window with a small
		// frame and the timer closes it with the coalesced rest. That is the price
		// of never delaying a lone echo, and it is still an order of magnitude
		// below the raw chunk rate an agent produces.
		const windows = 1000 / BATCH_MS;
		expect(client.sent.length).toBeLessThanOrEqual(2 * windows + 2);
		expect(client.sent.length).toBeGreaterThan(windows);
	});
});

describe("pressure changing mid-session", () => {
	it("switches cadence on a live session without losing or reordering output", () => {
		const client = startSession("task-flip-1");
		client.buffered = PTY_BACKPRESSURE_HIGH_WATER_BYTES;

		// Saturated: no leading edge, and the window is at its widest.
		emit("before|");
		expect(client.sent).toEqual([]);
		vi.advanceTimersByTime(PTY_BATCH_INTERVAL_MAX_MS);
		expect(client.sent).toEqual(["before|"]);

		// Drained: the next chunk takes the fast path again.
		client.buffered = 0;
		emit("during|");
		expect(client.sent).toEqual(["before|", "during|"]);

		// Pressured again mid-stream — the low-water mark already throttles.
		client.buffered = PTY_BACKPRESSURE_LOW_WATER_BYTES;
		emit("after|");
		expect(client.sent).toEqual(["before|", "during|"]);
		vi.advanceTimersByTime(PTY_BATCH_INTERVAL_MAX_MS);

		expect(client.sent.join("")).toBe("before|during|after|");
	});

	it("does not strand bytes already pending when the pressure lifts", () => {
		const client = startSession("task-flip-2");
		client.buffered = PTY_BACKPRESSURE_HIGH_WATER_BYTES;

		emit("queued|");
		client.buffered = 0;
		// The open window still owns the pending bytes; the change does not lose them.
		emit("next|");
		vi.advanceTimersByTime(PTY_BATCH_INTERVAL_MAX_MS);

		expect(client.sent.join("")).toBe("queued|next|");
	});
});

describe("TUI redraw coalescing (DEC 2026 & CSI erase)", () => {
	it("caps redraw debouncing at PTY_BATCH_INTERVAL_MS so continuous output never starves", () => {
		const client = startSession("task-redraw-cap-1");

		emit("\x1b[2Kchunk0");
		for (let i = 1; i <= 7; i++) {
			vi.advanceTimersByTime(2);
			emit(`|chunk${i}`);
		}
		// 14 ms elapsed (< 16 ms cap) — still coalescing into the first redraw batch.
		expect(client.sent).toEqual([]);

		// Advancing 2 ms reaches the 16 ms cap and flushes the coalesced burst.
		vi.advanceTimersByTime(2);
		expect(client.sent).toEqual([
			"\x1b[2Kchunk0|chunk1|chunk2|chunk3|chunk4|chunk5|chunk6|chunk7",
		]);

		// Subsequent chunks fall into the follow-up 16 ms window rather than
		// starting another immediate flush.
		emit("|chunk8");
		vi.advanceTimersByTime(BATCH_MS - 1);
		expect(client.sent.length).toBe(1);

		vi.advanceTimersByTime(1);
		expect(client.sent).toEqual([
			"\x1b[2Kchunk0|chunk1|chunk2|chunk3|chunk4|chunk5|chunk6|chunk7",
			"|chunk8",
		]);
	});
});
