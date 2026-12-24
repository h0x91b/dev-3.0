import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ProjectSettings from "../ProjectSettings";
import { api } from "../../rpc";
import { openFolderPicker, openFolderPickerMulti } from "../../folder-picker";
import { I18nProvider } from "../../i18n";
import type { Project, Task } from "../../../shared/types";
import { DEFAULT_AGENTS } from "../../../shared/types";
import type { AppAction, Route } from "../../state";
import { toast } from "../../toast";
import type { Context } from "cordis";
import type { NavigationGuard } from "../../navigation-guard";
import { getAppRoot } from "../../plugins/root";
import { applyBuiltinPlugins } from "../../plugins/runtime";
import { BUILTIN_PROJECT_SETTINGS_SECTIONS_PLUGIN } from "../../settings-sections/project-builtins";

beforeAll(() => applyBuiltinPlugins([], [BUILTIN_PROJECT_SETTINGS_SECTIONS_PLUGIN]));

vi.mock("../../rpc", () => ({
	api: {
		request: {
			createLabel: vi.fn(),
			updateLabel: vi.fn(),
			deleteLabel: vi.fn(),
			reorderLabels: vi.fn().mockResolvedValue(undefined),
			getTasks: vi.fn().mockResolvedValue([]),
			detectClonePaths: vi.fn().mockResolvedValue([]),
			listBranches: vi.fn().mockResolvedValue([]),
			getProjectConfigs: vi.fn().mockResolvedValue({ repo: {}, local: {} }),
			getProjectConfigFiles: vi.fn().mockResolvedValue({ hasRepoConfig: false, hasLocalConfig: false }),
			getGitHubCliStatus: vi.fn().mockResolvedValue({
				authStatus: "authenticated",
				binaryPath: "/opt/homebrew/bin/gh",
				accounts: [
					{ login: "h0x91b", host: "github.com", active: true },
					{ login: "h0x91b-work", host: "github.com", active: false },
				],
			}),
			updateProjectSettings: vi.fn().mockResolvedValue({ id: "proj-1", name: "Test Project", path: "/tmp/test", defaultBaseBranch: "main", setupScript: "", devScript: "", cleanupScript: "", createdAt: "" }),
			saveRepoConfig: vi.fn().mockResolvedValue(undefined),
			saveLocalConfig: vi.fn().mockResolvedValue(undefined),
			getProjects: vi.fn().mockResolvedValue([]),
			getAgents: vi.fn().mockResolvedValue([]),
			checkAgentAvailability: vi.fn().mockResolvedValue([]),
			getGlobalSettings: vi.fn().mockResolvedValue({}),
			prepareCustomArtifactTemplate: vi.fn().mockResolvedValue({ path: "/home/.dev3.0/artifact-template-custom", exists: true, seeded: false }),
			getSpaces: vi.fn().mockResolvedValue({ version: 1, spaces: [], order: [] }),
			listAgentAccounts: vi.fn().mockResolvedValue({
				claude: { accounts: [], activeId: null, systemConfigDir: "/home/me/.claude", systemIdentity: null },
				codex: { accounts: [], activeId: null, currentIdentity: null },
				omp: { accounts: [], activeId: null },
				agy: { accounts: [], activeId: null },
			}),
		},
	},
}));

vi.mock("../../folder-picker", () => ({
	openFolderPicker: vi.fn(),
	openFolderPickerMulti: vi.fn(),
}));

vi.mock("../../confirm", () => ({
	confirm: vi.fn(() => Promise.resolve(true)),
}));

const mockProject: Project = {
	id: "proj-1",
	name: "Test Project",
	path: "/tmp/test",
	defaultBaseBranch: "main",
	defaultCompareRef: "main",
	setupScript: "bun install",
	devScript: "bun dev",
	cleanupScript: "rm -rf dist",
	labels: [],
	createdAt: new Date().toISOString(),
};

const mockTasks: Task[] = [];

const mockTaskWithWorktree: Task = {
	id: "task-1",
	seq: 1,
	projectId: "proj-1",
	title: "Test task",
	description: "Test description",
	status: "in-progress",
	baseBranch: "main",
	worktreePath: "/tmp/worktree-1",
	branchName: "feat/test",
	groupId: null,
	variantIndex: null,
	agentId: null,
	configId: null,
	createdAt: new Date().toISOString(),
	updatedAt: new Date().toISOString(),
};

async function renderProjectSettings(project: Project = mockProject, configOverrides: Partial<Project> = {}, tasks: Task[] = mockTasks) {
	const mergedProject = { ...project, ...configOverrides };
	const dispatch = vi.fn() as unknown as React.Dispatch<AppAction>;
	const navigate = vi.fn() as (route: Route) => void;
	let result: ReturnType<typeof render>;
	await act(async () => {
		result = render(
			<I18nProvider>
				<ProjectSettings
					projectId={mergedProject.id}
					projects={[mergedProject]}
					tasks={tasks}
					dispatch={dispatch}
					navigate={navigate}
				/>
			</I18nProvider>,
		);
	});
	return result!;
}

/** Navigate to the Project Config tab (not the default). */
async function goToProjectTab() {
	const user = userEvent.setup();
	await user.click(screen.getByText("Project Config"));
}

