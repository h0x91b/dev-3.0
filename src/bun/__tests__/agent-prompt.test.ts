import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Unit-test agent-prompt against a mock tmux singleton (the standard seam for
// handler-level tests). The real ../tmux module has module-load side effects
// (config file writes, shim sanitation), so a full factory mock keeps this fast
// and isolated; PANE_ID_FORMAT is only forwarded to the mocked listPanes.
//
// Delivery now runs through the guarded pane-input seam (decision 201), so the
// mock covers the two calls that seam makes: observePane to pin the incarnation,
// and sendKeysGuarded to perform each stage.
vi.mock("../tmux", () => ({
	tmux: {
		activePaneId: vi.fn(),
		listPanes: vi.fn(),
		showOption: vi.fn(),
		setPaneOption: vi.fn(),
		observePane: vi.fn(),
		sendKeysGuarded: vi.fn(),
	},
	isTmuxSpawnError: (err: unknown) => (err as { spawnFailure?: boolean })?.spawnFailure === true,
	isTmuxTimeoutError: (err: unknown) => (err as { timedOut?: boolean })?.timedOut === true,
	taskSessionName: (taskId: string) => `dev3-${taskId.slice(0, 8)}`,
	DEFAULT_TMUX_SOCKET: "dev3",
	PANE_ID_FORMAT: { sentinel: "pane-id-format" },
	TMUX_AGENT_PANE_OPTION: "@dev3_agent",
	TMUX_LAST_AGENT_PANE_OPTION: "@dev3_last_agent_pane",
}));
const pushCliAttention = vi.hoisted(() => vi.fn());
vi.mock("../rpc-handlers/shared", () => ({ pushCliAttention }));
/** Batch files the mocked spill has written and not yet discarded. */
const batchFiles = vi.hoisted(() => ({ alive: new Set<string>(), written: 0 }));
const spillHeldMessageBatch = vi.hoisted(() =>
	vi.fn(async (_task: unknown, texts: string[]) => {
		batchFiles.written += 1;
		const path = batchFiles.written === 1 ? "/task/messages/burst-1.md" : `/task/messages/burst-${batchFiles.written}.md`;
		batchFiles.alive.add(path);
		return { path, pointer: `<dev3-ai-message>\n${texts.length} held messages: ${path}\n</dev3-ai-message>` };
	}),
);
const discardHeldMessageBatch = vi.hoisted(() => vi.fn(async (path: string) => void batchFiles.alive.delete(path)));
vi.mock("../agent-message-spill", () => ({ spillHeldMessageBatch, discardHeldMessageBatch }));

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { tmux } from "../tmux";
import {
	AGENT_PROMPT_ENTER_DELAY_MS,
	holdMessageForPane,
	sendPromptToAgentPane,
	sendPromptToPane,
} from "../agent-prompt";
import { releaseStrandedAgentMessagesOnSubmission, resetAgentMessageHolds } from "../agent-message-hold";
import { AGENT_MESSAGE_HOLD_IDLE_MS } from "../../shared/agent-message-hold-timing";
import type { PaneSessionEntry, Task } from "../../shared/types";

const TASK_ID = "1234abcd-0000-4000-8000-000000000001";
const SESSION = `dev3-${TASK_ID.slice(0, 8)}`;
const SOCKET = "dev3";
const SERVER_TOKEN = "srv-token-1";

/** An unmarked task, which `taskTerminalBackendIdentity` reads as tmux. */
const TASK = { id: TASK_ID, tmuxSocket: SOCKET } as Task;

function agentPane(paneId: string | null): PaneSessionEntry {
	return { paneId, agentCmd: "claude", sessionId: null, agentId: null, configId: null } as PaneSessionEntry;
}

/** The chunks handed to the guard for call `n` — what actually goes into the pane. */
function sentChunks(n: number): unknown {
	return vi.mocked(tmux.sendKeysGuarded).mock.calls[n]?.[0]?.chunks;
}

function sentPane(n: number): unknown {
	return vi.mocked(tmux.sendKeysGuarded).mock.calls[n]?.[0]?.pane;
}

/**
 * Run a whole prompt program: it spans the inter-stage delay, so the timers must
 * advance before the promise can settle.
 */
async function runPrompt<T>(started: Promise<T>): Promise<T> {
	await vi.advanceTimersByTimeAsync(AGENT_PROMPT_ENTER_DELAY_MS);
	return started;
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.mocked(tmux.activePaneId).mockResolvedValue("%1");
	vi.mocked(tmux.listPanes).mockResolvedValue([{ paneId: "%1" }] as never);
	vi.mocked(tmux.showOption).mockResolvedValue(""); // no last-focused agent recorded
	vi.mocked(tmux.setPaneOption).mockResolvedValue(undefined);
	vi.mocked(tmux.observePane).mockResolvedValue({ kind: "present", sessionName: SESSION, serverToken: SERVER_TOKEN } as never);
	vi.mocked(tmux.sendKeysGuarded).mockResolvedValue({ sent: true } as never);
});

