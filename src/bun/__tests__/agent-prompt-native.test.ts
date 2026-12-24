import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Native prompt delivery against mocked pane-set, PTY-binding and owner-routing
// seams. ../tmux is mocked too — not because this path uses it, but so a stray
// tmux call would be visible instead of silently working (rule: never fall back).
vi.mock("../tmux", () => ({
	tmux: {
		activePaneId: vi.fn(),
		listPanes: vi.fn(),
		sendKeys: vi.fn(),
		showOption: vi.fn(),
		setPaneOption: vi.fn(),
	},
	PANE_ID_FORMAT: { sentinel: "pane-id-format" },
	TMUX_AGENT_PANE_OPTION: "@dev3_agent",
	TMUX_LAST_AGENT_PANE_OPTION: "@dev3_last_agent_pane",
}));
vi.mock("../native-task-panes", () => ({ nativeTaskPanesState: vi.fn(), inspectNativeTaskPane: vi.fn() }));
vi.mock("../pty-server", () => ({
	nativePaneTerminal: vi.fn(),
	reattachNativeTaskSession: vi.fn(),
	ensureNativePanePtySession: vi.fn(),
}));
vi.mock("../native-pane-owner", () => ({
	resolvePaneOwner: vi.fn(),
	forwardToOwner: vi.fn(),
}));
vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import type { NativeTaskPane, NativeTaskPanesState } from "../native-task-panes";
import { inspectNativeTaskPane, nativeTaskPanesState } from "../native-task-panes";
import { agentPromptLedger } from "../agent-prompt-ledger";
import { ensureNativePanePtySession, nativePaneTerminal, reattachNativeTaskSession } from "../pty-server";
import { forwardToOwner, resolvePaneOwner } from "../native-pane-owner";
import type { NativeTaskTerminal } from "../native-task-terminal";
import { tmux } from "../tmux";
import { AGENT_PROMPT_ENTER_DELAY_MS } from "../agent-prompt";
import { flushHeldAgentMessagesForTask, pendingAgentMessageHoldCount, resetAgentMessageHolds } from "../agent-message-hold";
import { AGENT_MESSAGE_HOLD_IDLE_MS } from "../../shared/agent-message-hold-timing";
import { NATIVE_FIRST_PANE_ID } from "../../shared/split-tree";
import {
	NATIVE_PROMPT_DELIVERY_METHOD,
	deliverNativePromptAsOwner,
	resolveNativeAgentPane,
	sendPromptToNativeAgentPane,
	sendPromptToNativePane,
} from "../agent-prompt-native";
import type { Task } from "../../shared/types";

const TASK_ID = "3fbe0929-25b3-4fbe-9218-7ceb490a43c3";

function task(overrides: Partial<Task> = {}): Task {
	return {
		id: TASK_ID,
		projectId: "project-1",
		worktreePath: "/tmp/worktree",
		...overrides,
	} as Task;
}

function pane(paneId: string, alive = true): NativeTaskPane {
	return { paneId, sessionId: `dev3-task-${TASK_ID}-${paneId}`, hostPid: 10, shellPid: 11, cols: 80, rows: 24, alive };
}

function panesState(panes: NativeTaskPane[]): NativeTaskPanesState {
	return { taskId: TASK_ID, panes, layout: "", activePaneId: panes[0]?.paneId ?? "" };
}

