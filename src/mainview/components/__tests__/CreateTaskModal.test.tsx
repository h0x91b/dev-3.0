import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import CreateTaskModal from "../CreateTaskModal";
import { I18nProvider } from "../../i18n";
import { COORDINATOR_PROMPT, type GlobalSettings, type Project, type Task } from "../../../shared/types";
import type { AppAction } from "../../state";

vi.mock("../../rpc", () => ({
	api: {
	request: {
			getSystemMemory: vi.fn().mockResolvedValue(null),
			createTask: vi.fn(),
			renameTask: vi.fn(),
			editTask: vi.fn(),
			listBranches: vi.fn(),
			fetchBranches: vi.fn(),
			setTaskLabels: vi.fn(),
			createLabel: vi.fn(),
			getTaskStartBranch: vi.fn(),
			resolvePrUrl: vi.fn(),
			uploadFileBase64: vi.fn(),
			uploadImageBase64: vi.fn(),
			readImageBase64: vi.fn(),
			openImageFile: vi.fn(),
			listAgentSkills: vi.fn(),
			getGlobalSettings: vi.fn().mockResolvedValue({}),
			inspectOpsFolder: vi.fn(),
			getAllProjectTasks: vi.fn().mockResolvedValue([]),
		},
	},
	isElectrobun: false,
}));

vi.mock("../../folder-picker", () => ({
	openFolderPicker: vi.fn(),
}));

vi.mock("../../analytics", () => ({
	trackEvent: vi.fn(),
}));

import { api } from "../../rpc";
import { openFolderPicker } from "../../folder-picker";

const mockedApi = vi.mocked(api, true);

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

const otherProject: Project = {
	id: "p2",
	name: "Other Project",
	path: "/home/user/other-project",
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "2025-01-02T00:00:00Z",
};

const mockTask: Task = {
	id: "t1",
	seq: 1,
	projectId: "p1",
	title: "Test task",
	description: "Test task description",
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
};

function renderModal(props: {
	dispatch?: React.Dispatch<AppAction>;
	onClose?: () => void;
	onCreateAndRun?: (task: Task) => void;
	project?: Project;
	projects?: Project[];
	draftTask?: Task;
	initialText?: string;
} = {}) {
	return render(
		<I18nProvider>
			<CreateTaskModal
				project={props.project ?? mockProject}
				projects={props.projects}
				dispatch={props.dispatch ?? vi.fn()}
				initialText={props.initialText}
				onClose={props.onClose ?? vi.fn()}
				onCreateAndRun={props.onCreateAndRun}
				draftTask={props.draftTask}
			/>
		</I18nProvider>,
	);
}

