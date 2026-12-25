/**
 * The app's live per-pane binding to a native task terminal (seq 1311).
 *
 * bindNativeTaskPane must enforce the writer lease: the app holds exactly one
 * writer per pane; an observer's input and resize are dropped by the host with
 * no throw. It returns null when the session is already gone.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const log = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
const RECORD_A = vi.hoisted(() => ({
	sessionId: "dev3-task-aabbccdd-1111-2222-3333-444444444444-pane-1",
	paneId: "pane-1",
	host: { pid: 10, startSignature: "host-sig" },
	shell: { pid: 11, startSignature: "shell-sig" },
}));

const client = vi.hoisted(() => ({
	// The record the socket was DIALLED with — never a fresh read.
	connectedRecord: vi.fn((): unknown => RECORD_A),
	getRole: vi.fn(() => "writer" as string | null),
	claimWriter: vi.fn(async () => ({ role: "writer" as string })),
	takeoverWriter: vi.fn(async () => ({ role: "writer" as string })),
	resizeAwaited: vi.fn(async (cols: number, rows: number) => ({ cols, rows })),
	releaseWriter: vi.fn(async () => ({ role: "observer" as string })),
	// Capability negotiation replaces timeout inference: a host that does not ANNOUNCE
	// `takeover` is the only thing that may ever yield `host-too-old`.
	supports: vi.fn((capability: string) => capability === "takeover"),
	onOutput: vi.fn(),
	onError: vi.fn(),
	onDisconnect: vi.fn(),
	input: vi.fn(),
	resize: vi.fn(),
	close: vi.fn(),
}));

vi.mock("../logger", () => ({ createLogger: () => log }));

const OwnershipTimeoutError = vi.hoisted(
	() =>
		class OwnershipTimeoutError extends Error {
			constructor(readonly action: string) {
				super(`ownership ${action} timeout`);
				this.name = "OwnershipTimeoutError";
			}
		},
);

// Shaped like the real class: the verdict is decided by `instanceof` plus `code`, so a
// looser stub would let a message-matching regression pass.
const HostRefusedError = vi.hoisted(
	() =>
		class HostRefusedError extends Error {
			constructor(readonly code: string, message?: string) {
				super(`native session error: ${code}${message ? ` (${message})` : ""}`);
				this.name = "HostRefusedError";
			}
		},
);

vi.mock("../native-terminal-registry/client", () => ({
	NativeSessionClient: { discover: vi.fn(async () => client) },
	OwnershipTimeoutError,
	HostRefusedError,
}));

vi.mock("../native-terminal-registry/record", () => ({ readRecord: vi.fn(() => RECORD_A) }));

import { NativeSessionClient } from "../native-terminal-registry/client";
import { bindNativeTaskPane } from "../native-task-terminal";

const SESSION_ID = "dev3-task-aabbccdd-1111-2222-3333-444444444444-pane-1";
const hooks = { onOutput: vi.fn(), onClosed: vi.fn() };

beforeEach(() => {
	client.connectedRecord.mockReturnValue(RECORD_A);
	vi.clearAllMocks();
	client.getRole.mockReturnValue("writer");
	client.claimWriter.mockResolvedValue({ role: "writer" });
	client.takeoverWriter.mockResolvedValue({ role: "writer" });
	client.releaseWriter.mockResolvedValue({ role: "observer" });
	client.supports.mockImplementation((capability: string) => capability === "takeover");
	vi.mocked(NativeSessionClient.discover).mockResolvedValue(client as never);
});

describe("bindNativeTaskPane", () => {
	it("captures nothing when the dialled record cannot prove both processes", async () => {
		for (const incomplete of [
			{ sessionId: SESSION_ID, host: { pid: 10 }, shell: { pid: 11, startSignature: "s" } },
			{ sessionId: SESSION_ID, host: { pid: 10, startSignature: "h" }, shell: { pid: 11 } },
			{ sessionId: SESSION_ID, host: { pid: Number.NaN, startSignature: "h" }, shell: { pid: 11, startSignature: "s" } },
			null,
		]) {
			client.connectedRecord.mockReturnValue(incomplete);
			const terminal = await bindNativeTaskPane(SESSION_ID, hooks);
			expect(terminal!.boundIdentity, JSON.stringify(incomplete)).toBeNull();
		}
	});

	/**
	 * `discover` reads the record and dials it; a re-read here could see a SUCCESSOR's
	 * record, which would describe a different process than the socket actually reaches.
	 */
	it("captures the record it dialled, not whatever the registry says now", async () => {
		const successor = {
			sessionId: SESSION_ID,
			paneId: "pane-1",
			host: { pid: 10, startSignature: "host-successor" },
			shell: { pid: 11, startSignature: "shell-successor" },
		};
		client.connectedRecord.mockReturnValue(RECORD_A);
		const { readRecord } = await import("../native-terminal-registry/record");
		vi.mocked(readRecord).mockReturnValue(successor as never);

		const terminal = await bindNativeTaskPane(SESSION_ID, hooks);
		expect(terminal!.boundIdentity?.host.startSignature).toBe("host-sig");
	});
});

/**
 * The explicit `Take control` gesture. The invariant that must survive
 * every change here: ATTACHING never steals, and only a takeover-frame timeout —
 * the one honest signal of a host too old to transfer — may fall back to a claim.
 */
describe("takeoverHostWriter", () => {
	it("is never used by implicit attachment — that path only ever claims", async () => {
		client.getRole.mockReturnValue("observer");
		await bindNativeTaskPane(SESSION_ID, hooks);
		expect(client.claimWriter).toHaveBeenCalledTimes(1);
		expect(client.takeoverWriter).not.toHaveBeenCalled();
	});

	it("sends ONE takeover frame and reports the writer role", async () => {
		client.getRole.mockReturnValue("observer");
		const terminal = await bindNativeTaskPane(SESSION_ID, hooks);
		client.claimWriter.mockClear();

		await expect(terminal!.takeoverHostWriter()).resolves.toEqual({ ok: true });
		expect(client.takeoverWriter).toHaveBeenCalledTimes(1);
		expect(client.claimWriter).not.toHaveBeenCalled();
	});
});