/** A fake binding whose host role is scriptable, tracking every byte written. */
function fakeTerminal(role: "writer" | "observer" = "writer") {
	const writes: string[] = [];
	const terminal = {
		sessionId: `dev3-task-${TASK_ID}-pane-1`,
		paneId: NATIVE_FIRST_PANE_ID,
		hostPid: 10,
		shellPid: 11,
		write: vi.fn((data: string) => void writes.push(data)),
		resize: vi.fn(),
		hostRole: vi.fn(() => role),
		hostWriterAttached: vi.fn(() => true),
		claimHostWriter: vi.fn(async () => role),
		writerPid: vi.fn(async () => 1),
		detach: vi.fn(),
	} as unknown as NativeTaskTerminal & { claimHostWriter: ReturnType<typeof vi.fn> };
	return { terminal, writes };
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.mocked(nativePaneTerminal).mockReturnValue(null);
	vi.mocked(reattachNativeTaskSession).mockResolvedValue(false);
	vi.mocked(ensureNativePanePtySession).mockResolvedValue(undefined);
	vi.mocked(resolvePaneOwner).mockResolvedValue({ kind: "local" });
	vi.mocked(forwardToOwner).mockResolvedValue({ delivered: true });
	vi.mocked(nativeTaskPanesState).mockResolvedValue(panesState([pane(NATIVE_FIRST_PANE_ID)]));
});

afterEach(() => {
	vi.useRealTimers();
	vi.clearAllMocks();
});

describe("resolveNativeAgentPane — discovery", () => {
	it("finds the agent pane in a single- or multi-pane task, never following focus to a shell split", async () => {
		await expect(resolveNativeAgentPane(TASK_ID), "single pane").resolves.toBe(NATIVE_FIRST_PANE_ID);
		// pane-2 is a plain shell AND the active pane — discovery must still land on
		// the agent rather than following focus (the live seq 1371 repro).
		const state = panesState([pane("pane-2"), pane(NATIVE_FIRST_PANE_ID)]);
		vi.mocked(nativeTaskPanesState).mockResolvedValue({ ...state, activePaneId: "pane-2" });
		await expect(resolveNativeAgentPane(TASK_ID), "multi pane").resolves.toBe(NATIVE_FIRST_PANE_ID);
	});

	it("returns null when only shells survive, the agent pane is dead, or a stopped task has no pane set", async () => {
		const cases: Array<[string, NativeTaskPanesState | null]> = [
			["only shells", panesState([pane("pane-2"), pane("pane-3")])],
			["agent pane dead", panesState([pane(NATIVE_FIRST_PANE_ID, false)])],
			["no pane set", null],
		];
		for (const [name, state] of cases) {
			vi.mocked(nativeTaskPanesState).mockResolvedValue(state);
			await expect(resolveNativeAgentPane(TASK_ID), name).resolves.toBeNull();
		}
	});
});

