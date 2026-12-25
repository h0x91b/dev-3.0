import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../shared/types";
import { mainAgentNeverStarted } from "../../shared/agent-launch-failure";

vi.mock("../data", () => ({ updateTaskWith: vi.fn() }));

import * as data from "../data";
import { tmux } from "../tmux";
import { noteAgentLaunched, resetAgentSessionRecordsForTests } from "../agent-session-receipts";
import { recordLaunchFailure } from "../agent-launch-failure";

const failure = { exitCode: 2, at: "t", output: null, neverStarted: true, sessionId: "dead-1" };
const withPane = (sessionId: string | null, launchFailure: Task["launchFailure"] = failure) =>
	({ launchFailure, sessionState: { panes: [{ agentCmd: "claude", sessionId, agentId: null, configId: null }] } }) as unknown as Task;

describe("the never-started rule", () => {
	it("holds when the main pane still points at the failed launch, or has no conversation id", () => {
		expect(mainAgentNeverStarted(withPane("dead-1")), "failed launch").toBe(true);
		expect(mainAgentNeverStarted(withPane(null))).toBe(true);
		expect(mainAgentNeverStarted({ launchFailure: failure } as Task)).toBe(true);
	});
});

describe("a failure report that outlived its launch", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		resetAgentSessionRecordsForTests();
		vi.spyOn(tmux, "capturePane").mockResolvedValue("boom");
		vi.mocked(data.updateTaskWith).mockImplementation((async (_p: unknown, _id: string, mutator: (t: Task) => { updates: Partial<Task>; result: boolean }) => {
			const { updates, result } = mutator({ id: "task" } as Task);
			return { task: { id: "task", ...updates }, result };
		}) as never);
	});

	const record = (push: (payload: unknown) => void) =>
		recordLaunchFailure({ id: "p" } as Project, { id: "task" } as Task, { exitCode: 1, sessionId: "old-launch", neverStarted: true }, push);
	const written = () => (vi.mocked(data.updateTaskWith).mock.results[0]?.value as Promise<{ task: Task }>)?.then((r) => r.task.launchFailure);

	it("is not written once a newer launch started during the capture", async () => {
		noteAgentLaunched("task", "old-launch", { startReceipts: true });
		vi.spyOn(tmux, "capturePane").mockImplementation(async () => {
			noteAgentLaunched("task", "new-launch", { startReceipts: true });
			return "boom";
		});
		const push = vi.fn();
		await record(push);
		expect(await written()).toBeUndefined();
		expect(push).not.toHaveBeenCalled();
	});
});
