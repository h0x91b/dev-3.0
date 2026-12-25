import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "../../i18n";
import CoordinatorFinderModal from "../CoordinatorFinderModal";
import type { Project, Task } from "../../../shared/types";

const getAllProjectTasks = vi.fn();
vi.mock("../../rpc", () => ({
	api: { request: { getAllProjectTasks: (...args: unknown[]) => getAllProjectTasks(...args) } },
}));

function project(id: string, name: string): Project {
	return { id, name, path: `/tmp/${id}`, setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" };
}

function task(id: string, seq: number, projectId: string, over: Partial<Task> = {}): Task {
	return {
		id, seq, projectId, title: `Task ${id}`, status: "in-progress", taskType: "coordinator", worktreePath: `/tmp/${id}`, ...over,
	} as Task;
}

const PROJECTS = new Map([
	["p1", project("p1", "dev-3.0")],
	["p2", project("p2", "billing")],
]);

function renderModal(tasks: Task[], opts: { currentTaskId?: string | null } = {}) {
	getAllProjectTasks.mockResolvedValue([
		{ projectId: "p1", tasks: tasks.filter((t) => t.projectId === "p1"), todoCount: 0 },
		{ projectId: "p2", tasks: tasks.filter((t) => t.projectId === "p2"), todoCount: 0 },
	]);
	const onSelect = vi.fn();
	const onClose = vi.fn();
	render(
		<I18nProvider>
			<CoordinatorFinderModal
				projectById={PROJECTS}
				currentTaskId={opts.currentTaskId ?? null}
				mru={[]}
				onSelect={onSelect}
				onClose={onClose}
			/>
		</I18nProvider>,
	);
	return { onSelect, onClose };
}

beforeEach(() => {
	document.body.innerHTML = "";
	getAllProjectTasks.mockReset();
});

describe("CoordinatorFinderModal", () => {
	it("matches on project name and opens the chosen coordinator with Enter", async () => {
		const user = userEvent.setup();
		const { onSelect } = renderModal([
			task("a", 1, "p1", { title: "Coordinate the board" }),
			task("b", 2, "p2", { title: "Money desk" }),
		]);
		await screen.findByText("Money desk");
		await user.type(screen.getByRole("textbox"), "billing");
		await waitFor(() => expect(screen.queryByText("Coordinate the board")).toBeNull());
		await user.keyboard("{Enter}");
		expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: "b", projectId: "p2" }));
	});
});
