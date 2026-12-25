import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import TaskDetailModal from "../TaskDetailModal";
import { I18nProvider } from "../../i18n";
import type { Project, Task, TaskStatus } from "../../../shared/types";
import type { AppAction } from "../../state";
import { resetPluginsForTests } from "../../plugins/runtime";
import { installTaskDetailSectionBuiltins } from "../../task-detail-sections/__tests__/install-builtins";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			editTask: vi.fn(),
			renameTask: vi.fn(),
			moveTask: vi.fn(),
			moveTaskToCustomColumn: vi.fn(),
			moveTaskToProject: vi.fn(),
			getProjects: vi.fn(),
			addTaskNote: vi.fn(),
			updateTaskNote: vi.fn(),
			deleteTaskNote: vi.fn(),
			deleteTask: vi.fn(),
			setTaskLabels: vi.fn(),
			uploadFileBase64: vi.fn(),
			pasteClipboardImage: vi.fn(),
			readImageBase64: vi.fn(),
			getTaskDetails: vi.fn(),
			getTaskTerminalBackend: vi.fn(() => new Promise(() => {})),
			getNativeTerminalAvailability: vi.fn(() => new Promise(() => {})),
		},
	},
}));

vi.mock("../../analytics", () => ({
	trackEvent: vi.fn(),
	agentNameFromId: vi.fn(() => "unknown"),
}));

vi.mock("../../utils/platform", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../utils/platform")>()),
	isTouchPrimary: vi.fn(() => false),
}));

vi.mock("../../confirm", () => ({
	confirm: vi.fn(() => Promise.resolve(true)),
}));

import { api } from "../../rpc";
import { confirm } from "../../confirm";
import { isTouchPrimary } from "../../utils/platform";

const mockedApi = vi.mocked(api, true);
const mockedConfirm = vi.mocked(confirm);
const mockedIsTouchPrimary = vi.mocked(isTouchPrimary);

const mockProject: Project = {
	id: "p1",
	name: "Test Project",
	path: "/home/user/test-project",
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "2025-01-01T00:00:00Z",
};

function makeTodoTask(overrides: Partial<Task> = {}): Task {
	return {
		id: "t1",
		seq: 42,
		projectId: "p1",
		title: "Auto-generated title",
		description: "Full task description that is longer than the title",
		status: "todo",
		baseBranch: "main",
		worktreePath: null,
		branchName: null,
		groupId: null,
		variantIndex: null,
		agentId: null,
		configId: null,
		createdAt: "2025-01-01T00:00:00Z",
		updatedAt: "2025-01-01T00:00:00Z",
		...overrides,
	};
}

function makeFileList(files: File[]): FileList {
	return {
		length: files.length,
		item: (index: number) => files[index] ?? null,
		...Object.fromEntries(files.map((file, index) => [index, file])),
	} as unknown as FileList;
}

function dispatchDrop(target: Element, files: File[]) {
	const event = new MouseEvent("drop", { bubbles: true, cancelable: true });
	Object.defineProperty(event, "dataTransfer", {
		value: {
			files: makeFileList(files),
			dropEffect: "copy" as const,
		},
	});
	act(() => {
		target.dispatchEvent(event);
	});
}

function renderModal(
	task: Task,
	props: {
		dispatch?: React.Dispatch<AppAction>;
		onClose?: () => void;
		onLaunchVariants?: (task: Task, targetStatus: TaskStatus) => void;
	} = {},
) {
	return render(
		<I18nProvider>
			<TaskDetailModal
				task={task}
				project={mockProject}
				dispatch={props.dispatch ?? vi.fn()}
				onClose={props.onClose ?? vi.fn()}
				onLaunchVariants={props.onLaunchVariants ?? vi.fn()}
			/>
		</I18nProvider>,
	);
}

