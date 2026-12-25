import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../shared/types";

vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../data", () => ({ getProject: vi.fn(), getTask: vi.fn(), withTasksLock: vi.fn((_project: unknown, run: () => unknown) => run()) }));
vi.mock("../agent-graceful-exit", () => ({
	resolveAgentExitTargets: vi.fn(),
	readAgentProcessEvidence: vi.fn(),
	agentPidsUnder: vi.fn(),
	waitForPanesToEmpty: vi.fn(),
}));
vi.mock("../agents", () => ({ getAllAgents: vi.fn(), buildResumeCommand: vi.fn() }));
vi.mock("../board-operations/task-notes", () => ({ addNote: vi.fn() }));
vi.mock("../board-operations/runtime", () => ({ boardPorts: { ports: true } }));
vi.mock("../pane-input", () => ({ pinTaskPane: vi.fn(), deliverPaneInput: vi.fn(), newPaneInputDeliveryId: vi.fn(() => "delivery-1") }));
vi.mock("../scheduled-message-author", () => ({ readPaneAgentIdentity: vi.fn() }));
vi.mock("../agent-message-target", () => ({ addressedAgentRefusal: vi.fn() }));
vi.mock("../task-terminal-backend", () => ({ taskTerminalBackendIdentity: vi.fn(() => "tmux") }));
vi.mock("../rpc-handlers/tmux-pty/task-launch", () => ({ handlePaneExited: vi.fn(async () => {}) }));
vi.mock("../main-half-layout", () => ({ reapplyMainHalfLayout: vi.fn(async () => {}) }));
vi.mock("../rpc-handlers/task-panes", () => ({ taskPanesHandlers: { taskPaneAction: vi.fn() } }));
vi.mock("../main-agent", () => ({ invalidateMainAgentChoices: vi.fn() }));
vi.mock("../stop-former-primary", () => ({ stopFormerPrimary: vi.fn(async () => {}) }));

import { EXTRA_AGENT_EXIT_DEADLINE_MS, EXTRA_AGENT_EXIT_SETTLE_MS, _resetExtraAgentExitForTests, recordAgentTurnEvent, scheduleExtraAgentExit, scheduledExtraAgentExitWait } from "../extra-agent-exit";
import * as data from "../data";
import { addressedAgentRefusal } from "../agent-message-target";
import { readPaneAgentIdentity } from "../scheduled-message-author";
import { agentPidsUnder, readAgentProcessEvidence, resolveAgentExitTargets, waitForPanesToEmpty } from "../agent-graceful-exit";
import { buildResumeCommand, getAllAgents } from "../agents";
import { addNote } from "../board-operations/task-notes";
import { deliverPaneInput, pinTaskPane } from "../pane-input";
import { taskPanesHandlers } from "../rpc-handlers/task-panes";
import { stopFormerPrimary } from "../stop-former-primary";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { agentMessageHoldKey, resetAgentMessageHolds, withPaneToType } from "../agent-message-hold";
import { agentPromptLedger } from "../agent-prompt-ledger";
import { EXIT_PROGRAM_INTERRUPT_GAP_MS, EXIT_PROGRAM_SUBMIT_GAP_MS } from "../../shared/agent-adapters/common";

