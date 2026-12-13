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

function renderNotes(notes: TaskNote[], opts?: { variant?: "preview" | "full"; onShowAll?: () => void }) {
	return render(
		<I18nProvider>
			<TaskNotes
				task={makeTask(notes)}
				project={project}
				dispatch={vi.fn()}
				variant={opts?.variant}
				onShowAll={opts?.onShowAll}
			/>
		</I18nProvider>,
	);
}

/** happy-dom reports 0 for both metrics, so overflow has to be simulated. */
function forceOverflow(overflowing: boolean) {
	Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
		configurable: true,
		get: () => (overflowing ? 400 : 100),
	});
	Object.defineProperty(HTMLElement.prototype, "clientHeight", {
		configurable: true,
		get: () => 100,
	});
}

describe("TaskNotes", () => {
	afterEach(() => {
		// @ts-expect-error — restoring the happy-dom defaults
		delete HTMLElement.prototype.scrollHeight;
		// @ts-expect-error — restoring the happy-dom defaults
		delete HTMLElement.prototype.clientHeight;
	});

	it("renders every note when the task has at most the preview count", () => {
		renderNotes([aiNote(1), aiNote(2), aiNote(3)]);

		expect(screen.getByText("note 1")).toBeTruthy();
		expect(screen.getByText("note 3")).toBeTruthy();
		expect(screen.queryByTestId("task-notes-show-all")).toBeNull();
	});

	it("keeps only the newest three notes inline and offers the full log", () => {
		const onShowAll = vi.fn();
		renderNotes([aiNote(1), aiNote(2), aiNote(3), aiNote(4), aiNote(5)], { onShowAll });

		expect(screen.queryByText("note 1")).toBeNull();
		expect(screen.queryByText("note 2")).toBeNull();
		expect(screen.getByText("note 3")).toBeTruthy();
		expect(screen.getByText("note 5")).toBeTruthy();

		const showAll = screen.getByTestId("task-notes-show-all");
		expect(showAll.textContent).toContain("5");
		fireEvent.click(showAll);
		expect(onShowAll).toHaveBeenCalledOnce();
	});

	it("shows the total count next to the section title", () => {
		renderNotes([aiNote(1), aiNote(2), aiNote(3), aiNote(4)], { onShowAll: vi.fn() });
		expect(screen.getByTestId("task-notes-count").textContent).toBe("4");
	});

	it("renders the whole log without a show-all row in the full variant", () => {
		renderNotes([aiNote(1), aiNote(2), aiNote(3), aiNote(4), aiNote(5)], { variant: "full", onShowAll: vi.fn() });

		expect(screen.getByText("note 1")).toBeTruthy();
		expect(screen.getByText("note 5")).toBeTruthy();
		expect(screen.queryByTestId("task-notes-show-all")).toBeNull();
	});

	it("has no show-all row when no full-log surface is wired", () => {
		renderNotes([aiNote(1), aiNote(2), aiNote(3), aiNote(4)]);
		expect(screen.queryByTestId("task-notes-show-all")).toBeNull();
	});

	it("clamps an agent note and unfolds it on demand", () => {
		forceOverflow(true);
		renderNotes([aiNote(1, "a very long agent note")]);

		const body = screen.getByTestId("note-body");
		expect(body.className).toContain("line-clamp-6");

		const toggle = screen.getByText("Show more");
		fireEvent.click(toggle);
		expect(screen.getByTestId("note-body").className).not.toContain("line-clamp-6");
		expect(screen.getByText("Show less")).toBeTruthy();
	});

	it("offers no unfold affordance on a note that already fits", () => {
		forceOverflow(false);
		renderNotes([aiNote(1, "short")]);

		expect(screen.getByTestId("note-body").className).toContain("line-clamp-6");
		expect(screen.queryByText("Show more")).toBeNull();
	});
});

describe("TaskNotes — inspector preview under the wide notes overlay", () => {
	/** The wide inspector keeps its preview mounted while the overlay is open, as TaskHeader does. */
	function InspectorWithOverlay({ initial }: { initial: Task }) {
		const [task, setTask] = useState(initial);
		const dispatch = (action: AppAction) => {
			if (action.type === "updateTask") setTask(action.task);
		};
		return (
			<I18nProvider>
				<div data-testid="preview">
					<TaskNotes task={task} project={project} dispatch={dispatch} onShowAll={() => {}} />
				</div>
				<TaskNotesOverlay task={task} project={project} dispatch={dispatch} onClose={() => {}} />
			</I18nProvider>
		);
	}

	it("focuses the new note only where + Add Note was pressed, and keeps it", async () => {
		Object.defineProperty(window, "innerWidth", { configurable: true, value: 1600 });
		const notes = [aiNote(1), aiNote(2), aiNote(3), aiNote(4)];
		const blank: TaskNote = { ...aiNote(5, ""), source: "user" };
		vi.mocked(api.request.addTaskNote).mockResolvedValue(makeTask([...notes, blank]));
		render(<InspectorWithOverlay initial={makeTask(notes)} />);

		const dialog = screen.getByRole("dialog");
		await act(async () => {
			fireEvent.click(within(dialog).getByText("+ Add Note"));
		});

		// The newest note is in both lists; only the overlay's copy took focus.
		const editors = screen.getAllByPlaceholderText(/./).filter((el) => el.tagName === "TEXTAREA");
		expect(editors).toHaveLength(2);
		expect(dialog.contains(document.activeElement)).toBe(true);
		expect(api.request.deleteTaskNote).not.toHaveBeenCalled();
	});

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

