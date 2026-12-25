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
import { nativeTaskPanesState } from "../native-task-panes";
import { ensureNativePanePtySession, nativePaneTerminal, reattachNativeTaskSession } from "../pty-server";
import { forwardToOwner, resolvePaneOwner } from "../native-pane-owner";
import type { NativeTaskTerminal } from "../native-task-terminal";
import { AGENT_PROMPT_ENTER_DELAY_MS } from "../agent-prompt";
import { resetAgentMessageHolds } from "../agent-message-hold";
import { AGENT_MESSAGE_HOLD_IDLE_MS } from "../../shared/agent-message-hold-timing";
import { NATIVE_FIRST_PANE_ID } from "../../shared/split-tree";
import { NATIVE_PROMPT_DELIVERY_METHOD, deliverNativePromptAsOwner, sendPromptToNativeAgentPane, sendPromptToNativePane } from "../agent-prompt-native";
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

describe("deliverNativePromptAsOwner — the owner-side dead end", () => {
	const params = { taskId: TASK_ID, paneId: NATIVE_FIRST_PANE_ID, text: "check CI" };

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
