import { render, screen, waitFor } from "@testing-library/react";
import { startAutoClock } from "../../../../test-auto-clock";
import userEvent from "@testing-library/user-event";
import LaunchVariantsModal from "../LaunchVariantsModal";
import { I18nProvider } from "../../i18n";
import type { CodingAgent, GlobalSettings, Project, Task, TaskStatus, SystemMemorySnapshot } from "../../../shared/types";
import type { AppAction } from "../../state";
import { _resetHarnessModels } from "../../harness/model-lists";
import { DEV3_AGENT, DEV3_MODE_ASK_CHANGES } from "../../../shared/dev3-agent";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			getSystemMemory: vi.fn().mockResolvedValue(null),
			spawnVariants: vi.fn(),
			scheduleTaskLaunch: vi.fn(),
			setTaskLaunchAfter: vi.fn(),
			getTasks: vi.fn().mockResolvedValue([]),
			addAttempts: vi.fn(),
			toggleTaskWatch: vi.fn(),
			getProjectClaudeLogin: vi.fn().mockResolvedValue({ configDir: null, identity: null }),
			listAgentAccounts: vi.fn().mockResolvedValue({
				claude: { accounts: [], activeId: null, systemConfigDir: "/home/me/.claude", systemIdentity: null },
				codex: { accounts: [], activeId: null, currentIdentity: null },
			}),
			saveGlobalSettings: vi.fn().mockResolvedValue(undefined),
			checkAgentAvailability: vi.fn().mockResolvedValue([]),
			listHarnessAccounts: vi.fn().mockResolvedValue({ accounts: [], defaultId: null }),
			listHarnessModels: vi.fn().mockResolvedValue([]),
			getCoordinatorDev3Block: vi.fn().mockResolvedValue(null),
			getAgentLiveModels: vi.fn().mockResolvedValue({ status: "resolved", models: [] }),
			openHarnessSignIn: vi.fn().mockResolvedValue({ sessionId: "s1", phase: "choose" }),
			getGlobalSettings: vi.fn().mockResolvedValue({
				defaultAgentId: "builtin-claude",
				defaultConfigId: "claude-default",
				taskSortOrder: "oldest-first",
			}),
		},
	},
}));

import { api } from "../../rpc";
const mockedApi = vi.mocked(api, true);

// ---- Fixtures ----
//
// Realistic shape for the Harness → Model → Mode cascade: presets carry a
// `model` (so they group) and structured `permissionMode`/`effort` where the
// agent uses them. Claude spans 3 model groups; Codex spans 2.

const claudeAgent: CodingAgent = {
	id: "builtin-claude",
	name: "Claude",
	baseCommand: "claude",
	isDefault: true,
	configurations: [
		{ id: "claude-default", name: "Default (Sonnet 5)", model: "claude-sonnet-5" },
		{ id: "claude-auto-opus", name: "Auto (Opus 4.8, X-High)", model: "claude-opus-4-8[1m]", permissionMode: "auto", effort: "xhigh" },
		{ id: "claude-bypass-opus", name: "Bypass (Opus 4.8, X-High)", model: "claude-opus-4-8[1m]", permissionMode: "bypassPermissions", effort: "xhigh" },
		{ id: "claude-bypass-fable", name: "Bypass (Fable 5)", model: "claude-fable-5", permissionMode: "bypassPermissions" },
	],
	defaultConfigId: "claude-default",
};

const codexAgent: CodingAgent = {
	id: "builtin-codex",
	name: "Codex",
	baseCommand: "codex",
	isDefault: true,
	configurations: [
		{ id: "codex-default", name: "Default (GPT-5.5 Heavy Bypass)", model: "gpt-5.5", additionalArgs: ["--sandbox", "danger-full-access"] },
		{ id: "codex-plan", name: "Plan (GPT-5.5)", model: "gpt-5.5", appendPrompt: "Plan first." },
		{ id: "codex-heavy", name: "Heavy (GPT-5.5 High)", model: "gpt-5.5" },
		{ id: "codex-codex-medium", name: "GPT-5.3 Codex Medium", model: "gpt-5.3-codex" },
		{ id: "codex-codex-high", name: "GPT-5.3 Codex High", model: "gpt-5.3-codex" },
	],
	defaultConfigId: "codex-default",
};

const geminiAgent: CodingAgent = {
	id: "builtin-gemini",
	name: "Gemini",
	baseCommand: "gemini",
	isDefault: true,
	configurations: [{ id: "gemini-default", name: "Default (3.1 Pro)", model: "gemini-3.1-pro-preview" }],
	defaultConfigId: "gemini-default",
};

const agents = [claudeAgent, codexAgent, geminiAgent];

