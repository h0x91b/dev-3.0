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

import { wrapAgentMessage } from "../../shared/agent-message-envelope";
import { AGENT_MESSAGE_SPILL_THRESHOLD_BYTES, type Task } from "../../shared/types";
import { buildHandoffMessage, deliverLaunchHandoff, HANDOFF_SUBJECT } from "../agent-launch-handoff";
import { queueHarnessLaunchPrompt, takeLaunchPrompt } from "../harness-launch-prompt";
import { noteAgentExited, noteAgentLaunched, noteAgentSessionStarted, resetAgentSessionRecordsForTests } from "../agent-session-receipts";
import { markRecoveredLaunch, RECOVERED_LAUNCH_NOTE } from "../recovered-launch";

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

// The instruction the coordinator used to type by hand after every launch. If it
// falls out of the default note, every launcher silently goes back to doing that.
describe("buildHandoffMessage", () => {
	it("names the reports dir and asks for the path back, appending a launcher note under the default and ignoring a blank one", () => {
		const body = buildHandoffMessage("/tmp/wt/child-12/reports");
		expect(body).toContain("/tmp/wt/child-12/reports/");
		expect(body).toMatch(/as a FILE/);
		expect(body).toMatch(/absolute path/);
		expect(body).toMatch(/description is the brief/);

		// The child asks the user itself: a brief's "don't close it" must not leave a merged task parked.
		expect(body).toContain("Once it is reported and preserved, request completion yourself per your dev3 protocol, unless the user holds it.");

		const withNote = buildHandoffMessage("/tmp/wt/child-12/reports", "  Protocol: read orders/PROTOCOL.md  ");
		expect(withNote, "note keeps the default").toContain("absolute path");
		expect(withNote, "note is appended").toContain("Standing instructions from your launcher:\nProtocol: read orders/PROTOCOL.md");
		expect(withNote.indexOf("absolute path"), "note goes under the default").toBeLessThan(withNote.indexOf("Standing instructions"));

		expect(buildHandoffMessage("/r", "   \n "), "blank note is ignored").toBe(buildHandoffMessage("/r"));
	});

	// The default note must fit ONE pty read, envelope included. Over the threshold
	// it spills to a file, and the first thing a booting agent would hear is a
	// pointer to its own handoff — the very indirection this note exists to explain.
	it.each([false, true])("fits one pty read with a long path and a long sender title (launcher reads whole: %s)", (whole) => {
		const reportsDir = `/Users/someone/.dev3.0/worktrees/${"Users-someone-Desktop-src-shared-dev-3.0"}/2d6381a0/reports`;
		const wrapped = wrapAgentMessage(
			buildHandoffMessage(reportsDir, null, whole),
			{ taskId: "47205843-3a29-4693-97af-3ce852b5f898", seq: 1141, seqShared: false, title: "Coordinator — orchestrating the dev-3.0 board and its children", projectId: "p1" },
			"p1",
			HANDOFF_SUBJECT,
		);
		expect(Buffer.byteLength(wrapped)).toBeLessThanOrEqual(AGENT_MESSAGE_SPILL_THRESHOLD_BYTES);
	});

	// A dev3 conversation takes any message whole, so "a long one can lose its head" would be false there.
	it("gives a launcher that reads whole the durability reason instead of the lost-head one", () => {
		const body = buildHandoffMessage("/r", null, true);
		expect(body).toMatch(/as a FILE/);
		expect(body).toContain("the file outlives this session");
		expect(body).not.toContain("lose its head");
		expect(buildHandoffMessage("/r")).toContain("lose its head");
	});
});

describe("the reason the handoff gives follows where the child's replies land", () => {
	it.each([
		["a launching dev3 chat", { ...source, chatId: "6f0c2a1e-6c39-4c51-9d0e-0f3c7b1d2a44" }, null, true],
		["a launcher task running on dev3", source, { id: "parent", agentId: "builtin-dev3" }, true],
		["a proven terminal agent", { ...source, agent: { paneId: "%3" } }, { id: "parent", agentId: "builtin-dev3" }, false],
		["a terminal launcher task", source, { id: "parent", agentId: "claude" }, false],
		["an unresolvable launcher", source, null, false],
	])("%s", async (_name, from, launcher, whole) => {
		resolveTaskAcrossProjects.mockResolvedValue(launcher ? { project, task: launcher } : null);
		getTask.mockResolvedValue(liveTask());
		await deliverLaunchHandoff({ projectId: "p1", childTaskId: "child-1234", launchRunId: null, source: from as typeof source });
		expect(sendMessageImmediately.mock.calls[0]?.[1]).toBe(buildHandoffMessage("/tmp/wt/child-12/reports", undefined, whole as boolean));
	});
});

