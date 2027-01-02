import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PROpenReviewThread, Project, Task } from "../../shared/types";

vi.mock("../rpc-handlers/shared-pure", () => ({
	log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
	getPushMessage: () => vi.fn(),
}));
vi.mock("../data", () => ({ getTask: vi.fn(), updateTaskWith: vi.fn() }));
vi.mock("../scheduled-message-scheduler", () => ({ sendMessageImmediately: vi.fn() }));
vi.mock("../settings", () => ({ loadSettings: vi.fn() }));
vi.mock("../cli-agent-resume", () => ({ resumeCliAgent: vi.fn() }));
vi.mock("../rpc-handlers/harness-conversation", () => ({ harnessConversationHandlers: { wakeDev3Task: vi.fn() } }));

import * as data from "../data";
import { sendMessageImmediately } from "../scheduled-message-scheduler";
import { loadSettings } from "../settings";
import { resumeCliAgent } from "../cli-agent-resume";
import { _resetPrReviewPickupState, runPrReviewThreadPickup, type PrReviewPickupSample } from "../pr-review-thread-runner";

const project = { id: "p1" } as Project;
const URL = "https://github.com/acme/app/pull/7";

function thread(id: string): PROpenReviewThread {
	return {
		id, path: "src/a.ts", line: 4, isOutdated: false, commentCount: 1,
		lastComment: { id: `c-${id}`, url: `${URL}#discussion_r1`, createdAt: new Date().toISOString(), author: "alice", isBot: false, association: "MEMBER" },
	};
}

function sample(threads: PROpenReviewThread[] = [thread("a")]): PrReviewPickupSample {
	return { number: 7, url: URL, state: "OPEN", authorLogin: "me", openThreads: threads };
}

let current: Task;
const stored: Array<Partial<Task>> = [];
let settled: number[];

beforeEach(() => {
	vi.resetAllMocks();
	settled = [];
	_resetPrReviewPickupState({ settle: async (ms) => { settled.push(ms); } });
	current = { id: "t1", status: "review-by-colleague", worktreePath: "/wt" } as Task;
	stored.length = 0;
	vi.mocked(data.getTask).mockImplementation(async () => current);
	vi.mocked(data.updateTaskWith).mockImplementation(async (_p, _id, mutator) => {
		const { updates, result } = await mutator(current);
		stored.push(updates);
		current = { ...current, ...updates } as Task;
		return { task: current, result };
	});
	vi.mocked(loadSettings).mockResolvedValue({} as Awaited<ReturnType<typeof loadSettings>>);
	vi.mocked(sendMessageImmediately).mockResolvedValue({ status: "held", spilledPath: null, messageId: "m" });
});

describe("runPrReviewThreadPickup", () => {
	it("messages an idle agent once and records the thread as told", async () => {
		await runPrReviewThreadPickup(project, "t1", sample());
		expect(sendMessageImmediately).toHaveBeenCalledTimes(1);
		const [, text, target, source, opts] = vi.mocked(sendMessageImmediately).mock.calls[0];
		expect(text).toContain("<dev3-pr-review-threads>");
		expect(text).toContain("src/a.ts:4 (@alice)");
		expect(target).toBeNull();
		expect(source).toBeNull();
		expect(opts).toEqual({ subject: "<pr:7>: 1 review thread waiting", origin: "dev3" });
		expect(current.prReviewPickup).toEqual({ prNumber: 7, seen: ["c-a"] });

		await runPrReviewThreadPickup(project, "t1", sample());
		expect(sendMessageImmediately).toHaveBeenCalledTimes(1);
	});

	it("switched off, tells nothing but files the threads as seen", async () => {
		vi.mocked(loadSettings).mockResolvedValue({ resumeAgentsOnPrReviewThreads: false } as Awaited<ReturnType<typeof loadSettings>>);
		await runPrReviewThreadPickup(project, "t1", sample());
		expect(sendMessageImmediately).not.toHaveBeenCalled();
		expect(current.prReviewPickup).toEqual({ prNumber: 7, seen: ["c-a"] });
	});

	it("resumes a hibernated task, lets it settle, then messages it", async () => {
		current = { ...current, hibernated: true };
		vi.mocked(resumeCliAgent).mockImplementation(async () => {
			current = { ...current, hibernated: false };
			return { outcome: "resumed", resume: {} as never };
		});
		await runPrReviewThreadPickup(project, "t1", sample());
		expect(resumeCliAgent).toHaveBeenCalledWith(expect.objectContaining({ requester: null, allowAgentLatest: false }));
		expect(settled).toHaveLength(1);
		expect(sendMessageImmediately).toHaveBeenCalledTimes(1);
		expect(current.prReviewPickup?.seen).toEqual(["c-a"]);
	});
});