const baseTask: Task = {
	id: "t1",
	seq: 1,
	projectId: "p1",
	title: "Test task title",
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

function makeProject(overrides?: Partial<Project>): Project {
	return {
		id: "p1",
		name: "Test Project",
		path: "/tmp/test",
		setupScript: "",
		devScript: "",
		cleanupScript: "",
		defaultBaseBranch: "main",
		createdAt: "2025-01-01T00:00:00Z",
		...overrides,
	};
}

function makeGlobalSettings(overrides?: Partial<GlobalSettings>): GlobalSettings {
	return {
		defaultAgentId: "builtin-claude",
		defaultConfigId: "claude-default",
		taskSortOrder: "oldest-first",
		updateChannel: "stable",
		...overrides,
	};
}

function renderModal(
	project: Project,
	opts?: {
		dispatch?: React.Dispatch<AppAction>;
		onClose?: () => void;
		targetStatus?: TaskStatus;
		globalSettings?: GlobalSettings;
		task?: Task;
		onGlobalSettingsChange?: (settings: GlobalSettings) => void;
		agents?: CodingAgent[];
		mode?: "spawn" | "addAttempts";
	},
) {
	return render(
		<I18nProvider>
			<LaunchVariantsModal
				task={opts?.task ?? baseTask}
				mode={opts?.mode}
				project={project}
				targetStatus={opts?.targetStatus ?? "in-progress"}
				agents={opts?.agents ?? agents}
				globalSettings={opts?.globalSettings ?? makeGlobalSettings()}
				dispatch={opts?.dispatch ?? vi.fn()}
				onClose={opts?.onClose ?? vi.fn()}
				onGlobalSettingsChange={opts?.onGlobalSettingsChange}
			/>
		</I18nProvider>,
	);
}

/**
 * Custom Select helpers. Each cascade field renders a <button> with id
 * "variant-N-harness" / "variant-N-model" / "variant-N-mode" (the shared
 * AgentConfigPicker uses `${idPrefix}-<field>`); its text is the selected
 * option's label.
 */
function getButtonsById(prefix: string): HTMLButtonElement[] {
	const buttons: HTMLButtonElement[] = [];
	for (let i = 0; ; i++) {
		const el = document.getElementById(`variant-${i}-${prefix}`);
		if (!el) break;
		buttons.push(el as HTMLButtonElement);
	}
	return buttons;
}
const getHarnessButtons = () => getButtonsById("harness");
const getModelButtons = () => getButtonsById("model");

function pressHandledEnter() {
	// What a Select's Enter looks like once it picked a row: already handled, and the
	// dialog it opened has pulled focus onto a plain container.
	const ev = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
	ev.preventDefault();
	document.body.dispatchEvent(ev);
}
const getModeButtons = () => getButtonsById("mode");

function getSelectedText(button: HTMLButtonElement): string {
	return button.textContent?.trim() ?? "";
}

/** Click a custom Select trigger to open it, then click the option with the given label */
async function selectOption(user: ReturnType<typeof userEvent.setup>, button: HTMLButtonElement, optionLabel: string) {
	await user.click(button);
	const overlays = document.querySelectorAll(".glass-float.border");
	const dropdown = overlays[overlays.length - 1];
	const option = Array.from(dropdown?.querySelectorAll("button") ?? []).find((b) => b.textContent?.trim() === optionLabel);
	if (!option) throw new Error(`Option "${optionLabel}" not found in dropdown`);
	await user.click(option);
}

/** Open a custom Select and return all option labels */
async function getDropdownOptions(user: ReturnType<typeof userEvent.setup>, button: HTMLButtonElement): Promise<string[]> {
	await user.click(button);
	const overlays = document.querySelectorAll(".glass-float.border");
	const dropdown = overlays[overlays.length - 1];
	const optionButtons = dropdown?.querySelectorAll("button") ?? [];
	const labels = Array.from(optionButtons).map((b) => b.textContent?.trim() ?? "");
	await user.click(button);
	return labels;
}

// ---- Tests ----

describe("LaunchVariantsModal", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("initial cascade resolution", () => {
		it("decomposes the default config into Harness/Model/Mode", () => {
			const gs = makeGlobalSettings({ defaultAgentId: "builtin-claude", defaultConfigId: "claude-default" });
			renderModal(makeProject(), { globalSettings: gs });

			expect(getSelectedText(getHarnessButtons()[0])).toBe("Claude");
			expect(getSelectedText(getModelButtons()[0])).toBe("Sonnet 5");
			expect(getSelectedText(getModeButtons()[0])).toBe("Default");
		});

		it("preselects a bypass mode on the sandbox, and only there", () => {
			// A first-run user cannot judge "do you want to proceed?" from the agent
			// CLI, and the guided tour would wait on work that never starts.
			const gs = makeGlobalSettings({ defaultAgentId: "builtin-claude", defaultConfigId: "claude-default" });
			renderModal(makeProject({ sandbox: true }), { globalSettings: gs });
			expect(getSelectedText(getModeButtons()[0])).toContain("Bypass");
		});

		it("keeps the user's model on the sandbox and swaps only the mode", () => {
			// Live QA caught the first version taking the first bypass preset outright,
			// which dragged an Opus 5 default onto Fable 5. Presets come in twins, so
			// the sandbox must land on the bypass twin of the SAME model.
			const paired: CodingAgent = {
				id: "builtin-claude",
				name: "Claude",
				baseCommand: "claude",
				isDefault: true,
				configurations: [
					{ id: "bypass-fable", name: "Bypass (Fable 5)", model: "claude-fable-5", permissionMode: "bypassPermissions" },
					{ id: "auto-sonnet", name: "Auto (Sonnet 5)", model: "claude-sonnet-5", permissionMode: "auto" },
					{ id: "bypass-sonnet", name: "Bypass (Sonnet 5)", model: "claude-sonnet-5", permissionMode: "bypassPermissions" },
				],
				defaultConfigId: "auto-sonnet",
			};
			const gs = makeGlobalSettings({ defaultAgentId: "builtin-claude", defaultConfigId: "auto-sonnet" });
			renderModal(makeProject({ sandbox: true }), { globalSettings: gs, agents: [paired] });
			expect(getSelectedText(getModelButtons()[0])).toBe("Sonnet 5");
			expect(getSelectedText(getModeButtons()[0])).toContain("Bypass");
		});

		it("leaves the user's own default alone off the sandbox", () => {
			const gs = makeGlobalSettings({ defaultAgentId: "builtin-claude", defaultConfigId: "claude-default" });
			renderModal(makeProject(), { globalSettings: gs });
			expect(getSelectedText(getModeButtons()[0])).toBe("Default");
		});

		it("decomposes a globalSettings.defaultConfigId with effort into model + mode", () => {
			const gs = makeGlobalSettings({ defaultAgentId: "builtin-claude", defaultConfigId: "claude-bypass-opus" });
			renderModal(makeProject(), { globalSettings: gs });

			expect(getSelectedText(getModelButtons()[0])).toBe("Opus 4.8");
			expect(getSelectedText(getModeButtons()[0])).toBe("Bypass · X-High");
		});

		it("falls back to first config for a custom agent with no defaultConfigId", () => {
			const customAgent: CodingAgent = {
				id: "custom",
				name: "Custom",
				baseCommand: "bash",
				configurations: [
					{ id: "cfg-a", name: "Alpha" },
					{ id: "cfg-b", name: "Beta" },
				],
			};
			const gs = { defaultAgentId: "custom", taskSortOrder: "oldest-first" as const } as GlobalSettings;

			render(
				<I18nProvider>
					<LaunchVariantsModal
						task={baseTask}
						project={makeProject()}
						targetStatus="in-progress"
						agents={[...agents, customAgent]}
						globalSettings={gs}
						dispatch={vi.fn()}
						onClose={vi.fn()}
					/>
				</I18nProvider>,
			);

			// Model-less custom configs collapse to one "agent's own default" group; mode = first.
			expect(getSelectedText(getModelButtons()[0])).toBe("Agent's own default");
			expect(getSelectedText(getModeButtons()[0])).toBe("Alpha");
		});

		it("ignores a global defaultConfigId that belongs to another harness (no empty Mode)", () => {
			// Reproduces the broken preselect: settings resolution can leave
			// defaultAgentId (Codex) paired with a defaultConfigId from a different
			// harness (a Claude preset) after a stale builtin id is reset. The
			// picker must fall back to the harness's own default instead of a
			// dangling config that renders an empty Mode field.
			const gs = makeGlobalSettings({ defaultAgentId: "builtin-codex", defaultConfigId: "claude-bypass-opus" });
			renderModal(makeProject(), { globalSettings: gs });

			expect(getSelectedText(getHarnessButtons()[0])).toBe("Codex");
			expect(getSelectedText(getModelButtons()[0])).toBe("GPT-5.5");
			expect(getSelectedText(getModeButtons()[0])).toBe("Default (Heavy Bypass)");
		});

		it("preselects the coordinator preset for a coordinator task only", () => {
			const gs = makeGlobalSettings({ coordinatorAgentId: "builtin-claude", coordinatorConfigId: "claude-auto-opus" });
			const { unmount } = renderModal(makeProject(), { globalSettings: gs, task: { ...baseTask, taskType: "coordinator" } });
			expect(getSelectedText(getModelButtons()[0])).toBe("Opus 4.8");
			unmount();

			// A standard task must keep the global default, never the coordinator preset.
			renderModal(makeProject(), { globalSettings: gs });
			expect(getSelectedText(getModelButtons()[0])).toBe("Sonnet 5");
		});
	});

	describe("cascade dropdown population", () => {
		it("harness dropdown lists all agents", async () => {
			const user = userEvent.setup();
			renderModal(makeProject());
			const options = await getDropdownOptions(user, getHarnessButtons()[0]);
			expect(options).toEqual(["Claude", "Codex", "Gemini"]);
		});

		it("model dropdown lists Claude's model groups newest release first", async () => {
			const user = userEvent.setup();
			renderModal(makeProject(), { globalSettings: makeGlobalSettings() });
			const options = await getDropdownOptions(user, getModelButtons()[0]);
			// The last row is not a model: connecting a provider of your own is one
			// click from every launch surface, whether or not anything is offered.
			expect(options).toEqual(["Sonnet 5", "Fable 5", "Opus 4.8", "+ Connect a provider…"]);
		});

		it("mode dropdown shows a single-preset group (Sonnet 5)", async () => {
			const user = userEvent.setup();
			renderModal(makeProject(), { globalSettings: makeGlobalSettings({ defaultConfigId: "claude-default" }) });
			expect(await getDropdownOptions(user, getModeButtons()[0])).toEqual(["Default"]);
		});

		it("mode dropdown lists only the presets in the current model group (Opus 4.8)", async () => {
			const user = userEvent.setup();
			renderModal(makeProject(), { globalSettings: makeGlobalSettings({ defaultConfigId: "claude-bypass-opus" }) });
			expect(await getDropdownOptions(user, getModeButtons()[0])).toEqual(["Auto · X-High", "Bypass · X-High"]);
		});

		it("derives readable mode leaves for arg-encoded Codex presets", async () => {
			const user = userEvent.setup();
			renderModal(makeProject(), { globalSettings: makeGlobalSettings({ defaultAgentId: "builtin-codex", defaultConfigId: "codex-default" }) });
			expect(getSelectedText(getModelButtons()[0])).toBe("GPT-5.5");
			const modes = await getDropdownOptions(user, getModeButtons()[0]);
			expect(modes).toEqual(["Default (Heavy Bypass)", "Plan", "Heavy (High)"]);
		});
	});

	describe("harness switching", () => {
		it("resets model + mode to the new harness's default", async () => {
			const user = userEvent.setup();
			renderModal(makeProject(), { globalSettings: makeGlobalSettings() });

			expect(getSelectedText(getHarnessButtons()[0])).toBe("Claude");

			await selectOption(user, getHarnessButtons()[0], "Codex");

			expect(getSelectedText(getHarnessButtons()[0])).toBe("Codex");
			expect(getSelectedText(getModelButtons()[0])).toBe("GPT-5.5");
			expect(getSelectedText(getModeButtons()[0])).toBe("Default (Heavy Bypass)");
		});

		it("switching back to Claude restores its default cascade", async () => {
			const user = userEvent.setup();
			renderModal(makeProject(), { globalSettings: makeGlobalSettings() });

			await selectOption(user, getHarnessButtons()[0], "Codex");
			await selectOption(user, getHarnessButtons()[0], "Claude");

			expect(getSelectedText(getModelButtons()[0])).toBe("Sonnet 5");
			expect(getSelectedText(getModeButtons()[0])).toBe("Default");
		});
	});

	describe("model switching", () => {
		it("preserves the current mode kind across a model change when it exists", async () => {
			const user = userEvent.setup();
			// Start on Bypass · X-High (Opus 4.8); switch to Fable 5, which has a
			// Bypass preset (no effort tier) → mode stays Bypass.
			renderModal(makeProject(), { globalSettings: makeGlobalSettings({ defaultConfigId: "claude-bypass-opus" }) });

			expect(getSelectedText(getModeButtons()[0])).toBe("Bypass · X-High");

			await selectOption(user, getModelButtons()[0], "Fable 5");

			expect(getSelectedText(getModelButtons()[0])).toBe("Fable 5");
			expect(getSelectedText(getModeButtons()[0])).toBe("Bypass");
		});

		it("falls back to the group's first mode when the kind does not exist", async () => {
			const user = userEvent.setup();
			// Start on Sonnet 5 / Default; switch to Opus 4.8 (no plain Default) →
			// first mode of that group.
			renderModal(makeProject(), { globalSettings: makeGlobalSettings({ defaultConfigId: "claude-default" }) });

			await selectOption(user, getModelButtons()[0], "Opus 4.8");

			expect(getSelectedText(getModeButtons()[0])).toBe("Auto · X-High");
		});
	});

	describe("add/remove variants", () => {
		it("adds a variant row with defaults", async () => {
			const user = userEvent.setup();
			renderModal(makeProject());

			expect(getHarnessButtons()).toHaveLength(1);

			await user.click(screen.getByText("+ Add variant"));

			expect(getHarnessButtons()).toHaveLength(2);
			expect(getSelectedText(getHarnessButtons()[1])).toBe("Claude");
			expect(getSelectedText(getModelButtons()[1])).toBe("Sonnet 5");
			expect(getSelectedText(getModeButtons()[1])).toBe("Default");
		});

		it("remove button appears only when multiple variants exist", async () => {
			const user = userEvent.setup();
			renderModal(makeProject());

			expect(screen.queryByTitle("Remove")).not.toBeInTheDocument();

			await user.click(screen.getByText("+ Add variant"));

			expect(screen.getAllByTitle("Remove")).toHaveLength(2);
		});

		it("removing a variant updates the list", async () => {
			const user = userEvent.setup();
			renderModal(makeProject());

			await user.click(screen.getByText("+ Add variant"));
			expect(getHarnessButtons()).toHaveLength(2);

			await user.click(screen.getAllByTitle("Remove")[0]);

			expect(getHarnessButtons()).toHaveLength(1);
		});

		it("offers the Add Variant button on virtual (Operations) boards too", async () => {
			const user = userEvent.setup();
			renderModal(makeProject({ kind: "virtual" }));

			await user.click(screen.getByText("+ Add variant"));

			expect(getHarnessButtons()).toHaveLength(2);
		});

		it("hides Add Variant when the git workflow is off: every variant would share one folder", () => {
			renderModal(makeProject({ gitWorkflow: false }));
			expect(screen.queryByText("+ Add variant")).not.toBeInTheDocument();
		});
	});

	describe("launch action", () => {
		it("calls spawnVariants with the flat configId (storage unchanged) and dispatches", async () => {
			const user = userEvent.setup();
			const dispatch = vi.fn();
			const onClose = vi.fn();

			const resultTasks: Task[] = [
				{ ...baseTask, id: "v1", status: "in-progress", groupId: "g1", variantIndex: 1, agentId: "builtin-claude", configId: "claude-default" },
			];
			mockedApi.request.spawnVariants.mockResolvedValue(resultTasks);

			renderModal(makeProject(), { dispatch, onClose });

			await user.click(screen.getByText("Launch"));

			expect(mockedApi.request.spawnVariants).toHaveBeenCalledWith({
				taskId: "t1",
				projectId: "p1",
				targetStatus: "in-progress",
				variants: [{ agentId: "builtin-claude", configId: "claude-default" }],
			});

			await vi.waitFor(() => {
				expect(dispatch).toHaveBeenCalledWith({
					type: "spawnVariants",
					sourceTaskId: "t1",
					variants: resultTasks,
				});
			});

			expect(onClose).toHaveBeenCalled();
		});

		it("launches the leaf configId chosen through the cascade", async () => {
			const user = userEvent.setup();
			mockedApi.request.spawnVariants.mockResolvedValue([]);
			renderModal(makeProject(), { globalSettings: makeGlobalSettings({ defaultConfigId: "claude-default" }) });

			await selectOption(user, getModelButtons()[0], "Opus 4.8");
			await selectOption(user, getModeButtons()[0], "Bypass · X-High");

			await user.click(screen.getByText("Launch"));

			expect(mockedApi.request.spawnVariants).toHaveBeenCalledWith(
				expect.objectContaining({
					variants: [{ agentId: "builtin-claude", configId: "claude-bypass-opus" }],
				}),
			);
		});

		it("shows error when spawnVariants fails", async () => {
			const user = userEvent.setup();
			mockedApi.request.spawnVariants.mockRejectedValue(new Error("boom"));
			renderModal(makeProject());

			await user.click(screen.getByText("Launch"));

			await vi.waitFor(() => {
				expect(screen.getByText(/Unable to launch\..*boom/)).toBeInTheDocument();
			});
		});
	});

	describe("fallback when globalSettings agent is missing", () => {
		it("selects the global default harness", () => {
			renderModal(makeProject());
			expect(getSelectedText(getHarnessButtons()[0])).toBe("Claude");
		});

		it("falls back to the first agent when globalSettings agent is nonexistent", async () => {
			const user = userEvent.setup();
			const gs = makeGlobalSettings({ defaultAgentId: "deleted-agent" });
			renderModal(makeProject(), { globalSettings: gs });

			const options = await getDropdownOptions(user, getModeButtons()[0]);
			expect(options.length).toBeGreaterThan(0);
		});

		it("sends the global-default configId in spawnVariants", async () => {
			const user = userEvent.setup();
			mockedApi.request.spawnVariants.mockResolvedValue([]);
			renderModal(makeProject());

			await user.click(screen.getByText("Launch"));

			expect(mockedApi.request.spawnVariants).toHaveBeenCalledWith(
				expect.objectContaining({
					variants: [{ agentId: "builtin-claude", configId: "claude-default" }],
				}),
			);
		});
	});

	describe("modal UI", () => {
		it("shows task title in header", () => {
			renderModal(makeProject());
			expect(screen.getByText("Test task title")).toBeInTheDocument();
		});

		it("closes on backdrop click", async () => {
			const user = userEvent.setup();
			const onClose = vi.fn();
			renderModal(makeProject(), { onClose });

			const backdrop = screen.getByText("Launch task").closest(".fixed");
			if (backdrop) await user.click(backdrop);

			expect(onClose).toHaveBeenCalled();
		});
	});

	describe("watch default preference", () => {
		it("initializes the Watch toggle from globalSettings.watchByDefault for a new task", () => {
			const gs = makeGlobalSettings({ watchByDefault: true });
			renderModal(makeProject(), { globalSettings: gs });
			expect(screen.getByText("Watching")).toBeInTheDocument();
		});

		it("defaults to unwatched when no preference is stored", () => {
			renderModal(makeProject(), { globalSettings: makeGlobalSettings() });
			expect(screen.getByText("Watch")).toBeInTheDocument();
		});

		it("respects an existing task's explicit watched flag over the default", () => {
			const gs = makeGlobalSettings({ watchByDefault: false });
			renderModal(makeProject(), { globalSettings: gs, task: { ...baseTask, watched: true } });
			expect(screen.getByText("Watching")).toBeInTheDocument();
		});

		it("changes only the current task choice when the toggle is clicked", async () => {
			const user = userEvent.setup();
			const onGlobalSettingsChange = vi.fn();
			renderModal(makeProject(), { globalSettings: makeGlobalSettings(), onGlobalSettingsChange });

			await user.click(screen.getByText("Watch"));

			expect(onGlobalSettingsChange).not.toHaveBeenCalled();
			expect(mockedApi.request.saveGlobalSettings).not.toHaveBeenCalled();
			expect(screen.getByText("Watching")).toBeInTheDocument();
		});

		it("points users to Settings for the persistent default", async () => {
			startAutoClock();
			const user = userEvent.setup();
			renderModal(makeProject());

			await user.hover(screen.getByRole("button", { name: "Watch — notify on status changes" }));

			expect(
				await screen.findByText(
					"This changes only this task. To watch every new task automatically, turn on the \"Watch tasks by default\" setting.",
				),
			).toBeInTheDocument();
		});

		it("applies the remembered Watch default to the task on launch", async () => {
			const user = userEvent.setup();
			const dispatch = vi.fn();
			mockedApi.request.spawnVariants.mockResolvedValue([]);
			mockedApi.request.toggleTaskWatch.mockResolvedValue({ ...baseTask, watched: true });

			renderModal(makeProject(), { dispatch, globalSettings: makeGlobalSettings({ watchByDefault: true }) });

			await user.click(screen.getByText("Launch"));

			await vi.waitFor(() => {
				expect(mockedApi.request.toggleTaskWatch).toHaveBeenCalledWith({
					taskId: "t1",
					projectId: "p1",
					watched: true,
				});
			});
		});

		it("does not touch watch on launch when the toggle matches the task state", async () => {
			const user = userEvent.setup();
			mockedApi.request.spawnVariants.mockResolvedValue([]);

			renderModal(makeProject(), { globalSettings: makeGlobalSettings() });

			await user.click(screen.getByText("Launch"));

			await vi.waitFor(() => {
				expect(mockedApi.request.spawnVariants).toHaveBeenCalled();
			});
			expect(mockedApi.request.toggleTaskWatch).not.toHaveBeenCalled();
		});
	});

	describe("keyboard shortcuts", () => {
		it("Escape closes the modal", async () => {
			const onClose = vi.fn();
			renderModal(makeProject(), { onClose });
			await userEvent.keyboard("{Escape}");
			expect(onClose).toHaveBeenCalled();
		});

		it("Enter triggers launch", async () => {
			const onClose = vi.fn();
			const dispatch = vi.fn();
			mockedApi.request.spawnVariants.mockResolvedValue([]);
			renderModal(makeProject(), { onClose, dispatch });
			await userEvent.keyboard("{Enter}");
			await vi.waitFor(() => {
				expect(mockedApi.request.spawnVariants).toHaveBeenCalled();
			});
		});

		it("Enter does not trigger launch when an input is focused", async () => {
			const onClose = vi.fn();
			mockedApi.request.spawnVariants.mockResolvedValue([]);
			renderModal(makeProject(), { onClose });

			const input = document.createElement("input");
			document.body.appendChild(input);
			input.focus();

			await userEvent.keyboard("{Enter}");
			expect(mockedApi.request.spawnVariants).not.toHaveBeenCalled();
			document.body.removeChild(input);
		});

		// Regression: a keyboard user who tab-focuses any cascade Select and
		// presses Enter to open it must NOT spawn agents (accidental, costly launch).
		it.each([
			["harness", () => getHarnessButtons()[0]],
			["model", () => getModelButtons()[0]],
			["mode", () => getModeButtons()[0]],
		])("Enter does not trigger launch when the %s Select button is focused", async (_name, getBtn) => {
			mockedApi.request.spawnVariants.mockResolvedValue([]);
			renderModal(makeProject());

			getBtn().focus();
			expect(document.activeElement?.tagName).toBe("BUTTON");

			await userEvent.keyboard("{Enter}");
			expect(mockedApi.request.spawnVariants).not.toHaveBeenCalled();
		});

		it("an Enter a control already handled does not also launch", async () => {
			mockedApi.request.spawnVariants.mockResolvedValue([]);
			renderModal(makeProject());
			(document.activeElement as HTMLElement | null)?.blur();
			pressHandledEnter();
			await userEvent.keyboard("{Enter}");
			await vi.waitFor(() => expect(mockedApi.request.spawnVariants).toHaveBeenCalledTimes(1));
		});

		it("Enter while Connect a provider is open over it does not launch", async () => {
			const user = userEvent.setup();
			mockedApi.request.spawnVariants.mockResolvedValue([]);
			renderModal(makeProject());
			await user.click(getModelButtons()[0]);
			await user.click(screen.getByRole("option", { name: "+ Connect a provider…" }));
			await screen.findByRole("heading", { name: "Connect a provider" });
			await user.keyboard("{Enter}");
			expect(mockedApi.request.spawnVariants).not.toHaveBeenCalled();
		});

		it("Enter does not trigger launch when the Cancel button is focused", async () => {
			mockedApi.request.spawnVariants.mockResolvedValue([]);
			renderModal(makeProject());

			(screen.getByText("Cancel") as HTMLButtonElement).focus();

			await userEvent.keyboard("{Enter}");
			expect(mockedApi.request.spawnVariants).not.toHaveBeenCalled();
		});

		it("Enter does not trigger launch when the Watch button is focused", async () => {
			mockedApi.request.spawnVariants.mockResolvedValue([]);
			renderModal(makeProject());

			(screen.getByText("Watch").closest("button") as HTMLButtonElement).focus();

			await userEvent.keyboard("{Enter}");
			expect(mockedApi.request.spawnVariants).not.toHaveBeenCalled();
		});

		// Regression: Enter used to always launch, so pressing it with the Schedule
		// panel open discarded the schedule and spawned paid agents immediately.
		it("Enter with the Schedule panel open schedules instead of spawning", async () => {
			const user = userEvent.setup();
			mockedApi.request.spawnVariants.mockResolvedValue([]);
			mockedApi.request.scheduleTaskLaunch.mockResolvedValue(baseTask);
			renderModal(makeProject());

			await user.click(screen.getByRole("button", { name: /Launch later/ }));
			// Enter is ignored while a control is focused — act as an "implicit" Enter.
			(screen.getByRole("dialog") as HTMLElement).focus();
			await user.keyboard("{Enter}");

			expect(mockedApi.request.spawnVariants).not.toHaveBeenCalled();
			await vi.waitFor(() => {
				expect(mockedApi.request.scheduleTaskLaunch).toHaveBeenCalled();
			});
		});

		it("Cmd/Ctrl/Shift+Enter do not trigger launch", async () => {
			mockedApi.request.spawnVariants.mockResolvedValue([]);
			renderModal(makeProject());

			await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
			await userEvent.keyboard("{Control>}{Enter}{/Control}");
			await userEvent.keyboard("{Shift>}{Enter}{/Shift}");

			expect(mockedApi.request.spawnVariants).not.toHaveBeenCalled();
		});
	});

	describe("accessibility", () => {
		it("names the dialog after its heading", () => {
			renderModal(makeProject());
			expect(screen.getByRole("dialog", { name: "Launch task" })).toBeInTheDocument();
		});

		it("labels every variant row as its own group", async () => {
			const user = userEvent.setup();
			renderModal(makeProject());

			expect(screen.getByRole("group", { name: "Variant 1" })).toBeInTheDocument();

			await user.click(screen.getByText("+ Add variant"));

			expect(screen.getByRole("group", { name: "Variant 1" })).toBeInTheDocument();
			expect(screen.getByRole("group", { name: "Variant 2" })).toBeInTheDocument();
		});

		it("renders the field labels once above the list, keeping each row's own labels as accessible names", () => {
			renderModal(makeProject());

			// One visible header label per field…
			expect(document.querySelectorAll(".\\[container-type\\:inline-size\\] > .hidden").length).toBe(1);
			// …while the row's own label still names the control and only hides itself
			// where the header takes over (fields in a row).
			const rowLabel = document.querySelector('label[for="variant-0-harness"]');
			expect(rowLabel?.className).toContain("sr-only");
			expect(screen.getByRole("combobox", { name: "Harness" })).toBe(document.getElementById("variant-0-harness"));
		});

		it("announces a failed launch and moves focus to it", async () => {
			const user = userEvent.setup();
			mockedApi.request.spawnVariants.mockRejectedValue(new Error("boom"));
			renderModal(makeProject());

			await user.click(screen.getByText("Launch"));

			const alert = await screen.findByRole("alert");
			expect(alert).toHaveTextContent(/Unable to launch/);
			expect(document.activeElement).toBe(alert);
		});
	});

	describe("single open dropdown", () => {
		it("closes an open Select dropdown when focus moves to another control", async () => {
			const user = userEvent.setup();
			renderModal(makeProject());

			const harnessBtn = getHarnessButtons()[0];
			harnessBtn.focus();
			await user.keyboard("{Enter}");

			// Harness dropdown is open — "Codex" only appears as a harness option.
			expect(screen.getByText("Codex")).toBeInTheDocument();

			await user.tab();

			expect(screen.queryByText("Codex")).not.toBeInTheDocument();
		});
	});

	describe("focus trap", () => {
		it("moves focus into the dialog on open", () => {
			renderModal(makeProject());
			const dialog = screen.getByRole("dialog");
			expect(dialog.contains(document.activeElement)).toBe(true);
			expect(document.activeElement).not.toBe(document.body);
		});

		it("Tab from the last control cycles back into the dialog (does not escape)", async () => {
			const user = userEvent.setup();
			renderModal(makeProject());
			const dialog = screen.getByRole("dialog");

			(screen.getByText("Launch") as HTMLButtonElement).focus();
			await user.tab();

			expect(dialog.contains(document.activeElement)).toBe(true);
			expect(document.activeElement).not.toBe(document.body);
		});

		it("Shift+Tab from the first control cycles to the last (stays in dialog)", async () => {
			const user = userEvent.setup();
			renderModal(makeProject());
			const dialog = screen.getByRole("dialog");

			(screen.getByText("Watch").closest("button") as HTMLButtonElement).focus();
			await user.tab({ shift: true });

			expect(dialog.contains(document.activeElement)).toBe(true);
		});

		it("Tab never lands on an element outside the dialog", async () => {
			const user = userEvent.setup();
			renderModal(makeProject());
			const dialog = screen.getByRole("dialog");

			const outside = document.createElement("button");
			outside.textContent = "behind";
			document.body.appendChild(outside);

			for (let i = 0; i < 12; i++) {
				await user.tab();
				expect(dialog.contains(document.activeElement)).toBe(true);
				expect(document.activeElement).not.toBe(outside);
			}

			document.body.removeChild(outside);
		});
	});
});

