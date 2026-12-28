import { act, render, screen, waitFor } from "@testing-library/react";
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
import { _resetUnsentEdits } from "../../unsent-edits";

beforeEach(() => _resetUnsentEdits());

const mockedApi = vi.mocked(api, true);
const mockedConfirm = vi.mocked(confirm);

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

	describe("title rename", () => {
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
	});

	describe("description edit", () => {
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