describe("ProjectSettings", () => {
	describe("tab navigation", () => {
		it("renders all three tabs", async () => {
			await renderProjectSettings();
			expect(screen.getByText("Board")).toBeInTheDocument();
			expect(screen.getByText("Project Config")).toBeInTheDocument();
			expect(screen.getByText("Worktree Config")).toBeInTheDocument();
		});

		it("shows Board tab by default", async () => {
			await renderProjectSettings();
			expect(screen.getByText(/Board layout/i)).toBeInTheDocument();
		});

		it("switches to project tab on click", async () => {
			const user = userEvent.setup();
			await renderProjectSettings();
			await user.click(screen.getByText("Project Config"));
			expect(screen.getByText(/Default settings for all tasks/i)).toBeInTheDocument();
		});

		it("switches to worktree tab on click", async () => {
			const user = userEvent.setup();
			await renderProjectSettings();
			await user.click(screen.getByText("Worktree Config"));
			expect(screen.getByText(/gear icon/i)).toBeInTheDocument();
		});
	});

	describe("project config form (app-level)", () => {
		it("populates form from project settings", async () => {
			await renderProjectSettings(mockProject, {
				setupScript: "bun install",
				defaultBaseBranch: "develop",
			});
			await goToProjectTab();

			await vi.waitFor(() => {
				expect(screen.getByDisplayValue("bun install")).toBeInTheDocument();
				expect(screen.getByDisplayValue("develop")).toBeInTheDocument();
			});
		});

		it("renders the configured default diff comparison mode", async () => {
			await renderProjectSettings(mockProject, {
				defaultCompareRef: "origin/main",
			});
			await goToProjectTab();

			await vi.waitFor(() => {
				expect(screen.getByDisplayValue("origin/main")).toBeInTheDocument();
			});
		});

		it("uses project defaults for compare ref when config is empty", async () => {
			const projectWithDefaults = {
				...mockProject,
				defaultCompareRef: "origin/master",
			} as Project & { defaultCompareRef: string };

			await renderProjectSettings(projectWithDefaults as Project, {});
			await goToProjectTab();

			await vi.waitFor(() => {
				expect(screen.getByDisplayValue("origin/master")).toBeInTheDocument();
			});
		});

		it("setup script textarea has autocapitalize off", async () => {
			await renderProjectSettings(mockProject, { setupScript: "bun install" });
			await goToProjectTab();
			await vi.waitFor(() => {
				const textarea = screen.getByDisplayValue("bun install");
				expect(textarea).toHaveAttribute("autocapitalize", "off");
				expect(textarea).toHaveAttribute("autocorrect", "off");
				expect(textarea.getAttribute("spellcheck")).toBe("false");
			});
		});

		it("saves blocking setup startup order", async () => {
			const { api } = await import("../../rpc");
			const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
			const user = userEvent.setup();

			await renderProjectSettings(mockProject, { setupScript: "bun install" });
			await goToProjectTab();

			await user.click(screen.getByRole("radio", { name: "Wait for setup" }));
			await user.click(screen.getByText("Save"));

			await vi.waitFor(() => {
				expect(mockSave).toHaveBeenCalledWith(
					expect.objectContaining({
						projectId: "proj-1",
						setupScriptLaunchMode: "blocking",
					}),
				);
			});
		});

		it("renders gh accounts and saves the selected project account", async () => {
			const { api } = await import("../../rpc");
			const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
			const user = userEvent.setup();

			await renderProjectSettings();
			await goToProjectTab();

			await user.selectOptions(screen.getByRole("combobox", { name: "GitHub Account" }), "github.com\th0x91b-work");
			await user.click(screen.getByText("Save"));

			await vi.waitFor(() => {
				expect(mockSave).toHaveBeenCalledWith(
					expect.objectContaining({
						projectId: "proj-1",
						githubAuthHost: "github.com",
						githubAuthLogin: "h0x91b-work",
					}),
				);
			});
		});
	});

	describe("port count field", () => {
		it("renders port count input with default value 0", async () => {
			await renderProjectSettings();
			await goToProjectTab();
			await vi.waitFor(() => {
				const input = screen.getByRole("spinbutton") as HTMLInputElement;
				expect(input).toBeInTheDocument();
				expect(input.value).toBe("0");
			});
		});
	});

	describe("clone paths section", () => {
		it("renders the clone paths section", async () => {
			await renderProjectSettings();
			await goToProjectTab();
			expect(screen.getByText("Clone Paths (Copy-on-Write)")).toBeInTheDocument();
		});

		it("renders existing clone paths from config", async () => {
			await renderProjectSettings(mockProject, {
				clonePaths: ["node_modules", ".venv"],
			});
			await goToProjectTab();
			await vi.waitFor(() => {
				expect(screen.getByDisplayValue("node_modules")).toBeInTheDocument();
				expect(screen.getByDisplayValue(".venv")).toBeInTheDocument();
			});
		});

		it("renders auto-detect button", async () => {
			await renderProjectSettings(mockProject, { clonePaths: ["node_modules"] });
			await goToProjectTab();
			expect(screen.getByText("Auto-detect")).toBeInTheDocument();
		});

		it("fills a clone-path row from a picker locked to the project root", async () => {
			const user = userEvent.setup();
			vi.mocked(openFolderPicker).mockResolvedValue("packages/api");
			await renderProjectSettings(mockProject, { clonePaths: ["node_modules"] });
			await goToProjectTab();

			await user.click(screen.getByLabelText("Pick a folder inside the project"));

			// Confined to the project's own root, and the row got the RELATIVE
			// path the field stores — an absolute one would break cloning.
			expect(vi.mocked(openFolderPicker).mock.calls[0][0]).toMatchObject({
				confineTo: "/tmp/test",
			});
			await vi.waitFor(() =>
				expect(screen.getByDisplayValue("packages/api")).toBeInTheDocument(),
			);
		});

		it("appends several folders at once via the footer browse button", async () => {
			const user = userEvent.setup();
			vi.mocked(openFolderPickerMulti).mockResolvedValue(["packages/a", "packages/b"]);
			await renderProjectSettings(mockProject, { clonePaths: ["node_modules"] });
			await goToProjectTab();

			const sharedList = document.querySelector('[data-config-keys="clonePaths"]') as HTMLElement;
			await user.click(within(sharedList).getByText("+ Browse…"));

			await vi.waitFor(() => {
				expect(screen.getByDisplayValue("packages/a")).toBeInTheDocument();
				expect(screen.getByDisplayValue("packages/b")).toBeInTheDocument();
				// The row that was already there survives.
				expect(screen.getByDisplayValue("node_modules")).toBeInTheDocument();
			});
		});
	});

	describe("personal clone paths", () => {
		const configFiles = () => api.request.getProjectConfigFiles as ReturnType<typeof vi.fn>;
		const configs = () => api.request.getProjectConfigs as ReturnType<typeof vi.fn>;

		it("lists the personal paths under their own heading and saves them with the project", async () => {
			const user = userEvent.setup();
			configFiles().mockResolvedValue({ hasRepoConfig: false, hasLocalConfig: true });
			configs().mockResolvedValue({ repo: {}, local: { extraClonePaths: ["CLAUDE.local.md"] } });
			try {
				await renderProjectSettings(mockProject, { clonePaths: ["node_modules"], extraClonePaths: ["CLAUDE.local.md"] });
				await goToProjectTab();

				const block = document.querySelector('[data-config-keys="extraClonePaths"]') as HTMLElement;
				expect(within(block).getByText("Personal Clone Paths")).toBeInTheDocument();
				await vi.waitFor(() => expect(within(block).getByDisplayValue("CLAUDE.local.md")).toBeInTheDocument());
				expect(within(block).queryByTestId("inherited-extra-clone-paths")).not.toBeInTheDocument();

				await user.click(within(block).getByText("+ Add personal path"));
				const rows = within(block).getAllByRole("textbox");
				await user.type(rows[rows.length - 1], ".claude/skills/x");
				await user.click(screen.getByText("Save"));

				await vi.waitFor(() => expect(api.request.updateProjectSettings).toHaveBeenCalledWith(
					expect.objectContaining({ clonePaths: ["node_modules"], extraClonePaths: ["CLAUDE.local.md", ".claude/skills/x"] }),
				));
			} finally {
				configFiles().mockResolvedValue({ hasRepoConfig: false, hasLocalConfig: false });
				configs().mockResolvedValue({ repo: {}, local: {} });
			}
		});

		it("shows entries from config.json read-only and never saves them into the personal list", async () => {
			const user = userEvent.setup();
			configFiles().mockResolvedValue({ hasRepoConfig: true, hasLocalConfig: false });
			configs().mockResolvedValue({ repo: { extraClonePaths: ["shared-extra"] }, local: {} });
			try {
				await renderProjectSettings(mockProject, { clonePaths: ["node_modules"], extraClonePaths: ["shared-extra"] });
				await goToProjectTab();

				const block = document.querySelector('[data-config-keys="extraClonePaths"]') as HTMLElement;
				await vi.waitFor(() => expect(within(block).getByTestId("inherited-extra-clone-paths")).toHaveTextContent("shared-extra"));
				expect(within(block).queryByDisplayValue("shared-extra")).not.toBeInTheDocument();

				// An unrelated edit must not copy the committed list into config.local.json.
				await user.click(screen.getByText("+ Add Path"));
				const cloneRows = within(document.querySelector('[data-config-keys~="clonePaths"]') as HTMLElement).getAllByRole("textbox");
				await user.type(cloneRows[cloneRows.length - 1], "dist");
				await user.click(screen.getByText("Save"));

				await vi.waitFor(() => expect(api.request.updateProjectSettings).toHaveBeenCalledWith(
					expect.objectContaining({ clonePaths: ["node_modules", "dist"] }),
				));
				const calls = (api.request.updateProjectSettings as ReturnType<typeof vi.fn>).mock.calls;
				const sent = calls[calls.length - 1][0];
				expect(sent.extraClonePaths).toBeUndefined();
			} finally {
				configFiles().mockResolvedValue({ hasRepoConfig: false, hasLocalConfig: false });
				configs().mockResolvedValue({ repo: {}, local: {} });
			}
		});

		it("keeps a committed entry listed as inherited when the local file names it too", async () => {
			configFiles().mockResolvedValue({ hasRepoConfig: true, hasLocalConfig: true });
			configs().mockResolvedValue({ repo: { extraClonePaths: ["shared-extra"] }, local: { extraClonePaths: ["shared-extra", "CLAUDE.local.md"] } });
			try {
				await renderProjectSettings(mockProject, { extraClonePaths: ["shared-extra", "CLAUDE.local.md"] });
				await goToProjectTab();

				const block = document.querySelector('[data-config-keys="extraClonePaths"]') as HTMLElement;
				await vi.waitFor(() => expect(within(block).getByDisplayValue("CLAUDE.local.md")).toBeInTheDocument());
				const hint = within(block).getByTestId("inherited-extra-clone-paths");
				expect(hint).toHaveTextContent("shared-extra");
				expect(hint).not.toHaveTextContent("CLAUDE.local.md");
			} finally {
				configFiles().mockResolvedValue({ hasRepoConfig: false, hasLocalConfig: false });
				configs().mockResolvedValue({ repo: {}, local: {} });
			}
		});

		it("is hidden when the project ignores repository config files", async () => {
			await renderProjectSettings(mockProject, { useRepoConfig: false, extraClonePaths: ["CLAUDE.local.md"] });
			await goToProjectTab();
			expect(screen.queryByText("Personal Clone Paths")).not.toBeInTheDocument();
		});

		it("warns that tasks ignore a personal clonePaths beside a committed one", async () => {
			configFiles().mockResolvedValue({ hasRepoConfig: true, hasLocalConfig: true });
			configs().mockResolvedValue({ repo: { clonePaths: ["node_modules"] }, local: { clonePaths: ["node_modules", "CLAUDE.local.md"] } });
			try {
				await renderProjectSettings(mockProject, { clonePaths: ["node_modules", "CLAUDE.local.md"] });
				await goToProjectTab();
				await vi.waitFor(() => expect(screen.getByText(/New tasks don't get this list/)).toBeInTheDocument());
			} finally {
				configFiles().mockResolvedValue({ hasRepoConfig: false, hasLocalConfig: false });
				configs().mockResolvedValue({ repo: {}, local: {} });
			}
		});

		it("does not warn when only one file sets clonePaths", async () => {
			configFiles().mockResolvedValue({ hasRepoConfig: true, hasLocalConfig: true });
			configs().mockResolvedValue({ repo: { clonePaths: ["node_modules"] }, local: { extraClonePaths: ["CLAUDE.local.md"] } });
			try {
				await renderProjectSettings(mockProject, { clonePaths: ["node_modules"] });
				await goToProjectTab();
				await vi.waitFor(() => expect(configs()).toHaveBeenCalled());
				expect(screen.queryByText(/New tasks don't get this list/)).not.toBeInTheDocument();
			} finally {
				configFiles().mockResolvedValue({ hasRepoConfig: false, hasLocalConfig: false });
				configs().mockResolvedValue({ repo: {}, local: {} });
			}
		});
	});

	describe("peer review toggle", () => {
		it("toggle is on by default (peerReviewEnabled undefined)", async () => {
			await renderProjectSettings();
			await goToProjectTab();
			const toggle = screen.getByRole("switch", { name: /peer review column/i });
			expect(toggle).toHaveAttribute("aria-checked", "true");
		});

		it("toggle reflects peerReviewEnabled: false from config", async () => {
			await renderProjectSettings(mockProject, { peerReviewEnabled: false });
			await goToProjectTab();
			await vi.waitFor(() => {
				const toggle = screen.getByRole("switch", { name: /peer review column/i });
				expect(toggle).toHaveAttribute("aria-checked", "false");
			});
		});

		it("clicking toggle flips state", async () => {
			const user = userEvent.setup();
			await renderProjectSettings();
			await goToProjectTab();
			const toggle = screen.getByRole("switch", { name: /peer review column/i });
			expect(toggle).toHaveAttribute("aria-checked", "true");
			await user.click(toggle);
			expect(toggle).toHaveAttribute("aria-checked", "false");
		});
	});

	describe("floating save banner", () => {
		it("shows unsaved changes banner when config is modified", async () => {
			const user = userEvent.setup();
			await renderProjectSettings(mockProject, { setupScript: "original" });
			await goToProjectTab();

			// Modify the setup script
			const textarea = screen.getByDisplayValue("original");
			await user.clear(textarea);
			await user.type(textarea, "changed");

			expect(screen.getByText(/unsaved changes/i)).toBeInTheDocument();
			expect(screen.getByText("Save")).toBeInTheDocument();
		});

		it("calls updateProjectSettings when Save is clicked in banner", async () => {
			const { api } = await import("../../rpc");
			const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;


			const user = userEvent.setup();
			await renderProjectSettings(mockProject, { setupScript: "original" });
			await goToProjectTab();

			const textarea = screen.getByDisplayValue("original");
			await user.clear(textarea);
			await user.type(textarea, "changed");

			await user.click(screen.getByText("Save"));

			await vi.waitFor(() => {
				expect(mockSave).toHaveBeenCalledWith(
					expect.objectContaining({ projectId: "proj-1" }),
				);
			});
		});

		it("clears the dirty banner after saving project settings", async () => {
			const user = userEvent.setup();
			await renderProjectSettings(mockProject, { setupScript: "original" });
			await goToProjectTab();

			const textarea = screen.getByDisplayValue("original");
			await user.clear(textarea);
			await user.type(textarea, "changed");

			expect(screen.getByText("You have unsaved changes")).toBeInTheDocument();

			await user.click(screen.getByText("Save"));

			await vi.waitFor(() => {
				expect(screen.queryByText("You have unsaved changes")).not.toBeInTheDocument();
			});
		});

		it("counts an emptied extraFolders list as unsaved, since [] hides a lower layer's list", async () => {
			const user = userEvent.setup();
			await renderProjectSettings();
			await goToProjectTab();

			await user.click(screen.getByRole("button", { name: "+ Add entry" }));
			await user.click(screen.getByRole("button", { name: "Remove entry" }));

			expect(screen.getByText("You have unsaved changes")).toBeInTheDocument();
		});

		it("saves a selected base branch from the filtered branch picker", async () => {
			const { api } = await import("../../rpc");
			const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
			(api.request.listBranches as ReturnType<typeof vi.fn>).mockResolvedValue([
				{ name: "main", isRemote: false },
				{ name: "master", isRemote: false },
				{ name: "origin/main", isRemote: true },
			]);

			const user = userEvent.setup();
			await renderProjectSettings(mockProject, {});
			await goToProjectTab();

			const baseBranchInput = screen.getByRole("textbox", { name: "Base Branch" });
			await user.click(baseBranchInput);
			await user.type(baseBranchInput, "mast");
			await user.click(screen.getByText("master"));
			await user.click(screen.getByText("Save"));

			await vi.waitFor(() => {
				expect(mockSave).toHaveBeenCalledWith(
					expect.objectContaining({ projectId: "proj-1", defaultBaseBranch: "master" }),
				);
			});
		});

		it("saves the selected exact compare ref from the filtered branch picker", async () => {
			const { api } = await import("../../rpc");
			const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
			(api.request.listBranches as ReturnType<typeof vi.fn>).mockResolvedValue([
				{ name: "main", isRemote: false },
				{ name: "origin/main", isRemote: true },
				{ name: "origin/master", isRemote: true },
			]);

			const user = userEvent.setup();
			await renderProjectSettings(mockProject, { defaultCompareRef: "main" });
			await goToProjectTab();

			const compareRefInput = screen.getByRole("textbox", { name: "Diff Comparison Default" });
			await user.click(compareRefInput);
			await user.type(compareRefInput, "origin/mast");
			await user.click(screen.getByText("origin/master"));
			await user.click(screen.getByText("Save"));

			await vi.waitFor(() => {
				expect(mockSave).toHaveBeenCalledWith(
					expect.objectContaining({ projectId: "proj-1", defaultCompareRef: "origin/master" }),
				);
			});
		});

		it("keeps manual AI Review available when automatic review is off", async () => {
			const { api } = await import("../../rpc");
			const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;

			const user = userEvent.setup();
			await renderProjectSettings(mockProject, {
				autoReviewEnabled: false,
			});
			await goToProjectTab();

			expect(screen.getByRole("switch", { name: /automatic ai review/i })).toHaveAttribute("aria-checked", "false");
			expect(screen.getByLabelText("Review Agent")).toBeInTheDocument();
			expect(screen.getByLabelText("Configuration")).toBeInTheDocument();
			expect(screen.getByLabelText("Review Prompt")).toBeInTheDocument();

			await user.type(screen.getByLabelText("Review Prompt"), " Extra guidance");
			await user.click(screen.getByText("Save"));

			await vi.waitFor(() => {
				expect(mockSave).toHaveBeenCalledWith(
					expect.objectContaining({
						projectId: "proj-1",
						autoReviewEnabled: false,
						builtinColumnAgents: expect.objectContaining({
							"review-by-ai": expect.any(Object),
						}),
					}),
				);
			});
		});

		it("shows a warning only when automatic AI review is enabled", async () => {
			const user = userEvent.setup();
			await renderProjectSettings();
			await goToProjectTab();

			expect(screen.queryByText("Automatic AI review can be slow and costly.")).not.toBeInTheDocument();

			await user.click(screen.getByRole("switch", { name: /automatic ai review/i }));

			expect(screen.getByText("Automatic AI review can be slow and costly.")).toBeInTheDocument();
		});

		it("shows a sticky dirty-state action bar and discards current tab changes", async () => {
			const user = userEvent.setup();
			await renderProjectSettings();
			await goToProjectTab();

			const toggle = screen.getByRole("switch", { name: /peer review column/i });
			expect(toggle).toHaveAttribute("aria-checked", "true");

			await user.click(toggle);

			const dirtyBar = screen.getByText("You have unsaved changes").closest("div");
			expect(dirtyBar).not.toBeNull();
			expect(within(dirtyBar as HTMLElement).getByText("Save")).toBeInTheDocument();

			await user.click(within(dirtyBar as HTMLElement).getByText("Discard"));

			expect(toggle).toHaveAttribute("aria-checked", "true");
			expect(screen.queryByText("You have unsaved changes")).not.toBeInTheDocument();
		});

		it("uses the active tab save action in the sticky dirty-state bar", async () => {
			const { api } = await import("../../rpc");
			const mockSave = api.request.saveLocalConfig as ReturnType<typeof vi.fn>;
			(api.request.getProjects as ReturnType<typeof vi.fn>).mockResolvedValue([mockProject]);

			const user = userEvent.setup();
			await renderProjectSettings(mockProject, {}, [mockTaskWithWorktree]);

			await user.click(screen.getByText("Worktree Config"));
			await user.click(screen.getByText("Local Overrides"));
			const textarea = screen.getByPlaceholderText("bun install");
			await user.clear(textarea);
			await user.type(textarea, "pnpm install");

			const dirtyBar = screen.getByText("You have unsaved changes").closest("div");
			expect(dirtyBar).not.toBeNull();

			await user.click(within(dirtyBar as HTMLElement).getByText("Save"));

			await vi.waitFor(() => {
				expect(mockSave).toHaveBeenCalledWith(
					expect.objectContaining({
						projectId: "proj-1",
						worktreePath: "/tmp/worktree-1",
						setupScript: "pnpm install",
					}),
				);
			});
		});

		it("clears the dirty state when automatic review returns to its default off state", async () => {
			const user = userEvent.setup();
			await renderProjectSettings();
			await goToProjectTab();

			const toggle = screen.getByRole("switch", { name: /automatic ai review/i });
			expect(toggle).toHaveAttribute("aria-checked", "false");

			await user.click(toggle);
			expect(screen.getByText("You have unsaved changes")).toBeInTheDocument();

			await user.click(toggle);

			expect(toggle).toHaveAttribute("aria-checked", "false");
			expect(screen.queryByText("You have unsaved changes")).not.toBeInTheDocument();
		});

		it("saves automatic review off without removing manual AI Review config", async () => {
			const { api } = await import("../../rpc");
			const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;

			const user = userEvent.setup();
			await renderProjectSettings(mockProject, { autoReviewEnabled: true });
			await goToProjectTab();

			const toggle = screen.getByRole("switch", { name: /automatic ai review/i });
			await user.click(toggle);
			await user.click(screen.getByText("Save"));

			await vi.waitFor(() => {
				expect(mockSave).toHaveBeenCalledWith(
					expect.objectContaining({
						projectId: "proj-1",
						autoReviewEnabled: false,
						builtinColumnAgents: expect.objectContaining({
							"review-by-ai": expect.any(Object),
						}),
					}),
				);
			});
		});
	});

	describe("worktree tab", () => {
		it("shows instruction when no active worktrees exist", async () => {
			const user = userEvent.setup();
			await renderProjectSettings();
			await user.click(screen.getByText("Worktree Config"));
			expect(screen.getByText(/gear icon/i)).toBeInTheDocument();
		});

		it("hides Personal Clone Paths on a task worktree's Local Overrides, which is already cloned", async () => {
			const user = userEvent.setup();
			await renderProjectSettings(mockProject, {}, [mockTaskWithWorktree]);
			await user.click(screen.getByText("Worktree Config"));
			await user.click(screen.getByText("Local Overrides"));
			await vi.waitFor(() => expect(screen.getByText(/config\.local\.json \(git-ignored\)/)).toBeInTheDocument());
			expect(screen.queryByText("Personal Clone Paths")).not.toBeInTheDocument();
		});

		it("shows worktree selector when tasks have worktrees", async () => {
			const user = userEvent.setup();
			await renderProjectSettings(mockProject, {}, [mockTaskWithWorktree]);
			await user.click(screen.getByText("Worktree Config"));
			expect(screen.getByText("Test task")).toBeInTheDocument();
		});

		it("does not save stale config into the new worktree when config load fails after selection change", async () => {
			// Bug M2·B: when the user edits task A's worktree config, then switches
			// to task B and task B's getProjectConfigs fails, the form used to stay
			// rebound to task B with task A's (dirty) values. Pressing Save then
			// wrote task A's edits into task B's worktree.
			const { api } = await import("../../rpc");
			const getConfigs = api.request.getProjectConfigs as ReturnType<typeof vi.fn>;
			const saveRepo = api.request.saveRepoConfig as ReturnType<typeof vi.fn>;

			const taskA: Task = {
				...mockTaskWithWorktree,
				id: "task-A",
				title: "Task A",
				description: "Task A",
				worktreePath: "/tmp/wt-A",
			};
			const taskB: Task = {
				...mockTaskWithWorktree,
				id: "task-B",
				title: "Task B",
				description: "Task B",
				worktreePath: "/tmp/wt-B",
			};

			// Task A loads successfully with a distinctive value; task B's load rejects.
			getConfigs.mockReset();
			getConfigs
				.mockResolvedValueOnce({ repo: { setupScript: "A-initial" }, local: {}, app: {} })
				.mockRejectedValueOnce(new Error("boom: failed to load"));

			const user = userEvent.setup();
			await renderProjectSettings(mockProject, {}, [taskA, taskB]);
			await user.click(screen.getByText("Worktree Config"));

			// Wait for task A's config to land.
			await vi.waitFor(() => {
				expect(screen.getByDisplayValue("A-initial")).toBeInTheDocument();
			});

			// User edits the form while looking at task A (makes it dirty).
			const textarea = screen.getByDisplayValue("A-initial") as HTMLTextAreaElement;
			await user.clear(textarea);
			await user.type(textarea, "A-EDITED");

			// Switch to task B — its config load rejects.
			const selector = screen.getByRole("combobox");
			await act(async () => {
				await user.selectOptions(selector, "task-B");
			});
			await act(async () => {
				await Promise.resolve();
				await Promise.resolve();
			});

			saveRepo.mockClear();

			// Try to click Save if the sticky dirty bar still shows it.
			const saveCandidates = screen.queryAllByRole("button", { name: /^Save$/i });
			for (const btn of saveCandidates) {
				if (!(btn as HTMLButtonElement).disabled) {
					await user.click(btn);
				}
			}
			await act(async () => {
				await Promise.resolve();
				await Promise.resolve();
			});

			// A-EDITED must never be persisted against task B's worktreePath.
			for (const call of saveRepo.mock.calls) {
				const payload = call[0] as { worktreePath?: string; setupScript?: string };
				if (payload?.worktreePath === "/tmp/wt-B") {
					expect(payload.setupScript).not.toBe("A-EDITED");
				}
			}
		});
	});

	describe("label task counts", () => {
		const labeledProject: Project = {
			...mockProject,
			labels: [
				{ id: "l1", name: "Bug", color: "#ef4444" },
				{ id: "l2", name: "Feature", color: "#84cc16" },
				{ id: "l3", name: "Docs", color: "#a855f7" },
			],
		};
		// No worktreePath: keeps these out of the worktree-config auto-load path
		// (irrelevant to label counts) so the test stays free of async effects.
		const labeledTasks: Task[] = [
			{ ...mockTaskWithWorktree, id: "t1", status: "todo", worktreePath: null, labelIds: ["l1"] },
			{ ...mockTaskWithWorktree, id: "t2", status: "todo", worktreePath: null, labelIds: ["l1", "l2"] },
			// completed task still counts — "how many tasks in total carry it"
			{ ...mockTaskWithWorktree, id: "t3", status: "completed", worktreePath: null, labelIds: ["l1"] },
		];

		it("shows the per-label task count next to each label", async () => {
			await renderProjectSettings(labeledProject, {}, labeledTasks);
			// l1 → 3 tasks, l2 → 1 task, l3 → 0 (unused)
			expect(screen.getByTitle("3 tasks")).toHaveTextContent("3");
			expect(screen.getByTitle("1 task")).toHaveTextContent("1");
			expect(screen.getByTitle("0 tasks")).toHaveTextContent("0");
		});

		it("shows 0 for every label when there are no tasks", async () => {
			await renderProjectSettings(labeledProject, {}, []);
			expect(screen.getAllByTitle("0 tasks")).toHaveLength(3);
		});

		it("loads the project's tasks on mount so counts survive dashboard entry", async () => {
			// Reached from the dashboard gear, ProjectView never runs — ProjectSettings
			// must fetch tasks itself, otherwise every count would read 0.
			(api.request.getTasks as ReturnType<typeof vi.fn>).mockClear();
			const dispatch = vi.fn() as unknown as React.Dispatch<AppAction>;
			(api.request.getTasks as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
				{ ...mockTaskWithWorktree, id: "x1", worktreePath: null, labelIds: ["l1"] },
			]);
			await act(async () => {
				render(
					<I18nProvider>
						<ProjectSettings projectId={labeledProject.id} projects={[labeledProject]} tasks={[]} dispatch={dispatch} navigate={vi.fn() as (route: Route) => void} />
					</I18nProvider>,
				);
			});
			expect(api.request.getTasks).toHaveBeenCalledWith({ projectId: labeledProject.id });
			expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "setTasks" }));
		});
	});

	describe("label reorder", () => {
		const labeledProject: Project = {
			...mockProject,
			labels: [
				{ id: "l1", name: "Bug", color: "#ef4444" },
				{ id: "l2", name: "Feature", color: "#84cc16" },
				{ id: "l3", name: "Docs", color: "#a855f7" },
			],
		};

		async function renderWithDispatch() {
			const dispatch = vi.fn() as unknown as React.Dispatch<AppAction>;
			await act(async () => {
				render(
					<I18nProvider>
						<ProjectSettings projectId={labeledProject.id} projects={[labeledProject]} tasks={[]} dispatch={dispatch} navigate={vi.fn() as (route: Route) => void} />
					</I18nProvider>,
				);
			});
			return dispatch;
		}

		it("moves a label down via the arrow button and persists the new order", async () => {
			(api.request.reorderLabels as ReturnType<typeof vi.fn>).mockClear();
			const user = userEvent.setup();
			const dispatch = await renderWithDispatch();

			await user.click(screen.getAllByLabelText("Move label down")[0]);

			expect(api.request.reorderLabels).toHaveBeenCalledWith({
				projectId: "proj-1",
				labelOrder: ["l2", "l1", "l3"],
			});
			// Optimistic local update with the reordered labels.
			expect(dispatch).toHaveBeenCalledWith(
				expect.objectContaining({
					type: "updateProject",
					project: expect.objectContaining({
						labels: [
							expect.objectContaining({ id: "l2" }),
							expect.objectContaining({ id: "l1" }),
							expect.objectContaining({ id: "l3" }),
						],
					}),
				}),
			);
		});

		it("moves a label up via the arrow button", async () => {
			(api.request.reorderLabels as ReturnType<typeof vi.fn>).mockClear();
			const user = userEvent.setup();
			await renderWithDispatch();

			// Move the last label (l3) up → swaps with l2.
			await user.click(screen.getAllByLabelText("Move label up")[2]);

			expect(api.request.reorderLabels).toHaveBeenCalledWith({
				projectId: "proj-1",
				labelOrder: ["l1", "l3", "l2"],
			});
		});

		it("disables Move up on the first label and Move down on the last", async () => {
			await renderWithDispatch();
			expect(screen.getAllByLabelText("Move label up")[0]).toBeDisabled();
			expect(screen.getAllByLabelText("Move label down")[2]).toBeDisabled();
			// Middle rows can move both ways.
			expect(screen.getAllByLabelText("Move label up")[1]).not.toBeDisabled();
			expect(screen.getAllByLabelText("Move label down")[1]).not.toBeDisabled();
		});
	});

	describe("git workflow switch", () => {
		const toggle = () => screen.getByRole("switch", { name: "Worktrees, branches and pull requests" });

		it("switches the git workflow off from the Board tab", async () => {
			const user = userEvent.setup();
			await renderProjectSettings(mockProject);
			expect(toggle()).toHaveAttribute("aria-checked", "true");

			await user.click(toggle());

			expect(api.request.updateProjectSettings).toHaveBeenCalledWith({ projectId: mockProject.id, gitWorkflow: false });
		});

		it("refuses while a task is still running, without calling the backend", async () => {
			const user = userEvent.setup();
			const errorSpy = vi.spyOn(toast, "error");
			vi.mocked(api.request.updateProjectSettings).mockClear();
			// Preparing counts as live and loads no worktree configs.
			await renderProjectSettings(mockProject, {}, [{ ...mockTaskWithWorktree, worktreePath: null, status: "in-progress", preparing: true }]);

			await user.click(toggle());

			expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("1 task is still running"), expect.anything());
			expect(api.request.updateProjectSettings).not.toHaveBeenCalled();
			errorSpy.mockRestore();
		});

		it("tells the user to run git init when the folder is not a repository", async () => {
			const user = userEvent.setup();
			const errorSpy = vi.spyOn(toast, "error");
			vi.mocked(api.request.updateProjectSettings).mockRejectedValueOnce(
				new Error("The project folder is not a git repository, so the git workflow cannot be switched on"),
			);
			await renderProjectSettings({ ...mockProject, gitWorkflow: false });

			await user.click(toggle());

			expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("Run git init"), expect.anything());
			errorSpy.mockRestore();
		});

		it("hides the Worktree tab but keeps the Project tab when the workflow is off", async () => {
			await renderProjectSettings({ ...mockProject, gitWorkflow: false });
			expect(toggle()).toHaveAttribute("aria-checked", "false");
			expect(screen.getByText("Project Config")).toBeInTheDocument();
			expect(screen.queryByText("Worktree Config")).not.toBeInTheDocument();
		});

		it("keeps the board copy but hides conversation import when the workflow is off", async () => {
			await renderProjectSettings({ ...mockProject, gitWorkflow: false });
			expect(screen.getByRole("switch", { name: "Keep a copy of the board in this project" })).toBeInTheDocument();
			expect(screen.queryByText("Agent conversations")).not.toBeInTheDocument();
		});

		it("is not offered on an Operations board", async () => {
			await renderProjectSettings({ ...mockProject, kind: "virtual" });
			expect(screen.queryByRole("switch", { name: "Worktrees, branches and pull requests" })).not.toBeInTheDocument();
		});
	});

	describe("virtual (Operations) board", () => {
		const virtualProject: Project = {
			...mockProject,
			id: "ops-1",
			name: "Operations",
			kind: "virtual",
			builtin: true,
		};

		it("hides the git-only Project Config and Worktree Config tabs", async () => {
			await renderProjectSettings(virtualProject);
			expect(screen.getByText("Board")).toBeInTheDocument();
			expect(screen.queryByText("Project Config")).not.toBeInTheDocument();
			expect(screen.queryByText("Worktree Config")).not.toBeInTheDocument();
		});

		it("defaults to the Board tab (columns + labels) for a virtual board", async () => {
			await renderProjectSettings(virtualProject);
			expect(screen.getByText(/Board layout/i)).toBeInTheDocument();
		});
	});

	describe("label rows", () => {
		const labelledProject: Project = {
			...mockProject,
			labels: [
				{ id: "label-1", name: "Bug", color: "#ef4444" },
				{ id: "label-2", name: "Feature", color: "#84cc16" },
			],
		};
		// No worktreePath: the Board tab never loads worktree configs, so these
		// tests stay independent of the getProjectConfigs mock.
		const taggedTasks: Task[] = [
			{ ...mockTaskWithWorktree, id: "t-1", worktreePath: null, labelIds: ["label-1"] },
			{ ...mockTaskWithWorktree, id: "t-2", worktreePath: null, labelIds: ["label-1"] },
		];

		it("hides the palette behind the colour dot instead of showing every swatch", async () => {
			const user = userEvent.setup();
			await renderProjectSettings(labelledProject);
			// Two rows, so exactly two triggers — not 2 × the whole palette.
			const triggers = screen.getAllByRole("button", { name: "Label colour" });
			expect(triggers).toHaveLength(2);
			expect(screen.queryByRole("dialog", { name: "Label colour" })).not.toBeInTheDocument();

			await user.click(triggers[0]);
			const palette = screen.getByRole("dialog", { name: "Label colour" });
			expect(within(palette).getAllByRole("button")).toHaveLength(12);
		});

		it("picking a swatch saves the label and closes the palette", async () => {
			const user = userEvent.setup();
			vi.mocked(api.request.updateLabel).mockResolvedValue({ id: "label-1", name: "Bug", color: "#3b82f6" });
			await renderProjectSettings(labelledProject);

			await user.click(screen.getAllByRole("button", { name: "Label colour" })[0]);
			await user.click(screen.getByRole("button", { name: "#3b82f6" }));

			expect(api.request.updateLabel).toHaveBeenCalledWith(
				expect.objectContaining({ labelId: "label-1", color: "#3b82f6" }),
			);
			expect(screen.queryByRole("dialog", { name: "Label colour" })).not.toBeInTheDocument();
		});

		it("asks for confirmation before deleting a label, naming the affected task count", async () => {
			const { confirm } = await import("../../confirm");
			const user = userEvent.setup();
			await renderProjectSettings(labelledProject, {}, taggedTasks);

			await user.click(screen.getAllByRole("button", { name: "Delete label" })[0]);

			expect(confirm).toHaveBeenCalledWith(
				expect.objectContaining({ danger: true, message: expect.stringContaining("2 tasks") }),
			);
			expect(api.request.deleteLabel).toHaveBeenCalledWith({ projectId: "proj-1", labelId: "label-1" });
		});

		it("keeps the label when the confirmation is declined", async () => {
			const { confirm } = await import("../../confirm");
			vi.mocked(confirm).mockResolvedValueOnce(false);
			vi.mocked(api.request.deleteLabel).mockClear();
			const user = userEvent.setup();
			await renderProjectSettings(labelledProject, {}, taggedTasks);

			await user.click(screen.getAllByRole("button", { name: "Delete label" })[0]);

			expect(api.request.deleteLabel).not.toHaveBeenCalled();
		});
	});
});

