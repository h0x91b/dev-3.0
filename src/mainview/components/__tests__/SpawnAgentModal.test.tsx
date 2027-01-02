import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import SpawnAgentModal from "../SpawnAgentModal";
import { I18nProvider } from "../../i18n";
import type { CodingAgent, GlobalSettings, Project, Task } from "../../../shared/types";
import type { TaskPaneState } from "../../../shared/task-panes";
import { PANE_STATE_EVENT } from "../../pane-state-bus";
import { DEV3_AGENT, DEV3_MODE_ASK_CHANGES, DEV3_MODE_NEVER_ASK, dev3ConfigId } from "../../../shared/dev3-agent";

const claudeAgent: CodingAgent = {
	id: "builtin-claude",
	name: "Claude",
	baseCommand: "claude",
	isDefault: true,
	configurations: [
		{ id: "claude-default", name: "Default", model: "sonnet" },
		{ id: "claude-plan", name: "Plan (Opus 4.7)" },
	],
	defaultConfigId: "claude-default",
};

const codexAgent: CodingAgent = {
	id: "builtin-codex",
	name: "Codex",
	baseCommand: "codex",
	isDefault: true,
	configurations: [
		{ id: "codex-default", name: "Default", model: "gpt-5.5" },
	],
	defaultConfigId: "codex-default",
};

const agents = [claudeAgent, codexAgent];

const MODEL = { provider: "fake", id: "one" };
const globalSettings: GlobalSettings = {
	dev3DefaultModel: MODEL,
	defaultAgentId: "builtin-claude",
	defaultConfigId: "claude-default",
	taskSortOrder: "oldest-first",
	updateChannel: "stable",
};

vi.mock("../../rpc", () => ({
	api: {
		request: {
			getAgents: vi.fn().mockResolvedValue([
				{
					id: "builtin-claude",
					name: "Claude",
					baseCommand: "claude",
					isDefault: true,
					configurations: [
						{ id: "claude-default", name: "Default", model: "sonnet" },
						{ id: "claude-plan", name: "Plan (Opus 4.7)" },
					],
					defaultConfigId: "claude-default",
				},
				{
					id: "builtin-codex",
					name: "Codex",
					baseCommand: "codex",
					isDefault: true,
					configurations: [
						{ id: "codex-default", name: "Default", model: "gpt-5.5" },
					],
					defaultConfigId: "codex-default",
				},
			]),
			getGlobalSettings: vi.fn().mockResolvedValue({
				defaultAgentId: "builtin-claude",
				defaultConfigId: "claude-default",
				taskSortOrder: "oldest-first",
				updateChannel: "stable",
			}),
			addHarnessChat: vi.fn().mockResolvedValue({ chatId: "qa-chat" }),
			setPrimaryChat: vi.fn().mockResolvedValue({}),
			listHarnessAccounts: vi.fn().mockResolvedValue({
				defaultId: "sample", providers: { fake: { accountId: "sample", key: true } }, accounts: [{ id: "sample", label: "Fixture", createdAt: 1, signIns: [{ type: "api_key", provider: "fake" }] }],
			}),
			listHarnessModels: vi.fn().mockResolvedValue([{ provider: "fake", id: "one", name: "One" }]),
			getAgentLiveModels: vi.fn().mockResolvedValue({ status: "unknown" }),
			spawnAgentInTask: vi.fn().mockResolvedValue({ handoff: null, main: false, closingSource: null }),
			previewTaskHandoff: vi.fn().mockResolvedValue(null),
			taskPaneState: vi.fn().mockRejectedValue(new Error("no terminal")),
			getProjectClaudeLogin: vi.fn().mockResolvedValue({ configDir: null, identity: null }),
			listAgentAccounts: vi.fn().mockResolvedValue({
				claude: { accounts: [], activeId: null, systemConfigDir: "/home/me/.claude", systemIdentity: null },
				codex: { accounts: [], activeId: null, currentIdentity: null },
			}),
			// The memory banner lives in the header; without this its effect throws.
			getSystemMemory: vi.fn().mockResolvedValue(null),
			checkAgentAvailability: vi.fn().mockResolvedValue([
				{ agentId: "builtin-claude", name: "Claude", baseCommand: "claude", installed: true, resolvedPath: "/usr/local/bin/claude" },
				{ agentId: "builtin-codex", name: "Codex", baseCommand: "codex", installed: true, resolvedPath: "/usr/local/bin/codex" },
			]),
		},
	},
}));

import { api } from "../../rpc";
import { OWN_AGENT_NAME, OWN_AGENT_WHAT } from "../../../shared/own-agent-name";
const mockedApi = vi.mocked(api, true);

