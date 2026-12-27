import { afterEach, expect, it, vi } from "vitest";
import type { HarnessApproval } from "../../shared/harness-conversation";
import type { Task } from "../../shared/types";
import { type Board, createBoard, makeTask } from "./board-operations-harness";

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("bun:ffi", () => ({ dlopen: vi.fn(), FFIType: {} }));

const originalHome = process.env.HOME;
let board: Board | null = null;

afterEach(() => {
	vi.restoreAllMocks();
	board?.cleanup();
	board = null;
	process.env.HOME = originalHome;
});

const dev3 = (id: string, seq: number, parent: string | null, over: Partial<Task> = {}): Task =>
	makeTask({ id, seq, title: id, agentId: "builtin-dev3", ...(parent ? { origin: { kind: "task", taskId: parent, projectId: "proj-1" } } : {}), ...over });

// A question shown to the wrong coordinator is answered about the wrong work.
it("gives a coordinator the permission questions of its own live tasks, and nobody else's", async () => {
	board = await createBoard({
		tasks: [
			dev3("boss", 1, null, { taskType: "coordinator" }),
			dev3("other", 2, null, { taskType: "coordinator" }),
			dev3("job", 3, "boss"),
			dev3("helper", 4, "job"),
			dev3("quiet", 5, "boss"),
			dev3("theirs", 6, "other"),
			dev3("foreign", 7, "boss", { foreignCode: true }),
			dev3("asleep", 8, "boss", { hibernated: true }),
			dev3("done", 9, "boss", { status: "completed" }),
			dev3("alone", 10, null),
		],
	});
	(await import("../harness-visibility")).setOwnHarnessEnabled(true);
	const { HarnessConversations } = await import("../harness/conversation");
	const { taskApprovals } = await import("../task-approvals");
	const waits = (id: string): HarnessApproval | null => (id === "quiet" ? null : { calls: [], parkedAt: id === "job" ? "2026-12-27T10:00:02Z" : "2026-12-27T10:00:01Z", expired: null, reviewable: true });
	vi.spyOn(HarnessConversations.prototype, "openApproval").mockImplementation(async (_project, task) => waits(task.id));
	const asked = async (taskId: string) => (await taskApprovals({ projectId: "proj-1", taskId }))?.map(({ task }) => task) ?? null;

	expect(await asked("boss")).toEqual([
		{ projectId: "proj-1", taskId: "helper", seq: 4, title: "helper" },
		{ projectId: "proj-1", taskId: "job", seq: 3, title: "job" },
	]);
	expect((await asked("other"))?.map(({ taskId }) => taskId)).toEqual(["theirs"]);
	expect(await asked("job")).toBeNull();
});