afterEach(() => {
	vi.useRealTimers();
	vi.clearAllMocks();
});

describe("sendPromptToAgentPane — delivery", () => {
	it("types the prompt, then sends Enter as a separate guarded stage, pinned to the sighted session and server", async () => {
		const delivery = await runPrompt(sendPromptToAgentPane(TASK, "check CI", [agentPane("%1")]));

		expect(delivery).toMatchObject({ status: "delivered" });
		expect(tmux.sendKeysGuarded).toHaveBeenCalledTimes(2);
		expect(sentChunks(0)).toEqual([{ literal: "check CI" }]);
		expect(sentChunks(1)).toEqual([{ keys: ["Enter"] }]);
		expect(vi.mocked(tmux.sendKeysGuarded).mock.calls[0]?.[0]).toMatchObject({
			pane: "%1",
			session: SESSION,
			serverToken: SERVER_TOKEN,
		});
	});

	it("never sends Enter after a stage the guard refused or tmux failed to spawn", async () => {
		// The guard is false inside the server's own turn: the pane moved, restarted,
		// died, or sits in copy mode. Counting EXECUTIONS is the assertion — a verdict
		// alone cannot tell "text went in, Enter did not" from "nothing went in".
		const cases: Array<[string, () => void, string]> = [
			["guard refused", () => vi.mocked(tmux.sendKeysGuarded).mockResolvedValue({ sent: false } as never), "incarnation-changed"],
			["spawn failure", () => vi.mocked(tmux.sendKeysGuarded).mockRejectedValue(Object.assign(new Error("tmux: not found"), { spawnFailure: true })), "backend-failure"],
		];
		for (const [name, arrange, reason] of cases) {
			vi.mocked(tmux.sendKeysGuarded).mockClear();
			arrange();
			const delivery = await runPrompt(sendPromptToAgentPane(TASK, "check CI", [agentPane("%1")]));
			expect(tmux.sendKeysGuarded, name).toHaveBeenCalledTimes(1);
			expect(delivery, name).toMatchObject({ status: "not-started", reason });
		}
	});
});

describe("sendPromptToPane — concrete pane target", () => {
	it("refuses an absent, dead, or other task's pane without sending, keeping absent distinct from dead", async () => {
		const cases: Array<[string, unknown, string]> = [
			["absent", { kind: "absent" }, "pane-absent"],
			["dead", { kind: "dead", sessionName: SESSION, serverToken: SERVER_TOKEN }, "pane-dead"],
			["another task's session", { kind: "present", sessionName: "dev3-someone-else", serverToken: SERVER_TOKEN }, "pane-absent"],
		];
		for (const [name, observed, reason] of cases) {
			vi.mocked(tmux.observePane).mockResolvedValue(observed as never);
			await expect(runPrompt(sendPromptToPane(TASK, "%42", "hello")), name).resolves.toMatchObject({ status: "not-started", reason });
		}
		expect(tmux.sendKeysGuarded).not.toHaveBeenCalled();
	});
});