const baseTask: Task = {
	id: "t1",
	seq: 1,
	projectId: "p1",
	title: "Test task",
	description: "Test description",
	status: "in-progress",
	baseBranch: "main",
	worktreePath: "/tmp/test-worktree",
	branchName: "feat/test",
	groupId: null,
	variantIndex: null,
	agentId: null,
	configId: null,
	createdAt: "2025-01-01T00:00:00Z",
	updatedAt: "2025-01-01T00:00:00Z",
};

const baseProject: Project = {
	id: "p1",
	name: "Test Project",
	path: "/tmp/test",
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "2025-01-01T00:00:00Z",
};

function renderModal(onClose = vi.fn(), task?: Partial<Task>) {
	return render(
		<I18nProvider>
			<SpawnAgentModal task={{ ...baseTask, ...task }} project={baseProject} onClose={onClose} />
		</I18nProvider>,
	);
}

function pressHandledEnter() {
	// What a Select's Enter looks like once it picked a row: already handled, and the
	// dialog it opened has pulled focus onto a plain container.
	const ev = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
	ev.preventDefault();
	document.body.dispatchEvent(ev);
}

function deliverPaneState(backend: TaskPaneState["backend"], activePaneId: string | null = null) {
	const state: TaskPaneState = { backend, panes: [], activePaneId, zoomedPaneId: null, layout: null, layoutPreset: null, capabilities: [] };
	act(() => {
		window.dispatchEvent(new CustomEvent(PANE_STATE_EVENT, { detail: { taskId: baseTask.id, state } }));
	});
}

