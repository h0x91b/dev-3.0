import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Native pane input against mocked pane-set, identity-reader, PTY-binding and
// owner-routing seams. ../tmux is mocked too — not because this path uses it, but so a
// stray tmux call would be visible instead of silently working.
vi.mock("../tmux", () => ({
	tmux: { sendKeysGuarded: vi.fn() },
	isTmuxSpawnError: () => false,
	isTmuxTimeoutError: () => false,
}));
vi.mock("../native-task-panes", () => ({ inspectNativeTaskPane: vi.fn() }));
vi.mock("../native-pane-identity", () => ({ inspectNativePaneIdentity: vi.fn() }));
vi.mock("../pty-server", () => ({ nativePaneTerminal: vi.fn() }));
vi.mock("../native-pane-owner", async () => {
	const actual = await vi.importActual<typeof import("../native-pane-owner")>("../native-pane-owner");
	return {
		resolvePaneOwner: vi.fn(),
		forwardToOwner: vi.fn(),
		ForwardToOwnerError: actual.ForwardToOwnerError,
		isForwardToOwnerError: actual.isForwardToOwnerError,
	};
});
vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { inspectNativeTaskPane } from "../native-task-panes";
import { inspectNativePaneIdentity } from "../native-pane-identity";
import { nativePaneTerminal } from "../pty-server";
import { ForwardToOwnerError, forwardToOwner, resolvePaneOwner } from "../native-pane-owner";
import type { NativeTaskTerminal } from "../native-task-terminal";
import { tmux } from "../tmux";
import {
	deliverNativePaneInput,
	resolveNativePaneIncarnation,
	runNativePaneInputAsOwner,
} from "../pane-input-native";

import { type PaneIncarnation, type PaneInputProgram, type PaneInputStage } from "../../shared/pane-input";
import type { Task } from "../../shared/types";

const TASK_ID = "ef0ea197-8cac-4134-99dc-1566191ccca7";
const PANE = "pane-2";
const SESSION = `dev3-task-${TASK_ID}-${PANE}`;

/** Host and shell of the pane the programs below are pinned to. */
const A = { hostPid: 4242, shellPid: 4243, hostSig: "host-A", shellSig: "shell-A" };
/** Its successor: a fresh pair of processes behind the same pane id. */
const B = { hostPid: 5150, shellPid: 5151, hostSig: "host-B", shellSig: "shell-B" };

function task(overrides: Partial<Task> = {}): Task {
	return { id: TASK_ID, projectId: "project-1", worktreePath: "/tmp/worktree", ...overrides } as Task;
}

/** What the observational reader answers for a pane, with its ownership verdict. */
function observed(p: typeof A = A, ownership: "owned" | "dead" | "reused" = "owned") {
	return { kind: "observed" as const, ...processes(p), ownership };
}

/** What the identity reader answers for a given process pair. */
function processes(p: typeof A) {
	return {
		sessionId: SESSION,
		host: { pid: p.hostPid, startSignature: p.hostSig },
		shell: { pid: p.shellPid, startSignature: p.shellSig },
	};
}

function incarnationOf(p: typeof A): PaneIncarnation {
	return { backend: "native", taskId: TASK_ID, paneId: PANE, ...processes(p) };
}

/** A fake binding whose role is scriptable, recording every byte written. */
function fakeTerminal(
	p: typeof A = A,
	role: "writer" | "observer" = "writer",
	overrides: { boundIdentity?: unknown } = {},
) {
	const writes: string[] = [];
	let currentRole = role;
	const terminal = {
		sessionId: SESSION,
		paneId: PANE,
		hostPid: p.hostPid,
		shellPid: p.shellPid,
		// What the registry proved about this pane when the binding was CREATED.
		boundIdentity: "boundIdentity" in overrides ? overrides.boundIdentity : processes(p),
		write: vi.fn((data: string) => void writes.push(data)),
		resize: vi.fn(),
		hostRole: vi.fn(() => currentRole),
		hostWriterAttached: vi.fn(() => true),
		claimHostWriter: vi.fn(async () => currentRole),
		writerPid: vi.fn(async () => process.pid),
		detach: vi.fn(),
	} as unknown as NativeTaskTerminal;
	return {
		terminal,
		writes,
		setRole(next: "writer" | "observer") {
			currentRole = next;
		},
	};
}

let programSeq = 0;
function program(stages: PaneInputStage[], overrides: Partial<PaneInputProgram> = {}): PaneInputProgram {
	programSeq += 1;
	return { deliveryId: `d-${programSeq}`, attempt: 1, incarnation: incarnationOf(A), stages, ...overrides };
}

const TEXT: PaneInputStage[] = [{ steps: [{ kind: "text", text: "hello" }] }];

/** "Type this, wait, submit" as two stages — the shape callers build by hand. */
function submitStages(text: string, submitDelayMs: number): PaneInputStage[] {
	return [
		{ steps: [{ kind: "text", text }] },
		{ delayBeforeMs: submitDelayMs, steps: [{ kind: "key", key: "enter" }] },
	];
}

