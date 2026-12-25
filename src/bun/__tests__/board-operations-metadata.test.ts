import { afterEach, describe, expect, it } from "vitest";
import { createBoard, makeTask, recordingPorts, type Board } from "./board-operations-harness";

// Task metadata through the shared operation, on a real temp board: real data.ts,
// real file lock, a recording push port. No data or socket mocks.

const originalHome = process.env.HOME;
let board: Board | null = null;

afterEach(() => {
	board?.cleanup();
	board = null;
	process.env.HOME = originalHome;
});

async function ops() {
	return {
		meta: await import("../board-operations/task-metadata"),
		types: await import("../board-operations/types"),
		data: await import("../data"),
	};
}

describe("board operations — title rules and the actor", () => {
	it("an agent cannot overwrite a user-edited title without force: guardRejected, no write, no push", async () => {
		board = await createBoard({ tasks: [makeTask({ customTitle: "User's", titleEditedByUser: true })] });
		const { meta, types } = await ops();
		const ports = recordingPorts();
		const inode = board.tasksInode();

		const refused = await meta.updateTaskMetadata(ports, board.project, "task-1", { title: { value: "Agent's" } }, types.AGENT_ACTOR);

		expect(refused).toMatchObject({ verdict: "guardRejected", rejected: ["title"] });
		expect(refused.task.customTitle).toBe("User's");
		expect(board.tasksInode()).toBe(inode);
		expect(ports.pushes).toEqual([]);

		const forced = await meta.updateTaskMetadata(ports, board.project, "task-1", { title: { value: "Agent's", force: true } }, types.AGENT_ACTOR);
		expect(forced).toMatchObject({ verdict: "applied", rejected: [] });
		expect(forced.task.customTitle).toBe("Agent's");
	});
});

describe("board operations — one write per change", () => {
	it("type, title and description land in one write and one taskUpdated", async () => {
		board = await createBoard();
		const { meta, types, data } = await ops();
		const ports = recordingPorts();

		const result = await meta.updateTaskMetadata(ports, board.project, "task-1", {
			taskType: "coordinator",
			title: { value: "Board lead" },
			description: "PREAMBLE\n\nmy text",
		}, types.AGENT_ACTOR);

		const expected = { taskType: "coordinator", customTitle: "Board lead", description: "PREAMBLE\n\nmy text" };
		expect(result.task).toMatchObject(expected);
		// One push carrying all three fields: peers never see a role without its preamble.
		expect(ports.pushes.map((p) => p.name)).toEqual(["taskUpdated"]);
		expect(ports.pushes[0].payload.task).toMatchObject(expected);
		expect(await data.getTask(board.project, "task-1")).toMatchObject(expected);
	});

	it("a change that matches what is stored is a no-op: no write, no push, no updatedAt bump", async () => {
		board = await createBoard({ tasks: [makeTask({ customTitle: "Same", overview: "same", manualCompletion: true })] });
		const { meta, types, data } = await ops();
		const ports = recordingPorts();
		const inode = board.tasksInode();
		const updatedAt = (await data.getTask(board.project, "task-1")).updatedAt;

		const result = await meta.updateTaskMetadata(ports, board.project, "task-1", {
			title: { value: "Same" },
			overview: " same ",
			manualCompletion: true,
		}, types.AGENT_ACTOR);

		expect(result.verdict).toBe("noop");
		expect(board.tasksInode()).toBe(inode);
		expect((await data.getTask(board.project, "task-1")).updatedAt).toBe(updatedAt);
		expect(ports.pushes).toEqual([]);
		expect(ports.clearMergeNotificationCalls).toEqual([]);
	});
});

describe("board operations — completion policy", () => {
	it("an agent flip resets the merge prompt, clears the reservation, and toasts", async () => {
		board = await createBoard({ tasks: [makeTask({ manualCompletion: false, mergeCompletionPrompt: { fingerprint: "x", decision: "not-now" } as never })] });
		const { meta, types } = await ops();
		const ports = recordingPorts();

		const result = await meta.updateTaskMetadata(ports, board.project, "task-1", { manualCompletion: true }, types.AGENT_ACTOR);

		expect(result.task).toMatchObject({ manualCompletion: true, mergeCompletionPrompt: null });
		expect(ports.clearMergeNotificationCalls).toEqual(["task-1"]);
		expect(ports.pushes.map((p) => p.name)).toEqual(["taskUpdated", "manualCompletionChanged"]);
		expect(ports.pushes[1].payload).toMatchObject({
			taskId: "task-1", projectId: "proj-1", manualCompletion: true, taskSeq: 1, taskTitle: "Board ops task", projectName: "Board Ops Project",
		});
	});
});