describe("sendPromptToNativeAgentPane — this process owns the lease", () => {
	it("writes the text, then submits exactly one carriage return after the delay", async () => {
		const { terminal, writes } = fakeTerminal("writer");
		vi.mocked(nativePaneTerminal).mockReturnValue(terminal);

		await expect(sendPromptToNativeAgentPane(task(), "check CI")).resolves.toMatchObject({ status: "unconfirmed" });
		expect(writes).toEqual(["check CI"]);

		await vi.advanceTimersByTimeAsync(AGENT_PROMPT_ENTER_DELAY_MS);
		expect(writes).toEqual(["check CI", "\r"]);

		// Nothing fires later — one submit per delivery, never retried.
		await vi.advanceTimersByTimeAsync(AGENT_PROMPT_ENTER_DELAY_MS * 5);
		expect(writes).toEqual(["check CI", "\r"]);
		expect(forwardToOwner).not.toHaveBeenCalled();
	});

	it("adds a second carriage return for Cursor, which steers its queued follow-up into the turn", async () => {
		const { terminal, writes } = fakeTerminal("writer");
		vi.mocked(nativePaneTerminal).mockReturnValue(terminal);
		const cursor = { paneId: NATIVE_FIRST_PANE_ID, agentCmd: "agent", sessionId: null, agentId: null, configId: null };

		await sendPromptToNativeAgentPane(task({ sessionState: { panes: [cursor] } } as Partial<Task>), "check CI");
		await vi.advanceTimersByTimeAsync(AGENT_PROMPT_ENTER_DELAY_MS * 3);
		expect(writes).toEqual(["check CI", "\r", "\r"]);
	});

	it("writes NOTHING until the quiet window closes, then both texts and one CR", async () => {
		const { terminal, writes } = fakeTerminal("writer");
		vi.mocked(nativePaneTerminal).mockReturnValue(terminal);

		await expect(sendPromptToNativeAgentPane(task(), "one", { hold: true })).resolves.toMatchObject({
			status: "held",
		});
		await vi.advanceTimersByTimeAsync(4_000);
		await sendPromptToNativeAgentPane(task(), "two", { hold: true });
		// The user may be mid-word: nothing has been typed, not even the first text,
		// and the 800ms hand-off gap has long passed.
		expect(writes).toEqual([]);

		await vi.advanceTimersByTimeAsync(AGENT_MESSAGE_HOLD_IDLE_MS);
		// The first opens the turn; the second arrives behind a blank line, because an
		// envelope ends without a newline and used to weld onto its predecessor (#1608).
		expect(writes).toEqual(["one", "\n\ntwo"]);

		// The CR keeps the hand-off's gap behind it, or the burst's last paste swallows it.
		await vi.advanceTimersByTimeAsync(AGENT_PROMPT_ENTER_DELAY_MS);
		expect(writes).toEqual(["one", "\n\ntwo", "\r"]);

		resetAgentMessageHolds();
	});

	it("ends the wait when the pane died while a prompt kept the message held", async () => {
		const { terminal, writes } = fakeTerminal("writer");
		vi.mocked(nativePaneTerminal).mockReturnValue(terminal);
		agentPromptLedger.claudePermissionRequest({ taskId: TASK_ID, sessionId: "s1", paneId: NATIVE_FIRST_PANE_ID, toolName: "Bash" });
		vi.mocked(inspectNativeTaskPane).mockResolvedValue({ kind: "observed", sessionId: "s", host: { pid: 1, startSignature: "a" }, shell: { pid: 2, startSignature: "b" }, ownership: "live" } as never);

		await expect(sendPromptToNativeAgentPane(task(), "one", { hold: true })).resolves.toMatchObject({ status: "held", reason: "behind-prompt" });
		await vi.advanceTimersByTimeAsync(AGENT_MESSAGE_HOLD_IDLE_MS * 3);
		expect(writes).toEqual([]);
		expect(pendingAgentMessageHoldCount()).toBe(1);

		vi.mocked(inspectNativeTaskPane).mockResolvedValue({ kind: "pane-absent" });
		await vi.advanceTimersByTimeAsync(AGENT_MESSAGE_HOLD_IDLE_MS);
		expect(agentPromptLedger.isPromptOpen(TASK_ID, NATIVE_FIRST_PANE_ID)).toBe(false);
		expect(pendingAgentMessageHoldCount()).toBe(0);
		await vi.advanceTimersByTimeAsync(AGENT_PROMPT_ENTER_DELAY_MS);
		expect(writes).toEqual([]);

		resetAgentMessageHolds();
		agentPromptLedger.reset();
	});

	it("writes the held message the moment the user submits his own line", async () => {
		const { terminal, writes } = fakeTerminal("writer");
		vi.mocked(nativePaneTerminal).mockReturnValue(terminal);

		await sendPromptToNativeAgentPane(task(), "one", { hold: true });
		flushHeldAgentMessagesForTask(TASK_ID);
		await vi.advanceTimersByTimeAsync(AGENT_PROMPT_ENTER_DELAY_MS);
		expect(writes).toEqual(["one", "\r"]);

		resetAgentMessageHolds();
	});

	it("never writes and never schedules a submit when no agent pane is live", async () => {
		vi.mocked(nativeTaskPanesState).mockResolvedValue(panesState([pane("pane-2")]));
		const { terminal, writes } = fakeTerminal("writer");
		vi.mocked(nativePaneTerminal).mockReturnValue(terminal);

		await expect(sendPromptToNativeAgentPane(task(), "check CI")).resolves.toMatchObject({ status: "not-delivered" });
		await vi.advanceTimersByTimeAsync(AGENT_PROMPT_ENTER_DELAY_MS * 2);
		expect(writes).toEqual([]);
	});

	it("never touches tmux, whatever the outcome", async () => {
		const { terminal } = fakeTerminal("writer");
		vi.mocked(nativePaneTerminal).mockReturnValue(terminal);
		await sendPromptToNativeAgentPane(task(), "check CI");
		await vi.advanceTimersByTimeAsync(AGENT_PROMPT_ENTER_DELAY_MS);

		vi.mocked(nativeTaskPanesState).mockResolvedValue(null);
		await sendPromptToNativeAgentPane(task(), "check CI");

		expect(tmux.sendKeys).not.toHaveBeenCalled();
		expect(tmux.listPanes).not.toHaveBeenCalled();
		expect(tmux.activePaneId).not.toHaveBeenCalled();
	});
});