beforeEach(() => {
	vi.mocked(inspectNativeTaskPane).mockResolvedValue(observed());
	vi.mocked(inspectNativePaneIdentity).mockReturnValue({ ok: true, identity: processes(A) });
	vi.mocked(resolvePaneOwner).mockResolvedValue({ kind: "local" });
});

afterEach(() => {
	vi.clearAllMocks();
});

describe("native never claims a delivery it cannot prove", () => {
	it("writes the whole program but reports it unacknowledged, not delivered", async () => {
		const { terminal, writes } = fakeTerminal();
		vi.mocked(nativePaneTerminal).mockReturnValue(terminal);

		const outcome = await deliverNativePaneInput(task(), program(TEXT));

		expect(writes).toEqual(["hello"]);
		expect(outcome).toMatchObject({
			status: "indeterminate",
			possiblyAcceptedThrough: 1,
			reason: "unacknowledged",
			backend: "native",
		});
		expect(tmux.sendKeysGuarded).not.toHaveBeenCalled();
	});

	it("never falls back to tmux when nothing native answers", async () => {
		vi.mocked(nativePaneTerminal).mockReturnValue(null);
		const outcome = await deliverNativePaneInput(task(), program(TEXT));

		expect(tmux.sendKeysGuarded).not.toHaveBeenCalled();
		expect(outcome.status).toBe("not-started");
	});
});

describe("the write target must BE the pinned incarnation", () => {
	/**
	 * The counterexample this guard exists for: the caller pinned successor B, the
	 * record already describes B, and a cached WRITABLE binding to predecessor A is
	 * still in the registry. Comparing the pin against the record alone would pass.
	 */
	it("refuses a program pinned to B while a stale binding to A survives, on both entry points", async () => {
		const entryPoints = [
			["deliver", (p: PaneInputProgram) => deliverNativePaneInput(task(), p)],
			["owner", (p: PaneInputProgram) => runNativePaneInputAsOwner(p)],
		] as const;
		for (const [entry, run] of entryPoints) {
			const stale = fakeTerminal(A);
			vi.mocked(nativePaneTerminal).mockReturnValue(stale.terminal);
			vi.mocked(inspectNativePaneIdentity).mockReturnValue({ ok: true, identity: processes(B) });

			const outcome = await run(program(TEXT, { incarnation: incarnationOf(B) }));

			expect(stale.terminal.write, entry).not.toHaveBeenCalled();
			expect(stale.writes, entry).toEqual([]);
			expect(outcome, entry).toMatchObject({
				status: "not-started",
				reason: "incarnation-changed",
				retryableAsNewDelivery: false,
			});
			if (outcome.status !== "not-started") return;
			expect(outcome.detail, entry).toContain("stale binding");
		}
	});

	/**
	 * The case pids alone cannot catch, on the binding's FIRST pane-input use: the
	 * successor inherited BOTH numbers, so only what the binding captured when it was
	 * created tells it from its predecessor.
	 */
	it("refuses a binding created for A on its FIRST use after B inherited both pids, on both entry points", async () => {
		const recycled = { ...A, hostSig: "host-A2", shellSig: "shell-A2" };
		const entryPoints = [
			["deliver", (p: PaneInputProgram) => deliverNativePaneInput(task(), p)],
			["owner", (p: PaneInputProgram) => runNativePaneInputAsOwner(p)],
		] as const;
		for (const [entry, run] of entryPoints) {
			const stale = fakeTerminal(A); // bound when the pane was still A
			vi.mocked(nativePaneTerminal).mockReturnValue(stale.terminal);
			vi.mocked(inspectNativePaneIdentity).mockReturnValue({ ok: true, identity: processes(recycled) });

			const outcome = await run(program(TEXT, { incarnation: incarnationOf(recycled) }));

			expect(stale.terminal.write, entry).not.toHaveBeenCalled();
			expect(stale.writes, entry).toEqual([]);
			expect(outcome, entry).toMatchObject({ status: "not-started", reason: "incarnation-changed" });
		}
	});

	// No bind-time evidence means the binding cannot be proved to be this pane at all.
	it("refuses a binding that captured no identity when it was created", async () => {
		const unproven = fakeTerminal(A, "writer", { boundIdentity: null });
		vi.mocked(nativePaneTerminal).mockReturnValue(unproven.terminal);

		const outcome = await deliverNativePaneInput(task(), program(TEXT));
		expect(unproven.writes).toEqual([]);
		expect(outcome).toMatchObject({ status: "not-started", reason: "incarnation-changed" });
	});
});

describe("pane input never claims or moves a writer lease", () => {
	it("makes zero claim calls in EVERY owner state", async () => {
		const states = [
			{ kind: "local" },
			{ kind: "vacant" },
			{ kind: "unknown" },
			{ kind: "gone" },
			{ kind: "peer", pid: 777, endpoint: "/tmp/777.sock" },
		] as const;
		for (const state of states) {
			const fake = fakeTerminal(A, "observer");
			vi.mocked(nativePaneTerminal).mockReturnValue(fake.terminal);
			vi.mocked(resolvePaneOwner).mockResolvedValue({ ...state } as never);
			vi.mocked(forwardToOwner).mockRejectedValue(new ForwardToOwnerError("no peer", "before-dispatch", 777));

			await deliverNativePaneInput(task(), program(TEXT));
			expect(fake.terminal.claimHostWriter, state.kind).not.toHaveBeenCalled();
		}
	});
});

