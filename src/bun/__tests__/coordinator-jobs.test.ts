import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { GivenJob } from "../../shared/coordinator-jobs";
import type { Task } from "../../shared/types";
import { type Board, createBoard, makeTask } from "./board-operations-harness";

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("bun:ffi", () => ({ dlopen: vi.fn(), FFIType: {} }));
const blocked = vi.hoisted(() => ({ why: null as string | null }));
vi.mock("../coordinator-dev3-readiness", () => ({ readCoordinatorDev3Block: async () => blocked.why }));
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
let give: (ask: string, start?: boolean) => Promise<GivenJob>;
let tasks: () => Promise<Task[]>;

// One board for all: `importOriginal` keeps the storage of the first one.
beforeAll(async () => {
	board = await createBoard({ tasks: [makeTask({ id: "plain", seq: 1, title: "Other work", status: "todo" })] });
	(await import("../harness-visibility")).setOwnHarnessEnabled(true);
	const data = await import("../data");
	const { giveJob } = await import("../coordinator-jobs");
	give = (ask, start = true) => giveJob({ projectId: "proj-1", ask, coordinatorTitle: "Quotes: coordinator", start });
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

it("starts an unstarted job only from its own card, and never another task", async () => {
	const { startJob, coordinatorJobs } = await import("../coordinator-jobs");
	const { coordinator, job } = await give("Order paper", false);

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

it("still runs the job when no coordinator can", async () => {
	const data = await import("../data");
	const project = await data.getProject("proj-1");
	for (const task of await tasks()) if (task.taskType === "coordinator") await data.updateTask(project, task.id, { status: "completed" });
	blocked.why = "no-account";
	const given = await give("Count the boxes", false);

	expect(given.coordinator).toBeNull();
	expect((await tasks()).find((task) => task.id === given.job.taskId)).toMatchObject({ description: "Count the boxes", status: "in-progress" });
});