describe("sendPromptToNativeAgentPane — another app process owns the lease", () => {
	it("forwards the whole delivery to the owner and writes nothing locally", async () => {
		const { terminal, writes } = fakeTerminal("observer");
		vi.mocked(nativePaneTerminal).mockReturnValue(terminal);
		vi.mocked(resolvePaneOwner).mockResolvedValue({ kind: "peer", pid: 4242, endpoint: "/sock/4242.sock" });

		await expect(sendPromptToNativeAgentPane(task(), "check CI")).resolves.toMatchObject({ status: "unconfirmed" });

		expect(forwardToOwner).toHaveBeenCalledTimes(1);
		expect(forwardToOwner).toHaveBeenCalledWith(
			{ kind: "peer", pid: 4242, endpoint: "/sock/4242.sock" },
			NATIVE_PROMPT_DELIVERY_METHOD,
			{ taskId: TASK_ID, paneId: NATIVE_FIRST_PANE_ID, text: "check CI", hold: false },
		);

		// Exactly once: no local paste, and no local Enter after the delay either.
		await vi.advanceTimersByTimeAsync(AGENT_PROMPT_ENTER_DELAY_MS * 3);
		expect(writes).toEqual([]);
		expect(forwardToOwner).toHaveBeenCalledTimes(1);
	});

	it("writes nothing locally when the owner did not deliver (not-delivered) or the forward failed (unconfirmed)", async () => {
		const cases: Array<[string, () => void, object]> = [
			["owner did not deliver", () => vi.mocked(forwardToOwner).mockResolvedValue({ delivered: false }), { status: "not-delivered" }],
			["forward failed", () => vi.mocked(forwardToOwner).mockRejectedValue(new Error("owner 4242 closed before answering")), { status: "unconfirmed", reason: "owner-unreachable" }],
		];
		for (const [name, arrange, expected] of cases) {
			const { terminal, writes } = fakeTerminal("observer");
			vi.mocked(nativePaneTerminal).mockReturnValue(terminal);
			vi.mocked(resolvePaneOwner).mockResolvedValue({ kind: "peer", pid: 4242, endpoint: "/sock/4242.sock" });
			arrange();

			await expect(sendPromptToNativeAgentPane(task(), "check CI"), name).resolves.toMatchObject(expected);
			await vi.advanceTimersByTimeAsync(AGENT_PROMPT_ENTER_DELAY_MS * 2);
			expect(writes, name).toEqual([]);
		}
	});
});

