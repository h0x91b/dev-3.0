import { render, screen, fireEvent, act, within } from "@testing-library/react";
import { useState } from "react";
import TaskNotes from "../task-info-panel/TaskNotes";
import TaskNotesOverlay from "../TaskNotesOverlay";
import { api } from "../../rpc";
import type { AppAction } from "../../state";
import { I18nProvider } from "../../i18n";
import type { Project, Task, TaskNote } from "../../../shared/types";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			addTaskNote: vi.fn(),
			updateTaskNote: vi.fn(),
			deleteTaskNote: vi.fn(),
		},
	},
}));

vi.mock("../../toast", () => ({
	toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
	ToastHost: () => null,
}));

const project: Project = {
	id: "p1",
	name: "Test Project",
	path: "/tmp/test",
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "2025-01-01T00:00:00Z",
};

function aiNote(n: number, content = `note ${n}`): TaskNote {
	return {
		id: `n${n}`,
		content,
		source: "ai",
		createdAt: "2025-06-15T10:00:00Z",
		updatedAt: "2025-06-15T10:00:00Z",
	};
}

function makeTask(notes: TaskNote[]): Task {
	return {
		id: "t1",
		seq: 42,
		projectId: "p1",
		title: "Test task",
		description: "",
		status: "in-progress",
		baseBranch: "main",
		worktreePath: "/tmp/wt/t1",
		branchName: "dev3/task-t1",
		groupId: null,
		variantIndex: null,
		agentId: null,
		configId: null,
		createdAt: "2025-06-15T10:30:00Z",
		updatedAt: "2025-06-15T12:00:00Z",
		notes,
	};
}

describe("TaskNotes — inspector preview under the wide notes overlay", () => {
	it("keeps text typed in the preview when Show all opens before the save lands", async () => {
		Object.defineProperty(window, "innerWidth", { configurable: true, value: 1600 });
		const mine: TaskNote = { ...aiNote(4, ""), source: "user" };
		const notes = [aiNote(1), aiNote(2), aiNote(3), mine];
		vi.mocked(api.request.deleteTaskNote).mockClear();
		vi.mocked(api.request.updateTaskNote).mockImplementation(async ({ noteId, content }) =>
			makeTask(notes.map((note) => (note.id === noteId ? { ...note, content } : note))),
		);

		function InspectorThenOverlay() {
			const [task, setTask] = useState(makeTask(notes));
			const [overlay, setOverlay] = useState(false);
			const dispatch = (action: AppAction) => {
				if (action.type === "updateTask") setTask(action.task);
			};
			return (
				<I18nProvider>
					<div data-testid="preview">
						<TaskNotes task={task} project={project} dispatch={dispatch} onShowAll={() => setOverlay(true)} />
					</div>
					{overlay && <TaskNotesOverlay task={task} project={project} dispatch={dispatch} onClose={() => {}} />}
				</I18nProvider>
			);
		}
		render(<InspectorThenOverlay />);

		const preview = within(screen.getByTestId("preview")).getByRole("textbox");
		act(() => preview.focus());
		fireEvent.change(preview, { target: { value: "hello" } });
		// Clicking "Show all" blurs the preview well inside the 800 ms save delay.
		await act(async () => preview.blur());
		await act(async () => {
			fireEvent.click(screen.getByTestId("task-notes-show-all"));
		});

		const copy = within(screen.getByRole("dialog")).getByRole("textbox") as HTMLTextAreaElement;
		expect(copy.value).toBe("hello");
		act(() => copy.focus());
		await act(async () => copy.blur());
		expect(api.request.deleteTaskNote).not.toHaveBeenCalled();
		expect(api.request.updateTaskNote).toHaveBeenCalledWith(expect.objectContaining({ noteId: "n4", content: "hello" }));
	});
});

