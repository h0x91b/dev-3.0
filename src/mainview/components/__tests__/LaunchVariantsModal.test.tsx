import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import LaunchVariantsModal from "../LaunchVariantsModal";
import { I18nProvider } from "../../i18n";
import type { CodingAgent, GlobalSettings, Project, Task, TaskStatus } from "../../../shared/types";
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
			listBedrockAccounts: vi.fn(async () => []),
			listAwsProfiles: vi.fn().mockResolvedValue({ profiles: [] }),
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
import { OWN_AGENT_NAME, OWN_AGENT_WHAT } from "../../../shared/own-agent-name";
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

// ---- Tests ----

describe("LaunchVariantsModal", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("add/remove variants", () => {
		it("removing a variant updates the list", async () => {
			const user = userEvent.setup();
			renderModal(makeProject());

			await user.click(screen.getByText("+ Add variant"));
			expect(getHarnessButtons()).toHaveLength(2);

			await user.click(screen.getAllByTitle("Remove")[0]);

			expect(getHarnessButtons()).toHaveLength(1);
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

	describe("watch default preference", () => {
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
	});

	describe("keyboard shortcuts", () => {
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

	it("blocks Launch while a dev3 row has no signed-in account (review-2583 W5)", async () => {
		mockedApi.request.listHarnessAccounts.mockResolvedValue({ accounts: [], defaultId: null } as never);
		renderModal(makeProject(), { globalSettings: dev3Default(true), agents: [claudeAgent, DEV3_AGENT, codexAgent] });
		await screen.findByTestId("dev3-account-problem");
		expect(screen.getByRole("button", { name: "Launch" })).toBeDisabled();
	});
});

describe("LaunchVariantsModal — coordinator on dev3", () => {
	const coordinator = { ...baseTask, taskType: "coordinator" as const };

	beforeEach(() => {
		vi.clearAllMocks();
		_resetHarnessModels();
		mockedApi.request.listHarnessAccounts.mockResolvedValue({ accounts: [{ id: "acct-work", label: "Work", signIns: [{ provider: "anthropic", type: "oauth" }], createdAt: 1 }], defaultId: "acct-work" } as never);
	});

	it("launches a native coordinator in the mode explicitly picked by the user", async () => {
		const user = userEvent.setup();
		mockedApi.request.listHarnessModels.mockResolvedValue([{ provider: "anthropic", id: "demo", name: "Demo model", isDefault: true, thinkingLevels: [] }] as never);
		mockedApi.request.spawnVariants.mockResolvedValue([]);
		renderModal(makeProject(), { globalSettings: makeGlobalSettings({ experimentalOwnHarness: true, dev3DefaultModel: { provider: "anthropic", id: "demo" } }), agents: [claudeAgent, DEV3_AGENT], task: coordinator });
		await screen.findByTestId("dev3-account-trigger");
		await waitFor(() => expect(getSelectedText(getModelButtons()[0])).toMatch(/^demo/i));
		expect(getSelectedText(getModeButtons()[0])).toBe("Bypass permissions");
		await selectOption(user, getModeButtons()[0], "Ask before changes");
		await user.click(screen.getByRole("button", { name: "Launch" }));
		expect(mockedApi.request.spawnVariants).toHaveBeenCalledWith(expect.objectContaining({
			variants: [expect.objectContaining({ agentId: DEV3_AGENT.id, configId: "dev3-ask-changes|model=anthropic/demo" })],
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
		await selectOption(user, getHarnessButtons()[0], `${OWN_AGENT_NAME} ${OWN_AGENT_WHAT.en}`);
		expect(getSelectedText(getModeButtons()[0])).toBe("Ask before changes");
	});
});

describe("LaunchVariantsModal — harness availability gate", () => {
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
});

it("retries on AWS without the login of the native agent, whose own AWS env would pay instead", async () => {
	const onAws: CodingAgent = { ...claudeAgent, id: "on-aws", name: "Claude · Bedrock", isDefault: undefined, llmProvider: "bedrock" };
	mockedApi.request.addAttempts.mockResolvedValue([]);
	for (const [agentId, accountId] of [["builtin-claude", undefined], ["on-aws", "acct-1"]] as const) {
		mockedApi.request.addAttempts.mockClear();
		const { unmount } = renderModal(makeProject(), { mode: "addAttempts", agents: [claudeAgent, onAws], globalSettings: makeGlobalSettings({ defaultAgentId: "on-aws" }), task: { ...baseTask, agentId, accountId: "acct-1" } });
		await userEvent.click(screen.getByRole("button", { name: /^(Launch|Retry|Add|Run)(?!.*(later|variant))/i }));
		await waitFor(() => expect(mockedApi.request.addAttempts).toHaveBeenCalled());
		const [variant] = mockedApi.request.addAttempts.mock.calls[0][0].variants;
		expect(variant, agentId).toMatchObject({ agentId: "on-aws" });
		expect(variant.accountId, agentId).toBe(accountId);
		unmount();
	}
});
