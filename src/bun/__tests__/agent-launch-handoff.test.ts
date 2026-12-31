import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

const getProject = vi.fn();
const getTask = vi.fn();
vi.mock("../data", () => ({
	getProject: (...args: unknown[]) => getProject(...args),
	getTask: (...args: unknown[]) => getTask(...args),
}));

const sendMessageImmediately = vi.fn();
vi.mock("../scheduled-message-scheduler", () => ({
	sendMessageImmediately: (...args: unknown[]) => sendMessageImmediately(...args),
}));

const resolveTaskAcrossProjects = vi.fn();
const isSeqSharedOnBoard = vi.fn();
vi.mock("../cli-socket/task-resolution", () => ({
	resolveTaskAcrossProjects: (...args: unknown[]) => resolveTaskAcrossProjects(...args),
	isSeqSharedOnBoard: (...args: unknown[]) => isSeqSharedOnBoard(...args),
}));

const pushCliToast = vi.fn();
const pushCliAttention = vi.fn();
vi.mock("../rpc-handlers", () => ({
	pushCliToast: (...args: unknown[]) => pushCliToast(...args),
	pushCliAttention: (...args: unknown[]) => pushCliAttention(...args),
}));

const enqueueHarnessPrompt = vi.fn();
vi.mock("../rpc-handlers/harness-conversation", () => ({
	enqueueHarnessPrompt: (...args: unknown[]) => enqueueHarnessPrompt(...args),
}));

const applyHarnessTurnChange = vi.fn();
vi.mock("../harness-turn-status", () => ({
	applyHarnessTurnChange: (...args: unknown[]) => applyHarnessTurnChange(...args),
}));

vi.mock("../git", () => ({
	taskDir: (_project: unknown, task: { id: string }) => `/tmp/wt/${task.id.slice(0, 8)}`,
}));

import { parseArgs } from "../../cli/args";
import { type Task } from "../../shared/types";
import { buildHandoffMessage, deliverLaunchHandoff, HANDOFF_SUBJECT } from "../agent-launch-handoff";
import { queueHarnessLaunchPrompt, takeLaunchPrompt } from "../harness-launch-prompt";
import { noteAgentExited, noteAgentLaunched, noteAgentSessionStarted, resetAgentSessionRecordsForTests } from "../agent-session-receipts";

const project = { id: "p1", path: "/tmp/proj" };
const source = { taskId: "parent", seq: 7, title: "Parent" };

function liveTask(overrides: Record<string, unknown> = {}) {
	return {
		id: "child-1234",
		status: "in-progress",
		preparing: false,
		sessionState: { panes: [{ paneId: "%1" }] },
		...overrides,
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	resetAgentSessionRecordsForTests();
	getProject.mockResolvedValue(project);
	resolveTaskAcrossProjects.mockResolvedValue(null);
	enqueueHarnessPrompt.mockResolvedValue(undefined);
	applyHarnessTurnChange.mockResolvedValue(undefined);
	sendMessageImmediately.mockResolvedValue({ status: "delivered", spilledPath: null });
});

