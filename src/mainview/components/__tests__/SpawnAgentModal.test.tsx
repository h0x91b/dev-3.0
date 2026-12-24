import { useState } from "react";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import SpawnAgentModal from "../SpawnAgentModal";
import { I18nProvider } from "../../i18n";
import { subscribeTaskTerminalFocus } from "../../terminal-focus-request";
import { subscribeTmuxWindowsChanged } from "../../terminal-window-nav";
import type { CodingAgent, GlobalSettings, Project, Task } from "../../../shared/types";
import type { TaskPaneState } from "../../../shared/task-panes";
import { PANE_STATE_EVENT } from "../../pane-state-bus";
import { DEV3_AGENT, DEV3_MODE_ASK_CHANGES, DEV3_MODE_NEVER_ASK } from "../../../shared/dev3-agent";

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

const globalSettings: GlobalSettings = {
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
				defaultId: "sample", accounts: [{ id: "sample", label: "Fixture", createdAt: 1, signIns: [{ type: "api_key", provider: "fake" }] }],
			}),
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

	it("renders the modal title and names the task it adds the agent to", async () => {
		renderModal();
		const heading = screen.getByRole("heading", { level: 2 });
		expect(heading).toBeInTheDocument();
		expect(screen.getByRole("dialog")).toHaveAttribute("aria-labelledby", heading.id);
		expect(screen.getByText("Test task")).toBeInTheDocument();
	});

	it("shows the Harness/Model/Mode picker after loading", async () => {
		renderModal();
		await vi.waitFor(() => {
			expect(screen.getByText("Harness")).toBeInTheDocument();
			expect(screen.getByText("Model")).toBeInTheDocument();
			expect(screen.getByText("Mode")).toBeInTheDocument();
		});
	});

	it("defaults to global default agent and config", async () => {
		renderModal();
		await vi.waitFor(() => {
			const agentBtn = document.getElementById("spawn-harness") as HTMLButtonElement;
			expect(agentBtn?.textContent?.trim()).toBe("Claude");
		});
		const configBtn = document.getElementById("spawn-mode") as HTMLButtonElement;
		expect(configBtn?.textContent?.trim()).toBe("Default");
	});

	it("has the task's windows re-read once the agent pane exists", async () => {
		const reread = vi.fn();
		const unsubscribe = subscribeTmuxWindowsChanged("t1", reread);
		renderModal(vi.fn());
		await vi.waitFor(() => expect(screen.getByTestId("spawn-agent-submit")).toBeEnabled());
		await userEvent.setup().click(screen.getByTestId("spawn-agent-submit"));
		await vi.waitFor(() => expect(reread).toHaveBeenCalled());
		unsubscribe();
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

		it("opens a native chat with a summary without splitting or promoting the source", async () => {
			const user = userEvent.setup();
			mockedApi.request.getAgents.mockResolvedValue([claudeAgent, DEV3_AGENT]);
			mockedApi.request.previewTaskHandoff.mockResolvedValue(preview);
			const close = vi.fn();
			renderModal(close);
			await user.click(await screen.findByRole("combobox", { name: "Harness" }));
			await user.click(await screen.findByText("dev3 Agent"));
			await user.click(await screen.findByTestId("spawn-agent-handoff"));
			expect(screen.getByText(/summarizes the Claude Code conversation/)).toBeInTheDocument();
			expect(screen.queryByTestId("spawn-agent-close-source")).toBeNull();
			await user.click(screen.getByTestId("spawn-agent-submit"));
			await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
			expect(mockedApi.request.addHarnessChat).toHaveBeenCalledWith(expect.objectContaining({
				taskId: "t1", projectId: "p1", handoff: true, configId: DEV3_AGENT.defaultConfigId,
			}));
			expect(mockedApi.request.addHarnessChat.mock.calls[0][0]).not.toHaveProperty("closeSource");
			expect(mockedApi.request.spawnAgentInTask).not.toHaveBeenCalled();
		});

		it("offers nothing when this task has no conversation to retell", async () => {
			mockedApi.request.previewTaskHandoff.mockResolvedValue(null);
			renderModal();

			await vi.waitFor(() => expect(screen.getByTestId("spawn-agent-submit")).toBeEnabled());
			expect(screen.queryByTestId("spawn-agent-handoff")).toBeNull();
		});

		it("describes what would be handed over, and stays off until asked", async () => {
			mockedApi.request.previewTaskHandoff.mockResolvedValue(preview);
			renderModal();

			const box = await screen.findByTestId("spawn-agent-handoff");
			expect(box).not.toBeChecked();
			expect(screen.getByText(/retelling of the Claude Code session so far \(12 turns\)/)).toBeInTheDocument();
			// The constraint the user must not misread: this is not a resume.
			expect(screen.getByText(/Agents cannot resume each other/)).toBeInTheDocument();
		});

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

		it("shows an empty, optional follow-up prompt as soon as the handoff is ticked", async () => {
			const user = userEvent.setup();
			mockedApi.request.previewTaskHandoff.mockResolvedValue(preview);
			renderModal();

			const box = await screen.findByTestId("spawn-agent-handoff");
			expect(screen.queryByTestId("spawn-agent-instruction")).toBeNull();
			await user.click(box);

			const field = screen.getByLabelText("Follow-up prompt");
			expect(field).toHaveValue("");
			expect(field).toHaveAttribute("placeholder", expect.stringMatching(/^Optional/));
			expect(field).toHaveAccessibleDescription(/Leave empty to just continue/);
		});

		it("sends exactly today's payload when the instruction is left empty", async () => {
			const user = userEvent.setup();
			mockedApi.request.previewTaskHandoff.mockResolvedValue(preview);
			renderModal();

			await user.click(await screen.findByTestId("spawn-agent-handoff"));
			await user.type(screen.getByTestId("spawn-agent-instruction"), "   ");
			await user.click(screen.getByTestId("spawn-agent-submit"));

			await vi.waitFor(() => {
				expect(mockedApi.request.spawnAgentInTask).toHaveBeenCalledWith({
					taskId: "t1",
					projectId: "p1",
					agentId: "builtin-claude",
					configId: "claude-default",
					handoff: true,
					focus: true,
				});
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

		it("keeps the instruction when an implicit Enter launches from outside the field", async () => {
			const user = userEvent.setup();
			mockedApi.request.previewTaskHandoff.mockResolvedValue(preview);
			renderModal();

			await user.click(await screen.findByTestId("spawn-agent-handoff"));
			await user.type(screen.getByTestId("spawn-agent-instruction"), "Review the security");
			(document.activeElement as HTMLElement).blur();
			await user.keyboard("{Enter}");

			await vi.waitFor(() => {
				expect(mockedApi.request.spawnAgentInTask).toHaveBeenCalledWith(expect.objectContaining({ handoff: true, prompt: "Review the security" }));
			});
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

		it("asks for the pane state itself, so the choices show with no terminal control on screen", async () => {
			mockedApi.request.previewTaskHandoff.mockResolvedValue(options);
			mockedApi.request.taskPaneState.mockResolvedValueOnce({ backend: "tmux", panes: [], activePaneId: null, zoomedPaneId: null, layout: null, layoutPreset: null, capabilities: [] });
			renderModal();
			await userEvent.setup().click(await screen.findByTestId("spawn-agent-handoff"));
			expect(await screen.findByTestId("spawn-agent-as-main")).toBeInTheDocument();
			expect(screen.getByTestId("spawn-agent-close-source")).toBeInTheDocument();
		});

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

		it("follows the focused agent even when the pane state answers after the handoff scan", async () => {
			const user = userEvent.setup();
			mockedApi.request.previewTaskHandoff.mockResolvedValue(options);
			renderModal();

			await user.click(await screen.findByTestId("spawn-agent-handoff"));
			deliverPaneState("tmux", "%1");
			expect(screen.getByText(/retelling of the Claude Code session so far \(12 turns\)/)).toBeInTheDocument();
			await user.click(screen.getByTestId("spawn-agent-submit"));

			await vi.waitFor(() => {
				expect(mockedApi.request.spawnAgentInTask).toHaveBeenCalledWith(expect.objectContaining({ handoff: true, handoffFromPaneId: "%1" }));
			});
		});

		it("asks to take over as main only when the box is ticked", async () => {
			const user = userEvent.setup();
			mockedApi.request.previewTaskHandoff.mockResolvedValue(options);
			renderModal();
			deliverPaneState("tmux");

			await user.click(await screen.findByTestId("spawn-agent-handoff"));
			await user.click(screen.getByTestId("spawn-agent-as-main"));
			await user.click(screen.getByTestId("spawn-agent-submit"));

			await vi.waitFor(() => {
				expect(mockedApi.request.spawnAgentInTask).toHaveBeenCalledWith(expect.objectContaining({ handoffFromPaneId: "%4", asMain: true }));
			});
		});

		it("locks the takeover on when the agent being closed is the main agent", async () => {
			const user = userEvent.setup();
			mockedApi.request.previewTaskHandoff.mockResolvedValue(options);
			renderModal();
			deliverPaneState("tmux", "%1");

			await user.click(await screen.findByTestId("spawn-agent-handoff"));
			await user.click(screen.getByTestId("spawn-agent-close-source"));
			const asMain = screen.getByTestId("spawn-agent-as-main");
			expect(asMain).toBeChecked();
			expect(asMain).toBeDisabled();
			await user.click(screen.getByTestId("spawn-agent-submit"));

			await vi.waitFor(() => {
				expect(mockedApi.request.spawnAgentInTask).toHaveBeenCalledWith(expect.objectContaining({ handoffFromPaneId: "%1", closeSource: true }));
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
			await user.click(screen.getByRole("combobox", { name: "Harness" }));
			await user.click(await screen.findByRole("option", { name }));
		};
		const submitChat = async (user: ReturnType<typeof userEvent.setup>) => {
			await user.click(screen.getByTestId("spawn-agent-submit"));
			await vi.waitFor(() => expect(mockedApi.request.addHarnessChat).toHaveBeenCalledOnce());
			return mockedApi.request.addHarnessChat.mock.calls[0][0];
		};

		it("sends neither choice for dev3 Agent when the boxes are not ticked", async () => {
			const user = await openDev3Handoff();
			await pickHarness(user, "dev3 Agent");
			const sent = await submitChat(user);
			expect(sent).not.toHaveProperty("asMain");
			expect(sent).not.toHaveProperty("closeSource");
		});

		it("keeps the ticked choices across the harness change and sends them to the dev3 chat", async () => {
			const user = await openDev3Handoff();
			await user.click(screen.getByTestId("spawn-agent-as-main"));
			await user.click(screen.getByTestId("spawn-agent-close-source"));
			await pickHarness(user, "dev3 Agent");
			expect(screen.getByTestId("spawn-agent-as-main")).toBeChecked();
			expect(screen.getByTestId("spawn-agent-close-source")).toBeChecked();
			expect(screen.getByText("Once the summary is ready, task messages go to this chat and it continues the work.")).toBeInTheDocument();
			expect(screen.getByText("Once the summary is ready, it finishes its current turn, then quits. Its conversation stays saved.")).toBeInTheDocument();
			expect(screen.getByText("Sent once, instead of the automatic continuation, when the chat becomes primary.")).toBeInTheDocument();
			await pickHarness(user, "Claude");
			expect(screen.getByTestId("spawn-agent-close-source")).toBeChecked();
			await pickHarness(user, "dev3 Agent");
			expect(await submitChat(user)).toMatchObject({ handoff: true, asMain: true, closeSource: true, handoffFromPaneId: "%4" });
		});

		it("names the source pane it closes even when the user never picked one", async () => {
			const user = userEvent.setup();
			mockedApi.request.getAgents.mockResolvedValue([claudeAgent, DEV3_AGENT]);
			mockedApi.request.previewTaskHandoff.mockResolvedValue({ newest: mainPreview, sources: [options.sources[0]] });
			renderModal();
			deliverPaneState("tmux");
			await user.click(await screen.findByTestId("spawn-agent-handoff"));
			await pickHarness(user, "dev3 Agent");
			await user.click(screen.getByTestId("spawn-agent-close-source"));
			expect(screen.getByTestId("spawn-agent-as-main")).toBeChecked();
			expect(screen.getByTestId("spawn-agent-as-main")).toBeDisabled();
			const sent = await submitChat(user);
			expect(sent).toMatchObject({ handoffFromPaneId: "%1", closeSource: true });
			expect(sent).not.toHaveProperty("asMain");
		});

		it.each(["Claude", "dev3 Agent"])("does not force the role while a chat is primary, for %s", async (harness) => {
			// The host calls no terminal pane main while a chat is primary.
			const served = { ...options, sources: options.sources.map((source) => ({ ...source, main: false })) };
			const user = await openDev3Handoff({ primaryChatId: "chat-1" }, "%1", served);
			await pickHarness(user, harness);
			await user.click(screen.getByTestId("spawn-agent-close-source"));
			expect(screen.getByTestId("spawn-agent-as-main")).not.toBeChecked();
			expect(screen.getByTestId("spawn-agent-as-main")).toBeEnabled();
			await user.click(screen.getByTestId("spawn-agent-submit"));
			const launch = harness === "Claude" ? mockedApi.request.spawnAgentInTask : mockedApi.request.addHarnessChat;
			await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());
			expect(launch.mock.calls[0][0]).toMatchObject({ closeSource: true, handoffFromPaneId: "%1" });
			expect(launch.mock.calls[0][0]).not.toHaveProperty("asMain");
		});

		it.each(["Claude", "dev3 Agent"])("offers no close when the conversation belongs to no running agent, for %s", async (harness) => {
			const user = userEvent.setup();
			mockedApi.request.getAgents.mockResolvedValue([claudeAgent, DEV3_AGENT]);
			mockedApi.request.previewTaskHandoff.mockResolvedValue({ newest: { ...extraPreview, sessionId: "gone" }, sources: [options.sources[0]] });
			renderModal();
			deliverPaneState("tmux");
			await user.click(await screen.findByTestId("spawn-agent-handoff"));
			await pickHarness(user, harness);
			expect(screen.queryByTestId("spawn-agent-close-source")).toBeNull();
			await user.click(screen.getByTestId("spawn-agent-as-main"));
			await user.click(screen.getByTestId("spawn-agent-submit"));
			const launch = harness === "Claude" ? mockedApi.request.spawnAgentInTask : mockedApi.request.addHarnessChat;
			await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());
			expect(launch.mock.calls[0][0]).toMatchObject({ asMain: true });
			expect(launch.mock.calls[0][0]).not.toHaveProperty("closeSource");
		});

		it.each(["Claude", "dev3 Agent"])("sends both choices when the user ticked both, for %s", async (harness) => {
			const user = await openDev3Handoff(undefined, "%1");
			await pickHarness(user, harness);
			await user.click(screen.getByTestId("spawn-agent-as-main"));
			await user.click(screen.getByTestId("spawn-agent-close-source"));
			expect(screen.getByTestId("spawn-agent-as-main")).toBeDisabled();
			await user.click(screen.getByTestId("spawn-agent-submit"));
			const launch = harness === "Claude" ? mockedApi.request.spawnAgentInTask : mockedApi.request.addHarnessChat;
			await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());
			expect(launch.mock.calls[0][0]).toMatchObject({ handoffFromPaneId: "%1", asMain: true, closeSource: true });
		});

		it("offers no takeover controls on the native terminal backend", async () => {
			const user = userEvent.setup();
			mockedApi.request.previewTaskHandoff.mockResolvedValue(options);
			renderModal();
			deliverPaneState("native");

			await user.click(await screen.findByTestId("spawn-agent-handoff"));
			expect(screen.queryByTestId("spawn-agent-as-main")).toBeNull();
			expect(screen.queryByTestId("spawn-agent-close-source")).toBeNull();
			expect(screen.queryByLabelText("Hand off from")).toBeNull();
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

	// The Windows failure (Seq 1544) was a shell dev3 could not resolve; telling
	// the user to check the agent's installation sent them after the wrong thing.
	it("blames the shell, not the agent, when the shell could not be resolved", async () => {
		const user = userEvent.setup();
		mockedApi.request.spawnAgentInTask.mockRejectedValue(
			new Error("Failed to spawn agent: splitView failed: requested shell executable not found: /bin/bash"),
		);
		renderModal();

		await vi.waitFor(() => {
			expect(screen.getByTestId("spawn-agent-submit")).toBeEnabled();
		});
		await user.click(screen.getByTestId("spawn-agent-submit"));

		const alert = await vi.waitFor(() => screen.getByRole("alert"));
		expect(alert.textContent).toMatch(/could not resolve a shell/);
		expect(alert.textContent).not.toMatch(/Check the agent is installed/);
	});

	it("closes on Escape", async () => {
		const onClose = vi.fn();
		renderModal(onClose);
		await userEvent.keyboard("{Escape}");
		expect(onClose).toHaveBeenCalled();
	});

	it("closes on backdrop click", async () => {
		const user = userEvent.setup();
		const onClose = vi.fn();
		renderModal(onClose);

		const backdrop = screen.getByRole("heading", { level: 2 }).closest(".fixed");
		if (backdrop) await user.click(backdrop);

		expect(onClose).toHaveBeenCalled();
	});

	it("ignores stale defaultConfigId that belongs to a removed agent", async () => {
		// defaultAgentId points to a deleted agent, defaultConfigId belongs to it
		mockedApi.request.getGlobalSettings.mockResolvedValue({
			defaultAgentId: "deleted-agent",
			defaultConfigId: "deleted-config",
			taskSortOrder: "oldest-first",
			updateChannel: "stable",
		});
		renderModal();

		await vi.waitFor(() => {
			const agentBtn = document.getElementById("spawn-harness") as HTMLButtonElement;
			// Falls back to first agent (Claude)
			expect(agentBtn?.textContent?.trim()).toBe("Claude");
		});

		const configBtn = document.getElementById("spawn-mode") as HTMLButtonElement;
		// Should NOT show blank — should fall back to Claude's defaultConfigId
		expect(configBtn?.textContent?.trim()).toBe("Default");
	});

	it("never falls back to dev3, even when it is served first and the default is gone (review-2583 W1)", async () => {
		mockedApi.request.getAgents.mockResolvedValue([DEV3_AGENT, ...agents]);
		mockedApi.request.getGlobalSettings.mockResolvedValue({ ...globalSettings, defaultAgentId: "deleted-agent" });
		renderModal();
		await vi.waitFor(() => {
			const agentBtn = document.getElementById("spawn-harness") as HTMLButtonElement;
			expect(agentBtn?.textContent?.trim()).toBe("Claude");
		});
	});

	it("joins a dev3 task beside dev3 Agent: no dev3 harness, no handoff, and says the task stays open", async () => {
		const user = userEvent.setup();
		mockedApi.request.getAgents.mockResolvedValue([DEV3_AGENT, ...agents]);
		mockedApi.request.spawnAgentInTask.mockResolvedValue({ handoff: null, main: false, closingSource: null } as never);
		render(
			<I18nProvider>
				<SpawnAgentModal task={{ ...baseTask, agentId: "builtin-dev3", configId: "dev3-never-ask" }} project={baseProject} onClose={vi.fn()} />
			</I18nProvider>,
		);
		expect(await screen.findByTestId("spawn-agent-joins-dev3")).toHaveTextContent("dev3 Agent, which stays primary");
		await vi.waitFor(() => expect((document.getElementById("spawn-harness") as HTMLButtonElement).textContent?.trim()).toBe("Claude"));
		await user.click(document.getElementById("spawn-harness")!);
		expect(screen.getByText("Codex")).toBeInTheDocument();
		expect(screen.queryByText("dev3 Agent")).toBeNull();
		await user.click(screen.getByText("Codex").closest("button")!);
		expect(mockedApi.request.previewTaskHandoff).not.toHaveBeenCalled();
		await vi.waitFor(() => expect(screen.getByTestId("spawn-agent-submit")).toBeEnabled());
		await user.click(screen.getByTestId("spawn-agent-submit"));
		await vi.waitFor(() => expect(mockedApi.request.spawnAgentInTask).toHaveBeenCalledWith({
			taskId: "t1", projectId: "p1", agentId: "builtin-codex", configId: "codex-default", handoff: false, focus: true,
		}));
	});

	it("switches agent and resets config", async () => {
		const user = userEvent.setup();
		renderModal();

		await vi.waitFor(() => {
			expect(document.getElementById("spawn-harness")).toBeInTheDocument();
		});

		const agentBtn = document.getElementById("spawn-harness") as HTMLButtonElement;
		await user.click(agentBtn);
		const codexEl = screen.getByText("Codex");
		const codexOption = codexEl.closest("button") ?? codexEl;
		await user.click(codexOption);

		const configBtn = document.getElementById("spawn-mode") as HTMLButtonElement;
		expect(configBtn?.textContent?.trim()).toBe("Default");
	});

	describe("Enter key", () => {
		// Same class of bug as LaunchVariantsModal: the agent/config pickers render
		// as <button>, so Enter while one is focused must NOT spawn an agent.
		it("does not spawn when the agent Select button is focused", async () => {
			renderModal();
			await vi.waitFor(() => {
				expect(document.getElementById("spawn-harness")).toBeInTheDocument();
			});

			(document.getElementById("spawn-harness") as HTMLButtonElement).focus();
			await userEvent.keyboard("{Enter}");

			expect(mockedApi.request.spawnAgentInTask).not.toHaveBeenCalled();
		});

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

		it("does not spawn on Enter while Connect a provider is open over it", async () => {
			const user = userEvent.setup();
			renderModal();
			await vi.waitFor(() => {
				const agentBtn = document.getElementById("spawn-harness") as HTMLButtonElement;
				expect(agentBtn?.textContent?.trim()).toBe("Claude");
			});
			await user.click(screen.getByRole("button", { name: "Model" }));
			await user.click(screen.getByRole("option", { name: "+ Connect a provider…" }));
			await screen.findByRole("heading", { name: "Connect a provider" });
			await user.keyboard("{Enter}");
			expect(mockedApi.request.spawnAgentInTask).not.toHaveBeenCalled();
		});

		it("does not spawn on Cmd/Ctrl/Shift+Enter", async () => {
			renderModal();
			await vi.waitFor(() => {
				expect(screen.getByTestId("spawn-agent-submit")).toBeEnabled();
			});

			await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
			await userEvent.keyboard("{Control>}{Enter}{/Control}");
			await userEvent.keyboard("{Shift>}{Enter}{/Shift}");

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

		it("keeps the primary focusable and points it at the reason", async () => {
			renderModal();

			const submit = await vi.waitFor(() => {
				const btn = screen.getByTestId("spawn-agent-submit");
				expect(btn).toHaveAttribute("aria-disabled", "true");
				return btn;
			});
			// Focusable, so a keyboard user actually hears the reason.
			expect(submit).not.toBeDisabled();

			const describedBy = submit.getAttribute("aria-describedby");
			expect(describedBy).toBeTruthy();
			const reason = document.getElementById(describedBy as string);
			expect(reason?.textContent).toMatch(/Claude/);
			expect(reason?.textContent).toContain("npm i -g claude");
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

	describe("focus trap", () => {
		it("moves focus into the dialog on open", async () => {
			renderModal();
			const dialog = await screen.findByRole("dialog");
			expect(dialog.contains(document.activeElement)).toBe(true);
		});

		it("keeps Tab inside the dialog", async () => {
			const user = userEvent.setup();
			renderModal();
			const dialog = await screen.findByRole("dialog");
			await vi.waitFor(() => {
				expect(document.getElementById("spawn-harness")).toBeInTheDocument();
			});

			const outside = document.createElement("button");
			document.body.appendChild(outside);
			for (let i = 0; i < 8; i++) {
				await user.tab();
				expect(dialog.contains(document.activeElement)).toBe(true);
				expect(document.activeElement).not.toBe(outside);
			}
			document.body.removeChild(outside);
		});
	});

	// The whole point of "+ Agent": the keystroke after it is the agent's prompt,
	// so the keyboard has to end up in the terminal and not back on the trigger.
	describe("handing the keyboard to the spawned agent", () => {
		beforeEach(() => {
			// Earlier cases leave implementations behind (clearAllMocks keeps them):
			// a rejecting spawn and an uninstalled agent both block the success path.
			mockedApi.request.spawnAgentInTask.mockResolvedValue({ paneId: "%9", backend: "tmux", agentId: null, configId: null, handoff: null, main: false, closingSource: null });
			mockedApi.request.checkAgentAvailability.mockResolvedValue([
				{ agentId: "builtin-claude", name: "Claude", baseCommand: "claude", installed: true, resolvedPath: "/usr/local/bin/claude" },
			]);
		});

		/** Opens the dialog by CLICKING the trigger, so it is the element focus would return to. */
		async function openFromTrigger(user: ReturnType<typeof userEvent.setup>) {
			function Harness() {
				const [open, setOpen] = useState(false);
				return (
					<>
						<button data-testid="trigger" onClick={() => setOpen(true)}>+ Agent</button>
						{open && <SpawnAgentModal task={baseTask} project={baseProject} onClose={() => setOpen(false)} />}
					</>
				);
			}
			render(<I18nProvider><Harness /></I18nProvider>);
			const trigger = screen.getByTestId("trigger");
			await user.click(trigger);
			return trigger;
		}

		it("asks the task terminal for the keyboard after a successful spawn", async () => {
			const user = userEvent.setup();
			const seen: string[] = [];
			const stop = subscribeTaskTerminalFocus("t1", () => seen.push("t1"));
			renderModal();

			await vi.waitFor(() => expect(screen.getByTestId("spawn-agent-submit")).toBeEnabled());
			await user.click(screen.getByTestId("spawn-agent-submit"));

			await vi.waitFor(() => expect(seen).toEqual(["t1"]));
			stop();
		});

		it("does not pull focus back to the + Agent button", async () => {
			const user = userEvent.setup();
			const trigger = await openFromTrigger(user);

			await vi.waitFor(() => expect(screen.getByTestId("spawn-agent-submit")).toBeEnabled());
			await user.click(screen.getByTestId("spawn-agent-submit"));

			await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
			expect(trigger).not.toHaveFocus();
		});

		it("still returns focus to the trigger when the dialog is cancelled", async () => {
			const user = userEvent.setup();
			const trigger = await openFromTrigger(user);

			await vi.waitFor(() => expect(screen.getByTestId("spawn-agent-submit")).toBeEnabled());
			await user.keyboard("{Escape}");

			await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
			expect(trigger).toHaveFocus();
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

	it("leaves an ordinary migration on Ask", async () => {
		renderMigrate(baseTask);
		expect(await screen.findByRole("combobox", { name: "Mode" })).toHaveTextContent("Ask before changes");
	});

	it.each([
		{ ...baseTask, foreignCode: true }, { ...baseTask, taskType: "pr-review" }, { ...coordinator, foreignCode: true },
	] as Task[])("starts a review's migration in Bypass permissions, or in the Ask saved in Settings ($taskType)", async (task) => {
		const { unmount } = renderMigrate(task);
		expect(await screen.findByRole("combobox", { name: "Mode" })).toHaveTextContent("Bypass permissions");
		unmount();
		mockedApi.request.getGlobalSettings.mockResolvedValue({ ...globalSettings, defaultLaunchAgentId: DEV3_AGENT.id, defaultLaunchConfigId: DEV3_MODE_ASK_CHANGES });
		renderMigrate(task);
		await vi.waitFor(() => expect(screen.getByRole("combobox", { name: "Mode" })).toHaveTextContent("Ask before changes"));
	});

	it("migrates with an explicit Ask choice", async () => {
		const user = userEvent.setup();
		renderMigrate();
		await user.click(await screen.findByRole("combobox", { name: "Mode" }));
		await user.click(screen.getByRole("option", { name: "Ask before changes" }));
		await user.click(screen.getByRole("button", { name: "Migrate to dev3 Agent" }));
		await vi.waitFor(() => expect(mockedApi.request.addHarnessChat).toHaveBeenCalledWith(expect.objectContaining({
			configId: DEV3_MODE_ASK_CHANGES, migrate: true,
		})));
	});

	it("has no harness choice, proposes Bypass permissions for coordinators, and migrates with one click into a marked handoff", async () => {
		const user = userEvent.setup();
		const close = vi.fn();
		renderMigrate(coordinator, close);
		expect(await screen.findByRole("heading", { name: "Migrate to dev3 Agent" })).toBeInTheDocument();
		expect(await screen.findByRole("button", { name: "Model" })).toBeInTheDocument();
		expect(screen.getByRole("combobox", { name: "Mode" })).toHaveTextContent("Bypass permissions");
		expect(screen.queryByRole("combobox", { name: "Harness" })).toBeNull();
		const submit = await screen.findByRole("button", { name: "Migrate to dev3 Agent" });
		await vi.waitFor(() => expect(submit).toBeEnabled());
		await user.dblClick(submit);
		await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
		expect(mockedApi.request.addHarnessChat).toHaveBeenCalledOnce();
		expect(mockedApi.request.addHarnessChat).toHaveBeenCalledWith(expect.objectContaining({
			taskId: "t1", handoff: true, migrate: true, configId: DEV3_MODE_NEVER_ASK,
		}));
		expect(mockedApi.request.spawnAgentInTask).not.toHaveBeenCalled();
	});

	it("always migrates into a new chat, even when the task already has dev3 chats", async () => {
		const user = userEvent.setup();
		const task = { ...coordinator, harnessChats: [
			{ id: "c1", configId: DEV3_MODE_ASK_CHANGES, handoff: { state: "ready" } },
			{ id: "c2", configId: DEV3_MODE_ASK_CHANGES, handoff: { state: "preparing" } },
		] } as Task;
		renderMigrate(task);
		expect(await screen.findByText(/new chat with a summary of the Claude Code conversation/)).toBeInTheDocument();
		expect(screen.getByText(/terminal agent keeps running until you stop it/)).toBeInTheDocument();
		expect(screen.queryAllByRole("radio")).toHaveLength(0);
		const submit = screen.getByRole("button", { name: "Migrate to dev3 Agent" });
		await vi.waitFor(() => expect(submit).toBeEnabled());
		await user.click(submit);
		await vi.waitFor(() => expect(mockedApi.request.addHarnessChat).toHaveBeenCalledWith(expect.objectContaining({ handoff: true, migrate: true })));
		expect(mockedApi.request.setPrimaryChat).not.toHaveBeenCalled();
	});

	it("offers no takeover controls on tmux with live sources, and sends neither choice", async () => {
		const user = userEvent.setup();
		mockedApi.request.previewTaskHandoff.mockResolvedValue({ newest: preview.newest, sources: [{ paneId: "%1", main: true, agent: "Claude / Default", preview: preview.newest }] });
		renderMigrate();
		deliverPaneState("tmux", "%1");
		expect(await screen.findByTestId("spawn-agent-instruction")).toBeInTheDocument();
		expect(screen.queryByTestId("spawn-agent-as-main")).toBeNull();
		expect(screen.queryByTestId("spawn-agent-close-source")).toBeNull();
		await user.click(screen.getByRole("button", { name: "Migrate to dev3 Agent" }));
		await vi.waitFor(() => expect(mockedApi.request.addHarnessChat).toHaveBeenCalledOnce());
		expect(mockedApi.request.addHarnessChat.mock.calls[0][0]).not.toHaveProperty("asMain");
		expect(mockedApi.request.addHarnessChat.mock.calls[0][0]).not.toHaveProperty("closeSource");
	});

	it("says there is nothing to migrate when no conversation can be read, and starts nothing", async () => {
		const user = userEvent.setup();
		mockedApi.request.previewTaskHandoff.mockResolvedValue(null);
		renderMigrate();
		expect(await screen.findByText(/nothing to migrate/)).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Migrate to dev3 Agent" }));
		expect(mockedApi.request.addHarnessChat).not.toHaveBeenCalled();
	});

	it("keeps the dialog open with the reason when the migration is refused", async () => {
		const user = userEvent.setup();
		const close = vi.fn();
		mockedApi.request.addHarnessChat.mockRejectedValue(new Error("A dev3 chat is already primary."));
		renderMigrate(coordinator, close);
		const submit = await screen.findByRole("button", { name: "Migrate to dev3 Agent" });
		await vi.waitFor(() => expect(submit).toBeEnabled());
		await user.click(submit);
		expect(await screen.findByRole("alert")).toHaveTextContent("Unable to migrate to dev3 Agent: A dev3 chat is already primary.Nothing changed.");
		expect(screen.queryByText(/agent is installed/)).toBeNull();
		expect(close).not.toHaveBeenCalled();
	});

	it("blocks a new chat without a signed-in dev3 account", async () => {
		const user = userEvent.setup();
		mockedApi.request.listHarnessAccounts.mockResolvedValue({ defaultId: null, accounts: [] });
		renderMigrate();
		const submit = await screen.findByRole("button", { name: "Migrate to dev3 Agent" });
		await vi.waitFor(() => expect(submit).toHaveAttribute("aria-disabled", "true"));
		await user.click(submit);
		expect(mockedApi.request.addHarnessChat).not.toHaveBeenCalled();
	});
});