describe("environment variables editor", () => {
	it("explains where each environment variable configuration is stored", async () => {
		(api.request.getProjectConfigs as ReturnType<typeof vi.fn>).mockResolvedValue({ repo: {}, local: {} });
		const user = userEvent.setup();
		await renderProjectSettings(mockProject, {}, [mockTaskWithWorktree]);

		await goToProjectTab();
		expect(screen.getByText(
			"Stored in dev3's local project settings. These values are never written to the repository.",
		)).toBeInTheDocument();

		await user.click(screen.getByText("Worktree Config"));
		expect(await screen.findByText(
			"Do not store secrets here. Save writes these values to .dev3/config.json and commits the file immediately to this branch.",
		)).toHaveClass("text-xs");

		await user.click(screen.getByText("Local Overrides"));
		expect(screen.getByText(
			"Stored in .dev3/config.local.json. This gitignored file is never committed to the repository.",
		)).toBeInTheDocument();
	});

	it("clears invalid editor text when switching worktree config layers", async () => {
		(api.request.getProjectConfigs as ReturnType<typeof vi.fn>).mockResolvedValue({ repo: {}, local: {} });
		const user = userEvent.setup();
		await renderProjectSettings(mockProject, {}, [mockTaskWithWorktree]);

		await user.click(screen.getByText("Worktree Config"));
		const repoEditor = await screen.findByLabelText("Environment Variables");
		await user.type(repoEditor, "not a var");
		expect(screen.getByText("Invalid lines: 1")).toBeInTheDocument();

		await user.click(screen.getByText("Local Overrides"));
		expect(screen.getByLabelText("Environment Variables")).toHaveValue("");
		expect(screen.queryByText("Invalid lines: 1")).not.toBeInTheDocument();
	});

	it("renders line-break values read-only and lets the user remove them", async () => {
		const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
		mockSave.mockClear();
		const user = userEvent.setup();
		await renderProjectSettings(mockProject, { env: { GOOD: "ok", MULTI: "a\nb" } });
		await goToProjectTab();

		expect(screen.getByLabelText("Environment Variables")).toHaveValue("GOOD=ok");
		expect(screen.getByText("Values with line breaks cannot be edited here.")).toBeInTheDocument();
		expect(screen.getByText("MULTI")).toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: "Remove MULTI" }));
		const save = screen.getByText("Save");
		expect(save).toBeEnabled();
		await user.click(save);

		await vi.waitFor(() => {
			expect(mockSave).toHaveBeenCalledWith(
				expect.objectContaining({ projectId: "proj-1", env: { GOOD: "ok" } }),
			);
		});
	});

	it("shows the env editor and round-trips text into config.env on save", async () => {
		const { api } = await import("../../rpc");
		const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
		mockSave.mockClear();

		const user = userEvent.setup();
		await renderProjectSettings();
		await goToProjectTab();

		const textarea = screen.getByLabelText("Environment Variables");
		await user.type(textarea, "FOO=bar{Enter}BAZ=qux");
		await user.click(screen.getByText("Save"));

		await vi.waitFor(() => {
			expect(mockSave).toHaveBeenCalledWith(
				expect.objectContaining({ projectId: "proj-1", env: { FOO: "bar", BAZ: "qux" } }),
			);
		});
	});

	it("shows an inline error and disables Save for an invalid line", async () => {
		const { api } = await import("../../rpc");
		const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
		mockSave.mockClear();

		const user = userEvent.setup();
		await renderProjectSettings();
		await goToProjectTab();

		const textarea = screen.getByLabelText("Environment Variables");
		await user.type(textarea, "FOO=bar{Enter}not a var");

		expect(screen.getByText(/Invalid lines: 2/)).toBeInTheDocument();
		expect(screen.getByText("Save")).toBeDisabled();
		expect(mockSave).not.toHaveBeenCalled();
	});

	it("clearing the textarea saves an empty env object (removal persists)", async () => {
		const { api } = await import("../../rpc");
		const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
		mockSave.mockClear();

		const user = userEvent.setup();
		await renderProjectSettings(mockProject, { env: { FOO: "bar" } });
		await goToProjectTab();

		const textarea = screen.getByLabelText("Environment Variables");
		expect(textarea).toHaveValue("FOO=bar");
		await user.clear(textarea);
		await user.click(screen.getByText("Save"));

		await vi.waitFor(() => {
			expect(mockSave).toHaveBeenCalledWith(
				expect.objectContaining({ projectId: "proj-1", env: {} }),
			);
		});
	});
	describe("accounts for Auto (Board tab)", () => {
		const login = (id: string, label: string) => ({ id, kind: "claude", label, identity: null, auth: "oauth", api: null, createdAt: 0 });

		it("stays hidden with fewer than two subscription logins", async () => {
			await renderProjectSettings();
			expect(screen.queryByTestId("auto-account-exclusions")).toBeNull();
		});

		it("excludes a login from Auto for this project, and lists API profiles never", async () => {
			vi.mocked(api.request.listAgentAccounts).mockResolvedValueOnce({
				claude: {
					accounts: [login("work", "Work"), login("home", "Home"), { ...login("api", "Gateway"), auth: "api" }],
					activeId: "work",
					systemConfigDir: "/home/me/.claude",
					systemIdentity: null,
				},
				codex: { accounts: [], activeId: null, currentIdentity: null },
				omp: { accounts: [], activeId: null },
				agy: { accounts: [], activeId: null },
			} as never);
			const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
			mockSave.mockClear();
			const user = userEvent.setup();
			await renderProjectSettings(mockProject, { autoAccountExclusions: ["work"] });

			const section = await screen.findByTestId("auto-account-exclusions");
			expect(section).not.toHaveTextContent("Gateway");
			expect(screen.getByRole("switch", { name: "Work" })).toHaveAttribute("aria-checked", "false");
			await user.click(screen.getByRole("switch", { name: "Home" }));

			await vi.waitFor(() => {
				expect(mockSave).toHaveBeenCalledWith({ projectId: "proj-1", autoAccountExclusions: ["work", "home"] });
			});
		});
	});

	describe("project rename (Board tab)", () => {
		it("saves a trimmed name on blur", async () => {
			const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
			mockSave.mockClear();
			const user = userEvent.setup();
			await renderProjectSettings();

			const input = screen.getByLabelText("Project name");
			expect(input).toHaveValue("Test Project");
			await user.clear(input);
			await user.type(input, "  Renamed  ");
			await user.tab();

			await vi.waitFor(() => {
				expect(mockSave).toHaveBeenCalledWith({ projectId: "proj-1", name: "Renamed" });
			});
		});

		it("saves on Enter without needing a Save button", async () => {
			const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
			mockSave.mockClear();
			const user = userEvent.setup();
			await renderProjectSettings();

			const input = screen.getByLabelText("Project name");
			await user.clear(input);
			await user.type(input, "Renamed{Enter}");

			await vi.waitFor(() => {
				expect(mockSave).toHaveBeenCalledWith({ projectId: "proj-1", name: "Renamed" });
			});
		});

		it("refuses a blank name and restores the stored one", async () => {
			const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
			mockSave.mockClear();
			const user = userEvent.setup();
			await renderProjectSettings();

			const input = screen.getByLabelText("Project name");
			await user.clear(input);
			expect(input).toHaveAttribute("aria-invalid", "true");
			await user.tab();

			expect(mockSave).not.toHaveBeenCalled();
			expect(input).toHaveValue("Test Project");
		});

		it("does not save when the name is unchanged", async () => {
			const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
			mockSave.mockClear();
			const user = userEvent.setup();
			await renderProjectSettings();

			const input = screen.getByLabelText("Project name");
			await user.click(input);
			await user.tab();

			expect(mockSave).not.toHaveBeenCalled();
		});

		it("shows the project path so it is clear nothing on disk moves", async () => {
			await renderProjectSettings();
			expect(screen.getByTitle("/tmp/test")).toHaveTextContent("/tmp/test");
		});
	});
	describe("Use repository dev3 configuration", () => {
		it("is on by default, so nothing about existing projects changes", async () => {
			await renderProjectSettings();
			await goToProjectTab();
			expect(screen.getByLabelText("Use repository dev3 configuration")).toHaveAttribute("aria-checked", "true");
			expect(screen.queryByText(/Repository configuration is ignored/i)).not.toBeInTheDocument();
		});

		it("saves the flag on its own, carrying no resolved field along", async () => {
			const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
			mockSave.mockClear();
			mockSave.mockResolvedValue({ ...mockProject, useRepoConfig: false });
			const user = userEvent.setup();
			await renderProjectSettings();
			await goToProjectTab();

			await user.click(screen.getByLabelText("Use repository dev3 configuration"));

			await vi.waitFor(() => {
				expect(mockSave).toHaveBeenCalledWith({ projectId: "proj-1", useRepoConfig: false });
			});
		});

		it("says the repository config is ignored, naming the file that is not read", async () => {
			(api.request.getProjectConfigFiles as ReturnType<typeof vi.fn>)
				.mockResolvedValue({ hasRepoConfig: true, hasLocalConfig: false });
			await renderProjectSettings(mockProject, { useRepoConfig: false });
			await goToProjectTab();

			expect(screen.getByText(/\.dev3\/config\.json exists but is not read/i)).toBeInTheDocument();
			expect(screen.queryByText(/These settings are overridden by/i)).not.toBeInTheDocument();
		});

		// `dev3 projects set useRepoConfig` (or another window) flips the flag while
		// this tab is open: the form must not keep values resolved the other way.
		describe("flipped outside this tab", () => {
			const repoResolved = { ...mockProject, devScript: "bun dev" };
			const fileless = { ...mockProject, useRepoConfig: false, devScript: "" };

			function tree(project: Project) {
				return (
					<I18nProvider>
						<ProjectSettings projectId={project.id} projects={[project]} tasks={mockTasks} dispatch={vi.fn()} navigate={vi.fn()} />
					</I18nProvider>
				);
			}
			const devScriptField = () => within(screen.getByTestId("dev-server-row-dev")).getByLabelText("Script of the dev server dev");

			it("reseeds the form, so Save cannot copy repo values into projects.json", async () => {
				const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
				mockSave.mockClear();
				mockSave.mockResolvedValue(fileless);
				const warn = vi.spyOn(toast, "warning");
				const user = userEvent.setup();
				const view = await renderProjectSettings(repoResolved);
				await goToProjectTab();
				expect(devScriptField()).toHaveValue("bun dev");

				await act(async () => view.rerender(tree(fileless)));
				expect(devScriptField()).toHaveValue("");
				expect(warn).not.toHaveBeenCalled();

				const cleanup = screen.getByLabelText("Cleanup Script");
				await user.clear(cleanup);
				await user.type(cleanup, "echo bye");
				await user.click(screen.getByRole("button", { name: /^Save$/i }));
				await vi.waitFor(() => expect(mockSave).toHaveBeenCalled());
				expect(mockSave.mock.calls[0]![0]).toMatchObject({ devScript: "", cleanupScript: "echo bye" });
				warn.mockRestore();
			});

			it("says so when the reseed drops unsaved edits", async () => {
				const warn = vi.spyOn(toast, "warning");
				const user = userEvent.setup();
				const view = await renderProjectSettings(repoResolved);
				await goToProjectTab();
				await user.type(screen.getByLabelText("Cleanup Script"), " && echo typed");

				await act(async () => view.rerender(tree(fileless)));
				expect(screen.getByLabelText("Cleanup Script")).toHaveValue("rm -rf dist");
				expect(warn).toHaveBeenCalledWith(expect.stringMatching(/switched outside this tab/i), expect.anything());
				warn.mockRestore();
			});

			it("does not warn for this tab's own flip, even when its push lands before the reply", async () => {
				const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
				const warn = vi.spyOn(toast, "warning");
				const user = userEvent.setup();
				const view = await renderProjectSettings(repoResolved);
				await goToProjectTab();
				await user.type(screen.getByLabelText("Cleanup Script"), " && echo typed");
				mockSave.mockImplementationOnce(async () => {
					view.rerender(tree(fileless));
					return fileless;
				});

				await user.click(screen.getByLabelText("Use repository dev3 configuration"));
				await vi.waitFor(() => expect(devScriptField()).toHaveValue(""));
				expect(warn).not.toHaveBeenCalled();
				warn.mockRestore();
			});
		});

		it("replaces the worktree config editor with an explanation instead of hiding the tab", async () => {
			const user = userEvent.setup();
			await renderProjectSettings(mockProject, { useRepoConfig: false }, [mockTaskWithWorktree]);
			await user.click(screen.getByText("Worktree Config"));

			expect(screen.getByText(/worktree \.dev3 files are neither read nor written/i)).toBeInTheDocument();
			expect(screen.queryByLabelText(/Worktree config layer/i)).not.toBeInTheDocument();
		});
	});

