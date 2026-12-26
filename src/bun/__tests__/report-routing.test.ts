import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../shared/types";

vi.mock("../data", () => ({ getProject: vi.fn(), loadProjects: vi.fn(), loadVirtualProjects: vi.fn(async () => []), loadTasks: vi.fn(), updateTaskWith: vi.fn() }));
vi.mock("../rpc-handlers", () => ({ getPushMessage: () => null }));
vi.mock("../turn-attention", () => ({ raiseTurnAttention: vi.fn(async () => undefined) }));
vi.mock("../scheduled-message-scheduler", () => ({ sendMessageImmediately: vi.fn(), scheduleMessage: vi.fn(), cancelScheduledMessageByRef: vi.fn() }));
vi.mock("../scheduled-message-author", () => ({
	AGENT_IDENTITY_UNSUPPORTED_DETAIL: "", captureScheduledMessageAuthor: vi.fn(), captureSenderAgent: vi.fn(async () => ({ ok: false, detail: "no pane" })), resolveScheduledMessageAuthorPane: vi.fn(),
}));

import { messageHandlers } from "../cli-socket/message-commands";
import * as data from "../data";
import { sendMessageImmediately } from "../scheduled-message-scheduler";
import { raiseTurnAttention } from "../turn-attention";

const project = { id: "p1", name: "App", path: "/app" } as Project;
let tasks: Task[];

function task(seq: number, status: Task["status"], parent?: number, over: Partial<Task> = {}): Task {
	return {
		id: `task-${seq}`, seq, projectId: "p1", title: `T${seq}`, description: "", status, variantIndex: null, groupId: null,
		...(parent ? { origin: { kind: "task", taskId: `task-${parent}`, projectId: "p1" } } : {}), ...over,
	} as Task;
}

const report = (to: number, over: Record<string, unknown> = {}) =>
	messageHandlers["message.send"]({ taskId: `task-${to}`, projectId: "p1", sourceTaskId: "task-3", subject: "report ready", text: "/reports/final.md", ...over }) as Promise<Record<string, unknown>>;
const recipients = () => vi.mocked(sendMessageImmediately).mock.calls.map(([to]) => to.seq);

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(data.getProject).mockResolvedValue(project);
	vi.mocked(data.loadProjects).mockResolvedValue([project]);
	vi.mocked(data.loadTasks).mockImplementation(async () => tasks);
	vi.mocked(data.updateTaskWith).mockImplementation(async (_project, id, change) => {
		const at = tasks.findIndex((each) => each.id === id);
		const { updates, result } = change(tasks[at]);
		tasks[at] = { ...tasks[at], ...updates };
		return { task: tasks[at], result };
	});
	vi.mocked(sendMessageImmediately).mockResolvedValue({ status: "delivered", spilledPath: null, messageId: "m" });
});

describe("a report to a finished creator", () => {
	it("goes to the next live task above it, skipping one that cannot take it, and says where it went", async () => {
		tasks = [task(1, "in-progress"), task(4, "review-by-user", 1), task(2, "completed", 4), task(3, "in-progress", 2)];
		expect(await report(2)).toMatchObject({ delivered: true, routedTo: { ref: "<seq:4>" } });
		expect(vi.mocked(sendMessageImmediately).mock.calls[0][1]).toMatch(/<seq:2>.*has finished[\s\S]*\/reports\/final\.md/);

		vi.mocked(sendMessageImmediately).mockRejectedValueOnce(new Error("no live agent session"));
		expect(await report(2)).toMatchObject({ routedTo: { ref: "<seq:1>" } });
		expect(recipients()).toEqual([4, 4, 1]);
	});

	it("goes to the board's only coordinator when no creator is left, and to nobody by guess when there are two", async () => {
		const coordinator = (seq: number) => task(seq, "in-progress", undefined, { taskType: "coordinator" });
		tasks = [coordinator(8), task(2, "completed"), task(3, "in-progress", 2)];
		expect(await report(2)).toMatchObject({ routedTo: { ref: "<seq:8>", role: "coordinator" } });

		tasks.push(coordinator(9));
		const kept = await report(2);
		expect(recipients()).toEqual([8]);
		expect(kept).toMatchObject({ delivered: false, keptForUser: { noteId: tasks[2].notes![0].id } });
		expect(tasks[2].notes![0].content).toContain("/reports/final.md");
		expect(raiseTurnAttention).toHaveBeenCalledTimes(1);
	});

	it("leaves a finished task that did not create the sender to the ordinary refusal", async () => {
		tasks = [task(1, "in-progress", undefined, { taskType: "coordinator" }), task(5, "completed"), task(3, "in-progress", 1)];
		await report(5);
		expect(recipients()).toEqual([5]);
	});
});