describe("the held dev3 message — nothing reaches the pane until it goes quiet", () => {
	afterEach(() => resetAgentMessageHolds());

	it("types NOTHING on arrival, then the text and one Enter after the quiet window", async () => {
		const delivery = await holdMessageForPane(TASK, "%1", "check CI");

		expect(delivery).toMatchObject({ status: "held" });
		// The user may be mid-word: not one byte may go into the pane yet, and the
		// 800ms hand-off gap must not smuggle one in either.
		await vi.advanceTimersByTimeAsync(AGENT_PROMPT_ENTER_DELAY_MS);
		expect(tmux.sendKeysGuarded).not.toHaveBeenCalled();

		// Exactly to the release: the text goes in and the Enter does not follow it yet.
		await vi.advanceTimersByTimeAsync(AGENT_MESSAGE_HOLD_IDLE_MS - AGENT_PROMPT_ENTER_DELAY_MS);
		expect(tmux.sendKeysGuarded).toHaveBeenCalledTimes(1);
		expect(sentChunks(0)).toEqual([{ literal: "check CI" }]);

		// The Enter keeps the hand-off's gap behind it: sent in the same millisecond,
		// Claude Code reads the paste and the CR as one paste and never submits.
		await vi.advanceTimersByTimeAsync(AGENT_PROMPT_ENTER_DELAY_MS);
		expect(tmux.sendKeysGuarded).toHaveBeenCalledTimes(2);
		expect(sentChunks(1)).toEqual([{ keys: ["Enter"] }]);
		expect(sentPane(1)).toBe("%1");
	});

	it("strands a turn whose Enter hit copy mode: no more keys, a badge, and a drop once the pane is gone", async () => {
		pushCliAttention.mockClear();
		// The text lands; the user scrolled up in the gap, so the Enter is refused.
		vi.mocked(tmux.sendKeysGuarded)
			.mockResolvedValueOnce({ sent: true, inMode: false })
			.mockResolvedValueOnce({ sent: false, inMode: true });
		await holdMessageForPane(TASK, "%1", "check CI");
		await vi.advanceTimersByTimeAsync(AGENT_MESSAGE_HOLD_IDLE_MS + AGENT_PROMPT_ENTER_DELAY_MS);
		expect(tmux.sendKeysGuarded).toHaveBeenCalledTimes(2);
		expect(pushCliAttention).toHaveBeenCalledWith(expect.objectContaining({ taskId: TASK_ID, reason: expect.stringContaining("not sent") }));

		// An hour of the pane staying alive: dev3 never types or presses anything more.
		await vi.advanceTimersByTimeAsync(60 * 60_000);
		expect(tmux.sendKeysGuarded).toHaveBeenCalledTimes(2);

		vi.mocked(tmux.observePane).mockResolvedValue({ kind: "absent" } as never);
		await vi.advanceTimersByTimeAsync(AGENT_MESSAGE_HOLD_IDLE_MS);
		expect(pushCliAttention).toHaveBeenLastCalledWith(expect.objectContaining({ reason: expect.stringContaining("not delivered") }));
		expect(tmux.sendKeysGuarded).toHaveBeenCalledTimes(2);
	});

	/** Text lands, the Enter hits copy mode: the agent pane's box now holds an unsent peer message. */
	async function strandCheckCi() {
		vi.mocked(tmux.sendKeysGuarded)
			.mockResolvedValueOnce({ sent: true, inMode: false })
			.mockResolvedValueOnce({ sent: false, inMode: true });
		await holdMessageForPane(TASK, "%1", "check CI, a peer message long enough to match");
		await vi.advanceTimersByTimeAsync(AGENT_MESSAGE_HOLD_IDLE_MS + AGENT_PROMPT_ENTER_DELAY_MS);
		expect(tmux.sendKeysGuarded).toHaveBeenCalledTimes(2);
	}

	// Commit / Create PR / rebase / role-brief hand-offs type AND press Enter at once; into
	// a stranded box that Enter would submit the peer text and whatever the user typed after it.
	it("refuses a direct prompt into a stranded box without sending a key, until a matching submission", async () => {
		await strandCheckCi();

		await expect(runPrompt(sendPromptToAgentPane(TASK, "commit your work", [agentPane("%1")]))).resolves.toMatchObject({
			status: "not-started",
			reason: "input-occupied",
			retryableAsNewDelivery: true,
		});
		await expect(runPrompt(sendPromptToPane(TASK, "%1", "commit your work"))).resolves.toMatchObject({ reason: "input-occupied" });
		expect(tmux.sendKeysGuarded).toHaveBeenCalledTimes(2);

		releaseStrandedAgentMessagesOnSubmission(TASK_ID, "check CI, a peer message long enough to match");
		await expect(runPrompt(sendPromptToAgentPane(TASK, "commit your work", [agentPane("%1")]))).resolves.toMatchObject({
			status: "delivered",
		});
	});
});

describe("a held message bound to one agent is checked again when it releases", () => {
	it("types nothing when its agent is gone by then, and says so on the task", async () => {
		const verify = vi.fn(async () => "the addressed agent (pane %1) is no longer running in this task; not sent to another pane");
		await expect(holdMessageForPane(TASK, "%1", "review the diff", undefined, verify)).resolves.toMatchObject({
			status: "held",
			paneId: "%1",
		});
		expect(verify).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(AGENT_MESSAGE_HOLD_IDLE_MS + AGENT_PROMPT_ENTER_DELAY_MS);
		expect(verify).toHaveBeenCalledTimes(1);
		expect(tmux.sendKeysGuarded).not.toHaveBeenCalled();
		expect(pushCliAttention).toHaveBeenCalledWith(expect.objectContaining({
			taskId: TASK_ID,
			reason: expect.stringContaining("no longer running in this task"),
		}));
	});
});