describe("deliverLaunchHandoff", () => {
	it("delivers the note once the child's agent pane is up", async () => {
		getTask.mockResolvedValue(liveTask());
		await expect(deliverLaunchHandoff({ projectId: "p1", childTaskId: "child-1234", launchRunId: null, source })).resolves.toBe(true);
		expect(sendMessageImmediately).toHaveBeenCalledWith(
			expect.objectContaining({ id: "child-1234" }),
			buildHandoffMessage("/tmp/wt/child-12/reports"),
			null,
			source,
			{ hold: false, subject: HANDOFF_SUBJECT },
		);
	});

	it("carries the launcher's handoff note into the delivered body", async () => {
		getTask.mockResolvedValue(liveTask());
		await deliverLaunchHandoff({ projectId: "p1", childTaskId: "child-1234", launchRunId: null, source, launcherNote: "Report to Seq 1141 only." });
		expect(sendMessageImmediately.mock.calls[0]?.[1]).toContain("Report to Seq 1141 only.");
	});

	// A held handoff would leave a freshly booted agent idle for the whole quiet
	// window while its launcher waits for a reply that cannot come.
	it("never holds the note — the child hears it at once", async () => {
		getTask.mockResolvedValue(liveTask());
		await deliverLaunchHandoff({ projectId: "p1", childTaskId: "child-1234", launchRunId: null, source });
		expect(sendMessageImmediately.mock.calls[0]?.[4]).toMatchObject({ hold: false });
	});

	it("gives up without sending when the child is already terminal", async () => {
		getTask.mockResolvedValue(liveTask({ status: "cancelled" }));
		await expect(deliverLaunchHandoff({ projectId: "p1", childTaskId: "child-1234", launchRunId: null, source })).resolves.toBe(false);
		expect(sendMessageImmediately).not.toHaveBeenCalled();
	});

	it("types nothing into a start that took back a kept folder: its agent waits for the user, the brief is not sent again", async () => {
		getTask.mockResolvedValue(liveTask());
		markRecoveredLaunch("child-1234", true);
		try {
			await expect(deliverLaunchHandoff({ projectId: "p1", childTaskId: "child-1234", launchRunId: null, source })).resolves.toBe(false);
			expect(sendMessageImmediately).not.toHaveBeenCalled();
			expect(pushCliToast).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("interrupted run") }));
		} finally {
			markRecoveredLaunch("child-1234", false);
		}
	});

	it("types nothing into a recovered start back in To Do that still lists a pane", async () => {
		getTask.mockResolvedValue(liveTask({ status: "todo" }));
		markRecoveredLaunch("child-1234", true);
		try {
			await expect(deliverLaunchHandoff({ projectId: "p1", childTaskId: "child-1234", launchRunId: null, source })).resolves.toBe(false);
			expect(sendMessageImmediately).not.toHaveBeenCalled();
			expect(pushCliToast).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("no agent is running") }));
		} finally {
			markRecoveredLaunch("child-1234", false);
		}
	});

	it("waits for the pane and toasts when it never comes up", async () => {
		getTask.mockResolvedValue(liveTask({ preparing: true }));
		let clock = 0;
		const result = await deliverLaunchHandoff({
			projectId: "p1",
			childTaskId: "child-1234",
			launchRunId: null,
			source,
			sleep: async () => { clock += 1_000; },
			now: () => clock,
		});
		expect(result).toBe(false);
		expect(sendMessageImmediately).not.toHaveBeenCalled();
		expect(pushCliToast).toHaveBeenCalledWith(expect.objectContaining({ level: "error" }));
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

	it("types nothing while the pane has no captured session: badges the card, then gives up with a toast", async () => {
		getTask.mockResolvedValue(agyTask(null));
		await expect(runWithClock()).resolves.toBe(false);

		expect(sendMessageImmediately).not.toHaveBeenCalled();
		expect(pushCliAttention).toHaveBeenCalledTimes(1);
		expect(pushCliAttention.mock.calls[0]![0]).toMatchObject({ taskId: "child-1234", reason: expect.stringContaining("has not finished starting") });
		expect(pushCliToast).toHaveBeenCalledWith(expect.objectContaining({ level: "error" }));
	});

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

	it("still delivers after the boot window if the session shows up late, badge included", async () => {
		getTask.mockResolvedValue(agyTask(null));
		const result = await runWithClock((elapsed) => {
			if (elapsed === 300_000) getTask.mockResolvedValue(agyTask("conv-1"));
		});
		expect(result).toBe(true);
		expect(pushCliAttention).toHaveBeenCalledTimes(1);
	});

	it("abandons the note when agy captured its session and exited before the poll: the pane is a bare shell", async () => {
		noteAgentLaunched("child-1234", "launch-1", { startReceipts: false });
		noteAgentExited("child-1234", "launch-1", 0);
		getTask.mockResolvedValue(agyTask("conv-1"));
		await expect(runWithClock()).resolves.toBe(false);
		expect(sendMessageImmediately).not.toHaveBeenCalled();
		expect(pushCliToast).toHaveBeenCalledWith(expect.objectContaining({ level: "error", message: expect.stringContaining("exited") }));
	});

	it("delivers while that launch is still alive", async () => {
		noteAgentLaunched("child-1234", "launch-1", { startReceipts: false });
		getTask.mockResolvedValue(agyTask("conv-1"));
		await expect(runWithClock()).resolves.toBe(true);
	});

	it("stops waiting for the capture when the launch exits meanwhile", async () => {
		noteAgentLaunched("child-1234", "launch-1", { startReceipts: false });
		getTask.mockResolvedValue(agyTask(null));
		const result = await runWithClock((elapsed) => {
			if (elapsed === 4_000) noteAgentExited("child-1234", "launch-1", 1);
		});
		expect(result).toBe(false);
		expect(sendMessageImmediately).not.toHaveBeenCalled();
	});

	it("abandons the note when the task is relaunched before the first agy reported: the relaunch brings its own", async () => {
		getTask.mockResolvedValue(agyTask(null));
		const result = await runWithClock((elapsed) => {
			if (elapsed === 5_000) getTask.mockResolvedValue(agyTask(null, { paneId: "%9" }));
			if (elapsed === 8_000) getTask.mockResolvedValue(agyTask("conv-new", { paneId: "%9" }));
		});

		expect(result).toBe(false);
		expect(sendMessageImmediately).not.toHaveBeenCalled();
		expect(pushCliToast).toHaveBeenCalledWith(expect.objectContaining({ level: "error", message: expect.stringContaining("restarted") }));
	});

	it("is not confused by the pane id still being unknown right after a launch", async () => {
		getTask.mockResolvedValue(agyTask(null, { paneId: null }));
		const result = await runWithClock((elapsed) => {
			if (elapsed === 3_000) getTask.mockResolvedValue(agyTask(null));
			if (elapsed === 6_000) getTask.mockResolvedValue(agyTask("conv-1"));
		});
		expect(result).toBe(true);
		expect(sendMessageImmediately.mock.calls[0]![2]).toEqual({ kind: "pane", paneId: "%4" });
	});

	it("resolves a wrapper through the family its pane records", async () => {
		getTask.mockResolvedValue(agyTask(null, { agentCmd: "ant", agentFamily: "agy" }));
		await expect(runWithClock()).resolves.toBe(false);
		expect(sendMessageImmediately).not.toHaveBeenCalled();
	});

	it("leaves another harness on the pane-exists rule: a Codex pane with no session id is typed into at once", async () => {
		getTask.mockResolvedValue(liveTask({ sessionState: { panes: [{ paneId: "%1", sessionId: null, agentCmd: "codex" }] } }));
		await expect(runWithClock()).resolves.toBe(true);
		expect(sendMessageImmediately.mock.calls[0]![2]).toBeNull();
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

	it("types nothing while the session has not started — badges the card, then gives up with a toast", async () => {
		await expect(runWithClock()).resolves.toBe(false);

		expect(sendMessageImmediately).not.toHaveBeenCalled();
		expect(pushCliAttention).toHaveBeenCalledTimes(1);
		expect(pushCliAttention.mock.calls[0]![0]).toMatchObject({ taskId: "child-1234", reason: expect.stringContaining("has not finished starting") });
		expect(pushCliToast).toHaveBeenCalledWith(expect.objectContaining({ level: "error" }));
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

	it("does not open for a receipt from another session — a previous run or a second agent", async () => {
		noteAgentSessionStarted("child-1234", "some-other-session", "%1");
		noteAgentSessionStarted("other-task", SESSION, "%1");
		await expect(runWithClock()).resolves.toBe(false);
		expect(sendMessageImmediately).not.toHaveBeenCalled();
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

	it("types nothing once the agent exited, even after its session had started", async () => {
		const result = await runWithClock((elapsed) => {
			if (elapsed === 3_000) {
				noteAgentSessionStarted("child-1234", SESSION, "%1");
				noteAgentExited("child-1234", SESSION, 0);
			}
		});
		expect(result).toBe(false);
		expect(sendMessageImmediately).not.toHaveBeenCalled();
	});

	it("abandons, with a toast, when the task is relaunched under a new session before the note lands", async () => {
		const result = await runWithClock((elapsed) => {
			if (elapsed === 10_000) {
				getTask.mockResolvedValue(liveTask({ sessionState: { panes: [{ paneId: "%2", sessionId: "relaunch", agentCmd: "claude" }] } }));
				noteAgentLaunched("child-1234", "relaunch", { startReceipts: true }, 10_000);
				noteAgentSessionStarted("child-1234", "relaunch", "%2", 10_000);
			}
		});
		expect(result).toBe(false);
		expect(sendMessageImmediately).not.toHaveBeenCalled();
		expect(pushCliToast.mock.calls[0]![0].message).toMatch(/restarted/);
	});

	it("gives a send that keeps failing after the receipt the ordinary budget, not the boot ceiling", async () => {
		noteAgentSessionStarted("child-1234", SESSION, "%1");
		sendMessageImmediately.mockRejectedValue(new Error("no live agent session"));
		let clock = 0;
		const result = await deliverLaunchHandoff({
			projectId: "p1", childTaskId: "child-1234", launchRunId: null, source,
			sleep: async (ms) => { clock += ms; },
			now: () => clock,
		});

		expect(result).toBe(false);
		expect(clock).toBeLessThanOrEqual(125_000);
	});

	it("keeps the pane-exists rule for a session nobody registered (other harnesses, older launches)", async () => {
		resetAgentSessionRecordsForTests();
		await expect(runWithClock()).resolves.toBe(true);
		expect(sendMessageImmediately.mock.calls[0]![2]).toBeNull();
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
		expect(opts).toEqual({ subject: "Launch of <seq:12> failed", origin: "dev3" });
		expect(pushCliToast).toHaveBeenCalledWith(expect.objectContaining({ level: "error", message: expect.stringContaining("exited") }));
	});

	// The launcher is usually a busy agent the user is typing into: its message queues like any other.
	it("leaves the launcher message at the default hold", async () => {
		noteAgentLaunched("child-1234", LAUNCH, { startReceipts: false }, 0);
		noteAgentExited("child-1234", LAUNCH, 2, 0);
		await run();
		expect(launcherCalls()[0]![4]).not.toHaveProperty("hold");
	});

	it("qualifies the task reference when the launcher is on another project", async () => {
		resolveTaskAcrossProjects.mockResolvedValue({ project: { id: "other-project" }, task: launcher });
		noteAgentLaunched("child-1234", LAUNCH, { startReceipts: false }, 0);
		noteAgentExited("child-1234", LAUNCH, 2, 0);
		await run();
		expect(launcherCalls()[0]![4].subject).toBe("Launch of <seq:p1/12> failed");
	});

	describe("for a variant task", () => {
		beforeEach(() => {
			getTask.mockResolvedValue({ ...codexTask(), variantIndex: 2 });
			noteAgentLaunched("child-1234", LAUNCH, { startReceipts: false }, 0);
			noteAgentExited("child-1234", LAUNCH, 2, 0);
		});

		it("names the variant while its seq is shared with a sibling", async () => {
			isSeqSharedOnBoard.mockResolvedValue(true);
			await run();
			expect(launcherCalls()[0]![4].subject).toBe("Launch of <seq:12> (variant 2) failed");
			expect(launcherCalls()[0]![1]).toContain("<seq:12> (variant 2)");
		});

		it("keeps the plain ref once the survivor is the only task on its seq", async () => {
			isSeqSharedOnBoard.mockResolvedValue(false);
			await run();
			expect(launcherCalls()[0]![4].subject).toBe("Launch of <seq:12> failed");
		});
	});

	it("types into a live launch only after the settle window, with no pane to aim at", async () => {
		noteAgentLaunched("child-1234", LAUNCH, { startReceipts: false }, 0);
		await expect(run()).resolves.toBe(true);
		expect(handoffCalls()).toHaveLength(1);
		expect(sentAt).toEqual([5_000]);
		expect(handoffCalls()[0]![2]).toBeNull();
		expect(launcherCalls()).toHaveLength(0);
	});

	it("aims at the main agent, never at a pane a stray receipt named", async () => {
		noteAgentLaunched("child-1234", LAUNCH, { startReceipts: false }, 0);
		noteAgentSessionStarted("child-1234", LAUNCH, "%9", 100);
		await expect(run()).resolves.toBe(true);
		expect(handoffCalls()[0]![2]).toBeNull();
	});

	it("does not type if the agent dies inside the settle window", async () => {
		noteAgentLaunched("child-1234", LAUNCH, { startReceipts: false }, 0);
		const result = await run((elapsed) => {
			if (elapsed === 4_000) noteAgentExited("child-1234", LAUNCH, 1, 4_000);
		});
		expect(result).toBe(false);
		expect(handoffCalls()).toHaveLength(0);
		expect(launcherCalls()).toHaveLength(1);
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

	it("keeps today's rule when no launch was ever recorded: types at once, tells nobody", async () => {
		await expect(run()).resolves.toBe(true);
		expect(sentAt).toEqual([0]);
		expect(handoffCalls()[0]![2]).toBeNull();
		expect(launcherCalls()).toHaveLength(0);
	});

	it("messages the launcher when a fresh Claude launch exits before its SessionStart", async () => {
		const SESSION = "11111111-2222-4333-8444-555555555555";
		getTask.mockResolvedValue(liveTask({ seq: 12, sessionState: { panes: [{ paneId: "%1", sessionId: SESSION, agentCmd: "claude" }] } }));
		noteAgentLaunched("child-1234", SESSION, { startReceipts: true }, 0);
		await run((elapsed) => {
			if (elapsed === 2_000) noteAgentExited("child-1234", SESSION, 1, 2_000);
		});
		expect(handoffCalls()).toHaveLength(0);
		expect(launcherCalls()).toHaveLength(1);
		expect(launcherCalls()[0]![1]).toContain("code 1");
	});

	it("messages the launcher when the agent never becomes ready", async () => {
		getTask.mockResolvedValue(liveTask({ seq: 12, preparing: true }));
		await expect(run()).resolves.toBe(false);
		expect(launcherCalls()).toHaveLength(1);
		expect(launcherCalls()[0]![1]).toContain("never became ready");
	});

	it("stays silent towards the launcher when the child itself was completed or cancelled", async () => {
		getTask.mockResolvedValue(liveTask({ status: "cancelled" }));
		await expect(run()).resolves.toBe(false);
		expect(sendMessageImmediately).not.toHaveBeenCalled();
	});

	it("still toasts and returns false when the launcher cannot be messaged", async () => {
		noteAgentLaunched("child-1234", LAUNCH, { startReceipts: false }, 0);
		noteAgentExited("child-1234", LAUNCH, 2, 0);
		sendMessageImmediately.mockRejectedValue(new Error("Cannot send a message to a completed or cancelled task"));
		await expect(run()).resolves.toBe(false);
		expect(pushCliToast).toHaveBeenCalledTimes(1);
	});

	it("skips the message when the launching task is gone", async () => {
		resolveTaskAcrossProjects.mockResolvedValue(null);
		noteAgentLaunched("child-1234", LAUNCH, { startReceipts: false }, 0);
		noteAgentExited("child-1234", LAUNCH, 2, 0);
		await expect(run()).resolves.toBe(false);
		expect(sendMessageImmediately).not.toHaveBeenCalled();
		expect(pushCliToast).toHaveBeenCalledTimes(1);
	});
});

// A Claude resume sends no SessionStart (the hook matcher excludes it), so it is registered under a
// launch id per invocation without start receipts and typed into after the settle window.
describe("deliverLaunchHandoff — a Claude resume", () => {
	const CONVERSATION = "99999999-2222-4333-8444-555555555555";
	const resumedTask = () => liveTask({ seq: 12, sessionState: { panes: [{ paneId: "%1", sessionId: CONVERSATION, agentCmd: "claude" }] } });
	const launcher = { id: "parent", seq: 7, status: "in-progress" };

	let clock = 0;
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
		getTask.mockResolvedValue(resumedTask());
		resolveTaskAcrossProjects.mockResolvedValue({ project, task: launcher });
		sendMessageImmediately.mockImplementation(async () => {
			sentAt.push(clock);
			return { status: "delivered", spilledPath: null };
		});
	});

	it("types into the main agent after the settle window, whatever an earlier run of the same conversation left behind", async () => {
		noteAgentLaunched("child-1234", CONVERSATION, { startReceipts: true }, 0);
		noteAgentSessionStarted("child-1234", CONVERSATION, "%old", 100);
		noteAgentExited("child-1234", CONVERSATION, 0, 200);
		noteAgentLaunched("child-1234", "resume-launch-1", { startReceipts: false }, 1_000);
		clock = 1_000;

		await expect(run()).resolves.toBe(true);
		expect(sentAt).toEqual([6_000]);
		expect(handoffCalls()[0]![2]).toBeNull();
		expect(launcherCalls()).toHaveLength(0);
	});

	it("abandons, and tells the launcher, when the resume exits inside the settle window", async () => {
		noteAgentLaunched("child-1234", "resume-launch-1", { startReceipts: false }, 0);
		await expect(run((elapsed) => {
			if (elapsed === 2_000) noteAgentExited("child-1234", "resume-launch-1", 2, 2_000);
		})).resolves.toBe(false);
		expect(handoffCalls()).toHaveLength(0);
		expect(launcherCalls()).toHaveLength(1);
		expect(launcherCalls()[0]![1]).toContain("code 2");
	});

	// The same conversation resumed again gets a new launch id, even in the very same millisecond.
	it("abandons as restarted when the task is resumed again under the same conversation", async () => {
		noteAgentLaunched("child-1234", "resume-launch-1", { startReceipts: false }, 0);
		const result = await run((elapsed) => {
			if (elapsed === 3_000) noteAgentLaunched("child-1234", "resume-launch-2", { startReceipts: false }, 0);
		});
		expect(result).toBe(false);
		expect(handoffCalls()).toHaveLength(0);
		expect(launcherCalls()[0]![1]).toContain("restarted");
	});
});

// A launch that ran no agent parks the task's panes or leaves none. Whatever the receipts say, nothing can take the note.
describe("deliverLaunchHandoff — a launch that ran no agent", () => {
	const launcher = { id: "parent", seq: 7, status: "in-progress" };
	const parkedTask = (agentCmd = "claude") =>
		liveTask({ seq: 12, sessionState: { panes: [{ paneId: null, parked: true, sessionId: "conv-1", agentCmd }] } });

	beforeEach(() => {
		resolveTaskAcrossProjects.mockResolvedValue({ project, task: launcher });
	});

	function run() {
		let clock = 0;
		return deliverLaunchHandoff({ projectId: "p1", childTaskId: "child-1234", launchRunId: null, source, sleep: async (ms) => { clock += ms; }, now: () => clock });
	}

	it.each([
		["with no launch record (an app restart)", () => {}],
		["with a live-looking launch record", () => noteAgentLaunched("child-1234", "old-launch", { startReceipts: false }, 0)],
	])("types nothing and tells the launcher, %s", async (_, arrange) => {
		arrange();
		getTask.mockResolvedValue(parkedTask());
		await expect(run()).resolves.toBe(false);
		expect(sendMessageImmediately).toHaveBeenCalledTimes(1);
		const [, text, , , opts] = sendMessageImmediately.mock.calls[0]!;
		expect(opts.subject).toBe("Launch of <seq:12> failed");
		expect(text).toContain("no agent is running");
		expect(pushCliToast).toHaveBeenCalledWith(expect.objectContaining({ level: "error", message: expect.stringContaining("no agent is running") }));
	});

	it("abandons at once when nothing is saved for the task, as after a reopen that fell back to a shell", async () => {
		getTask.mockResolvedValue(liveTask({ seq: 12, sessionState: undefined }));
		await expect(run()).resolves.toBe(false);
		expect(sendMessageImmediately).toHaveBeenCalledTimes(1);
		const [, text, , , opts] = sendMessageImmediately.mock.calls[0]!;
		expect(opts.subject).toBe("Launch of <seq:12> failed");
		expect(text).toContain("no agent is running");
		expect(getTask).toHaveBeenCalledTimes(1);
	});

	it("covers an agy pane too, which would otherwise type into the shell on its saved session id", async () => {
		getTask.mockResolvedValue(parkedTask("agy"));
		await expect(run()).resolves.toBe(false);
		expect(sendMessageImmediately.mock.calls.every((call) => call[4]?.subject !== HANDOFF_SUBJECT)).toBe(true);
	});
});

// A dev3 variant (Own Harness) runs a conversation, not a pane: its note joins the inbox after the start queued its description.
describe("deliverLaunchHandoff — a dev3 variant", () => {
	const launcher = { id: "parent", seq: 7, status: "in-progress" };
	const RUN = "run-1";
	const MAX_WAIT_MS = 120_000;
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

	it("sends after a fast launch whose description was recorded before the first poll", async () => {
		await settle();
		const seen = script(() => prepared());
		await expect(run()).resolves.toBe(true);
		expect(seen.polls()).toBe(1);
		expect(handoffCalls()).toHaveLength(1);
	});

	it("holds the note while the description is pending, even if the task was never seen preparing", async () => {
		const seen = script(() => prepared(), { 6: () => settle() });
		await expect(run()).resolves.toBe(true);
		expect(seen.polls()).toBe(6);
		expect(seen.handoffsSeenAtPoll.every((n) => n === 0)).toBe(true);
		expect(handoffCalls()).toHaveLength(1);
	});

	it("sends when the start has no description to queue, as on a reopen from Completed", async () => {
		await settle(RUN, false);
		script(() => prepared());
		await expect(run()).resolves.toBe(true);
		expect(enqueueHarnessPrompt).not.toHaveBeenCalled();
		expect(handoffCalls()).toHaveLength(1);
	});

	it("sends when not preparing if the caller gave no run id", async () => {
		const seen = script((poll) => (poll <= 2 ? preparingRun(RUN) : prepared()));
		await expect(run({ launchRunId: null })).resolves.toBe(true);
		expect(seen.polls()).toBe(3);
		expect(handoffCalls()).toHaveLength(1);
	});

	it("holds the note back and tells the launcher when the description could not be queued", async () => {
		enqueueHarnessPrompt.mockRejectedValue(new Error("too long"));
		await settle();
		script(() => prepared());
		await expect(run()).resolves.toBe(false);
		expect(handoffCalls()).toHaveLength(0);
		await vi.waitFor(() => expect(applyHarnessTurnChange).toHaveBeenCalledTimes(1));
		expect(launcherCalls()).toHaveLength(1);
		expect(launcherCalls()[0]![1]).toContain("description could not be sent");
		expect(pushCliToast).toHaveBeenCalledWith(expect.objectContaining({ level: "error", message: expect.stringContaining("description could not be sent") }));
	});

	it("waits through a preparation longer than the ordinary ceiling, as a setup script may run that long", async () => {
		const seen = script((poll) => (poll <= 31 * 60 ? preparingRun(RUN) : prepared()), { [31 * 60 + 1]: () => settle() });
		await expect(run()).resolves.toBe(true);
		expect(seen.polls()).toBe(31 * 60 + 1);
		expect(handoffCalls()).toHaveLength(1);
		expect(pushCliToast).not.toHaveBeenCalled();
		expect(pushCliAttention).not.toHaveBeenCalled();
	});

	it("gives up on a preparation stuck past the setup timeout plus the boot window, and not before", async () => {
		const seen = script(() => preparingRun(RUN));
		await expect(run()).resolves.toBe(false);
		// Poll N reads at (N - 1) s: the last poll in the loop is the one at 32 min - 1 s.
		expect(seen.polls()).toBeGreaterThanOrEqual(32 * 60);
		expect(seen.polls()).toBeLessThanOrEqual(32 * 60 + 1);
		expect(handoffCalls()).toHaveLength(0);
		expect(launcherCalls()[0]![1]).toContain("was not delivered");
		expect(pushCliToast).toHaveBeenCalledWith(expect.objectContaining({ level: "error" }));
	});

	it("abandons as never ready when no description outcome shows up within the boot window after preparing", async () => {
		const seen = script(() => prepared());
		await expect(run()).resolves.toBe(false);
		expect(seen.polls()).toBeGreaterThanOrEqual(MAX_WAIT_MS / 1_000);
		expect(seen.polls()).toBeLessThanOrEqual(MAX_WAIT_MS / 1_000 + 2);
		expect(handoffCalls()).toHaveLength(0);
		expect(launcherCalls()[0]![1]).toContain("was not delivered");
	});

	it("abandons as restarted when a retry puts the task into a different preparation run", async () => {
		const seen = script((poll) => preparingRun(poll === 1 ? RUN : "run-2"));
		await expect(run()).resolves.toBe(false);
		expect(seen.polls()).toBe(2);
		expect(handoffCalls()).toHaveLength(0);
		expect(launcherCalls()).toHaveLength(1);
		expect(launcherCalls()[0]![1]).toContain("was restarted");
	});

	it("keeps the run binding after the outcome was taken: a retried send still abandons as restarted", async () => {
		await settle();
		sendMessageImmediately.mockImplementation(async (_task, _body, _target, _source, opts) => {
			if (opts.subject !== HANDOFF_SUBJECT) return { status: "delivered", spilledPath: null };
			throw new Error("inbox unavailable");
		});
		const seen = script((poll) => (poll === 1 ? prepared() : preparingRun("run-2")));
		await expect(run()).resolves.toBe(false);
		expect(seen.polls()).toBe(2);
		expect(handoffCalls()).toHaveLength(1);
		expect(launcherCalls()).toHaveLength(1);
		expect(launcherCalls()[0]![1]).toContain("was restarted");
	});

	it("abandons as never ready when the send keeps failing, not as no agent", async () => {
		await settle();
		script(() => prepared());
		sendMessageImmediately.mockImplementation(async (_task, _body, _target, _source, opts) => {
			if (opts.subject === HANDOFF_SUBJECT) throw new Error("inbox unavailable");
			return { status: "delivered", spilledPath: null };
		});
		await expect(run()).resolves.toBe(false);
		expect(handoffCalls().length).toBeGreaterThan(1);
		expect(launcherCalls()).toHaveLength(1);
		expect(launcherCalls()[0]![1]).toContain("never became ready");
		expect(pushCliToast).toHaveBeenCalledTimes(1);
	});

	it("stays silent when the task is being torn down", async () => {
		getTask.mockResolvedValue(dev3Task({ runtimeState: { runtime: "tearing-down" } }));
		await expect(run()).resolves.toBe(false);
		expect(getTask).toHaveBeenCalledTimes(1);
		expect(sendMessageImmediately).not.toHaveBeenCalled();
		expect(pushCliToast).not.toHaveBeenCalled();
		expect(pushCliAttention).not.toHaveBeenCalled();
	});

	it("abandons at once as no agent when failed preparation put the task back in To Do, and a relaunch delivers on its own", async () => {
		getTask.mockResolvedValue(dev3Task({ status: "todo" }));
		await expect(run()).resolves.toBe(false);
		expect(getTask).toHaveBeenCalledTimes(1);
		expect(handoffCalls()).toHaveLength(0);
		expect(launcherCalls()).toHaveLength(1);
		expect(launcherCalls()[0]![1]).toContain("no agent is running");

		await settle("run-2");
		script(() => prepared());
		await expect(run({ launchRunId: "run-2" })).resolves.toBe(true);
		expect(handoffCalls()).toHaveLength(1);
	});

	it("abandons as recovered on a taken-back folder: only the recovery note, no assignment again, no handoff", async () => {
		markRecoveredLaunch("child-1234", true);
		try {
			const recover = () => queueHarnessLaunchPrompt(dev3Task({ description: RECOVERED_LAUNCH_NOTE }) as unknown as Task, { runId: RUN, withDescription: true });
			script((poll) => (poll <= 2 ? preparingRun(RUN) : prepared()), { 3: recover });
			await expect(run()).resolves.toBe(false);
		} finally {
			markRecoveredLaunch("child-1234", false);
		}
		expect(enqueueHarnessPrompt).toHaveBeenCalledTimes(1);
		expect(enqueueHarnessPrompt).toHaveBeenCalledWith(expect.objectContaining({ description: RECOVERED_LAUNCH_NOTE }), RECOVERED_LAUNCH_NOTE, { first: true });
		expect(takeLaunchPrompt(RUN)).toBe("queued");
		expect(handoffCalls()).toHaveLength(0);
		expect(launcherCalls()).toHaveLength(1);
		expect(launcherCalls()[0]?.[1]).toContain("so the handoff note was not delivered and its assignment was not sent again");
		expect(pushCliToast).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("interrupted run") }));
	});

	it("reports no agent, not a recovery, when a recovered start went back to To Do", async () => {
		markRecoveredLaunch("child-1234", true);
		try {
			script((poll) => (poll <= 2 ? preparingRun(RUN) : dev3Task({ status: "todo" })));
			await expect(run()).resolves.toBe(false);
		} finally {
			markRecoveredLaunch("child-1234", false);
		}
		expect(handoffCalls()).toHaveLength(0);
		expect(pushCliToast).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("no agent is running") }));
	});
});
