import { afterEach, describe, expect, it } from "vitest";
import type { Label } from "../../shared/types";
import { USER_ACTOR, AGENT_ACTOR } from "../board-operations/types";
import { createBoard, recordingPorts, type Board } from "./board-operations-harness";

// Labels through the shared operation, on a real temp board: real data.ts, real
// file locks, a recording push port. No data or socket mocks.

const originalHome = process.env.HOME;
let board: Board | null = null;

afterEach(() => {
	board?.cleanup();
	board = null;
	process.env.HOME = originalHome;
});

const LABELS: Label[] = [
	{ id: "lbl-a", name: "a", color: "#ef4444" },
	{ id: "lbl-b", name: "b", color: "#14b8a6" },
];

async function ops() {
	return { labels: await import("../board-operations/labels"), data: await import("../data") };
}

describe("board operations — task labels", () => {
	it("replace/add/remove apply, dedupe, and push one taskUpdated each", async () => {
		board = await createBoard({ labels: LABELS });
		const { labels, data } = await ops();
		const ports = recordingPorts();

		const set = await labels.changeTaskLabels(ports, board.project, "task-1", { mode: "replace", labelIds: ["lbl-a", "lbl-a"] }, USER_ACTOR);
		const add = await labels.changeTaskLabels(ports, board.project, "task-1", { mode: "add", labelIds: ["lbl-b", "lbl-a"] }, USER_ACTOR);
		const remove = await labels.changeTaskLabels(ports, board.project, "task-1", { mode: "remove", labelIds: ["lbl-a"] }, USER_ACTOR);

		expect([set, add, remove].map((r) => r.verdict)).toEqual(["applied", "applied", "applied"]);
		expect(set.task.labelIds).toEqual(["lbl-a"]);
		expect(add.task.labelIds).toEqual(["lbl-a", "lbl-b"]);
		expect((await data.getTask(board.project, "task-1")).labelIds).toEqual(["lbl-b"]);
		expect(ports.pushes.map((p) => p.name)).toEqual(["taskUpdated", "taskUpdated", "taskUpdated"]);
	});

	it("refuses an introduced unknown id without writing anything", async () => {
		board = await createBoard({ labels: LABELS });
		const { labels } = await ops();
		const ports = recordingPorts();
		const inode = board.tasksInode();

		await expect(labels.changeTaskLabels(ports, board.project, "task-1", { mode: "replace", labelIds: ["lbl-a", "ghost"] }, USER_ACTOR))
			.rejects.toThrow("Label not found: ghost");
		await expect(labels.changeTaskLabels(ports, board.project, "task-1", { mode: "add", labelIds: ["ghost"] }, USER_ACTOR))
			.rejects.toBeInstanceOf(labels.UnknownLabelError);

		expect(board.tasksInode()).toBe(inode);
		expect(ports.pushes).toEqual([]);
	});
});

describe("board operations — the user's labels survive an agent", () => {
	it("an agent's replace (the session-start `label set`) keeps the label the user picked", async () => {
		board = await createBoard({ labels: LABELS });
		const { labels, data } = await ops();
		const ports = recordingPorts();

		await labels.changeTaskLabels(ports, board.project, "task-1", { mode: "replace", labelIds: ["lbl-a"] }, USER_ACTOR);
		const agent = await labels.changeTaskLabels(ports, board.project, "task-1", { mode: "replace", labelIds: ["lbl-b"] }, AGENT_ACTOR);

		expect(agent.task.labelIds).toEqual(["lbl-a", "lbl-b"]);
		const stored = await data.getTask(board.project, "task-1");
		expect(stored.labelIds).toEqual(["lbl-a", "lbl-b"]);
		expect(stored.userLabelIds).toEqual(["lbl-a"]);
	});
});