describe("SpawnAgentModal", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getAgents.mockResolvedValue(agents);
		mockedApi.request.getGlobalSettings.mockResolvedValue(globalSettings);
	});

	it("calls spawnAgentInTask on Spawn click", async () => {
		const user = userEvent.setup();
		const onClose = vi.fn();
		renderModal(onClose);

		await vi.waitFor(() => {
			expect(screen.getByTestId("spawn-agent-submit")).toBeEnabled();
		});

		await user.click(screen.getByTestId("spawn-agent-submit"));

		await vi.waitFor(() => {
			expect(mockedApi.request.spawnAgentInTask).toHaveBeenCalledWith({
				taskId: "t1",
				projectId: "p1",
				agentId: "builtin-claude",
				configId: "claude-default",
				handoff: false,
				focus: true,
			});
		});

		expect(onClose).toHaveBeenCalled();
	});

	describe("handing the conversation to the new agent", () => {
		const newest = { source: "claude" as const, sessionId: "s1", turns: 12, toolCalls: 40, fidelity: "full" as const };
		const preview = { newest, sources: [] };

		it("asks for the handoff only when the box is ticked", async () => {
			const user = userEvent.setup();
			mockedApi.request.previewTaskHandoff.mockResolvedValue(preview);
			renderModal();

			await user.click(await screen.findByTestId("spawn-agent-handoff"));
			await user.click(screen.getByTestId("spawn-agent-submit"));

			await vi.waitFor(() => {
				expect(mockedApi.request.spawnAgentInTask).toHaveBeenCalledWith(expect.objectContaining({ handoff: true }));
			});
		});

		it("sends a multi-line instruction alongside the handoff, trimmed but otherwise verbatim", async () => {
			const user = userEvent.setup();
			mockedApi.request.previewTaskHandoff.mockResolvedValue(preview);
			renderModal();

			await user.click(await screen.findByTestId("spawn-agent-handoff"));
			await user.type(screen.getByTestId("spawn-agent-instruction"), "  Now review the security{Enter}Only propose a plan, no edits  ");
			// Enter in the field is a line break, not a launch.
			expect(mockedApi.request.spawnAgentInTask).not.toHaveBeenCalled();
			await user.click(screen.getByTestId("spawn-agent-submit"));

			await vi.waitFor(() => {
				expect(mockedApi.request.spawnAgentInTask).toHaveBeenCalledWith(expect.objectContaining({
					handoff: true,
					prompt: "Now review the security\nOnly propose a plan, no edits",
				}));
			});
			expect(mockedApi.request.spawnAgentInTask).toHaveBeenCalledTimes(1);
		});

		it("drops the draft when the handoff is unticked, so it cannot ride a later launch", async () => {
			const user = userEvent.setup();
			mockedApi.request.previewTaskHandoff.mockResolvedValue(preview);
			renderModal();

			const box = await screen.findByTestId("spawn-agent-handoff");
			await user.click(box);
			await user.type(screen.getByTestId("spawn-agent-instruction"), "stale draft");
			await user.click(box);
			expect(screen.queryByTestId("spawn-agent-instruction")).toBeNull();

			await user.click(box);
			expect(screen.getByTestId("spawn-agent-instruction")).toHaveValue("");
			await user.click(screen.getByTestId("spawn-agent-submit"));

			await vi.waitFor(() => expect(mockedApi.request.spawnAgentInTask).toHaveBeenCalled());
			expect(mockedApi.request.spawnAgentInTask.mock.calls[0][0]).not.toHaveProperty("prompt");
		});
	});

	describe("taking over from another agent", () => {
		const mainPreview = { source: "claude" as const, sessionId: "s-main", turns: 12, toolCalls: 40, fidelity: "full" as const };
		const extraPreview = { source: "codex" as const, sessionId: "s-extra", turns: 3, toolCalls: 5, fidelity: "full" as const };
		const options = {
			newest: extraPreview,
			sources: [
				{ paneId: "%1", main: true, agent: "Claude / Default", preview: mainPreview },
				{ paneId: "%4", main: false, agent: "Codex / Default", preview: extraPreview },
			],
		};

		it("defaults the source to the agent the user is looking at and sends it", async () => {
			const user = userEvent.setup();
			mockedApi.request.previewTaskHandoff.mockResolvedValue(options);
			renderModal();
			deliverPaneState("tmux", "%1");

			await user.click(await screen.findByTestId("spawn-agent-handoff"));
			expect(screen.getByText(/retelling of the Claude Code session so far \(12 turns\)/)).toBeInTheDocument();
			await user.click(screen.getByTestId("spawn-agent-submit"));

			await vi.waitFor(() => {
				expect(mockedApi.request.spawnAgentInTask).toHaveBeenCalledWith(expect.objectContaining({ handoff: true, handoffFromPaneId: "%1" }));
			});
			expect(mockedApi.request.spawnAgentInTask.mock.calls[0][0]).not.toHaveProperty("asMain");
		});

		async function openDev3Handoff(task?: Partial<Task>, activePane: string | null = null, served: typeof options = options) {
			const user = userEvent.setup();
			mockedApi.request.getAgents.mockResolvedValue([claudeAgent, DEV3_AGENT]);
			mockedApi.request.previewTaskHandoff.mockResolvedValue(served);
			renderModal(vi.fn(), task);
			deliverPaneState("tmux", activePane);
			await user.click(await screen.findByTestId("spawn-agent-handoff"));
			return user;
		}
		const pickHarness = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
			await user.click(screen.getByRole("combobox", { name: "Agent" }));
			await user.click(await screen.findByRole("option", { name }));
		};
		const submitChat = async (user: ReturnType<typeof userEvent.setup>) => {
			await user.click(screen.getByTestId("spawn-agent-submit"));
			await vi.waitFor(() => expect(mockedApi.request.addHarnessChat).toHaveBeenCalledOnce());
			return mockedApi.request.addHarnessChat.mock.calls[0][0];
		};

		it("sends neither choice for dev3 Agent when the boxes are not ticked", async () => {
			const user = await openDev3Handoff();
			await pickHarness(user, `${OWN_AGENT_NAME} ${OWN_AGENT_WHAT.en}`);
			const sent = await submitChat(user);
			expect(sent).not.toHaveProperty("asMain");
			expect(sent).not.toHaveProperty("closeSource");
		});
	});

	it("shows error when spawn fails", async () => {
		const user = userEvent.setup();
		mockedApi.request.spawnAgentInTask.mockRejectedValue(new Error("tmux error"));
		renderModal();

		await vi.waitFor(() => {
			expect(screen.getByTestId("spawn-agent-submit")).toBeEnabled();
		});

		await user.click(screen.getByTestId("spawn-agent-submit"));

		const alert = await vi.waitFor(() => screen.getByRole("alert"));
		expect(alert.textContent).toMatch(/tmux error/);
		// The failure must be reachable, not just visible.
		await vi.waitFor(() => expect(alert).toHaveFocus());
		// Cause unknown → the agent-install hint is the honest guess.
		expect(alert.textContent).toMatch(/Check the agent is installed/);
	});

	describe("Enter key", () => {
		it("spawns on Enter when no interactive control is focused", async () => {
			renderModal();
			// Wait until agents + globalSettings have loaded (Enter is gated on globalSettings).
			await vi.waitFor(() => {
				const agentBtn = document.getElementById("spawn-harness") as HTMLButtonElement;
				expect(agentBtn?.textContent?.trim()).toBe("Claude");
			});

			// Focus the dialog container (no control) then press Enter.
			(screen.getByRole("dialog") as HTMLElement).focus();
			await userEvent.keyboard("{Enter}");

			await vi.waitFor(() => {
				expect(mockedApi.request.spawnAgentInTask).toHaveBeenCalled();
			});
		});

		it("does not spawn on an Enter a control already handled", async () => {
			renderModal();
			await vi.waitFor(() => {
				const agentBtn = document.getElementById("spawn-harness") as HTMLButtonElement;
				expect(agentBtn?.textContent?.trim()).toBe("Claude");
			});
			(screen.getByRole("dialog") as HTMLElement).focus();
			pressHandledEnter();
			expect(mockedApi.request.spawnAgentInTask).not.toHaveBeenCalled();
		});
	});

	describe("agent not installed", () => {
		beforeEach(() => {
			mockedApi.request.checkAgentAvailability.mockResolvedValue([
				{ agentId: "builtin-claude", name: "Claude", baseCommand: "claude", installed: false, installCommand: "npm i -g claude" },
				{ agentId: "builtin-codex", name: "Codex", baseCommand: "codex", installed: true, resolvedPath: "/usr/local/bin/codex" },
			]);
		});

		it("does not spawn when clicked", async () => {
			const user = userEvent.setup();
			renderModal();

			const submit = await vi.waitFor(() => {
				const btn = screen.getByTestId("spawn-agent-submit");
				expect(btn).toHaveAttribute("aria-disabled", "true");
				return btn;
			});
			await user.click(submit);

			expect(mockedApi.request.spawnAgentInTask).not.toHaveBeenCalled();
		});
	});
});