describe("a lease lost mid-program is never reported as nothing-happened", () => {
	it("reports a throwing write as indeterminate, never as a byte boundary", async () => {
		const { terminal } = fakeTerminal();
		vi.mocked(terminal.write).mockImplementation(() => {
			throw new Error("socket closed");
		});
		vi.mocked(nativePaneTerminal).mockReturnValue(terminal);

		const outcome = await deliverNativePaneInput(task(), program(TEXT));
		expect(outcome).toMatchObject({ status: "indeterminate", possiblyAcceptedThrough: 1, reason: "backend-failure" });
	});
});

describe("forwarding to a peer owner keeps the delivery whole", () => {
	const peer = { kind: "peer", pid: 777, endpoint: "/tmp/777.sock" } as const;

	/** A well-formed indeterminate reply from the owner. */
	function ownerReply(sent: PaneInputProgram, over: Record<string, unknown> = {}): Record<string, unknown> {
		return {
			deliveryId: sent.deliveryId,
			backend: "native",
			paneId: PANE,
			executor: "peer-process:abcd1234",
			status: "indeterminate",
			possiblyAcceptedThrough: 1,
			reason: "unacknowledged",
			...over,
		};
	}

	beforeEach(() => {
		vi.mocked(nativePaneTerminal).mockReturnValue(fakeTerminal().terminal);
		vi.mocked(resolvePaneOwner).mockResolvedValue({ ...peer });
	});

	it("forwards the whole program once and never also writes locally", async () => {
		const fake = fakeTerminal();
		vi.mocked(nativePaneTerminal).mockReturnValue(fake.terminal);
		const sent = program(TEXT);
		vi.mocked(forwardToOwner).mockResolvedValue(ownerReply(sent));

		const outcome = await deliverNativePaneInput(task(), sent);

		expect(fake.writes).toEqual([]);
		expect(forwardToOwner).toHaveBeenCalledTimes(1);
		expect(vi.mocked(forwardToOwner).mock.calls[0]?.[2]).toMatchObject({ deliveryId: sent.deliveryId });
		expect(outcome).toMatchObject({ status: "indeterminate", reason: "unacknowledged" });
	});

	it("rejects an owner that claims a delivered OR a partial native program", async () => {
		for (const claim of [
			{ status: "delivered", acceptedThrough: 1 },
			{ status: "partial", acceptedThrough: 1, uncertainStep: null, reason: "pane-dead" },
		]) {
			const sent = program(TEXT);
			vi.mocked(forwardToOwner).mockResolvedValue(ownerReply(sent, claim));
			const outcome = await deliverNativePaneInput(task(), sent);
			expect(outcome, claim.status).toMatchObject({ status: "indeterminate", reason: "owner-unreachable" });
			if (outcome.status !== "indeterminate") return;
			expect(outcome.detail).toContain("no host can acknowledge");
		}
	});

	it("maps a failure after dispatch to indeterminate, never to a resendable verdict", async () => {
		vi.mocked(forwardToOwner).mockRejectedValue(
			new ForwardToOwnerError("owner did not answer in time", "possibly-dispatched", peer.pid),
		);
		await expect(deliverNativePaneInput(task(), program(submitStages("hi", 1)))).resolves.toMatchObject({
			status: "indeterminate",
			possiblyAcceptedThrough: 2,
			reason: "owner-unreachable",
		});
	});
});

describe("pinning observes, and keeps every state distinct", () => {
	// A live pid whose start signature no longer matches is a REUSED pid, not this pane.
	it("reports backend-failure for a reused pid, never a live pane", async () => {
		vi.mocked(inspectNativeTaskPane).mockResolvedValue(observed(A, "reused"));
		const pin = await resolveNativePaneIncarnation(task(), PANE);
		expect(pin).toMatchObject({ ok: false, reason: "backend-failure" });
		if (pin.ok) return;
		expect(pin.detail).toContain("no longer owns");
	});

	// The pin is a snapshot; the write target is checked again, so a pane that dies or is
	// replaced AFTER pinning cannot be written to.
	it("refuses a pin whose pane was replaced after it was taken", async () => {
		const pin = await resolveNativePaneIncarnation(task(), PANE);
		expect(pin.ok).toBe(true);
		if (!pin.ok) return;

		const successor = fakeTerminal(B);
		vi.mocked(nativePaneTerminal).mockReturnValue(successor.terminal);
		vi.mocked(inspectNativePaneIdentity).mockReturnValue({ ok: true, identity: processes(B) });

		const outcome = await deliverNativePaneInput(task(), program(TEXT, { incarnation: pin.incarnation }));
		expect(successor.writes).toEqual([]);
		expect(outcome).toMatchObject({ status: "not-started", reason: "incarnation-changed" });
	});
});
