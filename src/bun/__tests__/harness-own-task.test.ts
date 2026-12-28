import { afterEach, expect, it } from "vitest";
import { ownTaskDetails } from "../harness/own-task-tool";
import { type Board, createBoard, makeTask } from "./board-operations-harness";

const originalHome = process.env.HOME;
let board: Board | null = null;

afterEach(() => {
	board?.cleanup();
	board = null;
	process.env.HOME = originalHome;
});

// It runs without a permission question, so what it can reach is the protection.
it("writes only its own task's title, note and existing labels, and keeps a title the user wrote", async () => {
	board = await createBoard({
		labels: [{ id: "lbl-a", name: "Docs", color: "#ef4444" }],
		tasks: [makeTask(), makeTask({ id: "task-2", seq: 2, customTitle: "Mine", titleEditedByUser: true })],
	});
	const { describeOwnTask } = await import("../harness-own-task");
	const data = await import("../data");
	const [before, other] = await Promise.all(["task-1", "task-2"].map((id) => data.getTask(board!.project, id)));

	const smuggled = { title: "Compare the offers", overview: "Reading the files.", labels: ["docs", "Ghost"], taskId: "task-2", status: "completed", priority: "P0" };
	const reply = await describeOwnTask({ projectId: "proj-1", taskId: "task-1" }, ownTaskDetails(smuggled));

	expect(reply).toMatchObject({ ok: true, text: expect.stringContaining("no label Ghost") });
	const after = await data.getTask(board.project, "task-1");
	expect(after).toEqual({ ...before, customTitle: "Compare the offers", overview: "Reading the files.", labelIds: ["lbl-a"], userLabelIds: [], updatedAt: after.updatedAt });
	expect(await data.getTask(board.project, "task-2")).toEqual(other);
	expect((await data.getProject("proj-1")).labels).toHaveLength(1);

	await describeOwnTask({ projectId: "proj-1", taskId: "task-2" }, { title: "Not yours" });
	expect((await data.getTask(board.project, "task-2")).customTitle).toBe("Mine");
});