/** One input event instead of one re-render per keystroke; only for fields with no per-key behaviour. */
async function fillText(field: HTMLElement, text: string): Promise<void> {
	await userEvent.click(field);
	await userEvent.paste(text);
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

describe("CreateTaskModal", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.createTask.mockResolvedValue(mockTask);
		mockedApi.request.getTaskStartBranch.mockResolvedValue({ branch: "main", isBaseBranch: true, isDirty: false });
		mockedApi.request.uploadFileBase64.mockResolvedValue({ path: "/tmp/uploaded-drop.png" });
		mockedApi.request.uploadImageBase64.mockResolvedValue({ path: "/tmp/uploaded-drop.png" });
		mockedApi.request.readImageBase64.mockResolvedValue({ dataUrl: "data:image/png;base64,abc" });
		mockedApi.request.listAgentSkills.mockResolvedValue([
			{ name: "dev3", description: "Manage dev3 tasks", source: "claude" },
			{ name: "dev3-bug-hunter", description: "Hunt bugs", source: "claude" },
			{ name: "review", description: "Review a PR", source: "agents" },
		]);
	});

	it("defaults the project selector to the board that opened the modal", async () => {
		renderModal({ projects: [mockProject, otherProject] });

		const projectSelector = screen.getByLabelText("Project");
		expect(projectSelector).toHaveValue("Test Project");

		await userEvent.click(projectSelector);
		expect(screen.getByRole("option", { name: "Other Project" })).toBeInTheDocument();
	});

	it("creates the task in the selected project and passes it to Save & Start", async () => {
		const otherTask = { ...mockTask, projectId: otherProject.id };
		const dispatch = vi.fn();
		const onCreateAndRun = vi.fn();
		mockedApi.request.createTask.mockResolvedValue(otherTask);
		renderModal({ projects: [mockProject, otherProject], dispatch, onCreateAndRun });

		await userEvent.click(screen.getByLabelText("Project"));
		await userEvent.click(screen.getByRole("option", { name: "Other Project" }));
		await fillText(screen.getByPlaceholderText("Describe what needs to be done..."), "Task for another project");
		await userEvent.click(screen.getByText("Save & Start"));

		await waitFor(() => {
			expect(mockedApi.request.createTask).toHaveBeenCalledWith({
				intentId: expect.any(String),
				projectId: otherProject.id,
				createAndRun: true,
				description: "Task for another project",
			});
			expect(onCreateAndRun).toHaveBeenCalledWith(otherTask, otherProject);
		});
		// The modal always reports the created task; the reducer decides whether the
		// board on screen holds it (see "addTask: drops a task created into another
		// project" in state.test.ts).
		expect(dispatch).toHaveBeenCalledWith({ type: "addTask", task: otherTask });
	});

	it("Cmd+Enter triggers plain Save, not Save & Start", async () => {
		const onClose = vi.fn();
		const onCreateAndRun = vi.fn();
		renderModal({ onClose, onCreateAndRun });

		const textarea = screen.getByPlaceholderText("Describe what needs to be done...");
		await fillText(textarea, "My new task");
		await userEvent.keyboard("{Meta>}{Enter}{/Meta}");

		await waitFor(() => {
			expect(onClose).toHaveBeenCalled();
		});
		expect(onCreateAndRun).not.toHaveBeenCalled();
	});

	// One filled form walks every way into and out of the inline discard confirmation.
	it("guards a filled form with the inline discard confirmation from backdrop, X and Escape", async () => {
		const onClose = vi.fn();
		renderModal({ onClose });

		const textarea = screen.getByPlaceholderText("Describe what needs to be done...");
		await fillText(textarea, "some text");

		// Backdrop click asks instead of closing; Keep editing hides the prompt and stays open.
		const overlay = screen.getByText("New Task").closest(".fixed");
		if (overlay) await userEvent.click(overlay);
		expect(screen.getByText("Discard")).toBeInTheDocument();
		await userEvent.click(screen.getByText("Keep editing"));
		expect(screen.queryByText("Discard")).not.toBeInTheDocument();

		// X asks too, and focuses Keep editing.
		await userEvent.click(screen.getByLabelText("Close"));
		expect(screen.getByText("Discard")).toBeInTheDocument();
		const keepEditingBtn = screen.getByText("Keep editing");
		expect(document.activeElement).toBe(keepEditingBtn);

		// Escape on the prompt dismisses it without closing; Escape on the form asks again.
		await userEvent.keyboard("{Escape}");
		expect(screen.queryByText("Discard")).not.toBeInTheDocument();
		await userEvent.keyboard("{Escape}");
		expect(screen.getByText("Discard")).toBeInTheDocument();
		expect(onClose).not.toHaveBeenCalled();

		await userEvent.click(screen.getByText("Discard"));
		expect(onClose).toHaveBeenCalled();
	});

	it("uploads dropped images and inserts the saved path", async () => {
		renderModal();

		const textarea = screen.getByPlaceholderText("Describe what needs to be done...") as HTMLTextAreaElement;
		const file = new File(["abc"], "drop.jpg", { type: "image/jpeg", lastModified: 1711111111111 });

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
			expect(textarea.value).toBe("/tmp/uploaded-drop.png\n");
		});
		expect(mockedApi.request.uploadImageBase64).not.toHaveBeenCalled();
	});

	// ---- Branch selector ----

	it("passes existingBranch to createTask when a branch is selected", async () => {
		mockedApi.request.listBranches.mockResolvedValue([
			{ name: "feature/login", isRemote: false },
		]);
		const dispatch = vi.fn();
		const onClose = vi.fn();
		renderModal({ dispatch, onClose });

		// Expand branch selector and pick a branch
		await userEvent.click(screen.getByText("Use existing branch"));
		const input = screen.getByPlaceholderText("Search branches or paste a PR URL...");
		await userEvent.click(input);
		await waitFor(() => {
			expect(screen.getByText("feature/login")).toBeInTheDocument();
		});
		await userEvent.click(screen.getByText("feature/login"));

		// Type description and create
		const textarea = screen.getByPlaceholderText("Describe what needs to be done...");
		await fillText(textarea, "Continue login");
		await userEvent.click(screen.getByText("Save"));

		await waitFor(() => {
			expect(mockedApi.request.createTask).toHaveBeenCalledWith({
				intentId: expect.any(String),
				projectId: "p1",
				description: "Continue login",
				existingBranch: "feature/login",
			});
		});
	});

	// ---- Current branch choice guardrail ----

	it("uses the current branch after explicit confirmation", async () => {
		mockedApi.request.getTaskStartBranch.mockResolvedValue({ branch: "feat/login", isBaseBranch: false, isDirty: true });
		renderModal({ dispatch: vi.fn() });

		const textarea = screen.getByPlaceholderText("Describe what needs to be done...");
		await fillText(textarea, "Continue login work");
		await userEvent.click(screen.getByText("Save"));
		await userEvent.click(screen.getByText("Use current branch: feat/login"));

		await waitFor(() => {
			expect(mockedApi.request.createTask).toHaveBeenCalledWith({
				intentId: expect.any(String),
				projectId: "p1",
				description: "Continue login work",
				existingBranch: "feat/login",
			});
		});
	});

	// ---- Scratch Task ----

	it("Scratch Task sends scratch:true with an empty description, ignoring typed text, and calls onCreateAndRun", async () => {
		const onCreateAndRun = vi.fn();
		const dispatch = vi.fn();
		renderModal({ onCreateAndRun, dispatch });

		const textarea = screen.getByPlaceholderText("Describe what needs to be done...");
		await fillText(textarea, "irrelevant text user typed then clicked scratch");
		await userEvent.click(screen.getByText("Scratch Task"));

		await waitFor(() => {
			expect(mockedApi.request.createTask).toHaveBeenCalledWith({
				intentId: expect.any(String),
				projectId: "p1",
				description: "",
				scratch: true,
			});
		});
		expect(dispatch).toHaveBeenCalledWith({ type: "addTask", task: mockTask });
		expect(onCreateAndRun).toHaveBeenCalledWith(mockTask, mockProject);
	});

	it("creates once when two scratch clicks and Save race a slow branch check", async () => {
		let finish!: () => void;
		mockedApi.request.getTaskStartBranch.mockReturnValue(new Promise((resolve) => {
			finish = () => resolve({ branch: "main", isBaseBranch: true, isDirty: false });
		}));
		const onCreateAndRun = vi.fn();
		renderModal({ onCreateAndRun, initialText: "One intent" });
		await userEvent.dblClick(screen.getByText("Scratch Task"));
		await userEvent.click(screen.getByLabelText("Description"));
		await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
		await act(async () => finish());
		expect(mockedApi.request.createTask).toHaveBeenCalledTimes(1);
		expect(onCreateAndRun).toHaveBeenCalledOnce();
	});

	it("keeps the text and retries the same intent after a lost answer", async () => {
		mockedApi.request.createTask.mockRejectedValueOnce(new Error("timeout"));
		const onClose = vi.fn();
		renderModal({ onClose, initialText: "Keep my text" });
		await userEvent.click(screen.getByText("Save"));
		await userEvent.click(await screen.findByText("Save"));
		await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
		const [first, retry] = mockedApi.request.createTask.mock.calls;
		expect(first[0].intentId).toBeTruthy();
		expect(retry[0]).toMatchObject({ intentId: first[0].intentId, description: "Keep my text" });
	});

	it("still asks on a fast Save click while branch lookup is in-flight", async () => {
		// Reproduce the race: user clicks Save before getTaskStartBranch
		// resolves. The closed-over `selectedBranch` is still null (auto-fill
		// hasn't committed yet); the confirmation must still fire instead of
		// silently creating from the base branch.
		let resolveBranch: (value: { branch: string | null; isBaseBranch: boolean; isDirty: boolean }) => void = () => {};
		const branchPromise = new Promise<{ branch: string | null; isBaseBranch: boolean; isDirty: boolean }>((resolve) => {
			resolveBranch = resolve;
		});
		mockedApi.request.getTaskStartBranch.mockReturnValue(branchPromise);
		renderModal();

		const textarea = screen.getByPlaceholderText("Describe what needs to be done...");
		await fillText(textarea, "Racey task");
		await userEvent.click(screen.getByText("Save"));

		// Now let the lookup complete with a non-base branch.
		resolveBranch({ branch: "feat/login", isBaseBranch: false, isDirty: false });

		await waitFor(() => {
			expect(screen.getByText("Start task from which branch?")).toBeInTheDocument();
		});
		expect(mockedApi.request.createTask).not.toHaveBeenCalled();
	});
});