describe("sendPromptToNativePane — telling the caller that a held text landed", () => {
	it("says so after the local Enter, and answers peer-process when another process holds the text", async () => {
		const { terminal, writes } = fakeTerminal("writer");
		vi.mocked(nativePaneTerminal).mockReturnValue(terminal);
		const landed = vi.fn();
		await sendPromptToNativePane(task(), NATIVE_FIRST_PANE_ID, "done", { hold: true, landed });
		expect(landed).not.toHaveBeenCalled();
		flushHeldAgentMessagesForTask(TASK_ID);
		await vi.advanceTimersByTimeAsync(AGENT_PROMPT_ENTER_DELAY_MS);
		expect(writes).toEqual(["done", "\r"]);
		expect(landed).toHaveBeenCalledTimes(1);

		vi.mocked(nativePaneTerminal).mockReturnValue(fakeTerminal("observer").terminal);
		vi.mocked(resolvePaneOwner).mockResolvedValue({ kind: "peer", pid: 4242, endpoint: "/sock/4242.sock" });
		await expect(sendPromptToNativePane(task(), NATIVE_FIRST_PANE_ID, "done", { hold: true, landed })).resolves.toMatchObject({ status: "held", reason: "peer-process" });
		await vi.advanceTimersByTimeAsync(AGENT_MESSAGE_HOLD_IDLE_MS * 3);
		expect(landed).toHaveBeenCalledTimes(1);
		resetAgentMessageHolds();
	});
});

describe("sendPromptToNativePane — a release check cannot cross to another process", () => {
	it("refuses a peer-owned pane instead of forwarding, so the check is never skipped", async () => {
		const { terminal, writes } = fakeTerminal("observer");
		vi.mocked(nativePaneTerminal).mockReturnValue(terminal);
		vi.mocked(resolvePaneOwner).mockResolvedValue({ kind: "peer", pid: 4242, endpoint: "/sock/4242.sock" });
		const verify = vi.fn(async () => null);

		await expect(
			sendPromptToNativePane(task(), NATIVE_FIRST_PANE_ID, "wake", { hold: true, verify, localRelease: true }),
		).resolves.toMatchObject({ status: "not-delivered", reason: "read-only" });

		expect(forwardToOwner).not.toHaveBeenCalled();
		expect(verify).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(AGENT_PROMPT_ENTER_DELAY_MS * 2);
		expect(writes).toEqual([]);
	});
});

describe("sendPromptToNativeAgentPane — vacant / unprovable lease", () => {
	it("claims a vacant lease and delivers, or gives up when the lease is taken before the claim lands", async () => {
		for (const [claimed, expected] of [["writer", ["check CI"]], ["observer", []]] as const) {
			const { terminal, writes } = fakeTerminal("observer");
			vi.mocked(terminal.claimHostWriter).mockResolvedValue(claimed);
			vi.mocked(nativePaneTerminal).mockReturnValue(terminal);
			vi.mocked(resolvePaneOwner).mockResolvedValue({ kind: "vacant" });

			await expect(sendPromptToNativeAgentPane(task(), "check CI"), `claim -> ${claimed}`).resolves.toMatchObject({
				status: claimed === "writer" ? "unconfirmed" : "not-delivered",
			});
			expect(terminal.claimHostWriter).toHaveBeenCalledTimes(1);
			expect(writes, `claim -> ${claimed}`).toEqual(expected);
		}
	});

	it("refuses to guess when the owner is unknown or gone", async () => {
		for (const kind of ["unknown", "gone"] as const) {
			const { terminal, writes } = fakeTerminal("observer");
			vi.mocked(nativePaneTerminal).mockReturnValue(terminal);
			vi.mocked(resolvePaneOwner).mockResolvedValue({ kind });

			await expect(sendPromptToNativeAgentPane(task(), "check CI"), kind).resolves.toMatchObject({ status: "not-delivered" });
			expect(writes, kind).toEqual([]);
		}
		expect(forwardToOwner).not.toHaveBeenCalled();
	});
});

