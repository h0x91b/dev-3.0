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

import {
	EXTRA_AGENT_EXIT_DEADLINE_MS,
	EXTRA_AGENT_EXIT_SETTLE_MS,
	extraAgentExitDeadlineMs,
	_afterRunForTests,
	_resetExtraAgentExitForTests,
	captureExitBinding,
	exitBindingRefusal,
	extraAgentLabel,
	recordAgentTurnEvent,
	scheduleExtraAgentExit,
	scheduledExtraAgentExitWait,
} from "../extra-agent-exit";
import * as data from "../data";
import { onAgentTurnEnded } from "../turn-end-feed";
import { forgetPaneExitState, forgetTaskExitState, notePaneStartedIdle, pending } from "../extra-agent-exit-state";
import { addressedAgentRefusal } from "../agent-message-target";
import { readPaneAgentIdentity } from "../scheduled-message-author";
import { agentPidsUnder, readAgentProcessEvidence, resolveAgentExitTargets, waitForPanesToEmpty } from "../agent-graceful-exit";
import { buildResumeCommand, getAllAgents } from "../agents";
import { addNote } from "../board-operations/task-notes";
import { deliverPaneInput, pinTaskPane } from "../pane-input";
import { taskPanesHandlers } from "../rpc-handlers/task-panes";
import { handlePaneExited } from "../rpc-handlers/tmux-pty/task-launch";
import { reapplyMainHalfLayout } from "../main-half-layout";
import { taskTerminalBackendIdentity } from "../task-terminal-backend";
import { stopFormerPrimary } from "../stop-former-primary";
import { invalidateMainAgentChoices } from "../main-agent";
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
const replacement = { ...author, agentProcess: "99@Mon Jan 1 00:05:00 2024" };
const replaceAgent = (refusal: string) => {
	vi.mocked(addressedAgentRefusal).mockResolvedValue(refusal);
	vi.mocked(readPaneAgentIdentity).mockResolvedValue({ ok: true, author: replacement });
};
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