// ================================================================
// Inline label creation in the Create-Task modal
// ================================================================

describe("CreateTaskModal labels", () => {
	const labeledProject: Project = {
		...mockProject,
		labels: [
			{ id: "lbl-bug", name: "Bug", color: "#ef4444" },
			{ id: "lbl-feat", name: "Feature", color: "#84cc16" },
		],
	};

	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.createTask.mockResolvedValue(mockTask);
		mockedApi.request.setTaskLabels.mockResolvedValue(mockTask);
		mockedApi.request.getTaskStartBranch.mockResolvedValue({ branch: "main", isBaseBranch: true, isDirty: false });
		mockedApi.request.listAgentSkills.mockResolvedValue([]);
	});

	it("creates a new label inline and selects it on the task", async () => {
		const dispatch = vi.fn();
		mockedApi.request.createLabel.mockResolvedValue({ id: "lbl-new", name: "Urgent", color: "#3b82f6" });
		renderModal({ dispatch, project: labeledProject });

		await userEvent.click(screen.getByTitle("+ Add Label"));
		const input = screen.getByPlaceholderText("Search or create...");
		await fillText(input, "Urgent");
		await userEvent.keyboard("{Enter}");

		await waitFor(() => {
			expect(mockedApi.request.createLabel).toHaveBeenCalledWith({ projectId: "p1", name: "Urgent" });
		});
		expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
			type: "updateProject",
			project: expect.objectContaining({
				labels: expect.arrayContaining([{ id: "lbl-new", name: "Urgent", color: "#3b82f6" }]),
			}),
		}));

		// The new label must be carried into the created task.
		const textarea = screen.getByPlaceholderText("Describe what needs to be done...");
		await fillText(textarea, "Do the thing");
		await userEvent.click(screen.getByText("Save"));

		await waitFor(() => {
			expect(mockedApi.request.setTaskLabels).toHaveBeenCalledWith({
				taskId: "t1",
				projectId: "p1",
				labelIds: ["lbl-new"],
			});
		});
	});
});