describe("LaunchVariantsModal — dev3", () => {
	const dev3Default = (on: boolean) => makeGlobalSettings({ experimentalOwnHarness: on, defaultLaunchAgentId: DEV3_AGENT.id, defaultLaunchConfigId: "dev3-ask-changes" });
	const signedIn = { accounts: [{ id: "acct-work", label: "Work", signIns: [{ provider: "anthropic", type: "oauth" }], createdAt: 1 }], defaultId: "acct-work" };

	beforeEach(() => {
		vi.clearAllMocks();
		_resetHarnessModels();
		mockedApi.request.listHarnessAccounts.mockResolvedValue(signedIn as never);
	});

	it("starts a row on the dev3 launch default while Own harness is on, and on the terminal default while it is off", () => {
		const { unmount } = renderModal(makeProject(), { globalSettings: dev3Default(true), agents: [claudeAgent, DEV3_AGENT, codexAgent] });
		expect(getSelectedText(getHarnessButtons()[0])).toBe("dev3 Agent");
		unmount();
		renderModal(makeProject(), { globalSettings: dev3Default(false) });
		expect(getSelectedText(getHarnessButtons()[0])).toBe("Claude");
	});

	it("opens every row on Auto when Settings says so, a harness switched to dev3 included", async () => {
		const user = userEvent.setup();
		const configId = "dev3-ask-changes|model=anthropic/fable-5";
		mockedApi.request.listHarnessModels.mockResolvedValue([{ provider: "anthropic", id: "fable-5", name: "Fable 5" }] as never);
		mockedApi.request.spawnVariants.mockResolvedValue([]);
		renderModal(makeProject(), { globalSettings: { ...dev3Default(true), defaultLaunchConfigId: configId, defaultLaunchAccountId: "auto" }, agents: [claudeAgent, DEV3_AGENT, codexAgent] });
		await user.click(screen.getByRole("button", { name: /Add variant/i }));
		await selectOption(user, getHarnessButtons()[1], "Claude");
		await selectOption(user, getHarnessButtons()[1], "dev3 Agent");
		await user.click(screen.getByRole("button", { name: "Launch" }));
		const auto = expect.objectContaining({ agentId: DEV3_AGENT.id, configId, accountId: "auto" });
		expect(mockedApi.request.spawnVariants).toHaveBeenCalledWith(expect.objectContaining({ variants: [auto, auto] }));
	});

	it("blocks Launch while a dev3 row has no signed-in account (review-2583 W5)", async () => {
		mockedApi.request.listHarnessAccounts.mockResolvedValue({ accounts: [], defaultId: null } as never);
		renderModal(makeProject(), { globalSettings: dev3Default(true), agents: [claudeAgent, DEV3_AGENT, codexAgent] });
		await screen.findByTestId("dev3-account-problem");
		expect(screen.getByRole("button", { name: "Launch" })).toBeDisabled();
	});

	it("lets a dev3 row launch on a signed-in account", async () => {
		renderModal(makeProject(), { globalSettings: dev3Default(true), agents: [claudeAgent, DEV3_AGENT, codexAgent] });
		await screen.findByText("“Work”");
		expect(screen.queryByTestId("dev3-account-problem")).toBeNull();
		expect(screen.getByRole("button", { name: "Launch" })).toBeEnabled();
	});

	it("starts a retry on the task's effort and launches the effort picked in the row", async () => {
		const user = userEvent.setup();
		mockedApi.request.listHarnessModels.mockResolvedValue([{ provider: "anthropic", id: "fable-5", name: "Fable 5", isDefault: true, thinkingLevels: ["off", "low", "high"] }] as never);
		mockedApi.request.spawnVariants.mockResolvedValue([]);
		renderModal(makeProject(), { globalSettings: dev3Default(true), agents: [claudeAgent, DEV3_AGENT, codexAgent], task: { ...baseTask, harnessThinkingLevel: "high" } });
		const effort = await screen.findByLabelText("Effort");
		await vi.waitFor(() => expect(getSelectedText(effort as HTMLButtonElement)).toBe("High"));
		await selectOption(user, effort as HTMLButtonElement, "Low");
		await user.click(screen.getByRole("button", { name: "Launch" }));
		expect(mockedApi.request.spawnVariants).toHaveBeenCalledWith(
			expect.objectContaining({ variants: [expect.objectContaining({ agentId: DEV3_AGENT.id, configId: "dev3-ask-changes|model=anthropic/fable-5", harnessThinkingLevel: "low" })] }),
		);
	});
	it("brings the task's effort back when a row returns to dev3 from another agent (review 2680 delta N-a)", async () => {
		const user = userEvent.setup();
		mockedApi.request.listHarnessModels.mockResolvedValue([{ provider: "anthropic", id: "fable-5", name: "Fable 5", isDefault: true, thinkingLevels: ["off", "low", "high"] }] as never);
		mockedApi.request.spawnVariants.mockResolvedValue([]);
		renderModal(makeProject(), { globalSettings: dev3Default(true), agents: [claudeAgent, DEV3_AGENT, codexAgent], task: { ...baseTask, harnessThinkingLevel: "high" } });
		await screen.findByLabelText("Effort");
		// Claude drops the row's dev3 pick, so on the way back only the task's own level can fill it.
		await selectOption(user, getHarnessButtons()[0], "Claude");
		await vi.waitFor(() => expect(screen.queryByLabelText("Effort")).toBeNull());
		await selectOption(user, getHarnessButtons()[0], "dev3 Agent");
		const effort = await screen.findByLabelText("Effort");
		await vi.waitFor(() => expect(getSelectedText(effort as HTMLButtonElement)).toBe("High"));
		await user.click(screen.getByRole("button", { name: "Launch" }));
		expect(mockedApi.request.spawnVariants).toHaveBeenCalledWith(
			expect.objectContaining({ variants: [expect.objectContaining({ agentId: DEV3_AGENT.id, harnessThinkingLevel: "high" })] }),
		);
	});
});