describe("the turn-end feed", () => {
	it("hears a proven Stop and nothing else", async () => {
		const heard = vi.fn();
		const off = onAgentTurnEnded(heard);
		await report("UserPromptSubmit", PANE);
		expect(heard).not.toHaveBeenCalled();
		await report("Stop", PANE);
		expect(heard).toHaveBeenCalledTimes(1);
		off();
		await report("Stop", PANE);
		expect(heard).toHaveBeenCalledTimes(1);
	});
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

	it("self: a Stop recorded before the call is not its turn's end", async () => {
		await report("Stop", PANE);
		schedule(PANE, true);
		await advance(10_000);
		expect(deliverPaneInput).not.toHaveBeenCalled();
	});

	it("another agent that is idle (last report Stop) is closed at once", async () => {
		await report("Stop", PANE);
		schedule(PANE, false);
		await advance(0);
		expect(deliverPaneInput).toHaveBeenCalledTimes(1);
		expect(taskPanesHandlers.taskPaneAction).toHaveBeenCalledTimes(1);
	});

	it("another agent that is busy or unknown waits for its next Stop", async () => {
		await report("UserPromptSubmit", PANE);
		schedule(PANE, false);
		await advance(30_000);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		await report("Stop", PANE);
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		expect(deliverPaneInput).toHaveBeenCalledTimes(1);

		_resetExtraAgentExitForTests();
		vi.clearAllMocks();
		schedule("%6", false);
		await advance(30_000);
		expect(deliverPaneInput).not.toHaveBeenCalled();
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

	it("a second schedule for the same pane changes nothing and runs the exit once", async () => {
		expect(schedule(PANE, true)).toEqual({ scheduled: true, already: false, wait: "turn-end" });
		expect(schedule(PANE, false)).toEqual({ scheduled: true, already: true, wait: "turn-end" });
		expect(scheduledExtraAgentExitWait(task.id, PANE) !== null).toBe(true);
		await report("Stop", PANE);
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		expect(deliverPaneInput).toHaveBeenCalledTimes(1);
		expect(taskPanesHandlers.taskPaneAction).toHaveBeenCalledTimes(1);
	});

	it("an agent with no turn report says so, instead of claiming a turn is running", async () => {
		expect(schedule(PANE, false)).toEqual({ scheduled: true, already: false, wait: "unknown" });
		await advance(30_000);
		expect(deliverPaneInput).not.toHaveBeenCalled();
	});

	it("a pane resumed with no prompt counts as idle: another agent's exit closes it at once (regression)", async () => {
		notePaneStartedIdle(task.id, PANE);
		expect(schedule(PANE, false)).toEqual({ scheduled: true, already: false, wait: "now" });
		await advance(0);
		expect(deliverPaneInput).toHaveBeenCalledTimes(1);
		expect(taskPanesHandlers.taskPaneAction).toHaveBeenCalledTimes(1);
	});

	it("the resume mark never hides a turn the pane already reported", async () => {
		await report("UserPromptSubmit", PANE);
		notePaneStartedIdle(task.id, PANE);
		expect(schedule(PANE, false)).toEqual({ scheduled: true, already: false, wait: "turn-end" });
		await advance(30_000);
		expect(deliverPaneInput).not.toHaveBeenCalled();
	});

	it("--now types the quit command at once into an agent that reported nothing", async () => {
		expect(schedule(PANE, false, { now: true })).toEqual({ scheduled: true, already: false, wait: "now" });
		await advance(0);
		expect(deliverPaneInput).toHaveBeenCalledTimes(1);
		expect(waitForPanesToEmpty).toHaveBeenCalledWith([target]);
		expect(taskPanesHandlers.taskPaneAction).toHaveBeenCalledTimes(1);
	});

	it("--now never cuts a reported turn: the user approved a close after it", async () => {
		await report("UserPromptSubmit", PANE);
		expect(schedule(PANE, false, { now: true })).toEqual({ scheduled: true, already: false, wait: "turn-end" });
		expect(scheduledExtraAgentExitWait(task.id, PANE, { now: true })).toBe("turn-end");
		await advance(0);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		expect(taskPanesHandlers.taskPaneAction).not.toHaveBeenCalled();

		await report("Stop", PANE);
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		expect(deliverPaneInput).toHaveBeenCalledTimes(1);
		expect(taskPanesHandlers.taskPaneAction).toHaveBeenCalledTimes(1);
	});

	it("counts down the time left before the hard close", async () => {
		expect(extraAgentExitDeadlineMs(task.id, PANE)).toBe(EXTRA_AGENT_EXIT_DEADLINE_MS);
		schedule(PANE, false);
		await advance(60_000);
		expect(extraAgentExitDeadlineMs(task.id, PANE)).toBe(EXTRA_AGENT_EXIT_DEADLINE_MS - 60_000);
	});

	it("--now hurries an exit that was already waiting, and never a self exit", async () => {
		schedule(PANE, false);
		expect(scheduledExtraAgentExitWait(task.id, PANE)).toBe("unknown");
		expect(scheduledExtraAgentExitWait(task.id, PANE, { now: true })).toBe("now");
		await advance(0);
		expect(taskPanesHandlers.taskPaneAction).toHaveBeenCalledTimes(1);

		schedule("%6", true);
		expect(schedule("%6", true, { now: true })).toEqual({ scheduled: true, already: true, wait: "turn-end" });
		expect(scheduledExtraAgentExitWait(task.id, "%6", { now: true })).toBe("turn-end");
		expect(scheduledExtraAgentExitWait(task.id, "%7")).toBeNull();
	});

	it("a Stop after the exit started does not start it twice", async () => {
		schedule(PANE, true);
		await report("Stop", PANE);
		await report("Stop", PANE);
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS * 3);
		expect(taskPanesHandlers.taskPaneAction).toHaveBeenCalledTimes(1);
	});
});

describe("running the exit", () => {
	async function runSelfExit() {
		schedule(PANE, true);
		await report("Stop", PANE);
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
	}

	it("closes without typing when the agent has no quit command", async () => {
		vi.mocked(resolveAgentExitTargets).mockResolvedValue([{ ...target, entry: { ...entry, agentCmd: "my-own-cli", agentId: null } } as never]);
		await runSelfExit();
		expect(deliverPaneInput).not.toHaveBeenCalled();
		expect(taskPanesHandlers.taskPaneAction).toHaveBeenCalledTimes(1);
	});

	it("types nothing at a pane whose agent already left", async () => {
		vi.mocked(agentPidsUnder).mockReturnValue([]);
		await runSelfExit();
		expect(deliverPaneInput).not.toHaveBeenCalled();
		expect(taskPanesHandlers.taskPaneAction).toHaveBeenCalledTimes(1);
	});

	it("still closes the pane when the quit command was not delivered, without waiting for an exit", async () => {
		vi.mocked(deliverPaneInput).mockResolvedValue({ status: "not-started", reason: "pane-gone" } as never);
		await runSelfExit();
		expect(waitForPanesToEmpty).not.toHaveBeenCalled();
		expect(taskPanesHandlers.taskPaneAction).toHaveBeenCalledTimes(1);
	});

	it("closes the pane even when the agent ignored the quit command", async () => {
		vi.mocked(waitForPanesToEmpty).mockResolvedValue({ kind: "timed-out", elapsedMs: 30_000, stillRunning: [PANE], evidence: "read" });
		await runSelfExit();
		expect(taskPanesHandlers.taskPaneAction).toHaveBeenCalledTimes(1);
	});

	it("writes a task note with the conversation id and the resume command", async () => {
		await runSelfExit();
		expect(buildResumeCommand).toHaveBeenCalledWith("claude", SESSION, undefined);
		expect(addNote).toHaveBeenCalledWith(
			expect.anything(), project, task.id,
			`Closed extra agent Claude / Opus · auto (pane ${PANE}, self-exit). Conversation: ${SESSION}. Resume: claude --resume ${SESSION}`,
			expect.anything(),
		);
	});

	it("says the id is unknown and offers no resume command when the pane has none", async () => {
		vi.mocked(resolveAgentExitTargets).mockResolvedValue([{ ...target, entry: { ...entry, sessionId: null } } as never]);
		await report("Stop", PANE);
		schedule(PANE, false);
		await advance(0);
		expect(buildResumeCommand).not.toHaveBeenCalled();
		expect(vi.mocked(addNote).mock.calls[0]![3]).toBe(`Closed extra agent Claude / Opus · auto (pane ${PANE}, closed by another agent). Conversation: id unknown.`);
	});

	it("writes only the could-not-close note, and does not throw, when the pane is still open after the close", async () => {
		vi.mocked(taskPanesHandlers.taskPaneAction).mockResolvedValue({ panes: [{ paneId: PANE }] } as never);
		await runSelfExit();
		expect(addNote).toHaveBeenCalledTimes(1);
		expect(vi.mocked(addNote).mock.calls[0]![3]).toContain("Could not close");
		expect(scheduledExtraAgentExitWait(task.id, PANE) !== null).toBe(false);
	});

	it("still writes the note when the agent took its pane along when it quit", async () => {
		vi.mocked(waitForPanesToEmpty).mockImplementation(async () => {
			vi.mocked(resolveAgentExitTargets).mockResolvedValue([]);
			return { kind: "exited", elapsedMs: 50 };
		});
		await runSelfExit();
		expect(taskPanesHandlers.taskPaneAction).not.toHaveBeenCalled();
		expect(handlePaneExited).toHaveBeenCalledWith(task.id, PANE);
		expect(addNote).toHaveBeenCalledTimes(1);
	});

	it("still writes the note when the pane died before the last input step", async () => {
		vi.mocked(deliverPaneInput).mockImplementation(async () => {
			vi.mocked(resolveAgentExitTargets).mockResolvedValue([]);
			return { status: "indeterminate" } as never;
		});
		await runSelfExit();
		expect(taskPanesHandlers.taskPaneAction).not.toHaveBeenCalled();
		expect(addNote).toHaveBeenCalledTimes(1);
	});

	it("treats a close that fails because the pane just left as closed, and reports any other failure", async () => {
		vi.mocked(taskPanesHandlers.taskPaneAction).mockImplementation(async () => {
			vi.mocked(resolveAgentExitTargets).mockResolvedValue([]);
			throw new Error("tmux kill-pane failed: can't find pane: %5");
		});
		await runSelfExit();
		expect(addNote).toHaveBeenCalledTimes(1);
		expect(handlePaneExited).toHaveBeenCalledTimes(1);
	});

	it("re-cuts a native task's window instead of reconciling a registry it does not keep", async () => {
		vi.mocked(taskTerminalBackendIdentity).mockReturnValue("native");
		vi.mocked(waitForPanesToEmpty).mockImplementation(async () => {
			vi.mocked(resolveAgentExitTargets).mockResolvedValue([]);
			return { kind: "exited", elapsedMs: 50 };
		});
		await runSelfExit();
		expect(handlePaneExited).not.toHaveBeenCalled();
		expect(reapplyMainHalfLayout).toHaveBeenCalledTimes(1);
		expect(addNote).toHaveBeenCalledTimes(1);
		vi.mocked(taskTerminalBackendIdentity).mockReturnValue("tmux");
	});

	it("drops the exit, typing nothing, when the pane became the task's main agent", async () => {
		const promoted = { ...task, sessionState: { panes: [{ ...task.sessionState!.panes[0], main: true }] } } as Task;
		vi.mocked(data.getTask).mockResolvedValue(promoted);
		await runSelfExit();
		expect(deliverPaneInput).not.toHaveBeenCalled();
		expect(taskPanesHandlers.taskPaneAction).not.toHaveBeenCalled();
		expect(vi.mocked(addNote).mock.calls[0]![3]).toContain(`pane ${PANE} is the task's main agent now`);
		expect(scheduledExtraAgentExitWait(task.id, PANE)).toBeNull();
	});

	it("does not close a pane promoted to main while it waited for the deadline", async () => {
		schedule(PANE, true);
		vi.mocked(data.getTask).mockResolvedValue({ ...task, sessionState: { panes: [{ ...task.sessionState!.panes[0], main: true }] } } as Task);
		await advance(EXTRA_AGENT_EXIT_DEADLINE_MS);
		expect(taskPanesHandlers.taskPaneAction).not.toHaveBeenCalled();
		expect(vi.mocked(addNote).mock.calls[0]![3]).toContain("is the task's main agent now");
	});

	it("does nothing when the pane is already gone", async () => {
		vi.mocked(resolveAgentExitTargets).mockResolvedValue([]);
		await runSelfExit();
		expect(deliverPaneInput).not.toHaveBeenCalled();
		expect(taskPanesHandlers.taskPaneAction).not.toHaveBeenCalled();
		expect(scheduledExtraAgentExitWait(task.id, PANE) !== null).toBe(false);
	});

	it("survives a failing step and frees the schedule", async () => {
		vi.mocked(taskPanesHandlers.taskPaneAction).mockRejectedValue(new Error("tmux gone"));
		await runSelfExit();
		expect(vi.mocked(addNote).mock.calls[0]![3]).toContain("tmux gone");
		expect(addNote).toHaveBeenCalledTimes(1);
		expect(scheduledExtraAgentExitWait(task.id, PANE) !== null).toBe(false);
	});
});

describe("which conversation's turn counts (A)", () => {
	it("a Stop from a foreign session in the same pane neither starts a pending exit nor marks the pane idle", async () => {
		schedule(PANE, true);
		await report("Stop", PANE, "ffffffff-0000-4000-8000-000000000000");
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS * 3);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		_resetExtraAgentExitForTests();
		await report("Stop", PANE, "ffffffff-0000-4000-8000-000000000000");
		schedule(PANE, false);
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS * 3);
		expect(deliverPaneInput).not.toHaveBeenCalled();
	});

	it("accepts a report while the pane has no recorded session yet", async () => {
		const fresh = { ...task, sessionState: { panes: [{ paneId: PANE, main: false, sessionId: null }] } } as Task;
		scheduleExtraAgentExit(fresh, PANE, { self: true, binding });
		await recordAgentTurnEvent(fresh, PANE, "Stop", "whatever");
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		expect(deliverPaneInput).toHaveBeenCalledTimes(1);
	});
});