// ================================================================
// Partial create failure — invisible task / duplicate on retry
// ================================================================
//
// Repro for the bug: createTask succeeds (task persisted on disk in "todo",
// which pushes NO taskUpdated), then a follow-up (renameTask / setTaskLabels)
// throws. The old flow only dispatched addTask AFTER all follow-ups succeeded,
// so on a follow-up failure the task existed on disk but never entered the
// board state and the modal stayed open — inviting a duplicate on retry.
describe("CreateTaskModal — partial create failure", () => {
	const labeledProject: Project = {
		...mockProject,
		labels: [
			{ id: "lbl-bug", name: "Bug", color: "#ef4444" },
			{ id: "lbl-feat", name: "Feature", color: "#84cc16" },
		],
	};

	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.createTask.mockResolvedValue(mockTask);
		mockedApi.request.renameTask.mockResolvedValue(mockTask);
		mockedApi.request.setTaskLabels.mockResolvedValue(mockTask);
		mockedApi.request.getTaskStartBranch.mockResolvedValue({ branch: "main", isBaseBranch: true, isDirty: false });
		mockedApi.request.listAgentSkills.mockResolvedValue([]);
	});

	it("still shows the created task when setTaskLabels fails (no invisible orphan)", async () => {
		mockedApi.request.setTaskLabels.mockRejectedValue(new Error("timeout"));
		const dispatch = vi.fn();
		const onClose = vi.fn();
		renderModal({ dispatch, onClose, project: labeledProject });

		// Select an existing label so the failing setTaskLabels call is reached.
		await userEvent.click(screen.getByTitle("+ Add Label"));
		await fillText(screen.getByPlaceholderText("Search or create..."), "bug");
		await userEvent.keyboard("{Enter}");

		const textarea = screen.getByPlaceholderText("Describe what needs to be done...");
		await fillText(textarea, "Do the thing");
		await userEvent.click(screen.getByText("Save"));

		// The base task must reach the board even though labels could not be applied.
		await waitFor(() => {
			expect(dispatch).toHaveBeenCalledWith({ type: "addTask", task: mockTask });
		});
		// The label failure must not create a second task, and the modal must
		// close so a retry cannot duplicate the already-created task.
		expect(mockedApi.request.createTask).toHaveBeenCalledTimes(1);
		await waitFor(() => {
			expect(onClose).toHaveBeenCalled();
		});
	});

	// ---- Backward compatibility guards ----
});

