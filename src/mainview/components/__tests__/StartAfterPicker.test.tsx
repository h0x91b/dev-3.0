import { describe, expect, it } from "vitest";
import type { Task } from "../../../shared/types";
import { startAfterCandidates } from "../StartAfterPicker";

function task(o: Partial<Task> & { id: string }): Task {
	return { projectId: "p1", seq: 1, status: "todo", groupId: null, variantIndex: null, ...o } as Task;
}

describe("startAfterCandidates", () => {

	it("leaves out the task itself, its own variants, cancelled tasks and tasks already waiting on it", () => {
		const mine = task({ id: "me", seq: 5, groupId: "own", variantIndex: 1 });
		const sibling = task({ id: "me2", seq: 5, groupId: "own", variantIndex: 2 });
		const waiter = task({ id: "w", seq: 6, launchAfter: { taskId: "me", seq: 5, until: "completed", armedAt: "x" } });
		const gone = task({ id: "c", seq: 7, status: "cancelled" });
		const ok = task({ id: "ok", seq: 8 });
		expect(startAfterCandidates(mine, [mine, sibling, waiter, gone, ok]).map((t) => t.id)).toEqual(["ok"]);
	});
});