describe("LaunchVariantsModal — coordinator on dev3", () => {
	const coordinator = { ...baseTask, taskType: "coordinator" as const };
	const preset = { coordinatorAgentId: "builtin-claude", coordinatorConfigId: "claude-auto-opus" };

	beforeEach(() => {
		vi.clearAllMocks();
		_resetHarnessModels();
		mockedApi.request.listHarnessAccounts.mockResolvedValue({ accounts: [{ id: "acct-work", label: "Work", signIns: [{ provider: "anthropic", type: "oauth" }], createdAt: 1 }], defaultId: "acct-work" } as never);
	});

	it("falls back to the terminal agent and says why when dev3 cannot start, while a dev3 pick by hand stays", async () => {
		const user = userEvent.setup();
		mockedApi.request.getCoordinatorDev3Block.mockResolvedValueOnce("no-account");
		renderModal(makeProject(), { globalSettings: makeGlobalSettings(), agents: [claudeAgent, DEV3_AGENT, codexAgent], task: coordinator });
		expect(await screen.findByTestId("coordinator-dev3-blocked")).toHaveTextContent("No dev3 account is signed in");
		expect(getSelectedText(getHarnessButtons()[0])).toBe("Claude");
		await selectOption(user, getHarnessButtons()[0], "dev3 Agent");
		expect(getSelectedText(getHarnessButtons()[0])).toBe("dev3 Agent");
	});

	it("starts on a terminal agent the user picked for coordinators, with dev3 offered", () => {
		renderModal(makeProject(), { globalSettings: makeGlobalSettings({ ...preset, experimentalOwnHarness: true }), agents: [claudeAgent, DEV3_AGENT, codexAgent], task: coordinator });
		expect(getSelectedText(getModelButtons()[0])).toBe("Opus 4.8");
		expect(mockedApi.request.getCoordinatorDev3Block).not.toHaveBeenCalled();
	});

	it("preselects dev3 in Bypass permissions while it is offered, and the coordinator preset when it is not", () => {
		const { unmount } = renderModal(makeProject(), { globalSettings: makeGlobalSettings(), agents: [claudeAgent, DEV3_AGENT, codexAgent], task: coordinator });
		expect(getSelectedText(getHarnessButtons()[0])).toBe("dev3 Agent");
		expect(getSelectedText(getModeButtons()[0])).toBe("Bypass permissions");
		unmount();
		renderModal(makeProject(), { globalSettings: makeGlobalSettings(preset), task: coordinator });
		expect(getSelectedText(getModelButtons()[0])).toBe("Opus 4.8");
	});

	it("launches a native coordinator in the mode explicitly picked by the user", async () => {
		const user = userEvent.setup();
		mockedApi.request.listHarnessModels.mockResolvedValue([{ provider: "fake", id: "demo", name: "Demo model", isDefault: true, thinkingLevels: [] }] as never);
		mockedApi.request.spawnVariants.mockResolvedValue([]);
		renderModal(makeProject(), { globalSettings: makeGlobalSettings({ experimentalOwnHarness: true }), agents: [claudeAgent, DEV3_AGENT], task: coordinator });
		await waitFor(() => expect(getSelectedText(getModelButtons()[0])).toMatch(/^Demo model/));
		expect(getSelectedText(getModeButtons()[0])).toBe("Bypass permissions");
		await selectOption(user, getModeButtons()[0], "Ask before changes");
		await user.click(screen.getByRole("button", { name: "Launch" }));
		expect(mockedApi.request.spawnVariants).toHaveBeenCalledWith(expect.objectContaining({
			variants: [expect.objectContaining({ agentId: DEV3_AGENT.id, configId: "dev3-ask-changes|model=fake/demo" })],
		}));
	});

	it("keeps a native coordinator's explicit Ask setting on retry", () => {
		renderModal(makeProject(), {
			mode: "addAttempts", agents: [claudeAgent, DEV3_AGENT],
			task: { ...coordinator, agentId: DEV3_AGENT.id, configId: DEV3_MODE_ASK_CHANGES },
		});
		expect(getSelectedText(getModeButtons()[0])).toBe("Ask before changes");
	});

	it("starts a review in Bypass permissions, also after switching agents, and launches the pick", async () => {
		const user = userEvent.setup();
		renderModal(makeProject(), { globalSettings: makeGlobalSettings({ experimentalOwnHarness: true }), agents: [claudeAgent, DEV3_AGENT], task: { ...coordinator, foreignCode: true } });
		expect(getSelectedText(getModeButtons()[0])).toBe("Bypass permissions");
		await selectOption(user, getHarnessButtons()[0], "Claude");
		await selectOption(user, getHarnessButtons()[0], "dev3 Agent");
		expect(getSelectedText(getModeButtons()[0])).toBe("Bypass permissions");
		await selectOption(user, getModeButtons()[0], "Ask before changes");
		await user.click(screen.getByRole("button", { name: "Launch" }));
		expect(mockedApi.request.spawnVariants).toHaveBeenCalledWith(expect.objectContaining({
			variants: [expect.objectContaining({ agentId: DEV3_AGENT.id, configId: expect.stringMatching(/^dev3-ask-changes/) })],
		}));
	});

	it.each([{ taskType: "coordinator" }, { taskType: "pr-review" }, {}] as const)("keeps an Ask saved in Settings for a review ($taskType), also after switching agents", async (kind) => {
		const user = userEvent.setup();
		renderModal(makeProject(), {
			globalSettings: makeGlobalSettings({ experimentalOwnHarness: true, defaultLaunchAgentId: DEV3_AGENT.id, defaultLaunchConfigId: DEV3_MODE_ASK_CHANGES }),
			agents: [claudeAgent, DEV3_AGENT], task: { ...baseTask, ...kind, foreignCode: true },
		});
		expect(getSelectedText(getModeButtons()[0])).toBe("Ask before changes");
		await selectOption(user, getHarnessButtons()[0], "Claude");
		await selectOption(user, getHarnessButtons()[0], "dev3 Agent");
		expect(getSelectedText(getModeButtons()[0])).toBe("Ask before changes");
	});

	it("reopens an old review chat on the Ask it really ran in, whatever it stored", () => {
		const old = { ...baseTask, status: "completed" as const, taskType: "pr-review" as const, foreignCode: true, agentId: DEV3_AGENT.id, configId: "dev3-never-ask" };
		const settings = { globalSettings: makeGlobalSettings({ experimentalOwnHarness: true }), agents: [claudeAgent, DEV3_AGENT] };
		const { unmount } = renderModal(makeProject(), { ...settings, task: old });
		expect(getSelectedText(getModeButtons()[0])).toBe("Ask before changes");
		unmount();
		renderModal(makeProject(), { ...settings, task: { ...old, foreignBypass: true } });
		expect(getSelectedText(getModeButtons()[0])).toBe("Bypass permissions");
	});

	it("brings back the coordinator preset when the row switches to its terminal agent, and launches the visible pick", async () => {
		const user = userEvent.setup();
		mockedApi.request.spawnVariants.mockResolvedValue([]);
		renderModal(makeProject(), { globalSettings: makeGlobalSettings({ ...preset, coordinatorLaunchAgentId: DEV3_AGENT.id }), agents: [claudeAgent, DEV3_AGENT, codexAgent], task: coordinator });
		await selectOption(user, getHarnessButtons()[0], "Claude");
		expect(getSelectedText(getModelButtons()[0])).toBe("Opus 4.8");
		await user.click(screen.getByRole("button", { name: "Launch" }));
		expect(mockedApi.request.spawnVariants).toHaveBeenCalledWith(
			expect.objectContaining({ variants: [expect.objectContaining({ agentId: "builtin-claude", configId: "claude-auto-opus" })] }),
		);
	});

	it("restores a model-less custom preset exactly, without borrowing a model dev3 listed", async () => {
		const user = userEvent.setup();
		const shell: CodingAgent = { id: "qa-shell", name: "QA shell", baseCommand: "qa", configurations: [{ id: "qa-default", name: "Default" }], defaultConfigId: "qa-default" };
		mockedApi.request.listHarnessModels.mockResolvedValue([{ provider: "fake", id: "fake-text", name: "fake-text", isDefault: true }]);
		mockedApi.request.getAgentLiveModels.mockResolvedValue({ status: "unknown" });
		mockedApi.request.spawnVariants.mockResolvedValue([]);
		const gs = makeGlobalSettings({ coordinatorAgentId: "qa-shell", coordinatorConfigId: "qa-default", coordinatorLaunchAgentId: DEV3_AGENT.id });
		renderModal(makeProject(), { globalSettings: gs, agents: [shell, DEV3_AGENT, claudeAgent], task: coordinator });
		await vi.waitFor(() => expect(getSelectedText(getModelButtons()[0])).toMatch(/^fake-text/));
		await selectOption(user, getHarnessButtons()[0], "QA shell");
		await user.click(screen.getByRole("button", { name: "Launch" }));
		expect(mockedApi.request.spawnVariants).toHaveBeenCalledWith(
			expect.objectContaining({ variants: [expect.objectContaining({ agentId: "qa-shell", configId: "qa-default" })] }),
		);
	});

	it("leaves a standard task on the global default", () => {
		renderModal(makeProject(), { globalSettings: makeGlobalSettings({ ...preset, experimentalOwnHarness: true }), agents: [claudeAgent, DEV3_AGENT, codexAgent] });
		expect(getSelectedText(getHarnessButtons()[0])).toBe("Claude");
	});
});

