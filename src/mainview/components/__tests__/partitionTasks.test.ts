import { partitionTasksByStatus } from "../partitionTasks";
import { ALL_STATUSES, type Task, type TaskStatus } from "../../../shared/types";

function task(id: string, status: string, customColumnId: string | null = null): Task {
	return { id, status, customColumnId } as unknown as Task;
}

const noCustomColumns = () => false;

describe("partitionTasksByStatus", () => {
	it("loses no task, whatever the status", () => {
		const tasks = [
			...ALL_STATUSES.map((s: TaskStatus, i) => task(`ok-${i}`, s)),
			task("weird", ""),
			task("weirder", "not-a-status"),
		];
		const total = [...partitionTasksByStatus(tasks, noCustomColumns).values()].reduce((n, list) => n + list.length, 0);
		expect(total).toBe(tasks.length);
	});
});
