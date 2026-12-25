import { render, screen, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AddProjectModal from "../AddProjectModal";
import { I18nProvider } from "../../i18n";
import type { AppAction } from "../../state";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			addProject: vi.fn(),
			addVirtualProject: vi.fn(),
			cloneAndAddProject: vi.fn(),
			initAndAddProject: vi.fn(),
			restoreBoardCopy: vi.fn(),
			getProjects: vi.fn(() => Promise.resolve([])),
			getTasks: vi.fn(() => Promise.resolve([])),
			getGlobalSettings: vi.fn(() =>
				Promise.resolve({
					defaultAgentId: "builtin-claude",
					defaultConfigId: "claude-default",
					taskSortOrder: "oldest-first",
					updateChannel: "stable",
				}),
			),
			saveGlobalSettings: vi.fn(),
			getSpaces: vi.fn(() => Promise.resolve({ version: 1, spaces: [], order: [] })),
		},
	},
}));

vi.mock("../../confirm", () => ({ confirm: vi.fn() }));

vi.mock("../../toast", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

vi.mock("../../folder-picker", () => ({
	openFolderPicker: vi.fn(),
	openFolderPickerMulti: vi.fn(),
}));

import { api } from "../../rpc";
import { openFolderPicker, openFolderPickerMulti } from "../../folder-picker";
import { confirm } from "../../confirm";
import { toast } from "../../toast";

const mockedApi = vi.mocked(api, true);
const mockedOpenFolderPicker = vi.mocked(openFolderPicker);
const mockedOpenFolderPickerMulti = vi.mocked(openFolderPickerMulti);
const mockedConfirm = vi.mocked(confirm);

const gitInitOffer = { path: "/tmp/demo", mode: "init" as const, placeholder: "create" as const, existingEntries: 2 };

function renderModal(
	dispatch?: React.Dispatch<AppAction>,
	onClose?: () => void,
) {
	return render(
		<I18nProvider>
			<AddProjectModal
				dispatch={dispatch ?? vi.fn()}
				onClose={onClose ?? vi.fn()}
			/>
		</I18nProvider>,
	);
}

const mockProject = {
	id: "p-new",
	name: "my-repo",
	path: "/base/my-repo",
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "2025-01-01T00:00:00Z",
};

describe("AddProjectModal", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("init flow: picks a folder, runs initAndAddProject, dispatches addProject", async () => {
		const user = userEvent.setup();
		const dispatch = vi.fn();
		const onClose = vi.fn();
		mockedOpenFolderPicker.mockResolvedValue("/tmp/fresh");
		mockedApi.request.initAndAddProject.mockResolvedValue({ ok: true, project: mockProject } as any);

		renderModal(dispatch, onClose);
		await act(async () => { await user.click(screen.getByText("New")); });
		await act(async () => { await user.click(screen.getByText("Pick folder...")); });

		expect(mockedOpenFolderPicker).toHaveBeenCalledWith(expect.objectContaining({ allowCreateFolder: true }));
		// No `name`: the backend derives it, because only it knows how paths are
		// spelled on the machine that owns the repo (a Windows drive over remote).
		expect(mockedApi.request.initAndAddProject).toHaveBeenCalledWith({ path: "/tmp/fresh" });
		expect(dispatch).toHaveBeenCalledWith({ type: "addProject", project: mockProject });
		expect(onClose).toHaveBeenCalled();
	});

	describe("non-empty folder without git (issue #1976)", () => {
		it("Local Folder: confirms, explains untracked files, then initializes in place", async () => {
			const user = userEvent.setup();
			const dispatch = vi.fn();
			const onClose = vi.fn();
			mockedOpenFolderPickerMulti.mockResolvedValue(["/tmp/demo"]);
			mockedApi.request.addProject.mockResolvedValue({ ok: false, error: "Selected folder is not a git repository", gitInit: gitInitOffer } as any);
			mockedConfirm.mockResolvedValue(true);
			mockedApi.request.initAndAddProject.mockResolvedValue({ ok: true, project: mockProject, gitInit: gitInitOffer } as any);

			renderModal(dispatch, onClose);
			await act(async () => { await user.click(screen.getByText("Browse...")); });

			const asked = mockedConfirm.mock.calls[0][0];
			expect(asked.title).toBe("Initialize Git in this folder?");
			expect(asked.confirmLabel).toBe("Initialize Git and add");
			expect(asked.message).toContain("/tmp/demo");
			expect(asked.message).toContain("only .dev3/README.md");
			expect(asked.message).toContain("The 2 items already in this folder are not changed, staged, or committed.");
			expect(asked.message).toContain("task worktrees will not include them");
			expect(mockedApi.request.initAndAddProject).toHaveBeenCalledWith({ path: "/tmp/demo", initNonEmpty: true });
			expect(dispatch).toHaveBeenCalledWith({ type: "addProject", project: mockProject });
			expect(vi.mocked(toast.success)).toHaveBeenCalledWith(expect.stringContaining("Existing files stay untracked"), expect.anything());
			expect(onClose).toHaveBeenCalled();
		});

		it("Local Folder: declining changes nothing and keeps the dialog open", async () => {
			const user = userEvent.setup();
			const onClose = vi.fn();
			mockedOpenFolderPickerMulti.mockResolvedValue(["/tmp/demo"]);
			mockedApi.request.addProject.mockResolvedValue({ ok: false, error: "Selected folder is not a git repository", gitInit: gitInitOffer } as any);
			mockedConfirm.mockResolvedValue(false);

			renderModal(vi.fn(), onClose);
			await act(async () => { await user.click(screen.getByText("Browse...")); });

			expect(mockedApi.request.initAndAddProject).not.toHaveBeenCalled();
			expect(screen.getByText(/Not added\. The folder was left unchanged\./)).toBeInTheDocument();
			expect(onClose).not.toHaveBeenCalled();
		});
	});

	it("opens folder picker and calls addProject from Local tab", async () => {
		const user = userEvent.setup();
		const dispatch = vi.fn();
		const onClose = vi.fn();

		mockedOpenFolderPickerMulti.mockResolvedValue(["/new/path"]);
		mockedApi.request.addProject.mockResolvedValue({
			ok: true as const,
			project: { ...mockProject, path: "/new/path", name: "path" },
		});

		renderModal(dispatch, onClose);
		await user.click(screen.getByText("Browse..."));

		expect(mockedOpenFolderPickerMulti).toHaveBeenCalled();
		expect(mockedApi.request.addProject).toHaveBeenCalledWith({ path: "/new/path" });
		expect(dispatch).toHaveBeenCalledWith({
			type: "addProject",
			project: expect.objectContaining({ path: "/new/path" }),
		});
		expect(onClose).toHaveBeenCalled();
	});

	it("calls cloneAndAddProject on Clone tab submit", async () => {
		const user = userEvent.setup();
		const dispatch = vi.fn();
		const onClose = vi.fn();

		// Return settings with a saved base directory
		mockedApi.request.getGlobalSettings.mockResolvedValue({
			defaultAgentId: "builtin-claude",
			defaultConfigId: "claude-default",
			taskSortOrder: "oldest-first",
			updateChannel: "stable",
			cloneBaseDirectory: "/base",
		});

		mockedApi.request.cloneAndAddProject.mockResolvedValue({
			ok: true as const,
			project: mockProject,
		});

		renderModal(dispatch, onClose);
		await user.click(screen.getByText("Clone from URL"));

		const urlInput = screen.getByPlaceholderText("https://github.com/user/repo.git");
		await user.type(urlInput, "https://github.com/user/my-repo.git");
		await user.click(screen.getByText("Clone"));

		expect(mockedApi.request.cloneAndAddProject).toHaveBeenCalledWith({
			url: "https://github.com/user/my-repo.git",
			baseDir: "/base",
			repoName: undefined,
			progressId: expect.any(String),
		});
		expect(dispatch).toHaveBeenCalledWith({
			type: "addProject",
			project: expect.objectContaining({ id: "p-new" }),
		});
		expect(onClose).toHaveBeenCalled();
	});

	it("Operations toggle: creates a virtual board via addVirtualProject", async () => {
		const user = userEvent.setup();
		const dispatch = vi.fn();
		const onClose = vi.fn();
		mockedApi.request.addVirtualProject.mockResolvedValue({ ok: true, project: { ...mockProject, kind: "virtual" } } as any);

		renderModal(dispatch, onClose);
		await user.click(screen.getByText("Operations"));
		await user.type(screen.getByPlaceholderText("Operations"), "Mail triage");
		await user.click(screen.getByText("Create board"));

		expect(mockedApi.request.addVirtualProject).toHaveBeenCalledWith({ name: "Mail triage" });
		expect(dispatch).toHaveBeenCalledWith({ type: "addProject", project: expect.objectContaining({ kind: "virtual" }) });
		expect(onClose).toHaveBeenCalled();
	});

	describe("git workflow switch", () => {
		it("off: adds every picked folder with the git workflow off and offers no conversation import", async () => {
			const user = userEvent.setup();
			const dispatch = vi.fn();
			const onClose = vi.fn();
			const onGitProjectsAdded = vi.fn();
			mockedOpenFolderPickerMulti.mockResolvedValue(["/work/docs-repo", "/work/notes"]);
			mockedApi.request.addProject
				.mockResolvedValueOnce({ ok: true as const, project: { ...mockProject, id: "a", path: "/work/docs-repo", gitWorkflow: false } })
				.mockResolvedValueOnce({ ok: true as const, project: { ...mockProject, id: "b", path: "/work/notes", gitWorkflow: false } });

			render(
				<I18nProvider>
					<AddProjectModal dispatch={dispatch} onClose={onClose} onGitProjectsAdded={onGitProjectsAdded} />
				</I18nProvider>,
			);
			await user.click(screen.getByRole("switch", { name: "Git workflow" }));
			await user.click(screen.getByText("Browse..."));

			expect(mockedApi.request.addProject).toHaveBeenNthCalledWith(1, { path: "/work/docs-repo", gitWorkflow: false });
			expect(mockedApi.request.addProject).toHaveBeenNthCalledWith(2, { path: "/work/notes", gitWorkflow: false });
			expect(dispatch).toHaveBeenCalledTimes(2);
			expect(onGitProjectsAdded).not.toHaveBeenCalled();
			expect(onClose).toHaveBeenCalled();
		});
	});

	describe("auto-configure switch", () => {
		it("on: asks for auto-configure, remembers the choice, and announces what was saved", async () => {
			const user = userEvent.setup();
			const { toast } = await import("../../toast");
			const success = vi.spyOn(toast, "success");
			mockedOpenFolderPickerMulti.mockResolvedValue(["/work/app"]);
			mockedApi.request.addProject.mockResolvedValue({
				ok: true as const,
				project: mockProject,
				autoConfigured: { written: ["setupScript", "devScript"] },
			});
			renderModal();

			await user.click(screen.getByRole("switch", { name: "Auto-configure" }));
			expect(mockedApi.request.saveGlobalSettings).toHaveBeenCalledWith(expect.objectContaining({ autoConfigureNewProjects: true }));
			await user.click(screen.getByText("Browse..."));

			expect(mockedApi.request.addProject).toHaveBeenCalledWith({ path: "/work/app", autoConfigure: true });
			expect(success).toHaveBeenCalledWith(
				"my-repo: saved to .dev3/config.local.json: setup script, dev script. Edit in Project Settings.",
				expect.anything(),
			);
		});
	});

	describe("board copy", () => {
		const SWITCH = "Keep a copy of the board in this project";

		it("on: asks the backend to keep the copy", async () => {
			const user = userEvent.setup();
			mockedOpenFolderPicker.mockResolvedValue("/tmp/fresh");
			mockedApi.request.initAndAddProject.mockResolvedValue({ ok: true, project: mockProject } as any);
			renderModal();

			await user.click(screen.getByText("New"));
			await user.click(screen.getByRole("switch", { name: SWITCH }));
			await act(async () => { await user.click(screen.getByText("Pick folder...")); });
			expect(mockedApi.request.initAndAddProject).toHaveBeenCalledWith({ path: "/tmp/fresh", boardCopy: true });
		});

		it("offers a restore when the folder holds a copy, and restores only after a yes", async () => {
			const user = userEvent.setup();
			const dispatch = vi.fn();
			mockedOpenFolderPickerMulti.mockResolvedValue(["/work/app"]);
			mockedApi.request.addProject.mockResolvedValue({
				ok: true as const,
				project: mockProject,
				boardCopyOffer: { status: "ok", taskCount: 12, exportedAt: "2026-10-20T10:00:00.000Z" },
			});
			mockedApi.request.restoreBoardCopy.mockResolvedValue({ ok: true, restored: 12, missing: 0 });
			mockedConfirm.mockResolvedValueOnce(true);
			renderModal(dispatch);

			await user.click(screen.getByText("Browse..."));
			expect(mockedConfirm).toHaveBeenCalledWith(expect.objectContaining({
				title: "Restore board from project copy?",
				message: expect.stringContaining("12 tasks"),
			}));
			expect(mockedApi.request.restoreBoardCopy).toHaveBeenCalledWith({ projectId: "p-new" });
			expect(toast.success).toHaveBeenCalledWith("Restored 12 tasks to my-repo", expect.anything());
			expect(dispatch).toHaveBeenCalledWith({ type: "setTasks", projectId: "p-new", tasks: [] });
		});
	});
});