// ================================================================
// PR-link smart-paste banner (Opt 4)
// ================================================================

describe("CreateTaskModal — PR link banner", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.createTask.mockResolvedValue(mockTask);
		mockedApi.request.getTaskStartBranch.mockResolvedValue({ branch: "main", isBaseBranch: true, isDirty: false });
		mockedApi.request.listAgentSkills.mockResolvedValue([]);
		mockedApi.request.getGlobalSettings.mockResolvedValue({} as GlobalSettings);
	});

	async function pasteIntoDescription(text: string) {
		const textarea = screen.getByPlaceholderText("Describe what needs to be done...");
		textarea.focus();
		await userEvent.paste(text);
		return textarea;
	}

	it("resolves the PR, injects the review prompt, and selects the branch", async () => {
		mockedApi.request.resolvePrUrl.mockResolvedValue({
			ok: true,
			branch: "origin/feature",
			number: 42,
			title: "My PR",
			isFork: false,
			error: null,
		});
		renderModal();
		const textarea = await pasteIntoDescription("https://github.com/o/r/pull/42") as HTMLTextAreaElement;

		await userEvent.click(await screen.findByText("Set up review"));

		await waitFor(() => {
			expect(mockedApi.request.resolvePrUrl).toHaveBeenCalledWith({
				projectId: "p1",
				url: "https://github.com/o/r/pull/42",
			});
		});
		// Review prompt injected; the pasted URL is stripped out of the text.
		await waitFor(() => {
			expect(textarea.value).toContain("Review the code changes on this branch.");
		});
		expect(textarea.value).not.toContain("https://github.com/o/r/pull/42");
		// Branch selected → the selected branch chip renders and the banner is gone.
		expect(screen.getByText("origin/feature")).toBeInTheDocument();
		expect(screen.queryByText("Set up review")).not.toBeInTheDocument();
	});

	it("prefers the project's review prompt over the global one", async () => {
		mockedApi.request.getGlobalSettings.mockResolvedValue({ reviewModePrompt: "Global prompt." } as GlobalSettings);
		mockedApi.request.resolvePrUrl.mockResolvedValue({
			ok: true, branch: "origin/feature", number: 42, title: "My PR", isFork: false, error: null,
		});
		renderModal({ project: { ...mockProject, reviewModePrompt: "Project prompt." } });
		const textarea = await pasteIntoDescription("https://github.com/o/r/pull/42") as HTMLTextAreaElement;

		await userEvent.click(await screen.findByText("Set up review"));

		await waitFor(() => expect(textarea.value).toBe("Project prompt."));
	});
});

// ================================================================
// Pure functions: splitBranchWords / matchesBranchQuery
// ================================================================

describe("CreateTaskModal skill autocomplete", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.createTask.mockResolvedValue(mockTask);
		mockedApi.request.getTaskStartBranch.mockResolvedValue({ branch: "main", isBaseBranch: true, isDirty: false });
		mockedApi.request.listAgentSkills.mockResolvedValue([
			{ name: "dev3", description: "Manage dev3 tasks", source: "claude" },
			{ name: "dev3-bug-hunter", description: "Hunt bugs", source: "claude" },
			{ name: "review", description: "Review a PR", source: "agents" },
		]);
	});

	async function typeInDescription(text: string) {
		const textarea = screen.getByPlaceholderText("Describe what needs to be done...");
		await userEvent.type(textarea, text);
		return textarea as HTMLTextAreaElement;
	}

	it("inserts the selected skill on Enter", async () => {
		renderModal();
		const textarea = await typeInDescription("/dev");
		await waitFor(() => {
			expect(screen.getByRole("listbox")).toBeInTheDocument();
		});
		await userEvent.keyboard("{Enter}");
		await waitFor(() => {
			expect(textarea.value).toBe("/dev3 ");
		});
		expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
	});
});