describe("LaunchVariantsModal — memory notice", () => {
	const GIB = 1024 ** 3;

	function memory(overrides?: Partial<SystemMemorySnapshot>): SystemMemorySnapshot {
		return {
			headroom: 4 * GIB,
			used: 60 * GIB,
			total: 64 * GIB,
			cached: 2 * GIB,
			pressure: "warn",
			pressureEstimated: false,
			swapUsed: 0,
			swapTotal: 2 * GIB,
			swapping: false,
			topConsumers: [],
			appRss: 300 * 1024 * 1024,
			activeTaskCount: 3,
			tasksRssApprox: 9 * GIB,
			topTasks: [],
			medianTaskRss: 3 * GIB,
			...overrides,
		};
	}

	it("stays silent when memory is comfortable", async () => {
		mockedApi.request.getSystemMemory.mockResolvedValue(
			memory({ pressure: "normal", headroom: 40 * GIB, medianTaskRss: 2 * GIB }),
		);
		renderModal(makeProject());

		await waitFor(() => expect(mockedApi.request.getSystemMemory).toHaveBeenCalled());
		expect(screen.queryByTestId("memory-pressure-banner")).toBeNull();
	});

	it("appears when the machine is under pressure, in plain words and no byte counts", async () => {
		mockedApi.request.getSystemMemory.mockResolvedValue(memory());
		renderModal(makeProject());

		const banner = await screen.findByTestId("memory-pressure-banner");
		expect(banner).toHaveTextContent(/already loaded/i);
		expect(banner).not.toHaveTextContent(/\d+(\.\d+)?\s?(MB|GB)/);
	});

	it("counts the variants it is about to launch", async () => {
		const user = userEvent.setup();
		mockedApi.request.getSystemMemory.mockResolvedValue(memory({ headroom: 20 * GIB, pressure: "warn" }));
		renderModal(makeProject());

		const banner = await screen.findByTestId("memory-pressure-banner");
		expect(banner).toHaveTextContent(/one more task/i);

		await user.click(screen.getByRole("button", { name: /Add Variant/i }));
		await user.click(screen.getByRole("button", { name: /Add Variant/i }));

		expect(await screen.findByTestId("memory-pressure-banner")).toHaveTextContent(/3 more tasks/i);
	});

	it("hardens the wording when the forecast does not fit, even at normal pressure", async () => {
		mockedApi.request.getSystemMemory.mockResolvedValue(
			memory({ pressure: "normal", headroom: 1 * GIB, medianTaskRss: 3 * GIB }),
		);
		renderModal(makeProject());

		const banner = await screen.findByTestId("memory-pressure-banner");
		expect(banner).toHaveTextContent(/out of memory/i);
		expect(banner.className).toContain("border-danger/30");
	});

	it("drops the task-count claim when there are no active tasks to learn from", async () => {
		mockedApi.request.getSystemMemory.mockResolvedValue(
			memory({ activeTaskCount: 0, tasksRssApprox: 0, medianTaskRss: null }),
		);
		renderModal(makeProject());

		const banner = await screen.findByTestId("memory-pressure-banner");
		expect(banner).toHaveTextContent(/already tight on memory/i);
		expect(banner).not.toHaveTextContent(/more task/i);
	});

	it("never blocks the launch — the button stays enabled and still spawns", async () => {
		const user = userEvent.setup();
		mockedApi.request.getSystemMemory.mockResolvedValue(
			memory({ pressure: "critical", headroom: 128 * 1024 * 1024 }),
		);
		mockedApi.request.spawnVariants.mockResolvedValue([]);
		renderModal(makeProject());

		await screen.findByTestId("memory-pressure-banner");
		const launch = screen.getByRole("button", { name: /^Launch$/ });
		expect(launch).toBeEnabled();

		await user.click(launch);
		expect(mockedApi.request.spawnVariants).toHaveBeenCalled();
	});
});