describe("a new turn inside the settle window (C)", () => {
	it("cancels the exit until the next Stop, which then runs it", async () => {
		schedule(PANE, true);
		await report("Stop");
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS - 100);
		await report("UserPromptSubmit");
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS * 3);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		expect(taskPanesHandlers.taskPaneAction).not.toHaveBeenCalled();
		expect(scheduledExtraAgentExitWait(task.id, PANE) !== null).toBe(true);
		await report("Stop");
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		expect(deliverPaneInput).toHaveBeenCalledTimes(1);
		expect(taskPanesHandlers.taskPaneAction).toHaveBeenCalledTimes(1);
	});

	it("goes back to waiting when a prompt landed after the settle timer fired, under the original deadline", async () => {
		schedule(PANE, true);
		await report("Stop");
		vi.mocked(data.getTask).mockImplementationOnce(async () => {
			await report("UserPromptSubmit");
			return task;
		});
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		expect(scheduledExtraAgentExitWait(task.id, PANE) !== null).toBe(true);
		await advance(EXTRA_AGENT_EXIT_DEADLINE_MS - EXTRA_AGENT_EXIT_SETTLE_MS);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		expect(taskPanesHandlers.taskPaneAction).toHaveBeenCalledTimes(1);
	});
});

describe("a turn that ended while the dialog was open (G)", () => {
	it("starts a self exit at once when a Stop arrived after the request began", async () => {
		const requestedAt = Date.now();
		await advance(5_000);
		await report("Stop");
		schedule(PANE, true, { requestedAt });
		await advance(0);
		expect(deliverPaneInput).toHaveBeenCalledTimes(1);
	});

	it("still waits when the Stop came before the request began, or a prompt followed it", async () => {
		await report("Stop");
		await advance(5_000);
		schedule(PANE, true, { requestedAt: Date.now() });
		await advance(2_000);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		_resetExtraAgentExitForTests();
		const requestedAt = Date.now();
		await advance(1_000);
		await report("Stop");
		await report("UserPromptSubmit");
		schedule(PANE, true, { requestedAt });
		await advance(2_000);
		expect(deliverPaneInput).not.toHaveBeenCalled();
	});
});

