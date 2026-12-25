import { afterEach, describe, expect, it } from "vitest";
import { createBoard, recordingPorts, type Board } from "./board-operations-harness";

// Task notes through the shared operation, on a real temp board: real data.ts,
// real file lock, a recording push port. No data or socket mocks.

const originalHome = process.env.HOME;
let board: Board | null = null;

afterEach(() => {
	board?.cleanup();
	board = null;
	process.env.HOME = originalHome;
});


describe("board operations — notes", () => {
	it("addNote persists, takes its source from the actor, and pushes once", async () => {
		board = await createBoard();
		const notes = await import("../board-operations/task-notes");
		const { USER_ACTOR, AGENT_ACTOR } = await import("../board-operations/types");
		const data = await import("../data");
		const ports = recordingPorts();

		const byUser = await notes.addNote(ports, board.project, "task-1", "from the GUI", USER_ACTOR);
		const byAgent = await notes.addNote(ports, board.project, "task-1", "from an agent", AGENT_ACTOR);

		expect(byUser.verdict).toBe("applied");
		expect(byUser.note.source).toBe("user");
		expect(byAgent.note.source).toBe("ai");
		const stored = (await data.getTask(board.project, "task-1")).notes ?? [];
		expect(stored.map((n) => [n.content, n.source])).toEqual([["from the GUI", "user"], ["from an agent", "ai"]]);
		expect(ports.pushes.map((p) => p.name)).toEqual(["taskUpdated", "taskUpdated"]);
		expect(ports.pushes[1].payload).toMatchObject({ projectId: "proj-1", task: { id: "task-1" } });
	});

	it("concurrent adds on one task keep both notes", async () => {
		board = await createBoard();
		const notes = await import("../board-operations/task-notes");
		const { AGENT_ACTOR } = await import("../board-operations/types");
		const data = await import("../data");
		const ports = recordingPorts();

		await Promise.all([
			notes.addNote(ports, board.project, "task-1", "a", AGENT_ACTOR),
			notes.addNote(ports, board.project, "task-1", "b", AGENT_ACTOR),
		]);

		const stored = (await data.getTask(board.project, "task-1")).notes ?? [];
		expect(stored.map((n) => n.content).sort()).toEqual(["a", "b"]);
	});
});