describe("LaunchVariantsModal — harness availability gate", () => {
	const installed = (agentId: string, name: string, baseCommand: string) => ({ agentId, name, baseCommand, installed: true, resolvedPath: `/bin/${baseCommand}` });
	const missing = (agentId: string, name: string, baseCommand: string, installCommand?: string) => ({ agentId, name, baseCommand, installed: false, installCommand });

	beforeEach(() => {
		vi.clearAllMocks();
		_resetHarnessModels();
		mockedApi.request.spawnVariants.mockResolvedValue([]);
	});

	it("blocks Launch for a missing harness and spells out the install command", async () => {
		mockedApi.request.checkAgentAvailability.mockResolvedValue([
			missing("builtin-claude", "Claude", "claude", "brew install claude-code"),
		]);
		const user = userEvent.setup();
		renderModal(makeProject());

		expect(await screen.findByText(/Claude is not installed on the machine running dev3/)).toBeTruthy();
		expect(screen.getByText("brew install claude-code")).toBeTruthy();
		const launch = screen.getByText("Launch").closest("button")!;
		expect(launch.getAttribute("aria-disabled")).toBe("true");
		expect(launch.getAttribute("aria-describedby")).toBe("launch-agent-install-notice");

		await user.click(launch);
		expect(mockedApi.request.spawnVariants).not.toHaveBeenCalled();
	});

	it("shows the notice inside a box that exists before and after it", async () => {
		// Chromium left the variant pickers at 0×0 when this spot gained or lost a
		// fieldset child (an `empty:hidden` wrapper or a bare insert) — the row went blank.
		mockedApi.request.checkAgentAvailability.mockResolvedValue([
			missing("builtin-claude", "Claude", "claude", "brew install claude-code"),
		]);
		renderModal(makeProject());
		const notice = await screen.findByTestId("agent-install-notice");
		const wrapper = notice.parentElement!;
		expect(wrapper.tagName).toBe("DIV");
		expect(wrapper.className).not.toContain("empty:");
		expect(wrapper.parentElement!.tagName).toBe("FIELDSET");
	});

	it("Enter cannot launch a missing harness once the probe has answered", async () => {
		mockedApi.request.checkAgentAvailability.mockResolvedValue([
			missing("builtin-claude", "Claude", "claude", "brew install claude-code"),
		]);
		const user = userEvent.setup();
		renderModal(makeProject());
		await screen.findByTestId("agent-install-notice");

		(document.activeElement as HTMLElement | null)?.blur();
		await user.keyboard("{Enter}");
		expect(mockedApi.request.spawnVariants).not.toHaveBeenCalled();
	});

	it("Check again lifts the block once the harness is installed", async () => {
		mockedApi.request.checkAgentAvailability
			.mockResolvedValueOnce([missing("builtin-claude", "Claude", "claude", "brew install claude-code")])
			.mockResolvedValueOnce([installed("builtin-claude", "Claude", "claude")]);
		const user = userEvent.setup();
		renderModal(makeProject());

		await user.click(await screen.findByTestId("agent-install-recheck"));
		expect(await screen.findByText(/Claude is installed\. Ready to launch\./)).toBeTruthy();
		expect(screen.queryByTestId("agent-install-notice")).toBeNull();

		await user.click(screen.getByText("Launch"));
		expect(mockedApi.request.spawnVariants).toHaveBeenCalledTimes(1);
	});

	it("does not treat a failed probe as a missing harness", async () => {
		mockedApi.request.checkAgentAvailability.mockRejectedValue(new Error("probe failed"));
		const user = userEvent.setup();
		renderModal(makeProject());

		expect(await screen.findByTestId("agent-install-unknown")).toBeTruthy();
		const launch = screen.getByText("Launch").closest("button")!;
		expect(launch.getAttribute("aria-disabled")).toBeNull();
		await user.click(launch);
		expect(mockedApi.request.spawnVariants).toHaveBeenCalledTimes(1);
	});

	it("blocks a mixed group when any variant's harness is missing", async () => {
		mockedApi.request.checkAgentAvailability.mockResolvedValue([
			installed("builtin-claude", "Claude", "claude"),
			missing("builtin-codex", "Codex", "codex", "brew install codex"),
		]);
		const user = userEvent.setup();
		renderModal(makeProject());
		await waitFor(() => expect(mockedApi.request.checkAgentAvailability).toHaveBeenCalled());
		expect(screen.queryByTestId("agent-install-notice")).toBeNull();

		await user.click(screen.getByText("+ Add variant"));
		await selectOption(user, getHarnessButtons()[1], "CodexNot installed");

		expect(await screen.findByText(/Codex is not installed/)).toBeTruthy();
		await user.click(screen.getByText("Launch"));
		expect(mockedApi.request.spawnVariants).not.toHaveBeenCalled();
	});

	it("re-checks when the host refuses a launch the picker thought was fine", async () => {
		mockedApi.request.checkAgentAvailability
			.mockResolvedValueOnce([installed("builtin-claude", "Claude", "claude")])
			.mockResolvedValueOnce([missing("builtin-claude", "Claude", "claude", "brew install claude-code")]);
		mockedApi.request.spawnVariants.mockRejectedValue(new Error(
			'Claude is not installed on the machine running dev3 ("claude" was not found on PATH). Install it with: brew install claude-code Then launch again.',
		));
		const user = userEvent.setup();
		renderModal(makeProject());
		await waitFor(() => expect(mockedApi.request.checkAgentAvailability).toHaveBeenCalledTimes(1));

		await user.click(screen.getByText("Launch"));
		expect(await screen.findByTestId("agent-install-notice")).toBeTruthy();
		expect(mockedApi.request.checkAgentAvailability).toHaveBeenCalledTimes(2);
		expect(screen.getByRole("alert").textContent).toContain("is not installed on the machine running dev3");

		mockedApi.request.checkAgentAvailability.mockResolvedValueOnce([installed("builtin-claude", "Claude", "claude")]);
		await user.click(screen.getByTestId("agent-install-recheck"));
		await screen.findByText(/Claude is installed\. Ready to launch\./);
		expect(screen.queryByRole("alert")).toBeNull();
	});
});

