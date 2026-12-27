import { useState } from "react";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ProjectSettings from "../ProjectSettings";
import { api } from "../../rpc";
import { I18nProvider } from "../../i18n";
import type { Project, Task } from "../../../shared/types";
import type { AppAction, Route } from "../../state";
import { toast } from "../../toast";
import type { NavigationGuard } from "../../navigation-guard";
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
	describe("personal clone paths", () => {
		const configFiles = () => api.request.getProjectConfigFiles as ReturnType<typeof vi.fn>;
		const configs = () => api.request.getProjectConfigs as ReturnType<typeof vi.fn>;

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
	});

	describe("floating save banner", () => {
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
	});
	describe("Use repository dev3 configuration", () => {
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
		});
	});

// One list, two storage shapes: the project's `devScript` is the row named
// `dev`, everything else is an entry of `devServers`. Nothing migrates between
// them, so the editor has to write each row back where it came from.
describe("dev servers editor", () => {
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
});

describe("column agent's AWS profile", () => {
	const BEDROCK = { id: "bedrock", name: "Bedrock", baseCommand: "claude", llmProvider: "bedrock", defaultConfigId: "auto", configurations: [{ id: "auto", name: "Auto", model: "claude-opus-5" }] };
	const withProfile = { ...BEDROCK, providerConfig: { bedrock: { profiles: [{ name: "team", awsProfile: "team" }] } } };
	const COLUMN = { id: "col-1", name: "QA", color: "#fff", llmInstruction: "", agentConfig: { agentId: "bedrock", configId: "auto", prompt: "" } };
	const awsField = () => document.getElementById("column-agent-col-1-aws-profile");
	let saved: Project;

	function Page({ project }: { project: Project }) {
		const [current, setCurrent] = useState(project);
		saved = current;
		return <I18nProvider><ProjectSettings projectId="proj-1" projects={[current]} tasks={mockTasks} dispatch={(action) => { if (action.type === "updateProject") setCurrent(action.project); }} navigate={() => {}} /></I18nProvider>;
	}

	it("keeps a profile just picked from the AWS files, and a saved one while the agents load", async () => {
		const user = userEvent.setup();
		Object.assign(api.request, {
			listAwsProfiles: vi.fn().mockResolvedValue({ profiles: [{ name: "team" }] }),
			listBedrockAccounts: vi.fn().mockResolvedValue([]),
			modelCatalogGet: vi.fn().mockResolvedValue({ providers: [], models: [] }),
			updateCustomColumn: vi.fn(async ({ columnId, projectId: _project, ...patch }) => ({ id: columnId, ...patch })),
			// The host pushes the agents that carry the profile, then answers.
			addAgentAwsProfile: vi.fn(async () => {
				window.dispatchEvent(new CustomEvent("rpc:agentsUpdated", { detail: [withProfile] }));
				return { name: "team" };
			}),
		});
		vi.mocked(api.request.getAgents).mockResolvedValue([BEDROCK] as never);
		const { unmount } = render(<Page project={{ ...mockProject, customColumns: [COLUMN] }} />);
		await vi.waitFor(() => expect(awsField()).toBeInTheDocument());
		await user.click(awsField()!);
		await user.click(await screen.findByRole("option", { name: "team" }));
		await vi.waitFor(() => expect(saved.customColumns?.[0].agentConfig?.bedrockProfile).toBe("team"));

		await goToProjectTab();
		await user.click(screen.getByText("Board"));
		await vi.waitFor(() => expect(awsField()).toHaveTextContent("team"));
		expect(saved.customColumns?.[0].agentConfig?.bedrockProfile).toBe("team");
		unmount();

		vi.mocked(api.request.getAgents).mockResolvedValue([withProfile] as never);
		render(<Page project={saved} />);
		await vi.waitFor(() => expect(awsField()).toHaveTextContent("team"));
		expect(saved.customColumns?.[0].agentConfig?.bedrockProfile).toBe("team");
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
});