describe("SpawnAgentModal — Migrate to dev3", () => {
	const preview = { newest: { source: "claude" as const, sessionId: "s1", turns: 12, toolCalls: 40, fidelity: "full" as const }, sources: [] };
	const coordinator = { ...baseTask, taskType: "coordinator" } as Task;
	const renderMigrate = (task: Task = coordinator, onClose = vi.fn()) => render(
		<I18nProvider>
			<SpawnAgentModal task={task} project={baseProject} onClose={onClose} migrate />
		</I18nProvider>,
	);

	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getAgents.mockResolvedValue([claudeAgent, DEV3_AGENT, codexAgent]);
		mockedApi.request.getGlobalSettings.mockResolvedValue(globalSettings);
		mockedApi.request.previewTaskHandoff.mockResolvedValue(preview);
		mockedApi.request.addHarnessChat.mockResolvedValue({ chatId: "qa-chat" });
	});

	it("migrates with an explicit Ask choice", async () => {
		const user = userEvent.setup();
		renderMigrate();
		await user.click(await screen.findByRole("combobox", { name: "Mode" }));
		await user.click(screen.getByRole("option", { name: "Ask before changes" }));
		await user.click(screen.getByRole("button", { name: `Migrate to ${OWN_AGENT_NAME}` }));
		await vi.waitFor(() => expect(mockedApi.request.addHarnessChat).toHaveBeenCalledWith(expect.objectContaining({
			configId: dev3ConfigId(DEV3_MODE_ASK_CHANGES, MODEL), migrate: true,
		})));
	});

	it("has no harness choice, proposes Bypass permissions for coordinators, and migrates with one click into a marked handoff", async () => {
		const user = userEvent.setup();
		const close = vi.fn();
		renderMigrate(coordinator, close);
		expect(await screen.findByRole("heading", { name: `Migrate to ${OWN_AGENT_NAME}` })).toBeInTheDocument();
		expect(await screen.findByRole("button", { name: "Model" })).toBeInTheDocument();
		expect(screen.getByRole("combobox", { name: "Mode" })).toHaveTextContent("Bypass permissions");
		expect(screen.queryByRole("combobox", { name: "Agent" })).toBeNull();
		const submit = await screen.findByRole("button", { name: `Migrate to ${OWN_AGENT_NAME}` });
		await vi.waitFor(() => expect(submit).toBeEnabled());
		await user.dblClick(submit);
		await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
		expect(mockedApi.request.addHarnessChat).toHaveBeenCalledOnce();
		expect(mockedApi.request.addHarnessChat).toHaveBeenCalledWith(expect.objectContaining({
			taskId: "t1", handoff: true, migrate: true, configId: dev3ConfigId(DEV3_MODE_NEVER_ASK, MODEL),
		}));
		expect(mockedApi.request.spawnAgentInTask).not.toHaveBeenCalled();
	});

	it("says there is nothing to migrate when no conversation can be read, and starts nothing", async () => {
		const user = userEvent.setup();
		mockedApi.request.previewTaskHandoff.mockResolvedValue(null);
		renderMigrate();
		expect(await screen.findByText(/nothing to migrate/)).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: `Migrate to ${OWN_AGENT_NAME}` }));
		expect(mockedApi.request.addHarnessChat).not.toHaveBeenCalled();
	});

	it("blocks a new chat without a signed-in dev3 account", async () => {
		const user = userEvent.setup();
		mockedApi.request.listHarnessAccounts.mockResolvedValue({ defaultId: null, accounts: [] });
		renderMigrate();
		const submit = await screen.findByRole("button", { name: `Migrate to ${OWN_AGENT_NAME}` });
		await vi.waitFor(() => expect(submit).toHaveAttribute("aria-disabled", "true"));
		await user.click(submit);
		expect(mockedApi.request.addHarnessChat).not.toHaveBeenCalled();
	});
});