// One list, two storage shapes: the project's `devScript` is the row named
// `dev`, everything else is an entry of `devServers`. Nothing migrates between
// them, so the editor has to write each row back where it came from.
describe("dev servers editor", () => {
	it("shows the project's devScript as the fixed first row", async () => {
		await renderProjectSettings();
		await goToProjectTab();

		const devRow = screen.getByTestId("dev-server-row-dev");
		expect(within(devRow).getByLabelText("Server name")).toHaveValue("dev");
		expect(within(devRow).getByLabelText("Server name")).toBeDisabled();
		expect(within(devRow).getByLabelText("Script of the dev server dev")).toHaveValue("bun dev");
	});

	it("edits the first row back into devScript, not into devServers", async () => {
		const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
		mockSave.mockClear();
		const user = userEvent.setup();
		await renderProjectSettings();
		await goToProjectTab();

		const script = within(screen.getByTestId("dev-server-row-dev")).getByLabelText("Script of the dev server dev");
		await user.clear(script);
		await user.type(script, "bun run dev");
		await user.click(screen.getByText("Save"));

		await vi.waitFor(() => {
			expect(mockSave).toHaveBeenCalledWith(expect.objectContaining({ devScript: "bun run dev" }));
		});
	});

	it("adds a named server with its ports and saves it under devServers", async () => {
		const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
		mockSave.mockClear();
		const user = userEvent.setup();
		await renderProjectSettings();
		await goToProjectTab();

		await user.click(screen.getByRole("button", { name: "+ Add dev server" }));
		const row = screen.getByTestId("dev-server-row-server");
		const name = within(row).getByLabelText("Server name");
		await user.clear(name);
		// The rename lands when the field is left, not per keystroke: the name is
		// the key of the map, so renaming mid-word would rewrite it five times.
		await user.type(name, "api");
		await user.tab();
		const added = screen.getByTestId("dev-server-row-api");
		await user.type(within(added).getByLabelText("Script of the dev server api"), "bun run api");
		await user.type(within(added).getByLabelText("Named ports"), "api, admin");
		await user.click(screen.getByText("Save"));

		await vi.waitFor(() => {
			expect(mockSave).toHaveBeenCalledWith(expect.objectContaining({
				devServers: { api: { script: "bun run api", ports: ["api", "admin"] } },
			}));
		});
	});

	it("round-trips a declared server back into its row", async () => {
		await renderProjectSettings(mockProject, {
			devServers: { api: { script: "bun run api", ports: ["api"], cwd: "packages/api", title: "API" } },
		});
		await goToProjectTab();

		const row = screen.getByTestId("dev-server-row-api");
		expect(within(row).getByLabelText("Script of the dev server api")).toHaveValue("bun run api");
		expect(within(row).getByLabelText("Named ports")).toHaveValue("api");
		// cwd and title are folded away until the user asks for them.
		expect(screen.queryByLabelText("Working directory, relative to the worktree")).toBeNull();
	});

	it("reveals cwd, title and per-server env under Advanced", async () => {
		const user = userEvent.setup();
		await renderProjectSettings(mockProject, {
			devServers: { api: { script: "bun run api", cwd: "packages/api", title: "API", env: { TOKEN: "x" } } },
		});
		await goToProjectTab();

		await user.click(within(screen.getByTestId("dev-server-row-api")).getByRole("button", { name: "Advanced" }));

		expect(screen.getByLabelText("Working directory, relative to the worktree")).toHaveValue("packages/api");
		expect(screen.getByLabelText("Display label")).toHaveValue("API");
		expect(screen.getByLabelText("Environment for this server only")).toHaveValue("TOKEN=x");
	});

	it("removes a named server", async () => {
		const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
		mockSave.mockClear();
		const user = userEvent.setup();
		await renderProjectSettings(mockProject, { devServers: { api: { script: "bun run api" } } });
		await goToProjectTab();

		await user.click(within(screen.getByTestId("dev-server-row-api")).getByRole("button", { name: "Remove this dev server" }));
		await user.click(screen.getByText("Save"));

		await vi.waitFor(() => {
			expect(mockSave).toHaveBeenCalledWith(expect.objectContaining({ devServers: {} }));
		});
	});
});

	describe("artifact template override", () => {
		it("follows the global setting by default and names its current value", async () => {
			(api.request.getGlobalSettings as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ artifactTemplate: "off" });
			await renderProjectSettings();
			const select = screen.getByLabelText("dev3 artifacts") as HTMLSelectElement;
			expect(select.value).toBe("inherit");
			expect(within(select).getByRole("option", { name: "Global default (Free-form HTML)" })).toBeInTheDocument();
		});

		it("saves only the override, and Global default clears it", async () => {
			const user = userEvent.setup();
			const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
			mockSave.mockClear();
			await renderProjectSettings(mockProject, { artifactTemplate: "off" });
			const select = screen.getByLabelText("dev3 artifacts") as HTMLSelectElement;
			expect(select.value).toBe("off");
			await user.selectOptions(select, "inherit");
			expect(mockSave).toHaveBeenCalledWith({ projectId: "proj-1", artifactTemplate: "inherit" });
		});

		it("turns dev3 artifacts off for one project, and names an inherited Off with what it means", async () => {
			const user = userEvent.setup();
			const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
			mockSave.mockClear();
			(api.request.getGlobalSettings as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ artifactTemplate: "disabled" });
			await renderProjectSettings();
			const select = screen.getByLabelText("dev3 artifacts") as HTMLSelectElement;
			expect(within(select).getByRole("option", { name: "Global default (Off)" })).toBeInTheDocument();
			expect(screen.getByText(/Agents are not told to make dev3 artifacts/)).toBeInTheDocument();
			await user.selectOptions(select, "Off");
			expect(mockSave).toHaveBeenCalledWith({ projectId: "proj-1", artifactTemplate: "disabled" });
		});

		it("offers My template and shows the folder field once a project picks it", async () => {
			await renderProjectSettings(mockProject, { artifactTemplate: "custom", artifactTemplatePath: "/tmp/tpl" });
			const select = screen.getByLabelText("dev3 artifacts") as HTMLSelectElement;
			expect(within(select).getByRole("option", { name: "My template" })).toBeInTheDocument();
			expect(screen.getByLabelText("Template folder")).toHaveValue("/tmp/tpl");
		});
	});
});