const task = { id: "task-1", projectId: "project-1", sessionState: { panes: [{ paneId: "%5", main: false, sessionId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" }] } } as Task;
const PANE = "%5";
const SESSION = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const project = { id: "project-1" };
const entry = { paneId: PANE, agentCmd: "claude", agentId: "builtin-claude", configId: "claude-auto", sessionId: SESSION };
const target = { paneId: PANE, rootPid: 4242, entry };
const author = { paneId: PANE, sessionId: SESSION, paneToken: "token", agentProcess: "77@Mon Jan 1 00:00:00 2024" };
const binding = { author, sessionId: SESSION, rootPid: 4242 };
const INCARNATION = { backend: "tmux", taskId: "task-1", paneId: "%5", sessionName: "dev3-task-1", serverToken: "tok" };
const schedule = (paneId = PANE, self = true, extra: { requestedAt?: number; now?: boolean } = {}) => scheduleExtraAgentExit(task, paneId, { self, binding, ...extra });
const report = (event: "Stop" | "UserPromptSubmit", paneId = PANE, sessionId: string | null = SESSION) => recordAgentTurnEvent(task, paneId, event, sessionId);

async function advance(ms: number) {
	await vi.advanceTimersByTimeAsync(ms);
}

const QUIT = ["ctrl-c", "/exit", "enter"];
const TYPING_MS = EXIT_PROGRAM_INTERRUPT_GAP_MS + EXIT_PROGRAM_SUBMIT_GAP_MS;

/** Delivers like an executor: each stage after its delay, `mayType` asked first. Returns the keys that went out. */
function typeByStage(heldAfterStart: "partial" | "indeterminate" = "partial"): string[] {
	const keys: string[] = [];
	vi.mocked(deliverPaneInput).mockImplementation(async (_task, program, opts) => {
		for (const [index, stage] of program.stages.entries()) {
			if (stage.delayBeforeMs) await new Promise((resolve) => setTimeout(resolve, stage.delayBeforeMs));
			if (!opts?.mayType?.()) return { status: index ? heldAfterStart : "not-started", reason: "held-by-caller" } as never;
			keys.push(...stage.steps.map((step) => (step.kind === "text" ? step.text : step.key)));
		}
		return { status: "delivered" } as never;
	});
	return keys;
}

beforeEach(() => {
	vi.useFakeTimers();
	_resetExtraAgentExitForTests();
	vi.clearAllMocks();
	vi.mocked(data.getProject).mockResolvedValue(project as never);
	vi.mocked(data.getTask).mockResolvedValue(task);
	vi.mocked(resolveAgentExitTargets).mockResolvedValue([target as never]);
	vi.mocked(readAgentProcessEvidence).mockResolvedValue({ tree: new Map(), cmdlines: new Map() });
	vi.mocked(agentPidsUnder).mockReturnValue([4243]);
	vi.mocked(waitForPanesToEmpty).mockResolvedValue({ kind: "exited", elapsedMs: 120 });
	vi.mocked(getAllAgents).mockResolvedValue([{ id: "builtin-claude", name: "Claude", configurations: [{ id: "claude-auto", name: "Opus · auto" }] }] as never);
	vi.mocked(buildResumeCommand).mockReturnValue(`claude --resume ${SESSION}`);
	vi.mocked(addressedAgentRefusal).mockResolvedValue(null);
	vi.mocked(readPaneAgentIdentity).mockResolvedValue({ ok: true, author });
	vi.mocked(pinTaskPane).mockResolvedValue({ ok: true, incarnation: INCARNATION } as never);
	vi.mocked(deliverPaneInput).mockResolvedValue({ status: "delivered" } as never);
	vi.mocked(taskPanesHandlers.taskPaneAction).mockResolvedValue({ panes: [{ paneId: "%1" }] } as never);
});

afterEach(() => {
	_resetExtraAgentExitForTests();
	vi.useRealTimers();
});

describe("extra agent exit scheduling", () => {
	it("self: keeps the pane alone while the turn runs, then types the quit command a moment after the Stop", async () => {
		expect(schedule(PANE, true)).toEqual({ scheduled: true, already: false, wait: "turn-end" });
		await advance(60_000);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		expect(taskPanesHandlers.taskPaneAction).not.toHaveBeenCalled();

		await report("Stop", PANE);
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS - 1);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		await advance(1);

		expect(deliverPaneInput).toHaveBeenCalledWith(task, { deliveryId: "delivery-1", incarnation: INCARNATION, stages: expect.any(Array), attempt: 1 }, { mayType: expect.any(Function) });
		expect(waitForPanesToEmpty).toHaveBeenCalledWith([target]);
		expect(taskPanesHandlers.taskPaneAction).toHaveBeenCalledWith({ taskId: task.id, action: { kind: "close", paneId: PANE } });
		expect(scheduledExtraAgentExitWait(task.id, PANE) !== null).toBe(false);
	});

	it("closes the pane hard, typing nothing, when no turn ends within the deadline", async () => {
		schedule(PANE, true);
		await advance(EXTRA_AGENT_EXIT_DEADLINE_MS - 1);
		expect(taskPanesHandlers.taskPaneAction).not.toHaveBeenCalled();
		await advance(1);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		expect(waitForPanesToEmpty).not.toHaveBeenCalled();
		expect(taskPanesHandlers.taskPaneAction).toHaveBeenCalledTimes(1);
		expect(addNote).toHaveBeenCalledTimes(1);
	});
});

describe("running the exit", () => {
	async function runSelfExit() {
		schedule(PANE, true);
		await report("Stop", PANE);
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
	}

	it("drops the exit, typing nothing, when the pane became the task's main agent", async () => {
		const promoted = { ...task, sessionState: { panes: [{ ...task.sessionState!.panes[0], main: true }] } } as Task;
		vi.mocked(data.getTask).mockResolvedValue(promoted);
		await runSelfExit();
		expect(deliverPaneInput).not.toHaveBeenCalled();
		expect(taskPanesHandlers.taskPaneAction).not.toHaveBeenCalled();
		expect(vi.mocked(addNote).mock.calls[0]![3]).toContain(`pane ${PANE} is the task's main agent now`);
		expect(scheduledExtraAgentExitWait(task.id, PANE)).toBeNull();
	});
});

describe("a former main agent keeps its pane", () => {
	const former = { ...task, primaryChatId: "chat-1", sessionState: { panes: [{ paneId: PANE, main: true, sessionId: SESSION }] } } as unknown as Task;

	beforeEach(() => {
		setOwnHarnessEnabled(true);
		vi.mocked(data.getTask).mockResolvedValue(former);
		vi.mocked(stopFormerPrimary).mockResolvedValue(undefined);
	});
	afterEach(() => setOwnHarnessEnabled(false));

	async function finishTurn() {
		schedule(PANE, false);
		await report("Stop");
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
	}

	const expectPaneKept = () => expect(taskPanesHandlers.taskPaneAction).not.toHaveBeenCalled();

	it("stops the process when it did not leave on request", async () => {
		vi.mocked(waitForPanesToEmpty).mockResolvedValue({ kind: "timed-out", elapsedMs: 1, stillRunning: [PANE], evidence: "read" });
		await finishTurn();
		expect(stopFormerPrimary).toHaveBeenCalledWith(project.id, task.id, PANE);
		expectPaneKept();
	});
});

describe("an open prompt holds the exit", () => {
	beforeEach(() => agentPromptLedger.reset());
	afterEach(() => agentPromptLedger.reset());

	// A background subagent's permission menu: the main turn's Stop leaves it on screen.
	const openPrompt = () => agentPromptLedger.claudePermissionRequest({ taskId: task.id, sessionId: SESSION, toolName: "Bash", paneId: PANE, agentId: "background" });
	const closePrompt = () => agentPromptLedger.closePane(task.id, PANE);

	it("types nothing into a pane that stopped with a prompt open, and types once it closes", async () => {
		await report("Stop");
		openPrompt();
		schedule(PANE, false);
		await advance(10_000);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		closePrompt();
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		expect(deliverPaneInput).toHaveBeenCalledTimes(1);
	});
});

describe("a message being typed holds the exit", () => {
	beforeEach(() => resetAgentMessageHolds());
	afterEach(() => resetAgentMessageHolds());

	/** The user's click between its paste and its Enter; the returned call presses the Enter. */
	function startTyping(): () => void {
		let enter = () => {};
		void withPaneToType(agentMessageHoldKey("tmux", task.id, PANE), () => new Promise<void>((resolve) => { enter = resolve; }));
		return enter;
	}

	it("sends no Ctrl-C between the paste and its Enter, and quits after the turn the message starts", async () => {
		await report("Stop");
		const pressEnter = startTyping();
		schedule(PANE, false);
		await advance(10_000);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		pressEnter();
		await advance(10);
		await report("UserPromptSubmit");
		await advance(10_000);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		await report("Stop");
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		expect(deliverPaneInput).toHaveBeenCalledTimes(1);
	});

	it("keeps messages out of the pane while the quit command goes in", async () => {
		const keys = typeByStage();
		await report("Stop");
		schedule(PANE, false);
		await advance(EXIT_PROGRAM_INTERRUPT_GAP_MS);
		const type = vi.fn(async () => "typed");
		expect(await withPaneToType(agentMessageHoldKey("tmux", task.id, PANE), type)).toBeNull();
		await advance(TYPING_MS);
		expect(type).not.toHaveBeenCalled();
		expect(keys).toEqual(QUIT);
	});
});