describe("the exit belongs to the agent it was asked for (B)", () => {
	it("drops it, typing and closing nothing, when another agent took the pane over, and says so in a note", async () => {
		replaceAgent("the addressed agent is no longer running in this task");
		schedule(PANE, true);
		await report("Stop");
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		expect(taskPanesHandlers.taskPaneAction).not.toHaveBeenCalled();
		expect(vi.mocked(addNote).mock.calls[0]![3]).toBe(`Exit of extra agent Claude / Opus · auto in pane ${PANE} was dropped: the addressed agent is no longer running in this task`);
	});

	it("drops it, closing nothing, when the main pane left meanwhile and this agent became the task's main", async () => {
		const promoted = { ...task, sessionState: { panes: [{ ...entry, main: true }] } } as Task;
		vi.mocked(data.getTask).mockResolvedValue(promoted);
		schedule(PANE, false);
		await report("Stop");
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		expect(taskPanesHandlers.taskPaneAction).not.toHaveBeenCalled();
		expect(addNote).toHaveBeenCalledWith(expect.anything(), project, task.id, expect.stringContaining("is the task's main agent now"), expect.anything());
	});

	it("does not let the old deadline close a replacement", async () => {
		replaceAgent("replaced");
		schedule(PANE, true);
		await advance(EXTRA_AGENT_EXIT_DEADLINE_MS);
		expect(taskPanesHandlers.taskPaneAction).not.toHaveBeenCalled();
		expect(vi.mocked(addNote).mock.calls[0]![3]).toContain("was dropped: replaced");
	});

	it("checks again before closing, and drops the exit when a replacement took the pane meanwhile", async () => {
		schedule(PANE, true);
		await report("Stop");
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		expect(addressedAgentRefusal).toHaveBeenCalledTimes(2);
		expect(taskPanesHandlers.taskPaneAction).toHaveBeenCalledTimes(1);

		_resetExtraAgentExitForTests();
		vi.clearAllMocks();
		vi.mocked(readPaneAgentIdentity).mockResolvedValue({ ok: true, author: replacement });
		vi.mocked(addressedAgentRefusal).mockResolvedValueOnce(null).mockResolvedValueOnce("replaced while waiting");
		schedule(PANE, true);
		await report("Stop");
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		expect(taskPanesHandlers.taskPaneAction).not.toHaveBeenCalled();
		expect(vi.mocked(addNote).mock.calls[0]![3]).toContain("was dropped: replaced while waiting");
	});

	it("does not treat an agent that already left as a replacement: the pane is closed and the note written", async () => {
		const left = "the addressed agent (pane %5) is no longer running in this task; not sent to another pane";
		// (a) quit typed, the agent left, a lingering child kept the subtree non-empty past the wait
		vi.mocked(waitForPanesToEmpty).mockResolvedValue({ kind: "timed-out", elapsedMs: 30_000, stillRunning: [PANE], evidence: "read" });
		vi.mocked(addressedAgentRefusal).mockResolvedValueOnce(null).mockResolvedValueOnce(left);
		vi.mocked(readPaneAgentIdentity).mockResolvedValue({ ok: false, reason: "no-agent", detail: "exited" });
		schedule(PANE, true);
		await report("Stop");
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		expect(deliverPaneInput).toHaveBeenCalledTimes(1);
		expect(taskPanesHandlers.taskPaneAction).toHaveBeenCalledTimes(1);
		expect(vi.mocked(addNote).mock.calls[0]![3]).toContain("Closed extra agent");

		// (b) the agent exited on its own before the keys went out
		_resetExtraAgentExitForTests();
		vi.clearAllMocks();
		vi.mocked(addressedAgentRefusal).mockResolvedValue(left);
		vi.mocked(readPaneAgentIdentity).mockResolvedValue({ ok: false, reason: "no-agent", detail: "exited" });
		vi.mocked(agentPidsUnder).mockReturnValue([]);
		vi.mocked(taskPanesHandlers.taskPaneAction).mockResolvedValue({ panes: [{ paneId: "%1" }] } as never);
		schedule(PANE, true);
		await report("Stop");
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		expect(taskPanesHandlers.taskPaneAction).toHaveBeenCalledTimes(1);
		expect(vi.mocked(addNote).mock.calls[0]![3]).toContain("Closed extra agent");
	});

	it("falls back to the pane's conversation and root process where identity cannot be proven", async () => {
		const fallback = { author: null, sessionId: SESSION, rootPid: 4242 };
		await expect(exitBindingRefusal(task, PANE, fallback)).resolves.toBeNull();
		vi.mocked(resolveAgentExitTargets).mockResolvedValue([{ ...target, entry: { ...entry, sessionId: "other" } } as never]);
		await expect(exitBindingRefusal(task, PANE, fallback)).resolves.toContain("another conversation");
		vi.mocked(resolveAgentExitTargets).mockResolvedValue([{ ...target, rootPid: 1 } as never]);
		await expect(exitBindingRefusal(task, PANE, fallback)).resolves.toContain("restarted");
		vi.mocked(resolveAgentExitTargets).mockResolvedValue([]);
		await expect(exitBindingRefusal(task, PANE, fallback)).resolves.toBeNull();
		expect(addressedAgentRefusal).not.toHaveBeenCalled();
	});

	it("captures the process identity, or the fallback when it cannot be read", async () => {
		await expect(captureExitBinding(task, target as never)).resolves.toEqual(binding);
		expect(readPaneAgentIdentity).toHaveBeenCalledWith(task, PANE, { generation: true });
		vi.mocked(readPaneAgentIdentity).mockResolvedValue({ ok: false, reason: "unsupported", detail: "windows" });
		await expect(captureExitBinding(task, target as never)).resolves.toEqual({ author: null, sessionId: SESSION, rootPid: 4242 });
	});

	it("forgets a pane's idle state and scheduled exit when the pane exits, and a task's when its terminal is torn down", async () => {
		await report("Stop");
		schedule(PANE, true);
		forgetPaneExitState(task.id, PANE);
		expect(scheduledExtraAgentExitWait(task.id, PANE) !== null).toBe(false);
		schedule(PANE, false);
		await advance(10_000);
		expect(deliverPaneInput).not.toHaveBeenCalled();

		await report("Stop", "%6");
		schedule("%7", true);
		forgetTaskExitState(task.id);
		expect(scheduledExtraAgentExitWait(task.id, "%7") !== null).toBe(false);
		schedule("%6", false);
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS * 3);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		await advance(EXTRA_AGENT_EXIT_DEADLINE_MS);
	});
});

