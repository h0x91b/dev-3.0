import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../../shared/types";
import { noteAgentExited, noteAgentLaunched, resetAgentSessionRecordsForTests } from "../../agent-session-receipts";

vi.mock("../../rpc-handlers", () => ({ pushCliAttention: vi.fn(), pushCliToast: vi.fn() }));
vi.mock("../../data", () => ({ getProject: vi.fn(async (id: string) => ({ id })), getTask: vi.fn() }));
vi.mock("../../agent-exit-probe", () => ({ isAgentExitCandidate: vi.fn(() => true) }));
vi.mock("../../agent-loss-live", () => ({ agentLoss: { notice: vi.fn(), beginResume: vi.fn(), finishResume: vi.fn(), dismiss: vi.fn() } }));
vi.mock("../tmux-pty/resume", () => ({ resumeTaskSession: vi.fn() }));
vi.mock("../restore-summary", () => ({ pushRestoreSummary: vi.fn() }));
vi.mock("../../scheduled-message-scheduler", () => ({ sendMessageImmediately: vi.fn(async () => ({})) }));

import { agentLoss } from "../../agent-loss-live";
import { isAgentExitCandidate } from "../../agent-exit-probe";
import * as data from "../../data";
import { sendMessageImmediately } from "../../scheduled-message-scheduler";
import { agentLossHandlers, CONTINUE_NOTE, deliverContinueNote } from "../agent-loss";
import { pushRestoreSummary } from "../restore-summary";
import { resumeTaskSession } from "../tmux-pty/resume";

const lost = (taskId: string, midTurn: boolean) => ({ taskId, projectId: "p", seqLabel: taskId, coordinator: false, midTurn, exitCode: 143, terminalGone: true, at: 0 });
const target = { taskId: "t1", projectId: "p" };

beforeEach(() => {
	vi.clearAllMocks();
	resetAgentSessionRecordsForTests();
	vi.mocked(isAgentExitCandidate).mockReturnValue(true);
	vi.mocked(data.getTask).mockImplementation(async (_project, id) => ({ id, projectId: "p" }) as Task);
	vi.mocked(resumeTaskSession).mockImplementation(async (id) => {
		noteAgentLaunched(id, `launch-${id}`, { startReceipts: false }, Date.now() - 60_000);
		return { kind: "resumed", url: "", result: { panes: [{ status: "resumed", mode: id === "t3" ? "fresh-session" : "exact" }] } } as never;
	});
});

describe("resumeLostAgents", () => {
	it("resumes every agent without a dialog and tells only those cut off inside a conversation to check and continue", async () => {
		vi.mocked(agentLoss.beginResume).mockReturnValue([lost("t1", true), lost("t2", false), lost("t3", true)]);
		await expect(agentLossHandlers.resumeLostAgents({ id: "n" })).resolves.toEqual({ resuming: 3 });
		await vi.waitFor(() => expect(agentLoss.finishResume).toHaveBeenCalledTimes(1), { timeout: 5_000 });
		expect(vi.mocked(resumeTaskSession).mock.calls).toEqual([
			["t1", { refuseLive: true, refuseFresh: true }],
			["t2", { refuseLive: true, refuseFresh: true }],
			["t3", { refuseLive: true, refuseFresh: true }],
		]);
		expect(pushRestoreSummary).toHaveBeenCalledWith(expect.objectContaining({ total: 3, resumed: 3 }));
		await vi.waitFor(() => expect(sendMessageImmediately).toHaveBeenCalled(), { timeout: 5_000 });
		expect(vi.mocked(sendMessageImmediately).mock.calls.map(([task, text]) => [task.id, text])).toEqual([["t1", CONTINUE_NOTE]]);
	});
});

describe("deliverContinueNote", () => {
	it("types nothing once that agent has died again", async () => {
		noteAgentLaunched("t1", "l1", { startReceipts: false }, 0);
		noteAgentExited("t1", "l1", 1);
		await expect(deliverContinueNote(target, { now: () => 10_000, sleep: async () => {} })).resolves.toBe(false);
		expect(sendMessageImmediately).not.toHaveBeenCalled();
	});
});