// h0x91b/dev-3.0#1940 — every AI Review field must mark the form dirty, save, and discard.
describe("AI Review column fields", () => {
	const AGENTS = [
		{ id: "agent-a", name: "Agent A", baseCommand: "true", configurations: [{ id: "config-a", name: "Config A" }, { id: "config-a2", name: "Config A2" }] },
		{ id: "agent-b", name: "Agent B", baseCommand: "true", configurations: [{ id: "config-b0", name: "Config B0" }, { id: "config-b", name: "Config B" }] },
	];
	const A = { agentId: "agent-a", configId: "config-a", prompt: "SYNTHETIC PROMPT A" };

	async function renderWithReviewA() {
		(api.request.getAgents as ReturnType<typeof vi.fn>).mockResolvedValue(AGENTS);
		(api.request.updateProjectSettings as ReturnType<typeof vi.fn>).mockClear();
		await renderProjectSettings(mockProject, { builtinColumnAgents: { "review-by-ai": A } });
		await goToProjectTab();
		await vi.waitFor(() => expect(screen.getByLabelText("Review Agent")).toHaveValue("agent-a"));
	}

	async function editToB(user: ReturnType<typeof userEvent.setup>) {
		await user.selectOptions(screen.getByLabelText("Review Agent"), "agent-b");
		await user.selectOptions(screen.getByLabelText("Configuration"), "config-b");
		const prompt = screen.getByLabelText("Review Prompt");
		await user.clear(prompt);
		await user.type(prompt, "SYNTHETIC PROMPT B");
	}

	it.each([
		["agent", async (user: ReturnType<typeof userEvent.setup>) => user.selectOptions(screen.getByLabelText("Review Agent"), "agent-b")],
		["configuration", async (user: ReturnType<typeof userEvent.setup>) => user.selectOptions(screen.getByLabelText("Configuration"), "config-a2")],
		["prompt", async (user: ReturnType<typeof userEvent.setup>) => user.type(screen.getByLabelText("Review Prompt"), " more")],
	])("shows the unsaved-changes bar when only the %s changes", async (_field, edit) => {
		const user = userEvent.setup();
		await renderWithReviewA();
		expect(screen.queryByText("You have unsaved changes")).not.toBeInTheDocument();

		await edit(user);

		expect(screen.getByText("You have unsaved changes")).toBeInTheDocument();
	});

	it("saves agent, configuration and prompt B together and clears the bar", async () => {
		const user = userEvent.setup();
		await renderWithReviewA();
		await editToB(user);

		await user.click(screen.getByText("Save"));

		await vi.waitFor(() => {
			expect(api.request.updateProjectSettings).toHaveBeenCalledWith(expect.objectContaining({
				projectId: "proj-1",
				builtinColumnAgents: { "review-by-ai": { agentId: "agent-b", configId: "config-b", prompt: "SYNTHETIC PROMPT B" } },
			}));
		});
		await vi.waitFor(() => expect(screen.queryByText("You have unsaved changes")).not.toBeInTheDocument());
	});

	it("shows and saves the regional default on Bedrock EU, not Opus 5.6", async () => {
		const user = userEvent.setup();
		const bedrock = { llmProvider: "bedrock" as const, providerConfig: { bedrock: { geo: "eu" as const } } };
		(api.request.getAgents as ReturnType<typeof vi.fn>).mockResolvedValue(DEFAULT_AGENTS.map((a) => (a.id === "builtin-claude" ? { ...a, ...bedrock } : a)));
		(api.request.updateProjectSettings as ReturnType<typeof vi.fn>).mockClear();
		await renderProjectSettings();
		await goToProjectTab();
		await vi.waitFor(() => expect(screen.getByLabelText("Configuration")).toHaveValue("claude-auto-opus5-xhigh"));
		expect(screen.queryByText("You have unsaved changes")).not.toBeInTheDocument();
		await user.type(screen.getByLabelText("Review Prompt"), " more");
		await user.click(screen.getByText("Save"));
		await vi.waitFor(() => expect(api.request.updateProjectSettings).toHaveBeenCalledWith(expect.objectContaining({
			builtinColumnAgents: { "review-by-ai": expect.objectContaining({ configId: "claude-auto-opus5-xhigh" }) },
		})));
	});

	it("offers no superseded preset, except the one already saved", async () => {
		(api.request.getAgents as ReturnType<typeof vi.fn>).mockResolvedValue(DEFAULT_AGENTS);
		const saved = { agentId: "builtin-claude", configId: "claude-auto-opus5-xhigh", prompt: "" };
		await renderProjectSettings(mockProject, { builtinColumnAgents: { "review-by-ai": saved } });
		await goToProjectTab();
		const select = screen.getByLabelText("Configuration") as HTMLSelectElement;
		await vi.waitFor(() => expect(select).toHaveValue("claude-auto-opus5-xhigh"));
		const ids = [...select.options].map((option) => option.value);
		expect(ids).toContain("claude-auto-opus56-xhigh");
		expect(ids).not.toContain("claude-auto-opus5-high");
	});

	it("discards all three fields back to A without saving", async () => {
		const user = userEvent.setup();
		await renderWithReviewA();
		await editToB(user);

		await user.click(screen.getByText("Discard"));

		expect(screen.getByLabelText("Review Agent")).toHaveValue("agent-a");
		expect(screen.getByLabelText("Configuration")).toHaveValue("config-a");
		expect(screen.getByLabelText("Review Prompt")).toHaveValue("SYNTHETIC PROMPT A");
		expect(screen.queryByText("You have unsaved changes")).not.toBeInTheDocument();
		expect(api.request.updateProjectSettings).not.toHaveBeenCalled();
	});
});