describe("whose Stop counts for a pane with no recorded session (P)", () => {
	const unrecorded = { ...task, sessionState: { panes: [] } } as Task;

	it("a nested non-interactive Codex Stop neither starts the exit nor marks the pane idle; an interactive one does", async () => {
		scheduleExtraAgentExit(unrecorded, PANE, { self: true, binding });
		await recordAgentTurnEvent(unrecorded, PANE, "Stop", "nested-exec", async () => false);
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS * 3);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		await recordAgentTurnEvent(unrecorded, PANE, "Stop", "interactive", async () => true);
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		expect(deliverPaneInput).toHaveBeenCalledTimes(1);

		_resetExtraAgentExitForTests();
		vi.clearAllMocks();
		await recordAgentTurnEvent(unrecorded, PANE, "Stop", "nested-exec", async () => false);
		scheduleExtraAgentExit(unrecorded, PANE, { self: false, binding });
		await advance(10_000);
		expect(deliverPaneInput).not.toHaveBeenCalled();
	});

	it("a Codex Stop without a session id is not proved, and a non-Codex Stop counts", async () => {
		await recordAgentTurnEvent(unrecorded, PANE, "Stop", null, async () => true);
		scheduleExtraAgentExit(unrecorded, PANE, { self: false, binding });
		await advance(10_000);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		_resetExtraAgentExitForTests();
		await recordAgentTurnEvent(unrecorded, PANE, "Stop", null);
		scheduleExtraAgentExit(unrecorded, PANE, { self: false, binding });
		await advance(0);
		expect(deliverPaneInput).toHaveBeenCalledTimes(1);
	});
});

describe("a prompt of another conversation (R)", () => {
	it("keeps the pane busy after Stop(A), prompt(B) while the task still records A, so an --agent exit types nothing", async () => {
		await report("Stop", PANE, SESSION);
		await report("UserPromptSubmit", PANE, "bbbbbbbb-0000-4000-8000-000000000000");
		schedule(PANE, false);
		await advance(10_000);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		expect(scheduledExtraAgentExitWait(task.id, PANE) !== null).toBe(true);
	});
});

describe("a running exit stops on teardown (Q)", () => {
	function pauseQuitWait() {
		let finish = () => {};
		vi.mocked(waitForPanesToEmpty).mockImplementation(() => new Promise((resolve) => { finish = () => resolve({ kind: "exited", elapsedMs: 1 }); }));
		return () => finish();
	}

	it("a task teardown during the quit wait cancels the run, so a replacement agent is not closed", async () => {
		const finishWait = pauseQuitWait();
		schedule(PANE, true);
		await report("Stop");
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		expect(deliverPaneInput).toHaveBeenCalledTimes(1);
		forgetTaskExitState(task.id);
		vi.mocked(resolveAgentExitTargets).mockResolvedValue([{ ...target, rootPid: 1 } as never]);
		finishWait();
		await advance(0);
		expect(taskPanesHandlers.taskPaneAction).not.toHaveBeenCalled();
		expect(addNote).not.toHaveBeenCalled();
	});

	it("a pane exit after the quit command went out is the expected result: the exit still finishes with its note", async () => {
		const finishWait = pauseQuitWait();
		schedule(PANE, true);
		await report("Stop");
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		forgetPaneExitState(task.id, PANE);
		vi.mocked(resolveAgentExitTargets).mockResolvedValue([]);
		finishWait();
		await advance(0);
		expect(addNote).toHaveBeenCalledTimes(1);
	});
});