describe("deliverLaunchHandoff", () => {
	it("delivers the note once the child's agent pane is up", async () => {
		getTask.mockResolvedValue(liveTask());
		await expect(deliverLaunchHandoff({ projectId: "p1", childTaskId: "child-1234", launchRunId: null, source })).resolves.toBe(true);
		expect(sendMessageImmediately).toHaveBeenCalledWith(
			expect.objectContaining({ id: "child-1234" }),
			buildHandoffMessage({}, "/tmp/wt/child-12/reports"),
			null,
			source,
			{ hold: false, subject: HANDOFF_SUBJECT },
		);
	});

	it("directs only an opted-in, non-manual child to bypass approval for its own task", async () => {
		async function forcedMoves(overrides: Partial<Task>) {
			getTask.mockResolvedValue(liveTask(overrides));
			await expect(deliverLaunchHandoff({ projectId: "p1", childTaskId: "child-1234", launchRunId: null, source })).resolves.toBe(true);
			const body: string = sendMessageImmediately.mock.lastCall![1];
			return Array.from(body.matchAll(/`dev3 task move ([^`]+)`/g), ([, args]) => parseArgs(args.split(/\s+/), "task").flags)
				.filter((flags) => flags.force);
		}
		expect(await forcedMoves({ taskType: "pr-review", selfCompletion: true })).toEqual([{ status: "completed", force: "true" }]);
		expect(await forcedMoves({ selfCompletion: true, manualCompletion: true })).toEqual([]);
		expect(await forcedMoves({})).toEqual([]);
	});

	it("gives up without sending when the child is already terminal", async () => {
		getTask.mockResolvedValue(liveTask({ status: "cancelled" }));
		await expect(deliverLaunchHandoff({ projectId: "p1", childTaskId: "child-1234", launchRunId: null, source })).resolves.toBe(false);
		expect(sendMessageImmediately).not.toHaveBeenCalled();
	});
});

// #2034: a Claude session this app launched is typed into only after it says it
// is past its startup dialogs — the trust prompt's default is "No, exit".
describe("deliverLaunchHandoff — a launched agy session", () => {
	const agyTask = (sessionId: string | null, extra: Record<string, unknown> = {}) =>
		liveTask({ sessionState: { panes: [{ paneId: "%4", sessionId, agentCmd: "agy", ...extra }] } });

	function runWithClock(onTick: (elapsedMs: number) => void = () => {}) {
		let clock = 0;
		return deliverLaunchHandoff({
			projectId: "p1",
			childTaskId: "child-1234",
			launchRunId: null,
			source,
			sleep: async (ms) => {
				clock += ms;
				onTick(clock);
			},
			now: () => clock,
		});
	}

	it("types into that pane once its SessionStart hook has captured the conversation id", async () => {
		getTask.mockResolvedValue(agyTask(null));
		const result = await runWithClock((elapsed) => {
			if (elapsed === 8_000) getTask.mockResolvedValue(agyTask("conv-1"));
		});

		expect(result).toBe(true);
		expect(sendMessageImmediately).toHaveBeenCalledTimes(1);
		expect(sendMessageImmediately.mock.calls[0]![2]).toEqual({ kind: "pane", paneId: "%4" });
		expect(pushCliAttention).not.toHaveBeenCalled();
	});
});

describe("deliverLaunchHandoff — a launched Claude session", () => {
	const SESSION = "11111111-2222-4333-8444-555555555555";
	const claudeTask = () => liveTask({ sessionState: { panes: [{ paneId: "%1", sessionId: SESSION, agentCmd: "claude" }] } });

	/** Runs the handoff on a fake clock; `onTick` may change the world between polls. */
	function runWithClock(onTick: (elapsedMs: number) => void = () => {}) {
		let clock = 0;
		return deliverLaunchHandoff({
			projectId: "p1",
			childTaskId: "child-1234",
			launchRunId: null,
			source,
			sleep: async (ms) => {
				clock += ms;
				onTick(clock);
			},
			now: () => clock,
		});
	}

	beforeEach(() => {
		getTask.mockResolvedValue(claudeTask());
		noteAgentLaunched("child-1234", SESSION, { startReceipts: true }, 0);
	});

	it("delivers once, into the pane the SessionStart receipt came from, after a human-length wait", async () => {
		const result = await runWithClock((elapsed) => {
			if (elapsed === 300_000) noteAgentSessionStarted("child-1234", SESSION, "%9");
		});

		expect(result).toBe(true);
		expect(sendMessageImmediately).toHaveBeenCalledTimes(1);
		expect(sendMessageImmediately.mock.calls[0]![2]).toEqual({ kind: "pane", paneId: "%9" });
		expect(pushCliAttention).toHaveBeenCalledTimes(1);
	});

	it("stops at once when the agent exits before its session started (trust declined)", async () => {
		const result = await runWithClock((elapsed) => {
			if (elapsed === 5_000) noteAgentExited("child-1234", SESSION, 1);
		});

		expect(result).toBe(false);
		expect(sendMessageImmediately).not.toHaveBeenCalled();
		expect(pushCliToast).toHaveBeenCalledTimes(1);
		expect(pushCliToast.mock.calls[0]![0].message).toMatch(/exited before/);
	});
});

// A launched agent that dies at start leaves a bare shell in the pane. The note must never be
// typed into it, and the launching agent must hear that its launch failed.
describe("deliverLaunchHandoff — a launch without start receipts (Codex style)", () => {
	const LAUNCH = "random-launch-id";
	const codexTask = () => liveTask({ seq: 12, sessionState: { panes: [{ paneId: "%1", sessionId: "thread-1", agentCmd: "codex" }] } });
	const launcher = { id: "parent", seq: 7, status: "in-progress" };

	let clock = 0;
	/** Clock at each send, so a test can say WHEN the note was typed. */
	let sentAt: number[] = [];

	function run(onTick: (elapsedMs: number) => void = () => {}) {
		return deliverLaunchHandoff({
			projectId: "p1",
			childTaskId: "child-1234",
			launchRunId: null,
			source,
			sleep: async (ms) => {
				clock += ms;
				onTick(clock);
			},
			now: () => clock,
		});
	}
	const handoffCalls = () => sendMessageImmediately.mock.calls.filter((call) => call[4]?.subject === HANDOFF_SUBJECT);
	const launcherCalls = () => sendMessageImmediately.mock.calls.filter((call) => call[4]?.subject !== HANDOFF_SUBJECT);

	beforeEach(() => {
		clock = 0;
		sentAt = [];
		getTask.mockResolvedValue(codexTask());
		resolveTaskAcrossProjects.mockResolvedValue({ project, task: launcher });
		sendMessageImmediately.mockImplementation(async () => {
			sentAt.push(clock);
			return { status: "delivered", spilledPath: null };
		});
	});

	it("types nothing when the wrapper exits with code 2 right after the start, and tells the launcher once", async () => {
		noteAgentLaunched("child-1234", LAUNCH, { startReceipts: false }, 0);
		const result = await run((elapsed) => {
			if (elapsed === 1_000) noteAgentExited("child-1234", LAUNCH, 2, 1_000);
		});

		expect(result).toBe(false);
		expect(handoffCalls()).toHaveLength(0);
		expect(launcherCalls()).toHaveLength(1);
		const [task, text, target, from, opts] = launcherCalls()[0]!;
		expect(task).toBe(launcher);
		expect(text).toContain("code 2");
		expect(text).toContain("<seq:12>");
		expect([target, from]).toEqual([null, null]);
		expect(opts).toEqual({ subject: "Launch of <seq:12> failed", origin: "dev3", afterTurn: {} });
		expect(pushCliToast).toHaveBeenCalledWith(expect.objectContaining({ level: "error", message: expect.stringContaining("exited") }));
	});

	it("abandons, and tells the launcher, when a newer launch replaces the one it waited for", async () => {
		noteAgentLaunched("child-1234", LAUNCH, { startReceipts: false }, 0);
		const result = await run((elapsed) => {
			if (elapsed === 2_000) noteAgentLaunched("child-1234", "newer-launch", { startReceipts: false }, 2_000);
		});
		expect(result).toBe(false);
		expect(handoffCalls()).toHaveLength(0);
		expect(launcherCalls()[0]![1]).toContain("restarted");
	});
});

// A dev3 variant (Own Harness) runs a conversation, not a pane: its note joins the inbox after the start queued its description.
describe("deliverLaunchHandoff — a dev3 variant", () => {
	const launcher = { id: "parent", seq: 7, status: "in-progress" };
	const RUN = "run-1";
	const dev3Task = (overrides: Record<string, unknown> = {}) =>
		liveTask({ seq: 12, agentId: "builtin-dev3", description: "Do it", sessionState: undefined, ...overrides });
	const preparingRun = (runId: string) => dev3Task({ preparing: true, runtimeState: { runtime: "preparing", runId } });
	const prepared = () => dev3Task({ runtimeState: { runtime: "running" } });
	const handoffCalls = () => sendMessageImmediately.mock.calls.filter((call) => call[4]?.subject === HANDOFF_SUBJECT);
	const launcherCalls = () => sendMessageImmediately.mock.calls.filter((call) => call[4]?.subject === "Launch of <seq:12> failed");
	const settle = (runId = RUN, withDescription = true) => queueHarnessLaunchPrompt(dev3Task() as unknown as Task, { runId, withDescription });

	beforeEach(() => {
		resolveTaskAcrossProjects.mockResolvedValue({ project, task: launcher });
		takeLaunchPrompt(RUN);
	});

	function run(extra: { launchRunId?: string | null } = {}) {
		let clock = 0;
		return deliverLaunchHandoff({
			projectId: "p1",
			childTaskId: "child-1234",
			source,
			launchRunId: RUN,
			...extra,
			sleep: async (ms) => { clock += ms; },
			now: () => clock,
		});
	}

	/** `phase(poll)` is what poll N (1-based) reads; `before[N]` runs just before it. Returns what each poll saw. */
	function script(phase: (poll: number) => unknown, before: Record<number, () => Promise<void>> = {}) {
		const handoffsSeenAtPoll: number[] = [];
		let polls = 0;
		getTask.mockImplementation(async () => {
			polls += 1;
			handoffsSeenAtPoll.push(handoffCalls().length);
			await before[polls]?.();
			return phase(polls);
		});
		return { polls: () => polls, handoffsSeenAtPoll };
	}

	it("sends once, with no pane target, after the description recorded while the task was preparing", async () => {
		const seen = script((poll) => (poll <= 2 ? preparingRun(RUN) : prepared()), { 3: () => settle() });
		await expect(run()).resolves.toBe(true);
		expect(seen.polls()).toBe(3);
		expect(enqueueHarnessPrompt).toHaveBeenCalledTimes(1);
		expect(sendMessageImmediately).toHaveBeenCalledTimes(1);
		expect(sendMessageImmediately).toHaveBeenCalledWith(
			expect.objectContaining({ id: "child-1234" }),
			expect.any(String),
			null,
			source,
			{ hold: false, subject: HANDOFF_SUBJECT },
		);
		expect(launcherCalls()).toHaveLength(0);
		expect(pushCliToast).not.toHaveBeenCalled();
		expect(pushCliAttention).not.toHaveBeenCalled();
	});
});