describe("CreateTaskModal — virtual (Operations) project", () => {
	const vproject: Project = { ...mockProject, kind: "virtual", path: "/home/user/.dev3.0/ops/operations" };

	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.createTask.mockResolvedValue(mockTask);
	});

	it("creates a virtual task with the managed folder (no opsWorkDir)", async () => {
		renderModal({ project: vproject });
		await fillText(screen.getByPlaceholderText("Describe what needs to be done..."), "Backup prod");
		await userEvent.click(screen.getByText("Save"));
		await waitFor(() => {
			expect(mockedApi.request.createTask).toHaveBeenCalledWith({ intentId: expect.any(String), projectId: "p1", description: "Backup prod" });
		});
	});
});

describe("CreateTaskModal — Operations worktree toggle", () => {
	const vproject: Project = { ...mockProject, kind: "virtual", path: "/home/user/.dev3.0/ops/operations" };

	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.createTask.mockResolvedValue(mockTask);
		mockedApi.request.getAllProjectTasks.mockResolvedValue([]);
		vi.mocked(openFolderPicker).mockResolvedValue("/Users/me/repo/sub");
	});

	async function pickFolderAndSave() {
		await fillText(screen.getByPlaceholderText("Describe what needs to be done..."), "Fix it");
		await userEvent.click(screen.getByText("Choose folder…"));
	}

	it("a repo folder shows the checkbox, unchecked, naming the base branch; checking it passes opsWorktree", async () => {
		mockedApi.request.inspectOpsFolder.mockResolvedValue({ repoRoot: "/Users/me/repo", defaultBranch: "master" });
		renderModal({ project: vproject });
		await pickFolderAndSave();

		const box = await screen.findByTestId("create-task-ops-worktree");
		expect(box).not.toBeChecked();
		expect(screen.getByText("Work in a separate worktree (new branch from master)")).toBeInTheDocument();
		await userEvent.click(box);

		await userEvent.click(screen.getByText("Save"));
		await waitFor(() => {
			expect(mockedApi.request.createTask).toHaveBeenCalledWith(expect.objectContaining({
				opsWorkDir: "/Users/me/repo/sub", opsWorktree: true,
			}));
		});
	});

	it("blocks submit until the folder check answers, so the worktree choice cannot be dropped", async () => {
		let answer!: (value: { repoRoot: string | null; defaultBranch: string | null }) => void;
		mockedApi.request.inspectOpsFolder.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
		renderModal({ project: vproject });
		await pickFolderAndSave();

		expect(screen.getByText("Save").closest("button")).toBeDisabled();
		await act(async () => { answer({ repoRoot: "/Users/me/repo", defaultBranch: "main" }); });

		await waitFor(() => expect(screen.getByText("Save").closest("button")).toBeEnabled());
		expect(screen.getByTestId("create-task-ops-worktree")).not.toBeChecked();
	});

	describe("editing an Operations draft", () => {
		const opsDraft: Task = {
			...mockTask, id: "draft-ops", projectId: "p1", draft: true, description: "do it", existingBranch: undefined,
			attachedRepo: "/Users/me/repo", opsWorktree: true, baseBranch: "master",
		};

		beforeEach(() => {
			mockedApi.request.editTask.mockResolvedValue(opsDraft);
		});

		it("a changed worktree choice is saved with the folder", async () => {
			renderModal({ project: vproject, draftTask: opsDraft });
			await userEvent.click(screen.getByTestId("create-task-ops-worktree"));
			await userEvent.click(screen.getByText("Save"));

			await waitFor(() => expect(mockedApi.request.editTask).toHaveBeenCalledWith(
				expect.objectContaining({ opsWorkDir: "/Users/me/repo", opsWorktree: false }),
			));
		});
	});
});

