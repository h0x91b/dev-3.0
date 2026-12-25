/**
 * Shared tmux PTY sizing across several viewers (h0x91b/dev-3.0#2000).
 *
 * Drives the server's real WebSocket handlers with fake viewers. The PTY follows
 * the viewer used LAST — never the smallest one — so a forgotten narrow tab on
 * another device can no longer clamp the terminal for everyone.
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
	encodeResizeSequence,
	encodeViewerSignal,
	isSizingNotice,
	parseSizingNotice,
	type SizingNotice,
} from "../../shared/resize-protocol";

interface WsHandlers {
	open(ws: unknown): void;
	message(ws: unknown, message: string): void;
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

const { createSession, destroySession, hasSession } = await import("../pty-server");

class FakeViewer {
	readonly sent: string[] = [];
	readonly data: { url: URL };

	constructor(sessionId: string) {
		this.data = { url: new URL(`http://localhost/?session=${sessionId}`) };
	}

	sendText(text: string): void {
		this.sent.push(text);
	}

	getBufferedAmount(): number {
		return 0;
	}

	/** The last sizing notice the server sent this viewer. */
	lastNotice(): SizingNotice | null {
		const notices = this.sent.filter(isSizingNotice);
		return notices.length ? parseSizingNotice(notices[notices.length - 1]) : null;
	}
}

const mockSpawn = vi.mocked(spawn);
const mockSpawnSync = vi.mocked(spawnSync);
let terminal: { resize: ReturnType<typeof vi.fn>; write: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> };
const activeSessions: string[] = [];

function startSession(taskId: string): void {
	activeSessions.push(taskId);
	createSession(taskId, "proj-1", "/tmp/cwd", "bash", {});
}

function connect(taskId: string, cols: number, rows: number): FakeViewer {
	const viewer = new FakeViewer(taskId);
	wsHandlers.open(viewer);
	wsHandlers.message(viewer, encodeResizeSequence(cols, rows));
	vi.advanceTimersByTime(50);
	return viewer;
}

/** The size the PTY was last resized to. */
function ptySize(): { cols: number; rows: number } | null {
	vi.advanceTimersByTime(50);
	const calls = terminal.resize.mock.calls;
	const last = calls[calls.length - 1];
	return last ? { cols: last[0], rows: last[1] } : null;
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.clearAllMocks();
	mockSpawnSync.mockReturnValue({ exitCode: 0, stdout: new Uint8Array(0) } as never);
	// Only the attach spawn owns a PTY; deferred tmux config calls must not replace it.
	mockSpawn.mockImplementation(((_cmd: unknown, opts: { terminal?: unknown }) => {
		const term = { close: vi.fn(), resize: vi.fn(), write: vi.fn() };
		if (opts?.terminal) terminal = term;
		return { pid: 100, terminal: term, kill: vi.fn(), exited: new Promise(() => {}) };
	}) as never);
});

afterEach(() => {
	for (const id of activeSessions) {
		if (hasSession(id)) destroySession(id);
	}
	activeSessions.length = 0;
	vi.useRealTimers();
});

describe("shared tmux PTY sizing", () => {
	it("follows the viewer that was used last, not the smallest", () => {
		startSession("task-size-last-active");
		const desk = connect("task-size-last-active", 200, 50);
		const phone = connect("task-size-last-active", 22, 40);

		wsHandlers.message(desk, encodeViewerSignal("active"));
		expect(ptySize()).toEqual({ cols: 200, rows: 50 });

		wsHandlers.message(phone, encodeViewerSignal("active"));
		expect(ptySize()).toEqual({ cols: 22, rows: 40 });

		wsHandlers.message(desk, encodeViewerSignal("active"));
		expect(ptySize()).toEqual({ cols: 200, rows: 50 });
	});

	it("never writes a viewer signal into the shell", () => {
		startSession("task-size-no-leak");
		const viewer = connect("task-size-no-leak", 100, 30);
		wsHandlers.message(viewer, encodeViewerSignal("active"));
		wsHandlers.message(viewer, encodeViewerSignal("hidden"));
		wsHandlers.message(viewer, "\x1b]dev3viewer;bogus\x07");
		expect(terminal.write).not.toHaveBeenCalled();
	});
});
