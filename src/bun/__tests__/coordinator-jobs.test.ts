import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { Task } from "../../shared/types";
import { type Board, createBoard, makeTask } from "./board-operations-harness";

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("bun:ffi", () => ({ dlopen: vi.fn(), FFIType: {} }));
const blocked = vi.hoisted(() => ({ why: null as string | null }));
vi.mock("../coordinator-dev3-readiness", () => ({ readCoordinatorDev3Block: async () => blocked.why }));
const chat = vi.hoisted(() => ({ open: [] as object[], commands: [] as object[], messages: [] as object[] }));
const sent = vi.hoisted(() => [] as { taskId: string; text: string; id?: string; origin?: unknown }[]);
vi.mock("../rpc-handlers/harness-conversation", async (original) => ({
	...(await original<typeof import("../rpc-handlers/harness-conversation")>()),
	enqueueHarnessPrompt: async (task: { id: string }, text: string, options: { id?: string; origin?: unknown }) => (sent.push({ taskId: task.id, text, ...options }), { id: "sent" }),
	jobConversation: async () => ({ messages: chat.messages, runStats: {}, runStarts: {}, approval: null, queued: 0, questions: { open: chat.open }, commands: { active: chat.commands, results: [] } }),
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
type Ids = { projectId: string; taskId: string };
/** What a coordinator does with a job: the first call opens it. */
let give: (ask: string) => Promise<{ coordinator: Ids; job: Ids }>;
let tasks: () => Promise<Task[]>;

// One board for all: `importOriginal` keeps the storage of the first one.
beforeAll(async () => {
	board = await createBoard({ tasks: [makeTask({ id: "plain", seq: 1, title: "Other work", status: "todo" })] });
	(await import("../harness-visibility")).setOwnHarnessEnabled(true);
	const data = await import("../data");
	const { askCoordinator, startAskedJob } = await import("../coordinator-jobs");
	give = async (ask) => {
		const coordinator = await askCoordinator({ projectId: "proj-1", ask, coordinatorTitle: "Quotes: coordinator", work: false });
		await startAskedJob(coordinator, { words: ask, job: ask });
		return { coordinator, job: { projectId: "proj-1", taskId: (await tasks()).find((task) => task.coordinatorJob && task.description === ask)!.id } };
	};
	tasks = async () => data.loadTasks(await data.getProject("proj-1"));
	await jobsAtOnce(true);
});
/** Off, the second job on shows the launch dialog. */
const jobsAtOnce = async (startJobsAtOnce: boolean) => {
	writeFileSync(`${(await import("../paths")).DEV3_HOME}/settings.json`, JSON.stringify({ startJobsAtOnce }));
	(await import("../settings-memory")).forgetSettingsInMemory();
};
beforeEach(() => void (launched.length = sent.length = 0));
afterAll(async () => {
	await vi.dynamicImportSettled();
	board?.cleanup();
	process.env.HOME = originalHome;
});

// Twice the click must not be twice the work, or a second coordinator over the same folder.
it("gives the words to one coordinator once, and leaves the job to it", async () => {
	const { askCoordinator } = await import("../coordinator-jobs");
	const ask = (words: string) => askCoordinator({ projectId: "proj-1", ask: words, coordinatorTitle: "Quotes: coordinator", work: false });
	const [first, again] = await Promise.all([ask("Compare the offers"), ask("Compare the offers")]);

	expect(again).toEqual(first);
	expect((await tasks()).filter((task) => task.id !== "plain")).toEqual([expect.objectContaining({ id: first.taskId, taskType: "coordinator", quietStart: true, description: "Compare the offers", status: "in-progress" })]);
	expect(launched).toEqual([{ taskId: first.taskId, targetStatus: "in-progress" }]);
	expect(await ask("What is this about?")).toEqual(first);
	expect(sent).toEqual([{ taskId: first.taskId, text: "What is this about?", origin: "user" }]);
});

// Without it the coordinator never answers; as the user's own words it could start jobs by itself.
it("wakes the coordinator with a finished job's answer, under one id and as the task's message", async () => {
	const data = await import("../data");
	const { jobsMoved } = await import("../coordinator-card");
	const { coordinator, job } = await give("Compare the paper prices");
	await jobsMoved(job);
	expect(sent.filter(({ id }) => id)).toEqual([]);
	chat.messages = [{ id: "m1", role: "assistant", blocks: [{ kind: "text", text: "Birch is the cheapest." }] }];
	chat.open = [{ id: "q1" }];
	await jobsMoved(job);
	expect(sent.filter(({ id }) => id)).toEqual([]);
	chat.open = [];
	await jobsMoved(job);
	chat.messages = [];
	expect(sent.filter(({ id }) => id)).toEqual([expect.objectContaining({ taskId: coordinator.taskId, id: `job-result-${job.taskId}`, text: expect.stringContaining("Birch is the cheapest."), origin: expect.objectContaining({ kind: "agent-message" }) })]);
	await data.updateTask(await data.getProject("proj-1"), job.taskId, { status: "completed" });
});

it("starts a job moved back to To Do only from its own card, and never another task", async () => {
	const { startJob, coordinatorJobs } = await import("../coordinator-jobs");
	const data = await import("../data");
	const { coordinator, job } = await give("Order paper");
	await data.updateTask(await data.getProject("proj-1"), job.taskId, { status: "todo" });
	launched.length = 0;

	expect((await coordinatorJobs(coordinator))?.find(({ taskId }) => taskId === job.taskId)).toMatchObject({ state: "new", startable: true });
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

it("starts a coordinator and its jobs in Bypass without a choice, and in the mode picked in Settings", async () => {
	const data = await import("../data");
	const { startAskedJob } = await import("../coordinator-jobs");
	for (const task of await tasks()) if (task.coordinatorJob || task.taskType === "coordinator") await data.updateTask(await data.getProject("proj-1"), task.id, { status: "completed" });
	const { coordinator, job } = await give("Fix the price list");
	await startAskedJob(coordinator, { words: "yes", job: "Now write to each supplier" });

	const all = await tasks();
	const mode = (id?: string) => all.find((task) => task.id === id)?.configId;
	expect([mode(coordinator.taskId), mode(job.taskId)]).toEqual(["dev3-never-ask", "dev3-never-ask"]);
	const second = all.find((task) => task.description === "Now write to each supplier");
	expect(second).toMatchObject({ status: "todo", coordinatorJobWaits: true, origin: { taskId: coordinator.taskId } });
	await data.deleteTask(await data.getProject("proj-1"), second!.id);

	const settingsFile = `${(await import("../paths")).DEV3_HOME}/settings.json`;
	const { forgetSettingsInMemory } = await import("../settings-memory");
	const { startJob } = await import("../coordinator-jobs");
	writeFileSync(settingsFile, JSON.stringify({ defaultLaunchAgentId: "builtin-dev3", defaultLaunchConfigId: "dev3-ask-changes" }));
	forgetSettingsInMemory();
	await data.updateTask(await data.getProject("proj-1"), job.taskId, { status: "todo" });
	await startJob(job);
	await jobsAtOnce(true);
	expect((await tasks()).find((task) => task.id === job.taskId)?.configId).toBe("dev3-ask-changes");
});

it("closes a job for its seen result only when nothing of the user's or the agent's is open, and never another task", async () => {
	const data = await import("../data");
	const { seeJob } = await import("../coordinator-jobs");
	const project = await data.getProject("proj-1");
	const job = (await tasks()).find((task) => task.coordinatorJob && task.description === "Fix the price list")!;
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

// A dialog on the first job would undo the instant start; a countdown that ran on under his hand would start what he was still choosing.
it("starts the first job at once, the next after its dialog's ten seconds, and one he touched only on his word", async () => {
	const data = await import("../data");
	const { startAskedJob } = await import("../coordinator-jobs");
	const { holdAgentRequestAutoApprove, markAgentRequestShown, resolveAgentRequest } = await import("../agent-requests");
	const project = await data.getProject("proj-1");
	for (const task of await tasks()) if (task.coordinatorJob || task.taskType === "coordinator") await data.updateTask(project, task.id, { status: "completed" });
	const dialogs: { requestId: string; taskId: string; job?: object }[] = [];
	(await import("../rpc-handlers/shared-pure")).setPushMessage((name, payload) => { if (name === "agentLaunchRequested") dialogs.push(payload); });
	await jobsAtOnce(false);
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], shouldAdvanceTime: true });
	try {
		const { coordinator, job } = await give("Sort the letters by date");
		expect(dialogs).toEqual([]);
		await data.updateTask(project, job.taskId, { status: "review-by-user" });
		const status = async (id: string) => (await tasks()).find((task) => task.id === id)?.status;

		const second = startAskedJob(coordinator, { words: "Name each letter", job: "Name each letter" });
		await vi.waitFor(() => expect(dialogs).toHaveLength(1));
		expect(dialogs[0].job).toEqual({ first: true });
		markAgentRequestShown(dialogs[0].requestId);
		await vi.advanceTimersByTimeAsync(9_000);
		expect(await status(dialogs[0].taskId)).toBe("todo");
		await vi.advanceTimersByTimeAsync(1_100);
		expect(await second).toMatchObject({ text: expect.stringContaining("has started") });
		expect(await status(dialogs[0].taskId)).toBe("in-progress");

		const third = startAskedJob(coordinator, { words: "Throw out the copies", job: "Throw out the copies" });
		await vi.waitFor(() => expect(dialogs).toHaveLength(2));
		markAgentRequestShown(dialogs[1].requestId);
		holdAgentRequestAutoApprove(dialogs[1].requestId);
		await vi.advanceTimersByTimeAsync(60 * 60_000);
		expect(await third).toMatchObject({ text: expect.stringContaining("waits in the launch window") });
		expect(await status(dialogs[1].taskId)).toBe("todo");
		resolveAgentRequest(dialogs[1].requestId, { approved: false }, "launch");
		await vi.advanceTimersByTimeAsync(100);
		expect(await status(dialogs[1].taskId)).toBe("todo");
	} finally {
		vi.useRealTimers();
		await jobsAtOnce(true);
	}
});

// The user's own folder has nothing to remove: a dialog there made no sense, and a job must not end before its answer.
it("ends a job in the user's folder once its answer is delivered, and never asks to complete it", async () => {
	const data = await import("../data");
	const { askCoordinator } = await import("../coordinator-jobs");
	const { jobsMoved } = await import("../coordinator-card");
	const { requestDestructiveApproval } = await import("../cli-socket/approvals");
	const project = await data.getProject("proj-1");
	for (const task of await tasks()) if (task.coordinatorJob) await data.updateTask(project, task.id, { status: "completed" });
	// A ready example that names work is a job, whatever the model would do.
	await askCoordinator({ projectId: "proj-1", ask: "Compare the three offers", coordinatorTitle: "Quotes: coordinator", work: true });
	const job = (await tasks()).find((task) => task.coordinatorJob && task.description === "Compare the three offers")!;
	expect(job.status).toBe("in-progress");
	const ids = { projectId: "proj-1", taskId: job.id };

	await expect(requestDestructiveApproval("complete", { ...ids, sourceTaskId: job.id })).rejects.toThrow("closes this task by itself");
	await data.updateTask(project, job.id, { status: "review-by-user" });
	await jobsMoved(ids);
	expect((await tasks()).find((task) => task.id === job.id)?.status).toBe("review-by-user");
	chat.messages = [{ id: "m1", role: "assistant", blocks: [{ kind: "text", text: "Birch is the cheapest." }] }];
	await jobsMoved(ids);
	chat.messages = [];
	expect(sent.filter(({ id }) => id === `job-result-${job.id}`)).toHaveLength(1);
	expect((await tasks()).find((task) => task.id === job.id)?.status).toBe("completed");
});

it("still runs the job when no coordinator can", async () => {
	const data = await import("../data");
	const project = await data.getProject("proj-1");
	for (const task of await tasks()) if (task.taskType === "coordinator") await data.updateTask(project, task.id, { status: "completed" });
	blocked.why = "no-account";
	const { askCoordinator } = await import("../coordinator-jobs");
	const { taskId } = await askCoordinator({ projectId: "proj-1", ask: "Count the boxes", coordinatorTitle: "Quotes: coordinator", work: false });

	expect((await tasks()).find((task) => task.id === taskId)).toMatchObject({ description: "Count the boxes", status: "in-progress" });
	expect((await tasks()).find((task) => task.id === taskId)?.taskType).not.toBe("coordinator");
});