describe("CreateTaskModal — project with the git workflow off", () => {
	const gproject: Project = { ...mockProject, gitWorkflow: false };

	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.createTask.mockResolvedValue(mockTask);
		mockedApi.request.getAllProjectTasks.mockResolvedValue([]);
		mockedApi.request.listBranches.mockResolvedValue([]);
	});

	it("creates the task with no branch", async () => {
		renderModal({ project: gproject });
		await fillText(screen.getByPlaceholderText("Describe what needs to be done..."), "Map the Azure estate");
		await userEvent.click(screen.getByText("Save"));
		await waitFor(() => {
			expect(mockedApi.request.createTask).toHaveBeenCalledWith({ intentId: expect.any(String), projectId: "p1", description: "Map the Azure estate" });
		});
	});
});

// ============================================================================
// Save as draft — the fourth exit of the New Task popup, and the draft-edit mode
// it reopens into.
// ============================================================================

const draftTask: Task = {
	...mockTask,
	id: "draft-1",
	title: "Draft — 09:12",
	description: "",
	draft: true,
	priority: "P1",
	labelIds: ["l1"],
	customTitle: "Half an idea",
	existingBranch: "feature/x",
};

describe("CreateTaskModal — Save as draft (create mode)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getTaskStartBranch.mockResolvedValue({ branch: "main", isBaseBranch: true, isDirty: false });
	});

	it("creates the task as a draft and closes without launching", async () => {
		const onClose = vi.fn();
		const onCreateAndRun = vi.fn();
		mockedApi.request.createTask.mockResolvedValue({ ...mockTask, draft: true, description: "half a thought" });
		renderModal({ onClose, onCreateAndRun });

		await fillText(screen.getByPlaceholderText(/Describe what needs to be done/i), "half a thought");
		await userEvent.click(screen.getByTestId("create-task-save-draft"));

		await waitFor(() => {
			expect(mockedApi.request.createTask).toHaveBeenCalledWith(expect.objectContaining({
				description: "half a thought",
				draft: true,
			}));
		});
		expect(onCreateAndRun).not.toHaveBeenCalled();
		await waitFor(() => expect(onClose).toHaveBeenCalled());
	});
});

describe("CreateTaskModal — draft-edit mode", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getTaskStartBranch.mockResolvedValue({ branch: "other", isBaseBranch: false, isDirty: false });
	});

	it("saves the whole draft in one editTask call and keeps it a draft", async () => {
		const dispatch = vi.fn();
		mockedApi.request.editTask.mockResolvedValue({ ...draftTask, description: "more words" });
		renderModal({ draftTask, dispatch, onCreateAndRun: vi.fn() });

		await fillText(screen.getByPlaceholderText(/Describe what needs to be done/i), "more words");
		await userEvent.click(screen.getByTestId("create-task-save-draft"));

		await waitFor(() => {
			expect(mockedApi.request.editTask).toHaveBeenCalledTimes(1);
			expect(mockedApi.request.editTask).toHaveBeenCalledWith({
				taskId: "draft-1",
				projectId: "p1",
				description: "more words",
				customTitle: "Half an idea",
				priority: "P1",
				labelIds: ["l1"],
				existingBranch: "feature/x",
				draft: true,
			});
		});
		expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", task: expect.objectContaining({ draft: true }) });
	});

	it("promotes the draft on Save", async () => {
		mockedApi.request.editTask.mockResolvedValue({ ...draftTask, draft: false, description: "written" });
		renderModal({ draftTask, onCreateAndRun: vi.fn() });

		await fillText(screen.getByPlaceholderText(/Describe what needs to be done/i), "written");
		await userEvent.click(screen.getByRole("button", { name: "Save" }));

		await waitFor(() => {
			expect(mockedApi.request.editTask).toHaveBeenCalledWith(expect.objectContaining({ draft: false }));
		});
	});

	it("asks before discarding unsaved edits to the draft", async () => {
		const onClose = vi.fn();
		renderModal({ draftTask, onClose, onCreateAndRun: vi.fn() });

		await fillText(screen.getByPlaceholderText(/Describe what needs to be done/i), "unsaved");
		await userEvent.click(screen.getByLabelText("Close"));

		expect(screen.getByText(/Unsaved changes/i)).toBeTruthy();
		expect(onClose).not.toHaveBeenCalled();
	});
});