describe("LaunchVariantsModal - open dependencies", () => {
	beforeEach(() => vi.clearAllMocks());

	it("names the open dependencies and leaves Launch enabled", async () => {
		const open: Task = { ...baseTask, id: "t2", seq: 2, title: "Part one", status: "in-progress" };
		const done: Task = { ...baseTask, id: "t3", seq: 3, title: "Part two", status: "completed" };
		const blocked: Task = { ...baseTask, relations: [{ type: "blocked-by", taskId: "t2" }, { type: "blocked-by", taskId: "t3" }] };
		mockedApi.request.getTasks.mockResolvedValue([blocked, open, done]);
		renderModal(makeProject(), { task: blocked });
		expect(await screen.findByTestId("open-dependencies-note")).toHaveTextContent("This task depends on #2, not done yet. You can still start it.");
		expect(screen.getByText("Launch").closest("button")).toBeEnabled();
	});

	it("says nothing for a task with no dependencies", async () => {
		renderModal(makeProject());
		await waitFor(() => expect(mockedApi.request.checkAgentAvailability).toHaveBeenCalled());
		expect(screen.queryByTestId("open-dependencies-note")).toBeNull();
		expect(mockedApi.request.getTasks).not.toHaveBeenCalled();
	});
});

describe("LaunchVariantsModal — Launch later → After task", () => {
	const prereq: Task = { ...baseTask, id: "t2", seq: 2, title: "Part one", status: "in-progress" };
	const cancelled: Task = { ...baseTask, id: "t3", seq: 3, title: "Dropped", status: "cancelled" };

	beforeEach(() => vi.clearAllMocks());

	async function openAfterMode(user: ReturnType<typeof userEvent.setup>) {
		await user.click(screen.getByRole("button", { name: /Launch later/ }));
		await user.click(screen.getByRole("button", { name: "After task" }));
	}

	it("arms the condition with the picked task, the merge switch and the row's agent", async () => {
		const user = userEvent.setup();
		const dispatch = vi.fn();
		const onClose = vi.fn();
		mockedApi.request.getTasks.mockResolvedValue([baseTask, prereq, cancelled]);
		const armed = { ...baseTask, launchAfter: { taskId: "t2", seq: 2, until: "merged" as const, armedAt: "x" } };
		mockedApi.request.setTaskLaunchAfter.mockResolvedValue(armed);
		renderModal(makeProject(), { dispatch, onClose });

		await openAfterMode(user);
		const schedule = screen.getByRole("button", { name: "Schedule" });
		expect(schedule).toBeDisabled();

		await user.click(screen.getByRole("button", { name: "Task to wait for" }));
		// Itself and cancelled tasks are never offered.
		expect(screen.queryByRole("option", { name: /Dropped/ })).toBeNull();
		expect(screen.queryByRole("option", { name: /Test task title/ })).toBeNull();
		await user.click(await screen.findByRole("option", { name: "#2 Part one" }));
		await user.click(screen.getByRole("button", { name: "PR merges" }));
		// The hint's #2 is a link to the picked task, so the sentence spans elements.
		expect(screen.getByText((_, el) => el?.tagName === "P" && el.textContent === "Will launch when the pull request of task #2 merges.")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Open task #2" })).toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: "Schedule" }));
		await waitFor(() => expect(mockedApi.request.setTaskLaunchAfter).toHaveBeenCalledWith({
			taskId: "t1",
			projectId: "p1",
			prerequisiteTaskId: "t2",
			until: "merged",
			variant: expect.objectContaining({ agentId: "builtin-claude" }),
		}));
		expect(mockedApi.request.spawnVariants).not.toHaveBeenCalled();
		expect(mockedApi.request.scheduleTaskLaunch).not.toHaveBeenCalled();
		expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", task: armed });
		expect(onClose).toHaveBeenCalled();
	});

	it("refuses to schedule a start after with more than one variant", async () => {
		const user = userEvent.setup();
		mockedApi.request.getTasks.mockResolvedValue([baseTask, prereq]);
		renderModal(makeProject());
		await openAfterMode(user);
		await user.click(screen.getByRole("button", { name: "Task to wait for" }));
		await user.click(await screen.findByRole("option", { name: "#2 Part one" }));
		await user.click(screen.getByRole("button", { name: /Add variant/ }));
		expect(screen.getByText(/launches one agent/)).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Schedule" })).toBeDisabled();
	});

	it("shows the server's refusal and keeps the dialog open", async () => {
		const user = userEvent.setup();
		const onClose = vi.fn();
		mockedApi.request.getTasks.mockResolvedValue([baseTask, prereq]);
		mockedApi.request.setTaskLaunchAfter.mockRejectedValue(new Error("Task #2 already waits, directly or through other tasks, for this one. That would never start."));
		renderModal(makeProject(), { onClose });
		await openAfterMode(user);
		await user.click(screen.getByRole("button", { name: "Task to wait for" }));
		await user.click(await screen.findByRole("option", { name: "#2 Part one" }));
		await user.click(screen.getByRole("button", { name: "Schedule" }));
		expect(await screen.findByRole("alert")).toHaveTextContent(/never start/);
		expect(onClose).not.toHaveBeenCalled();
	});

	it("opens straight on After task when the context menu asked for it", async () => {
		mockedApi.request.getTasks.mockResolvedValue([baseTask, prereq]);
		render(
			<I18nProvider>
				<LaunchVariantsModal task={baseTask} project={makeProject()} targetStatus="in-progress" agents={agents} globalSettings={makeGlobalSettings()} dispatch={vi.fn()} onClose={vi.fn()} initialStartAfter />
			</I18nProvider>,
		);
		expect(screen.getByRole("button", { name: "After task" })).toHaveAttribute("aria-pressed", "true");
		expect(screen.getByRole("button", { name: "Task to wait for" })).toBeInTheDocument();
	});

	it("is not offered when the launch targets another column", async () => {
		const user = userEvent.setup();
		renderModal(makeProject(), { targetStatus: "review-by-user" });
		await user.click(screen.getByRole("button", { name: /Launch later/ }));
		expect(screen.queryByRole("button", { name: "After task" })).toBeNull();
	});
});
