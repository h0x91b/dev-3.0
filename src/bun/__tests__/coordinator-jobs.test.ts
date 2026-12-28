import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { GivenJob } from "../../shared/coordinator-jobs";
import type { Task } from "../../shared/types";
import { type Board, createBoard, makeTask } from "./board-operations-harness";

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("bun:ffi", () => ({ dlopen: vi.fn(), FFIType: {} }));
const blocked = vi.hoisted(() => ({ why: null as string | null }));
vi.mock("../coordinator-dev3-readiness", () => ({ readCoordinatorDev3Block: async () => blocked.why }));
const chat = vi.hoisted(() => ({ open: [] as object[], commands: [] as object[] }));
vi.mock("../rpc-handlers/harness-conversation", async (original) => ({
	...(await original<typeof import("../rpc-handlers/harness-conversation")>()),
	jobConversation: async () => ({ messages: [], runStats: {}, runStarts: {}, approval: null, queued: 0, questions: { open: chat.open }, commands: { active: chat.commands, results: [] } }),
}));
const launched = vi.hoisted(() => [] as { taskId: string; targetStatus: string }[]);
vi.mock("../rpc-handlers/task-lifecycle", async (original) => ({
	...(await original<typeof import("../rpc-handlers/task-lifecycle")>()),
	// The real launch prepares a folder and starts an agent; only the move it makes matters here.
	launchTaskWithAgentChoice: async (params: { projectId: string; taskId: string; targetStatus: "in-progress" | "user-questions"; choice: { variants: { agentId: string; configId: string }[] } }) => {
		const data = await import("../data");
		launched.push({ taskId: params.taskId, targetStatus: params.targetStatus });
		const task = await data.updateTask(await data.getProject(params.projectId), params.taskId, { status: params.targetStatus, ...params.choice.variants[0] });
		return [task];
	},
}));

const originalHome = process.env.HOME;
let board: Board | null = null;
let give: (ask: string) => Promise<GivenJob>;
let tasks: () => Promise<Task[]>;

// One board for all: `importOriginal` keeps the storage of the first one.
beforeAll(async () => {
	board = await createBoard({ tasks: [makeTask({ id: "plain", seq: 1, title: "Other work", status: "todo" })] });
	(await import("../harness-visibility")).setOwnHarnessEnabled(true);
	const data = await import("../data");
	const { giveJob } = await import("../coordinator-jobs");
	give = (ask) => giveJob({ projectId: "proj-1", ask, coordinatorTitle: "Quotes: coordinator" });
	tasks = async () => data.loadTasks(await data.getProject("proj-1"));
});
beforeEach(() => void (launched.length = 0));
afterAll(async () => {
	await vi.dynamicImportSettled();
	board?.cleanup();
	process.env.HOME = originalHome;
});

// Twice the click must not be twice the work, or a second coordinator over the same folder.
it("runs a job once, below one coordinator that gets no message", async () => {
	const [first, again] = await Promise.all([give("Compare the offers"), give("Compare the offers")]);
	const next = await give("Write to Cedar");

	expect(again).toEqual(first);
	expect(next.coordinator).toEqual(first.coordinator);
	const all = await tasks();
	expect(all).toHaveLength(4);
	expect(all.find((task) => task.id === first.coordinator?.taskId)).toMatchObject({ taskType: "coordinator", quietStart: true, status: "in-progress" });
	expect(launched.filter(({ targetStatus }) => targetStatus === "in-progress").map(({ taskId }) => taskId)).toEqual([first.job.taskId, next.job.taskId]);
});

it("starts a job moved back to To Do only from its own card, and never another task", async () => {
	const { startJob, coordinatorJobs } = await import("../coordinator-jobs");
	const data = await import("../data");
	const { coordinator, job } = await give("Order paper");
	await data.updateTask(await data.getProject("proj-1"), job.taskId, { status: "todo" });
	launched.length = 0;

	expect((await coordinatorJobs(coordinator!))?.find(({ taskId }) => taskId === job.taskId)).toMatchObject({ state: "new", startable: true });
	await expect(startJob({ projectId: "proj-1", taskId: "plain" })).rejects.toThrow();
	expect(launched).toEqual([]);
	await startJob(job);
	expect(launched).toEqual([{ taskId: job.taskId, targetStatus: "in-progress" }]);
});