describe("the turn is re-read right before acting (S)", () => {
	it("a prompt that lands while the process evidence is read sends no quit command and leaves the exit pending", async () => {
		let release = () => {};
		vi.mocked(readAgentProcessEvidence).mockImplementation(() => new Promise((resolve) => { release = () => resolve({ tree: new Map(), cmdlines: new Map() }); }));
		schedule(PANE, true);
		await report("Stop");
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		await vi.waitFor(() => expect(readAgentProcessEvidence).toHaveBeenCalled());
		await report("UserPromptSubmit");
		release();
		await advance(0);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		expect(scheduledExtraAgentExitWait(task.id, PANE) !== null).toBe(true);
		await advance(EXTRA_AGENT_EXIT_DEADLINE_MS);
		expect(taskPanesHandlers.taskPaneAction).toHaveBeenCalledTimes(1);
	});

	it("keeps the deadline alive when the quit command was not delivered and a prompt lands during the re-check", async () => {
		vi.mocked(deliverPaneInput).mockResolvedValue({ status: "not-started", reason: "pane-gone" } as never);
		vi.mocked(addressedAgentRefusal).mockResolvedValueOnce(null).mockImplementationOnce(async () => {
			await report("UserPromptSubmit");
			return null;
		});
		schedule(PANE, true);
		await report("Stop");
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		expect(taskPanesHandlers.taskPaneAction).not.toHaveBeenCalled();
		expect(scheduledExtraAgentExitWait(task.id, PANE) !== null).toBe(true);
		await advance(EXTRA_AGENT_EXIT_DEADLINE_MS);
		expect(taskPanesHandlers.taskPaneAction).toHaveBeenCalledTimes(1);
	});

	it("a prompt that lands while the pane is being pinned sends no quit command and leaves the exit waiting under its deadline (AC)", async () => {
		let pinned = () => {};
		vi.mocked(pinTaskPane).mockImplementation(() => new Promise((resolve) => { pinned = () => resolve({ ok: true, incarnation: INCARNATION } as never); }));
		schedule(PANE, true);
		await report("Stop");
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		await vi.waitFor(() => expect(pinTaskPane).toHaveBeenCalled());
		await report("UserPromptSubmit");
		pinned();
		await advance(0);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		expect(scheduledExtraAgentExitWait(task.id, PANE) !== null).toBe(true);
		vi.mocked(pinTaskPane).mockResolvedValue({ ok: true, incarnation: INCARNATION } as never);
		await advance(EXTRA_AGENT_EXIT_DEADLINE_MS);
		expect(taskPanesHandlers.taskPaneAction).toHaveBeenCalledTimes(1);
	});

	it("clears the deadline timer on every way an exit finishes", async () => {
		vi.mocked(resolveAgentExitTargets).mockResolvedValue([]);
		schedule(PANE, true);
		await report("Stop");
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		expect(scheduledExtraAgentExitWait(task.id, PANE) !== null).toBe(false);
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe("a cancelled exit stays cancelled (AE, AF)", () => {
	it("a wait-again that finds the exit cancelled re-arms nothing", async () => {
		schedule(PANE, true);
		const exit = pending.get(`${task.id}:${PANE}`)!;
		exit.phase = "running";
		exit.cancelled = true;
		_afterRunForTests(exit, "wait-again");
		expect(exit.phase).toBe("running");
		exit.cancelled = false;
		_afterRunForTests(exit, "wait-again");
		expect(exit.phase).toBe("waiting");
	});

	it("a turn report that was being judged when the task was torn down is not written afterwards", async () => {
		const unrecorded = { ...task, sessionState: { panes: [] } } as Task;
		let answerProof = (_interactive: boolean) => {};
		const proof = () => new Promise<boolean>((resolve) => { answerProof = resolve; });
		const recording = recordAgentTurnEvent(unrecorded, PANE, "Stop", "interactive", proof);
		forgetTaskExitState(task.id);
		answerProof(true);
		await recording;
		scheduleExtraAgentExit(task, PANE, { self: false, binding });
		await advance(10_000);
		expect(deliverPaneInput).not.toHaveBeenCalled();

		_resetExtraAgentExitForTests();
		const paneRecording = recordAgentTurnEvent(unrecorded, PANE, "Stop", "interactive", proof);
		forgetPaneExitState(task.id, PANE);
		answerProof(true);
		await paneRecording;
		scheduleExtraAgentExit(task, PANE, { self: false, binding });
		await advance(10_000);
		expect(deliverPaneInput).not.toHaveBeenCalled();
	});
});

describe("the close holds a teardown and a replaced pane (AB)", () => {
	const closeRun = async () => {
		schedule(PANE, true);
		await report("Stop");
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
	};

	it("a task teardown during the close lookup cancels it, so a replacement pane is not closed", async () => {
		await report("Stop");
		let release = () => {};
		// the first lookup serves the run itself, the second is the close preflight
		vi.mocked(resolveAgentExitTargets)
			.mockResolvedValueOnce([target as never])
			.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve([target as never]); }));
		schedule(PANE, false);
		await advance(0);
		await vi.waitFor(() => expect(resolveAgentExitTargets).toHaveBeenCalledTimes(2));
		forgetTaskExitState(task.id);
		release();
		await advance(0);
		expect(taskPanesHandlers.taskPaneAction).not.toHaveBeenCalled();
		expect(addNote).not.toHaveBeenCalled();
	});

	it("drops the exit, closing nothing, when the pane's incarnation changed between the two pins", async () => {
		vi.mocked(pinTaskPane)
			.mockResolvedValueOnce({ ok: true, incarnation: INCARNATION } as never)
			.mockResolvedValueOnce({ ok: true, incarnation: INCARNATION } as never)
			.mockResolvedValueOnce({ ok: true, incarnation: { ...INCARNATION, serverToken: "other" } } as never);
		await closeRun();
		expect(taskPanesHandlers.taskPaneAction).not.toHaveBeenCalled();
		expect(vi.mocked(addNote).mock.calls[0]![3]).toContain("was replaced before it could be closed");
	});
});

describe("a close that fails (H)", () => {
	it("leaves a note asking for a manual close, whether the close throws or leaves the pane open", async () => {
		vi.mocked(taskPanesHandlers.taskPaneAction).mockRejectedValue(new Error("tmux kill-pane failed: busy"));
		schedule(PANE, true);
		await report("Stop");
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		expect(vi.mocked(addNote).mock.calls[0]![3]).toBe(`Could not close extra agent Claude / Opus · auto in pane ${PANE}: tmux kill-pane failed: busy. Close it by hand.`);
		expect(addNote).toHaveBeenCalledTimes(1);

		_resetExtraAgentExitForTests();
		vi.clearAllMocks();
		vi.mocked(taskPanesHandlers.taskPaneAction).mockResolvedValue({ panes: [{ paneId: PANE }] } as never);
		schedule(PANE, true);
		await report("Stop");
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		expect(vi.mocked(addNote).mock.calls[0]![3]).toContain("still open after the close request. Close it by hand.");
	});
});

describe("extraAgentLabel", () => {
	it("names the agent and preset, else the command", async () => {
		await expect(extraAgentLabel(entry)).resolves.toBe("Claude / Opus · auto");
		await expect(extraAgentLabel({ ...entry, configId: "gone" })).resolves.toBe("Claude");
		await expect(extraAgentLabel({ ...entry, agentId: null, agentCmd: "/usr/local/bin/codex" })).resolves.toBe("codex");
		vi.mocked(getAllAgents).mockRejectedValue(new Error("unreadable"));
		await expect(extraAgentLabel(entry)).resolves.toBe("claude");
	});
});

describe("a former main agent keeps its pane", () => {
	const former = { ...task, primaryChatId: "chat-1", sessionState: { panes: [{ paneId: PANE, main: true, sessionId: SESSION }] } } as unknown as Task;
	const returned = { ...former, primaryChatId: null } as unknown as Task;
	const note = () => vi.mocked(addNote).mock.calls.map((call) => call[3]).join("\n");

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

	it("types the quit command and stops there once the agent left", async () => {
		await finishTurn();
		expect(deliverPaneInput).toHaveBeenCalledTimes(1);
		expect(stopFormerPrimary).not.toHaveBeenCalled();
		expectPaneKept();
		expect(note()).toContain("did not close the pane");
		expect(invalidateMainAgentChoices).toHaveBeenCalledWith(task.id);
		expect(scheduledExtraAgentExitWait(task.id, PANE)).toBeNull();
	});

	it("stops the process when it did not leave on request", async () => {
		vi.mocked(waitForPanesToEmpty).mockResolvedValue({ kind: "timed-out", elapsedMs: 1, stillRunning: [PANE], evidence: "read" });
		await finishTurn();
		expect(stopFormerPrimary).toHaveBeenCalledWith(project.id, task.id, PANE);
		expectPaneKept();
	});

	it("stops the process when the quit command could not be typed", async () => {
		vi.mocked(deliverPaneInput).mockResolvedValue({ status: "refused" } as never);
		await finishTurn();
		expect(stopFormerPrimary).toHaveBeenCalledTimes(1);
		expectPaneKept();
	});

	it("stops the process without typing at the deadline", async () => {
		schedule(PANE, false);
		await advance(EXTRA_AGENT_EXIT_DEADLINE_MS);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		expect(stopFormerPrimary).toHaveBeenCalledTimes(1);
		// The signalled agent is waited for before the note that makes clients re-read the pane.
		expect(waitForPanesToEmpty).toHaveBeenCalledWith([target]);
		expectPaneKept();
	});

	it("writes no note until the signalled agent's pane empties", async () => {
		let release = () => {};
		vi.mocked(waitForPanesToEmpty).mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve({ kind: "exited", elapsedMs: 1 }); }));
		schedule(PANE, false);
		await advance(EXTRA_AGENT_EXIT_DEADLINE_MS);
		expect(stopFormerPrimary).toHaveBeenCalledTimes(1);
		expect(addNote).not.toHaveBeenCalled();
		release();
		await advance(0);
		expect(note()).toContain("Stopped the former main agent");
	});

	it.each([
		["the agent is still found", () => {}],
		["the processes cannot be read", () => vi.mocked(readAgentProcessEvidence).mockResolvedValue(null)],
	])("writes only the failure note when the wait after the signal times out and %s", async (_case, arrange) => {
		arrange();
		vi.mocked(waitForPanesToEmpty).mockResolvedValue({ kind: "timed-out", elapsedMs: 1, stillRunning: [PANE], evidence: "read" });
		schedule(PANE, false);
		await advance(EXTRA_AGENT_EXIT_DEADLINE_MS);
		expect(addNote).toHaveBeenCalledTimes(1);
		expect(note()).toContain("It was asked to stop but may still be running. Stop it by hand.");
		expect(note()).not.toContain("Stopped the former main agent");
	});

	it("reports a stop when the wait after the signal times out on another process only", async () => {
		vi.mocked(agentPidsUnder).mockReturnValueOnce([4243]).mockReturnValue([]);
		vi.mocked(waitForPanesToEmpty).mockResolvedValue({ kind: "timed-out", elapsedMs: 1, stillRunning: [PANE], evidence: "read" });
		schedule(PANE, false);
		await advance(EXTRA_AGENT_EXIT_DEADLINE_MS);
		expect(stopFormerPrimary).toHaveBeenCalledTimes(1);
		expect(addNote).toHaveBeenCalledTimes(1);
		expect(note()).toContain("Stopped the former main agent");
	});

	it("reports a stop, not a failed close, when the pane went away with the agent", async () => {
		vi.mocked(waitForPanesToEmpty).mockImplementation(async () => {
			vi.mocked(data.getTask).mockResolvedValue({ ...former, sessionState: { panes: [{ paneId: null, parked: true, main: true, sessionId: SESSION }] } } as unknown as Task);
			return { kind: "exited", elapsedMs: 1 } as never;
		});
		await finishTurn();
		expectPaneKept();
		expect(note()).toContain("Stopped the former main agent");
		expect(note()).not.toContain("Could not close");
	});

	it("closes the pane like an extra's when it is listed as one again after the quit wait", async () => {
		const demoted = { ...former, primaryChatId: null, sessionState: { panes: [{ paneId: "%9", main: true }, { paneId: PANE, main: false, sessionId: SESSION }] } } as unknown as Task;
		vi.mocked(waitForPanesToEmpty).mockImplementation(async () => {
			vi.mocked(data.getTask).mockResolvedValue(demoted);
			return { kind: "exited", elapsedMs: 1 } as never;
		});
		await finishTurn();
		expect(taskPanesHandlers.taskPaneAction).toHaveBeenCalledWith({ taskId: task.id, action: { kind: "close", paneId: PANE } });
		expect(stopFormerPrimary).not.toHaveBeenCalled();
	});

	it("refuses a main pane saved before the main flag once no chat holds the role", async () => {
		const legacy = { ...returned, sessionState: { panes: [{ paneId: PANE, sessionId: SESSION }, { paneId: "%9", main: false }] } } as unknown as Task;
		await expect(exitBindingRefusal(legacy, PANE, binding)).resolves.toMatch(/main agent now/);
	});

	it("does nothing more when the agent already left", async () => {
		vi.mocked(agentPidsUnder).mockReturnValue([]);
		await finishTurn();
		expect(stopFormerPrimary).not.toHaveBeenCalled();
		expectPaneKept();
		expect(note()).toContain("did not close the pane");
	});

	it("says so when the process cannot be stopped", async () => {
		vi.mocked(deliverPaneInput).mockResolvedValue({ status: "refused" } as never);
		vi.mocked(stopFormerPrimary).mockRejectedValue(new Error("Could not verify the terminal agent process."));
		await finishTurn();
		expectPaneKept();
		expect(note()).toContain("Stop it by hand");
	});

	it("is refused once the user gave the role back to the terminal", async () => {
		schedule(PANE, false);
		vi.mocked(data.getTask).mockResolvedValue(returned);
		await report("Stop");
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		expect(stopFormerPrimary).not.toHaveBeenCalled();
		expectPaneKept();
		expect(note()).toContain("main agent now");
	});

	it("is refused when the role returns while the quit is awaited", async () => {
		vi.mocked(waitForPanesToEmpty).mockImplementation(async () => {
			vi.mocked(data.getTask).mockResolvedValue(returned);
			return { kind: "timed-out", elapsedMs: 1, stillRunning: [PANE], evidence: "read" };
		});
		await finishTurn();
		expect(stopFormerPrimary).not.toHaveBeenCalled();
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

	it("holds a Stop that arrives with a prompt open until the prompt closes", async () => {
		schedule(PANE, true);
		openPrompt();
		await advance(10);
		await report("Stop");
		await advance(10_000);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		closePrompt();
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		expect(deliverPaneInput).toHaveBeenCalledTimes(1);
	});

	it("waits for the Stop when the prompt closes in the middle of a turn", async () => {
		await report("UserPromptSubmit");
		schedule(PANE, false);
		openPrompt();
		closePrompt();
		await advance(10_000);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		await report("Stop");
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		expect(deliverPaneInput).toHaveBeenCalledTimes(1);
	});

	it("does not sleep until the deadline when the prompt closes as the run gives up", async () => {
		let held: { mockRestore(): void } | undefined;
		vi.mocked(pinTaskPane).mockImplementationOnce(async () => {
			// Open for the run's last check only: closed again before the run reports back.
			held = vi.spyOn(agentPromptLedger, "isPromptOpen").mockReturnValueOnce(true);
			return { ok: true, incarnation: INCARNATION } as never;
		});
		await report("Stop");
		schedule(PANE, false);
		await advance(0);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS);
		expect(deliverPaneInput).toHaveBeenCalledTimes(1);
		held?.mockRestore();
	});

	it.each([
		["after Ctrl-C", QUIT.slice(0, 1), 0, "partial"],
		["before Enter", QUIT.slice(0, 2), EXIT_PROGRAM_INTERRUPT_GAP_MS, "partial"],
		["before Enter in a pane that confirms no write", QUIT.slice(0, 2), EXIT_PROGRAM_INTERRUPT_GAP_MS, "indeterminate"],
	] as const)("holds the rest of the quit command when a prompt opens %s, and types it all again once the prompt closes", async (_when, before, elapsed, held) => {
		const keys = typeByStage(held);
		await report("Stop");
		schedule(PANE, false);
		await advance(elapsed);
		openPrompt();
		await advance(10_000);
		expect(keys).toEqual(before);
		expect(taskPanesHandlers.taskPaneAction).not.toHaveBeenCalled();
		closePrompt();
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS + TYPING_MS);
		expect(keys).toEqual([...before, ...QUIT]);
		expect(taskPanesHandlers.taskPaneAction).toHaveBeenCalledTimes(1);
	});

	it("sends no Enter when a new user turn starts before it, and types again after that turn", async () => {
		const keys = typeByStage();
		await report("Stop");
		schedule(PANE, false);
		await advance(EXIT_PROGRAM_INTERRUPT_GAP_MS);
		await report("UserPromptSubmit");
		await advance(10_000);
		expect(keys).toEqual(QUIT.slice(0, 2));
		expect(taskPanesHandlers.taskPaneAction).not.toHaveBeenCalled();
		await report("Stop");
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS + TYPING_MS);
		expect(keys).toEqual([...QUIT.slice(0, 2), ...QUIT]);
	});

	it("sends no more keys after a task teardown between two stages", async () => {
		const keys = typeByStage();
		await report("Stop");
		schedule(PANE, false);
		await advance(0);
		forgetTaskExitState(task.id);
		await advance(10_000);
		expect(keys).toEqual(QUIT.slice(0, 1));
		expect(taskPanesHandlers.taskPaneAction).not.toHaveBeenCalled();
		expect(addNote).not.toHaveBeenCalled();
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

	it("quits a moment after typing that ended with no turn", async () => {
		await report("Stop");
		const giveUp = startTyping();
		schedule(PANE, false);
		await advance(10_000);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		giveUp();
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS - 10);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		await advance(10);
		expect(deliverPaneInput).toHaveBeenCalledTimes(1);
	});

	it("settles again when typing begins and ends inside the settle", async () => {
		schedule(PANE, false);
		await report("Stop");
		await advance(EXTRA_AGENT_EXIT_SETTLE_MS - 900);
		const pressEnter = startTyping();
		await advance(850);
		pressEnter();
		await advance(100);
		expect(deliverPaneInput).not.toHaveBeenCalled();
		await report("UserPromptSubmit");
		await advance(10_000);
		expect(deliverPaneInput).not.toHaveBeenCalled();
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