// The discard bar is the one moment work actually gets lost, so it offers the
// draft as a way out instead of only "lose it or keep typing".
describe("CreateTaskModal — Save as draft from the discard confirmation", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getTaskStartBranch.mockResolvedValue({ branch: "main", isBaseBranch: true, isDirty: false });
	});

	it("parks the new task as a draft instead of losing it", async () => {
		const onClose = vi.fn();
		mockedApi.request.createTask.mockResolvedValue({ ...mockTask, draft: true, description: "half a thought" });
		renderModal({ onClose, onCreateAndRun: vi.fn() });

		await fillText(screen.getByPlaceholderText(/Describe what needs to be done/i), "half a thought");
		await userEvent.click(screen.getByLabelText("Close"));
		await userEvent.click(screen.getByTestId("discard-save-draft"));

		await waitFor(() => {
			expect(mockedApi.request.createTask).toHaveBeenCalledWith(expect.objectContaining({
				description: "half a thought",
				draft: true,
			}));
		});
		await waitFor(() => expect(onClose).toHaveBeenCalled());
	});
});

describe("CreateTaskModal — task type presets", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getSystemMemory.mockResolvedValue(null);
		mockedApi.request.getGlobalSettings.mockResolvedValue({} as GlobalSettings);
		mockedApi.request.getTaskStartBranch.mockResolvedValue({ branch: null, isBaseBranch: true, isDirty: false });
		mockedApi.request.listBranches.mockResolvedValue([]);
		mockedApi.request.listAgentSkills.mockResolvedValue([]);
	});

	function description() {
		return screen.getByPlaceholderText(/describe/i) as HTMLTextAreaElement;
	}

	// The type has to reach disk, not just the prompt: the board marks the card and
	// the sort lift off the stored field.
	it("injects the coordinator preamble above the user's text, titles the task from that text, and persists the type", async () => {
		mockedApi.request.createTask.mockResolvedValue({ ...mockTask, id: "t9" });
		renderModal();
		await fillText(description(), "Ship the Windows track.");
		await userEvent.click(await screen.findByTestId("task-type-coordinator"));

		await waitFor(() => expect(description().value).toContain(COORDINATOR_PROMPT));
		expect(description().value).toMatch(/\n\n---\n\nShip the Windows track\.$/);
		await waitFor(() =>
			expect(screen.getByTestId("create-task-title")).toHaveTextContent("Ship the Windows track."),
		);
		expect(screen.getByTestId("create-task-title").textContent).not.toContain("COORDINATOR");

		await userEvent.click(screen.getByRole("button", { name: "Save" }));

		await waitFor(() => expect(mockedApi.request.createTask).toHaveBeenCalled());
		const sent = mockedApi.request.createTask.mock.calls[0][0];
		expect(sent.title).toBe("Ship the Windows track.");
		expect(sent.description).toContain(COORDINATOR_PROMPT);
		expect(sent.taskType).toBe("coordinator");
	});

	it("returning to Standard restores exactly the user's own text", async () => {
		renderModal();
		await fillText(description(), "Ship the Windows track.");
		await userEvent.click(await screen.findByTestId("task-type-coordinator"));
		await waitFor(() => expect(description().value).toContain("COORDINATOR"));

		await userEvent.click(screen.getByTestId("task-type-standard"));
		await waitFor(() => expect(description().value).toBe("Ship the Windows track."));
	});

	it("resolves a pasted PR link into the branch and keeps the review preamble", async () => {
		mockedApi.request.resolvePrUrl.mockResolvedValue({
			ok: true, branch: "origin/feature", number: 42, title: "My PR", isFork: false, error: null,
		});
		renderModal();
		await fillText(description(), "Focus on auth.");
		await userEvent.click(await screen.findByTestId("task-type-pr-review"));
		await userEvent.click(await screen.findByLabelText("Pull request"));
		await userEvent.paste("https://github.com/o/r/pull/42");

		await waitFor(() => expect(mockedApi.request.resolvePrUrl).toHaveBeenCalledWith({
			projectId: "p1", url: "https://github.com/o/r/pull/42",
		}));
		expect(await screen.findByText("origin/feature")).toBeInTheDocument();
		expect(screen.queryByLabelText("Pull request")).not.toBeInTheDocument();
		expect(description().value).toContain("thorough code review");
		expect(description().value).toMatch(/\n\n---\n\nFocus on auth\.$/);
		expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
	});
});

// ================================================================
// Runs in: dev3's own harness (beta, setting-gated)
// ================================================================