describe("board copy section", () => {
	it("turns the copy on from the Board tab and shows the messages switch only while it is on", async () => {
		const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
		mockSave.mockClear();
		const user = userEvent.setup();
		await renderProjectSettings();

		expect(screen.getByRole("switch", { name: "Keep a copy of the board in this project" })).toHaveAttribute("aria-checked", "false");
		expect(screen.queryByRole("switch", { name: "Include agent messages" })).not.toBeInTheDocument();
		await user.click(screen.getByRole("switch", { name: "Keep a copy of the board in this project" }));
		expect(mockSave).toHaveBeenCalledWith({ projectId: "proj-1", boardCopy: true });
	});

	it("saves the messages option alone", async () => {
		const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
		mockSave.mockClear();
		const user = userEvent.setup();
		await renderProjectSettings(mockProject, { boardCopy: true });

		await user.click(screen.getByRole("switch", { name: "Include agent messages" }));
		expect(mockSave).toHaveBeenCalledWith({ projectId: "proj-1", boardCopyMessages: true });
	});
});

describe("project storage section", () => {
	const label = "Keep this project's dev3 data in the project folder";

	it("switches storage to the project folder and back", async () => {
		const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
		mockSave.mockClear();
		const user = userEvent.setup();
		await renderProjectSettings();
		expect(screen.getByRole("switch", { name: label })).toHaveAttribute("aria-checked", "false");
		await user.click(screen.getByRole("switch", { name: label }));
		expect(mockSave).toHaveBeenCalledWith({ projectId: "proj-1", storageRoot: "project" });
	});

	it("offers the way back when storage is already in the project", async () => {
		const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
		mockSave.mockClear();
		const user = userEvent.setup();
		await renderProjectSettings(mockProject, { storageRoot: "project" });
		expect(screen.getByRole("switch", { name: label })).toHaveAttribute("aria-checked", "true");
		await user.click(screen.getByRole("switch", { name: label }));
		expect(mockSave).toHaveBeenCalledWith({ projectId: "proj-1", storageRoot: "home" });
	});

	it("explains a live task instead of calling the backend", async () => {
		const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
		mockSave.mockClear();
		const errorSpy = vi.spyOn(toast, "error").mockImplementation(() => "" as never);
		const user = userEvent.setup();
		await renderProjectSettings(mockProject, {}, [{ ...mockTasks[0], preparing: true } as Task]);
		await user.click(screen.getByRole("switch", { name: label }));
		expect(mockSave).not.toHaveBeenCalled();
		expect(errorSpy).toHaveBeenCalledWith("1 task is still running. Finish it, then try again.", { projectId: "proj-1" });
	});
});

