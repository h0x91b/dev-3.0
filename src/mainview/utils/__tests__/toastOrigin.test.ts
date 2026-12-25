import { describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../../shared/types";
import { resolveToastOriginFrom } from "../toastOrigin";

const projects = [{ id: "p1", name: "dev-3.0" }, { id: "p2", name: "site" }] as Project[];
const boardTasks = [{ id: "t1", seq: 42, projectId: "p1", title: "Fix the thing" }] as Task[];

function resolve(origin: { taskId?: string; projectId?: string }) {
	const open = { task: vi.fn(), taskElsewhere: vi.fn(), project: vi.fn() };
	return { result: resolveToastOriginFrom(origin, boardTasks, projects, open), open };
}

describe("resolveToastOriginFrom", () => {
	it("hands a task on another board to the click-time lookup, named by that board", () => {
		const { result, open } = resolve({ taskId: "t9", projectId: "p2" });
		expect(result?.context).toBe("site");
		result?.onClick?.();
		// Never the blind open: the task may be finished or deleted by the time of the click.
		expect(open.taskElsewhere).toHaveBeenCalledWith("t9", "p2");
		expect(open.task).not.toHaveBeenCalled();
		expect(open.project).not.toHaveBeenCalled();
	});
});