describe("TaskDetailModal", () => {
	beforeEach(async () => {
		vi.clearAllMocks();
		resetPluginsForTests();
		await installTaskDetailSectionBuiltins();
	});

	describe("focus trap", () => {
		it("traps focus inside the dialog on open", () => {
			renderModal(makeTodoTask());
			const dialog = screen.getByRole("dialog");
			expect(dialog.contains(document.activeElement)).toBe(true);
		});

		it("traps focus inside the archived dialog on open", () => {
			renderModal(makeTodoTask({ status: "completed" }));
			const dialog = screen.getByRole("dialog");
			expect(dialog.contains(document.activeElement)).toBe(true);
		});
	});

	describe("title rename", () => {
		it("shows a visible rename button for todo tasks without requiring hover", () => {
			const task = makeTodoTask();
			renderModal(task);

			const renameBtn = screen.getByTitle("Edit title");
			expect(renameBtn).toBeInTheDocument();
			// The button should NOT have opacity-0 class (should be always visible)
			expect(renameBtn.className).not.toContain("opacity-0");
		});

		it("clicking a running task's title text starts rename", async () => {
			const task = makeTodoTask({ status: "in-progress", worktreePath: "/tmp/wt" });
			renderModal(task);
			const user = userEvent.setup();

			// Click the title text itself
			const titleEl = screen.getByText("Auto-generated title");
			await user.click(titleEl);

			// Should enter rename mode — input should appear
			const renameInput = screen.getByRole("textbox");
			expect(renameInput).toBeInTheDocument();
			expect(renameInput).toHaveValue("Auto-generated title");
			expect(screen.getByText("Enter to save · Esc to cancel")).toBeInTheDocument();
		});

		it("saves renamed title on Enter", async () => {
			const task = makeTodoTask();
			const dispatch = vi.fn();
			const updatedTask = { ...task, customTitle: "New title" };
			mockedApi.request.renameTask.mockResolvedValue(updatedTask);
			renderModal(task, { dispatch });
			const user = userEvent.setup();

			// Click rename button
			await user.click(screen.getByTitle("Edit title"));

			const input = screen.getByRole("textbox");
			await user.clear(input);
			await user.type(input, "New title");
			await user.keyboard("{Enter}");

			expect(mockedApi.request.renameTask).toHaveBeenCalledWith({
				taskId: "t1",
				projectId: "p1",
				customTitle: "New title",
			});
		});

		it("cancels rename on Escape", async () => {
			const task = makeTodoTask();
			renderModal(task);
			const user = userEvent.setup();

			await user.click(screen.getByTitle("Edit title"));
			expect(screen.getByRole("textbox")).toBeInTheDocument();

			await user.keyboard("{Escape}");
			expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
		});
	});

	describe("description markdown", () => {
		const source = "# Goal\n\n- fix `paths.ts`\n- after seq:2076";

		it("renders the description as Markdown in view mode, refs as chips", () => {
			renderModal(makeTodoTask({ customTitle: "Custom", description: source }));
			const body = screen.getByTestId("task-description-markdown");

			expect(body.querySelector("h1")).toHaveTextContent("Goal");
			expect(body.querySelectorAll("li")).toHaveLength(2);
			expect(body.querySelector("li code")).toHaveTextContent("paths.ts");
			expect(body.querySelector("[data-task-ref='seq:2076']")).not.toBeNull();
			expect(body).not.toHaveTextContent("# Goal");
		});

		it("renders an archived task's description as Markdown too", () => {
			renderModal(makeTodoTask({ status: "completed", customTitle: "Custom", description: source }));
			expect(screen.getByTestId("task-description-markdown").querySelector("h1")).toHaveTextContent("Goal");
		});

		it("edits the raw Markdown source in a plain textarea", async () => {
			renderModal(makeTodoTask({ customTitle: "Custom", description: source }));
			const user = userEvent.setup();

			await user.click(screen.getByText("Edit"));

			expect(screen.getByRole("textbox")).toHaveValue(source);
			expect(screen.queryByTestId("task-description-markdown")).not.toBeInTheDocument();
		});
	});

	describe("description edit", () => {
		it("shows edit button for todo tasks", () => {
			const task = makeTodoTask();
			renderModal(task);

			expect(screen.getByText("Edit")).toBeInTheDocument();
		});

		it("does not show edit button for active tasks", () => {
			const task = makeTodoTask({ status: "in-progress", worktreePath: "/tmp/wt" });
			renderModal(task);

			expect(screen.queryByText("Edit")).not.toBeInTheDocument();
		});

		it("keeps the saved custom title in the heading while the description editor is open", async () => {
			const task = makeTodoTask({ customTitle: "My custom title", description: "original" });
			const { container } = renderModal(task);
			const user = userEvent.setup();

			await user.click(screen.getByText("Edit"));
			await user.type(screen.getByRole("textbox"), " changed{Enter}second line");

			expect(container.querySelector("#task-detail-title")).toHaveTextContent("My custom title");
			expect(screen.queryByText("original changed second line", { selector: "span" })).not.toBeInTheDocument();
		});

		it("previews the generated title while editing a task without a custom title", async () => {
			const task = makeTodoTask({ description: "original" });
			const { container } = renderModal(task);
			const user = userEvent.setup();

			await user.click(screen.getByText("Edit"));
			const textarea = screen.getByRole("textbox");
			await user.clear(textarea);
			await user.type(textarea, "Fresh description");

			expect(container.querySelector("#task-detail-title")).toHaveTextContent("Fresh description");
		});

		it("keeps one editor open at a time: no description Edit while the title editor is open", async () => {
			renderModal(makeTodoTask());
			const user = userEvent.setup();

			await user.click(screen.getByTitle("Edit title"));
			expect(screen.queryByText("Edit")).not.toBeInTheDocument();
			expect(screen.getAllByRole("textbox")).toHaveLength(1);

			await user.keyboard("{Escape}");
			expect(screen.getByText("Edit")).toBeInTheDocument();
		});

		it("keeps one editor open at a time: no title rename while the description editor is open", async () => {
			renderModal(makeTodoTask());
			const user = userEvent.setup();

			await user.click(screen.getByText("Edit"));
			expect(screen.queryByTitle("Edit title")).not.toBeInTheDocument();
			await user.click(document.getElementById("task-detail-title")!);
			expect(screen.getAllByRole("textbox")).toHaveLength(1);
		});

		it("clicking an auto-generated title on a todo task opens the description editor", async () => {
			renderModal(makeTodoTask({ description: "the brief" }));
			const user = userEvent.setup();

			await user.click(document.getElementById("task-detail-title")!);
			expect(screen.getByRole("textbox")).toHaveValue("the brief");
		});

		it("clicking a custom title still opens the title editor", async () => {
			renderModal(makeTodoTask({ customTitle: "My custom title" }));
			const user = userEvent.setup();

			await user.click(document.getElementById("task-detail-title")!);
			expect(screen.getByRole("textbox")).toHaveValue("My custom title");
			expect(screen.getByText("Enter to save · Esc to cancel")).toBeInTheDocument();
		});

		it("the pencil still renames a task with an auto-generated title", async () => {
			renderModal(makeTodoTask({ description: "the brief" }));
			const user = userEvent.setup();

			await user.click(screen.getByTitle("Edit title"));
			expect(screen.getByText("Enter to save · Esc to cancel")).toBeInTheDocument();
		});

		it("opens the description editor with the caret at the end", async () => {
			const setRange = vi.spyOn(HTMLTextAreaElement.prototype, "setSelectionRange");
			renderModal(makeTodoTask({ description: "the brief" }));
			const user = userEvent.setup();

			await user.click(screen.getByText("Edit"));
			await waitFor(() => expect(screen.getByRole("textbox")).toHaveFocus());
			expect(setRange).toHaveBeenCalledWith("the brief".length, "the brief".length);
			setRange.mockRestore();
		});

		it("pins the description editor's hint row to the bottom of the scroll area", async () => {
			renderModal(makeTodoTask());
			const user = userEvent.setup();

			await user.click(screen.getByText("Edit"));
			expect(screen.getByTestId("description-edit-hint")).toHaveClass("sticky", "bottom-0", "-mx-6");
		});

		it("drops the separate Save/Cancel buttons from both editors", async () => {
			renderModal(makeTodoTask({ customTitle: "Custom" }));
			const user = userEvent.setup();

			await user.click(screen.getByText("Edit"));
			expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
			expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
			await user.keyboard("{Escape}");

			await user.click(screen.getByTitle("Edit title"));
			expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
			expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
			expect(screen.getByRole("button", { name: "Reset to auto" })).toBeInTheDocument();
		});

		it("labels Run as Save & Run only once the open description has changed", async () => {
			renderModal(makeTodoTask());
			const user = userEvent.setup();

			await user.click(screen.getByText("Edit"));
			expect(screen.getByRole("button", { name: "Run" })).toBeInTheDocument();
			await user.type(screen.getByRole("textbox"), " more");
			expect(screen.getByRole("button", { name: "Save & Run" })).toBeInTheDocument();
			expect(screen.queryByRole("button", { name: "Run" })).not.toBeInTheDocument();
		});

		it("uploads an image dropped into the edit textarea and appends the saved path", async () => {
			mockedApi.request.uploadFileBase64.mockResolvedValue({ path: "/tmp/uploaded-drop.png" });
			mockedApi.request.readImageBase64.mockResolvedValue({ dataUrl: "data:image/png;base64,AAAA" });
			const task = makeTodoTask({ description: "original" });
			renderModal(task);
			const user = userEvent.setup();

			await user.click(screen.getByText("Edit"));
			const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
			// Caret at end so the inserted path is appended deterministically.
			textarea.selectionStart = textarea.value.length;
			textarea.selectionEnd = textarea.value.length;
			const file = new File(["abc"], "drop.jpg", { type: "image/jpeg", lastModified: 1711111111111 });

			// The textarea's parent is the drop-zone wrapper carrying the DnD handlers.
			dispatchDrop(textarea.parentElement!, [file]);

			await waitFor(() => {
				expect(mockedApi.request.uploadFileBase64).toHaveBeenCalledWith({
					projectId: "p1",
					base64: "YWJj",
					filename: "drop.jpg",
					mimeType: "image/jpeg",
				});
			});
			await waitFor(() => {
				expect(textarea.value).toBe("original\n/tmp/uploaded-drop.png\n");
			});
		});
	});

	describe("footer actions", () => {
		it("shows the Run button for todo tasks", () => {
			renderModal(makeTodoTask());
			expect(screen.getByRole("button", { name: "Run" })).toBeInTheDocument();
		});

		it("does not show the footer (Run/Delete) for active tasks", () => {
			renderModal(makeTodoTask({ status: "in-progress", worktreePath: "/tmp/wt" }));
			expect(screen.queryByRole("button", { name: "Run" })).not.toBeInTheDocument();
			expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();
		});

		it("does not show the footer for archived tasks", () => {
			renderModal(makeTodoTask({ status: "completed" }));
			expect(screen.queryByRole("button", { name: "Run" })).not.toBeInTheDocument();
		});

		it("clicking Run closes the modal and launches the variants flow", async () => {
			const task = makeTodoTask();
			const onClose = vi.fn();
			const onLaunchVariants = vi.fn();
			renderModal(task, { onClose, onLaunchVariants });
			const user = userEvent.setup();

			await user.click(screen.getByRole("button", { name: "Run" }));

			expect(onClose).toHaveBeenCalledTimes(1);
			expect(onLaunchVariants).toHaveBeenCalledWith(task, "in-progress");
		});

		it("clicking Run with an unsaved description edit saves it before launching", async () => {
			const task = makeTodoTask({ description: "original" });
			const updated = { ...task, description: "edited brief" };
			const dispatch = vi.fn();
			const onClose = vi.fn();
			const onLaunchVariants = vi.fn();
			mockedApi.request.editTask.mockResolvedValue(updated);
			renderModal(task, { dispatch, onClose, onLaunchVariants });
			const user = userEvent.setup();

			await user.click(screen.getByText("Edit"));
			const textarea = screen.getByRole("textbox");
			await user.clear(textarea);
			await user.type(textarea, "edited brief");
			await user.click(screen.getByRole("button", { name: "Save & Run" }));

			expect(mockedApi.request.editTask).toHaveBeenCalledWith({
				taskId: "t1",
				projectId: "p1",
				description: "edited brief",
			});
			expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", task: updated });
			expect(onLaunchVariants).toHaveBeenCalledWith(updated, "in-progress");
			expect(mockedApi.request.editTask.mock.invocationCallOrder[0])
				.toBeLessThan(onLaunchVariants.mock.invocationCallOrder[0]);
		});

		it("clicking Run does not launch when saving the edited description fails", async () => {
			const task = makeTodoTask({ description: "original" });
			const onClose = vi.fn();
			const onLaunchVariants = vi.fn();
			mockedApi.request.editTask.mockRejectedValue(new Error("disk full"));
			renderModal(task, { onClose, onLaunchVariants });
			const user = userEvent.setup();

			await user.click(screen.getByText("Edit"));
			await user.type(screen.getByRole("textbox"), " more");
			await user.click(screen.getByRole("button", { name: "Save & Run" }));

			expect(onLaunchVariants).not.toHaveBeenCalled();
			expect(onClose).not.toHaveBeenCalled();
			expect(screen.getByRole("textbox")).toHaveValue("original more");
		});

		it("Run waits for an in-flight description save and is disabled meanwhile", async () => {
			const task = makeTodoTask({ description: "original" });
			const updated = { ...task, description: "original more" };
			const onLaunchVariants = vi.fn();
			let resolveSave!: (t: Task) => void;
			mockedApi.request.editTask.mockReturnValue(new Promise<Task>((r) => { resolveSave = r; }));
			renderModal(task, { onLaunchVariants });
			const user = userEvent.setup();

			await user.click(screen.getByText("Edit"));
			await user.type(screen.getByRole("textbox"), " more");
			await user.click(screen.getByRole("button", { name: "Save & Run" }));

			expect(screen.getByRole("button", { name: "Save & Run" })).toBeDisabled();
			expect(onLaunchVariants).not.toHaveBeenCalled();

			await act(async () => resolveSave(updated));
			expect(onLaunchVariants).toHaveBeenCalledTimes(1);
			expect(onLaunchVariants).toHaveBeenCalledWith(updated, "in-progress");
		});

		it("disables Run while the open description editor is empty", async () => {
			renderModal(makeTodoTask());
			const user = userEvent.setup();

			await user.click(screen.getByText("Edit"));
			await user.clear(screen.getByRole("textbox"));

			expect(screen.getByRole("button", { name: "Run" })).toBeDisabled();
		});

		it("clicking Run while editing an unchanged description launches without saving", async () => {
			const task = makeTodoTask();
			const onLaunchVariants = vi.fn();
			renderModal(task, { onLaunchVariants });
			const user = userEvent.setup();

			await user.click(screen.getByText("Edit"));
			await user.click(screen.getByRole("button", { name: "Run" }));

			expect(mockedApi.request.editTask).not.toHaveBeenCalled();
			expect(onLaunchVariants).toHaveBeenCalledWith(task, "in-progress");
		});

		it("closing with X saves an open description edit before closing", async () => {
			const task = makeTodoTask({ description: "original" });
			const updated = { ...task, description: "original more" };
			const dispatch = vi.fn();
			const onClose = vi.fn();
			mockedApi.request.editTask.mockResolvedValue(updated);
			renderModal(task, { dispatch, onClose });
			const user = userEvent.setup();

			await user.click(screen.getByText("Edit"));
			await user.type(screen.getByRole("textbox"), " more");
			await user.click(screen.getByTitle("Close"));

			expect(mockedApi.request.editTask).toHaveBeenCalledWith({
				taskId: "t1",
				projectId: "p1",
				description: "original more",
			});
			expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", task: updated });
			expect(onClose).toHaveBeenCalledTimes(1);
		});

		it("closing with X saves an open title edit before closing", async () => {
			const task = makeTodoTask();
			const updated = { ...task, customTitle: "Renamed" };
			const onClose = vi.fn();
			mockedApi.request.renameTask.mockResolvedValue(updated);
			renderModal(task, { onClose });
			const user = userEvent.setup();

			await user.click(screen.getByTitle("Edit title"));
			await user.clear(screen.getByRole("textbox"));
			await user.type(screen.getByRole("textbox"), "Renamed");
			await user.click(screen.getByTitle("Close"));

			expect(mockedApi.request.renameTask).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", customTitle: "Renamed" });
			expect(onClose).toHaveBeenCalledTimes(1);
		});

		it("closing with X stays open when saving the edited title fails", async () => {
			const onClose = vi.fn();
			mockedApi.request.renameTask.mockRejectedValue(new Error("disk full"));
			renderModal(makeTodoTask(), { onClose });
			const user = userEvent.setup();

			await user.click(screen.getByTitle("Edit title"));
			await user.type(screen.getByRole("textbox"), " more");
			await user.click(screen.getByTitle("Close"));

			expect(onClose).not.toHaveBeenCalled();
			expect(screen.getByRole("textbox")).toHaveValue("Auto-generated title more");
		});

		it("on touch, both editors keep a Cancel button that discards the edit", async () => {
			mockedIsTouchPrimary.mockReturnValue(true);
			try {
				renderModal(makeTodoTask({ description: "original" }));
				const user = userEvent.setup();

				await user.click(screen.getByText("Edit"));
				await user.type(screen.getByRole("textbox"), " more");
				expect(screen.getByText("Closing saves")).toBeInTheDocument();
				await user.click(screen.getByRole("button", { name: "Cancel" }));
				expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
				expect(mockedApi.request.editTask).not.toHaveBeenCalled();

				await user.click(screen.getByTitle("Edit title"));
				await user.click(screen.getByRole("button", { name: "Cancel" }));
				expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
				expect(mockedApi.request.renameTask).not.toHaveBeenCalled();
			} finally {
				mockedIsTouchPrimary.mockReturnValue(false);
			}
		});

		it("explains on hover that an auto title edits the description", () => {
			renderModal(makeTodoTask());
			expect(document.getElementById("task-detail-title")).toHaveAttribute(
				"title",
				"Edit the description — the title follows its first line",
			);
		});

		it("closing with X stays open when saving the edited description fails", async () => {
			const onClose = vi.fn();
			mockedApi.request.editTask.mockRejectedValue(new Error("disk full"));
			renderModal(makeTodoTask({ description: "original" }), { onClose });
			const user = userEvent.setup();

			await user.click(screen.getByText("Edit"));
			await user.type(screen.getByRole("textbox"), " more");
			await user.click(screen.getByTitle("Close"));

			expect(onClose).not.toHaveBeenCalled();
			expect(screen.getByRole("textbox")).toHaveValue("original more");
		});

		it("clicking Delete confirms, deletes the task and closes", async () => {
			const task = makeTodoTask();
			const dispatch = vi.fn();
			const onClose = vi.fn();
			mockedConfirm.mockResolvedValueOnce(true);
			mockedApi.request.deleteTask.mockResolvedValue(undefined as never);
			renderModal(task, { dispatch, onClose });
			const user = userEvent.setup();

			await user.click(screen.getByRole("button", { name: "Delete" }));

			expect(mockedConfirm).toHaveBeenCalledTimes(1);
			expect(mockedApi.request.deleteTask).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1" });
			expect(dispatch).toHaveBeenCalledWith({ type: "removeTask", taskId: "t1" });
			expect(onClose).toHaveBeenCalledTimes(1);
		});

		it("moving to a project calls the RPC, dispatches removal, and closes", async () => {
			const task = makeTodoTask();
			const dispatch = vi.fn();
			const onClose = vi.fn();
			const dest: Project = { ...mockProject, id: "p2", name: "Destination", path: "/home/user/dest" };
			mockedApi.request.getProjects.mockResolvedValue([mockProject, dest]);
			mockedApi.request.moveTaskToProject.mockResolvedValue({ ...task, projectId: "p2" });
			renderModal(task, { dispatch, onClose });
			const user = userEvent.setup();

			await user.click(screen.getByRole("button", { name: "Move to project…" }));
			await user.click(await screen.findByText("Destination"));

			expect(mockedApi.request.moveTaskToProject).toHaveBeenCalledWith({
				taskId: "t1",
				fromProjectId: "p1",
				toProjectId: "p2",
			});
			expect(dispatch).toHaveBeenCalledWith({ type: "removeTask", taskId: "t1" });
			expect(onClose).toHaveBeenCalledTimes(1);
		});

		it("does not delete when the confirmation is declined", async () => {
			const task = makeTodoTask();
			const onClose = vi.fn();
			mockedConfirm.mockResolvedValueOnce(false);
			renderModal(task, { onClose });
			const user = userEvent.setup();

			await user.click(screen.getByRole("button", { name: "Delete" }));

			expect(mockedApi.request.deleteTask).not.toHaveBeenCalled();
			expect(onClose).not.toHaveBeenCalled();
		});

		it("removes an assigned label via the chip remove button", async () => {
			const task = makeTodoTask({ labelIds: ["L1"] });
			const project: Project = {
				...mockProject,
				labels: [{ id: "L1", name: "Bug", color: "#ef4444" }],
			};
			const dispatch = vi.fn();
			mockedApi.request.setTaskLabels.mockResolvedValue({ ...task, labelIds: [] });
			const user = userEvent.setup();
			render(
				<I18nProvider>
					<TaskDetailModal
						task={task}
						project={project}
						dispatch={dispatch}
						onClose={vi.fn()}
						onLaunchVariants={vi.fn()}
					/>
				</I18nProvider>,
			);

			await user.click(screen.getByRole("button", { name: /remove/i }));

			expect(mockedApi.request.setTaskLabels).toHaveBeenCalledWith({
				taskId: "t1",
				projectId: "p1",
				labelIds: [],
			});
		});
	});
	describe("archived shared outputs", () => {
		const image = {
			id: "img-1",
			storedPath: "/wt/shared-images/img-1.png",
			originalPath: "/tmp/img-1.png",
			name: "qa-before.png",
			mime: "image/png",
			bytes: 10,
			createdAt: 1_780_000_000_000,
		};
		const artifact = {
			id: "art-1",
			kind: "html" as const,
			title: "QA report",
			name: "index.html",
			storedPath: "/wt/shared-artifacts/art-1/index.html",
			originalPath: "/tmp/index.html",
			bytes: 10,
			createdAt: 1_780_000_000_000,
			assets: [],
		};

		it("lists the agent's images and artifacts for a completed task", () => {
			renderModal(makeTodoTask({ status: "completed", sharedImages: [image], sharedArtifacts: [artifact] }));
			expect(screen.getByTestId("shared-image-link")).toHaveTextContent("qa-before.png");
			expect(screen.getByTestId("shared-artifact-link")).toHaveTextContent("QA report");
		});

		it("loads the rest of a task the browser board holds only as a card, and shows no empty sections meanwhile", async () => {
			const card = makeTodoTask({ status: "completed", description: "", cardOnly: "bare" });
			const whole = makeTodoTask({ status: "completed", description: "The whole story", sharedArtifacts: [artifact] });
			mockedApi.request.getTaskDetails.mockResolvedValue(whole);
			const pushed = vi.fn();
			window.addEventListener("rpc:taskUpdated", pushed);
			const { rerender } = renderModal(card);
			expect(screen.getByRole("status")).toHaveTextContent("Loading task details…");
			expect(screen.queryByText("Notes")).toBeNull();
			await waitFor(() => expect(pushed).toHaveBeenCalledTimes(1));
			window.removeEventListener("rpc:taskUpdated", pushed);
			expect(mockedApi.request.getTaskDetails).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1" });
			const { task } = (pushed.mock.calls[0]![0] as CustomEvent<{ task: Task }>).detail;
			rerender(<I18nProvider><TaskDetailModal task={task} project={mockProject} dispatch={vi.fn()} onClose={vi.fn()} /></I18nProvider>);
			expect(screen.queryByRole("status")).toBeNull();
			expect(screen.getByText("The whole story")).toBeInTheDocument();
			expect(screen.getByTestId("shared-artifact-link")).toHaveTextContent("QA report");
		});

		it("omits the section when the task produced neither", () => {
			renderModal(makeTodoTask({ status: "completed" }));
			expect(screen.queryByTestId("shared-outputs-list")).toBeNull();
		});
	});
	describe("archived pull requests", () => {
		it("links every PR the task had, newest first", () => {
			renderModal(makeTodoTask({
				status: "completed",
				prNumber: 12,
				prUrl: "https://github.com/o/r/pull/12",
				pullRequests: [
					{ number: 9, url: "https://github.com/o/r/pull/9", state: "MERGED", firstSeenAt: "2026-09-28T00:00:00Z" },
					{ number: 12, url: "https://github.com/o/r/pull/12", state: "MERGED", firstSeenAt: "2026-09-29T00:00:00Z" },
				],
			}));
			const links = within(screen.getByTestId("task-detail-pull-requests")).getAllByRole("link");
			expect(links.map((link) => link.textContent)).toEqual(["#12Merged", "#9Merged"]);
			expect(links[1]).toHaveAttribute("href", "https://github.com/o/r/pull/9");
			expect(links[1]).toHaveClass("text-pr-merged");
		});

		it("names and tints each PR by its own state, leaving an unseen one a plain link", () => {
			renderModal(makeTodoTask({
				status: "completed",
				pullRequests: [
					{ number: 3, url: "https://github.com/o/r/pull/3", state: "CLOSED", firstSeenAt: "2026-09-27T00:00:00Z" },
					{ number: 4, url: "https://github.com/o/r/pull/4", state: null, firstSeenAt: "2026-09-28T00:00:00Z" },
				],
			}));
			const [unseen, closed] = within(screen.getByTestId("task-detail-pull-requests")).getAllByRole("link");
			expect(closed).toHaveTextContent("#3Closed");
			expect(closed).toHaveClass("text-danger");
			expect(unseen).toHaveTextContent(/^#4$/);
			expect(unseen).toHaveClass("text-accent");
		});

		it("falls back to the legacy PR fields of a task no ledger was written for", () => {
			renderModal(makeTodoTask({ status: "completed", prNumber: 7, prUrl: "https://github.com/o/r/pull/7" }));
			expect(within(screen.getByTestId("task-detail-pull-requests")).getByRole("link")).toHaveTextContent("#7");
		});

		it("omits the row for a task that never had a PR", () => {
			renderModal(makeTodoTask({ status: "completed" }));
			expect(screen.queryByTestId("task-detail-pull-requests")).toBeNull();
		});
	});

	describe("archived reopen", () => {
		it.each(["completed", "cancelled"] as const)("reopens a %s task to Agent is Working in one click", async (status) => {
			const dispatch = vi.fn();
			const onClose = vi.fn();
			const user = userEvent.setup();
			mockedApi.request.moveTask.mockResolvedValue(makeTodoTask({ status: "in-progress" }));

			renderModal(makeTodoTask({ status }), { dispatch, onClose });
			await user.click(screen.getByTestId("archived-task-reopen"));

			await waitFor(() => expect(mockedApi.request.moveTask).toHaveBeenCalledWith(
				expect.objectContaining({ taskId: "t1", newStatus: "in-progress" }),
			));
			expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
				type: "updateTask",
				task: expect.objectContaining({ status: "in-progress" }),
			}));
			expect(onClose).toHaveBeenCalled();
		});
	});
});