describe("unsaved-changes guard over the settings-sections slot", () => {
	async function renderWithGuard(tasks: Task[] = mockTasks) {
		const guardRef: { current: NavigationGuard | null } = { current: null };
		const view = await act(async () =>
			render(
				<I18nProvider>
					<ProjectSettings
						projectId={mockProject.id}
						projects={[{ ...mockProject, setupScript: "original" }]}
						tasks={tasks}
						dispatch={vi.fn() as unknown as React.Dispatch<AppAction>}
						navigate={vi.fn() as (route: Route) => void}
						navigationGuardRef={guardRef}
					/>
				</I18nProvider>,
			),
		);
		return { guardRef, view };
	}

	async function editSetupScript() {
		const user = userEvent.setup();
		const textarea = screen.getByDisplayValue("original");
		await user.clear(textarea);
		await user.type(textarea, "changed");
	}

	it("reports the Project tab's edits to the navigation guard, and saves them through it", async () => {
		const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
		mockSave.mockClear();
		const { guardRef } = await renderWithGuard();
		await goToProjectTab();
		expect(guardRef.current?.isDirty()).toBe(false);

		await editSetupScript();
		expect(guardRef.current?.isDirty()).toBe(true);

		await act(async () => {
			await guardRef.current?.onSave();
		});
		expect(mockSave).toHaveBeenCalledWith(expect.objectContaining({ projectId: "proj-1", setupScript: "changed" }));
	});

	it("counts only the open tab, and keeps the edits for when the user comes back", async () => {
		const user = userEvent.setup();
		const { guardRef } = await renderWithGuard();
		await goToProjectTab();
		await editSetupScript();
		expect(screen.getByText("You have unsaved changes")).toBeInTheDocument();

		await user.click(screen.getByText("Board"));
		expect(screen.queryByText("You have unsaved changes")).not.toBeInTheDocument();
		expect(guardRef.current?.isDirty()).toBe(false);

		await goToProjectTab();
		expect(screen.getByDisplayValue("changed")).toBeInTheDocument();
		expect(screen.getByText("You have unsaved changes")).toBeInTheDocument();
		expect(guardRef.current?.isDirty()).toBe(true);
	});

	it("refuses to save the Project tab through the guard while env lines are invalid", async () => {
		const mockSave = api.request.updateProjectSettings as ReturnType<typeof vi.fn>;
		mockSave.mockClear();
		const user = userEvent.setup();
		const { guardRef } = await renderWithGuard();
		await goToProjectTab();
		await user.type(screen.getByLabelText("Environment Variables"), "FOO=bar{Enter}not a var");
		expect(screen.getByText(/Invalid lines: 2/)).toBeInTheDocument();
		expect(guardRef.current?.isDirty()).toBe(true);

		await act(async () => {
			await guardRef.current?.onSave();
		});
		expect(mockSave).not.toHaveBeenCalled();
	});

	it("refuses to save the Worktree tab through the guard while env lines are invalid", async () => {
		(api.request.getProjectConfigs as ReturnType<typeof vi.fn>).mockResolvedValue({ repo: {}, local: {} });
		const mockSaveRepo = api.request.saveRepoConfig as ReturnType<typeof vi.fn>;
		mockSaveRepo.mockClear();
		const user = userEvent.setup();
		const { guardRef } = await renderWithGuard([mockTaskWithWorktree]);
		await user.click(screen.getByText("Worktree Config"));
		await user.type(await screen.findByLabelText("Environment Variables"), "FOO=bar{Enter}not a var");
		expect(screen.getByText(/Invalid lines: 2/)).toBeInTheDocument();
		expect(guardRef.current?.isDirty()).toBe(true);

		await act(async () => {
			await guardRef.current?.onSave();
		});
		expect(mockSaveRepo).not.toHaveBeenCalled();
	});

	it("drops the guard when the page goes away", async () => {
		const { guardRef, view } = await renderWithGuard();
		expect(guardRef.current).not.toBeNull();
		view.unmount();
		expect(guardRef.current).toBeNull();
	});

	it("isolates a tab body that throws: a notice in its place, the tab bar still works", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		function Broken(): never {
			throw new Error("boom");
		}
		const fiber = getAppRoot().plugin({
			name: "test:broken-project-section",
			inject: ["settingsSections"],
			apply(ctx: Context) {
				ctx.settingsSections.register({ id: "builtin:broken", region: "projectSettings.global", order: -1, entries: [], component: Broken });
			},
		});
		try {
			await renderWithGuard();
			expect(screen.getByRole("alert")).toHaveTextContent("This section could not be shown.");
			expect(screen.getByText(/Board layout/i)).toBeInTheDocument();
			await goToProjectTab();
			expect(screen.getByDisplayValue("original")).toBeInTheDocument();
		} finally {
			await fiber.dispose();
		}
	});
});