describe("sendPromptToNativePane — binding on demand", () => {
	it("rebinds the agent pane when this process holds no binding yet", async () => {
		const { terminal, writes } = fakeTerminal("writer");
		vi.mocked(nativePaneTerminal).mockReturnValueOnce(null).mockReturnValue(terminal);
		vi.mocked(reattachNativeTaskSession).mockResolvedValue(true);

		await expect(sendPromptToNativeAgentPane(task(), "resume please")).resolves.toMatchObject({ status: "unconfirmed" });
		expect(reattachNativeTaskSession).toHaveBeenCalledWith(TASK_ID, "project-1", "/tmp/worktree");
		expect(writes).toEqual(["resume please"]);
	});

	it("fails honestly when the rebind produces no binding, throws, or has no worktree to rebind from", async () => {
		await expect(sendPromptToNativeAgentPane(task(), "hello"), "no binding").resolves.toMatchObject({ status: "not-delivered" });
		expect(resolvePaneOwner).not.toHaveBeenCalled();

		vi.mocked(reattachNativeTaskSession).mockClear();
		await expect(sendPromptToNativeAgentPane(task({ worktreePath: null }), "hello"), "no worktree").resolves.toMatchObject({ status: "not-delivered" });
		expect(reattachNativeTaskSession).not.toHaveBeenCalled();

		vi.mocked(reattachNativeTaskSession).mockRejectedValue(new Error("host image missing"));
		await expect(sendPromptToNativeAgentPane(task(), "hello"), "throwing rebind").resolves.toMatchObject({ status: "not-delivered" });
	});

	it("registers a non-agent pane through its own PTY session, not the task reattach", async () => {
		const { terminal, writes } = fakeTerminal("writer");
		vi.mocked(nativeTaskPanesState).mockResolvedValue(panesState([pane(NATIVE_FIRST_PANE_ID), pane("pane-2")]));
		vi.mocked(nativePaneTerminal).mockReturnValueOnce(null).mockReturnValue(terminal);

		await expect(sendPromptToNativePane(task(), "pane-2", "ls")).resolves.toMatchObject({ status: "unconfirmed" });
		expect(ensureNativePanePtySession).toHaveBeenCalledWith(
			TASK_ID,
			"pane-2",
			`dev3-task-${TASK_ID}-pane-2`,
			"project-1",
			"/tmp/worktree",
		);
		expect(reattachNativeTaskSession).not.toHaveBeenCalled();
		expect(writes).toEqual(["ls"]);
	});

	it("does not register a non-agent pane that is not alive", async () => {
		vi.mocked(nativeTaskPanesState).mockResolvedValue(panesState([pane("pane-2", false)]));
		await expect(sendPromptToNativePane(task(), "pane-2", "ls")).resolves.toMatchObject({ status: "not-delivered" });
		expect(ensureNativePanePtySession).not.toHaveBeenCalled();
	});
});

describe("deliverNativePromptAsOwner — the owner-side dead end", () => {
	const params = { taskId: TASK_ID, paneId: NATIVE_FIRST_PANE_ID, text: "check CI" };

	it("writes and submits once, and never forwards onward", async () => {
		const { terminal, writes } = fakeTerminal("writer");
		vi.mocked(nativePaneTerminal).mockReturnValue(terminal);

		await expect(deliverNativePromptAsOwner(params)).resolves.toBe(true);
		await vi.advanceTimersByTimeAsync(AGENT_PROMPT_ENTER_DELAY_MS);
		expect(writes).toEqual(["check CI", "\r"]);
		// The hop guard: the owner side resolves no owner and forwards nothing, so
		// a stale answer cannot bounce one message between two processes.
		expect(resolvePaneOwner).not.toHaveBeenCalled();
		expect(forwardToOwner).not.toHaveBeenCalled();
	});

	it("claims a lease that fell vacant on the way, and refuses one no longer ours or a pane with no binding", async () => {
		for (const [claimed, delivered] of [["writer", true], ["observer", false]] as const) {
			const { terminal, writes } = fakeTerminal("observer");
			vi.mocked(terminal.claimHostWriter).mockResolvedValue(claimed);
			vi.mocked(nativePaneTerminal).mockReturnValue(terminal);

			await expect(deliverNativePromptAsOwner(params), `claim -> ${claimed}`).resolves.toBe(delivered);
			expect(writes, `claim -> ${claimed}`).toEqual(delivered ? ["check CI"] : []);
		}
		vi.mocked(nativePaneTerminal).mockReturnValue(null);
		await expect(deliverNativePromptAsOwner(params), "no binding").resolves.toBe(false);
	});
});