it("lets the next job in the same folder begin only once the first is done with it", async () => {
	const data = await import("../data");
	const { jobsMoved } = await import("../coordinator-card");
	const project = await data.getProject("proj-1");
	await data.updateProject("proj-1", { gitWorkflow: false });
	for (const task of await tasks()) if (task.coordinatorJob) await data.updateTask(project, task.id, { status: "completed" });
	const first = await give("Sort the photos");
	const second = await give("Rename the photos");
	const now = async (id: string) => (await tasks()).find((task) => task.id === id)?.status;

	expect([await now(first.job.taskId), await now(second.job.taskId)]).toEqual(["in-progress", "todo"]);
	await data.updateTask(project, first.job.taskId, { status: "user-questions" });
	await jobsMoved(first.job);
	expect(await now(second.job.taskId)).toBe("todo");
	await data.updateTask(project, first.job.taskId, { status: "review-by-user" });
	await Promise.all([jobsMoved(first.job), jobsMoved(first.job)]);
	expect(await now(second.job.taskId)).toBe("in-progress");
	expect(launched.filter(({ taskId }) => taskId === second.job.taskId)).toHaveLength(1);
});

// The folder holds the only copy, so a loose default must not reach it.
it("asks before changes where the project says so, whatever the default is", async () => {
	const data = await import("../data");
	await data.updateProject("proj-1", { askBeforeChanges: true });
	const { startAskedJob } = await import("../coordinator-jobs");
	for (const task of await tasks()) if (task.coordinatorJob || task.taskType === "coordinator") await data.updateTask(await data.getProject("proj-1"), task.id, { status: "completed" });
	const { coordinator, job } = await give("Fix the price list");
	await startAskedJob(coordinator!, { words: "yes", job: "Now write to each supplier" });

	const all = await tasks();
	const mode = (id?: string) => all.find((task) => task.id === id)?.configId;
	expect([mode(coordinator?.taskId), mode(job.taskId)]).toEqual(["dev3-ask-changes", "dev3-ask-changes"]);
	const second = all.find((task) => task.description === "Now write to each supplier");
	expect(second).toMatchObject({ status: "todo", coordinatorJobWaits: true, origin: { taskId: coordinator?.taskId } });
	await data.deleteTask(await data.getProject("proj-1"), second!.id);
});

it("closes a job for its seen result only when nothing of the user's or the agent's is open, and never another task", async () => {
	const data = await import("../data");
	const { seeJob } = await import("../coordinator-jobs");
	const project = await data.getProject("proj-1");
	const job = (await tasks()).find((task) => task.description === "Fix the price list")!;
	const see = async (taskId: string, unsent: boolean) => {
		await data.updateTask(project, taskId, { status: "review-by-user" });
		await seeJob({ projectId: "proj-1", taskId, unsent });
		return (await tasks()).find((task) => task.id === taskId)?.status;
	};

	expect(await see(job.id, true)).toBe("review-by-user");
	chat.open = [{ id: "q1" }];
	expect(await see(job.id, false)).toBe("review-by-user");
	chat.open = [];
	chat.commands = [{ commandId: "c1" }];
	expect(await see(job.id, false)).toBe("review-by-user");
	chat.commands = [];
	expect(await see("plain", false)).toBe("review-by-user");
	expect(await see(job.id, false)).toBe("completed");
});

it("still runs the job when no coordinator can", async () => {
	const data = await import("../data");
	const project = await data.getProject("proj-1");
	for (const task of await tasks()) if (task.taskType === "coordinator") await data.updateTask(project, task.id, { status: "completed" });
	blocked.why = "no-account";
	const given = await give("Count the boxes");

	expect(given.coordinator).toBeNull();
	expect((await tasks()).find((task) => task.id === given.job.taskId)).toMatchObject({ description: "Count the boxes", status: "in-progress" });
});