describe("deep links into a tab (route.tab)", () => {
	async function renderAt(initialTab: "global" | "project" | "worktree" | "automations", project: Project = mockProject) {
		await act(async () => {
			render(
				<I18nProvider>
					<ProjectSettings
						projectId={project.id}
						projects={[project]}
						tasks={[mockTaskWithWorktree]}
						dispatch={vi.fn() as unknown as React.Dispatch<AppAction>}
						navigate={vi.fn() as (route: Route) => void}
						initialTab={initialTab}
					/>
				</I18nProvider>,
			);
		});
	}

	it.each([
		["global", "Board"],
		["project", "Project Config"],
		["worktree", "Worktree Config"],
		["automations", "Automations"],
	] as const)("opens on the %s tab with its body", async (tab, label) => {
		await renderAt(tab);
		expect(screen.getByRole("tab", { name: label })).toHaveAttribute("aria-selected", "true");
		expect(document.querySelector(`[data-slot="settingsSections"][data-region="projectSettings.${tab}"]`)?.childElementCount).toBeGreaterThan(0);
	});

	it("never strands an Operations board on a git-only tab", async () => {
		await renderAt("project", { ...mockProject, kind: "virtual" });
		expect(screen.getByRole("tab", { name: "Board" })).toHaveAttribute("aria-selected", "true");
		expect(screen.queryByRole("tab", { name: "Project Config" })).toBeNull();
	});
});
