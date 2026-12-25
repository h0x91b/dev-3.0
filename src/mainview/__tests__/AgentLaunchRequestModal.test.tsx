import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import type { AgentLaunchRequest, CodingAgent, GlobalSettings } from "../../shared/types";
import { I18nProvider } from "../i18n";
import { setSensitiveProjectIds } from "../sensitive-projects";
import { setStreamerMode } from "../streamer-mode";

// Only the fields the modal's default-resolution reads; the picker is stubbed.
const AGENTS = [
	{
		id: "builtin-claude",
		name: "Claude",
		command: "claude",
		defaultConfigId: "claude-auto",
		configurations: [
			{ id: "claude-auto", name: "Opus · auto", model: "claude-opus-4-8", permissionMode: "auto" },
			{ id: "claude-plan", name: "Opus · plan", model: "claude-opus-4-8", permissionMode: "plan" },
		],
	},
] as unknown as CodingAgent[];

const SETTINGS = { defaultAgentId: "builtin-claude", defaultConfigId: "claude-auto", favorites: [] } as unknown as GlobalSettings;

vi.mock("../rpc", () => ({
	api: {
		request: {
			getAgents: vi.fn(() => Promise.resolve(AGENTS)),
			getUnsavedWork: vi.fn(() => Promise.resolve({})),
			getGlobalSettings: vi.fn(() => Promise.resolve(SETTINGS)),
			checkAgentAvailability: vi.fn(() => Promise.resolve([
				{ agentId: "builtin-claude", installed: true },
			])),
			updateGlobalSettings: vi.fn(() => Promise.resolve(SETTINGS)),
			// Reached by the picker's account pill; a missing method throws
			// synchronously inside its effect and tears the whole tree down.
			listAgentAccounts: vi.fn(() => Promise.resolve({ agents: [] })),
			getAgentRateLimits: vi.fn(() => Promise.resolve(null)),
			updateAgentLaunchChoice: vi.fn(() => Promise.resolve(undefined)),
			// The dialog reports itself on screen so the bun side restarts the
			// countdown; it answers with the deadline the timer will really use.
			markAgentRequestShown: vi.fn(() => Promise.resolve({ autoApproveAt: null })),
			// Cancels the bun-side timer once the user takes the dialog over.
			holdAgentLaunchAutoApprove: vi.fn(() => Promise.resolve(undefined)),
			// Reached by MemoryPressureBanner, which scales its forecast with the
			// variant count; null = no pressure, so the banner renders nothing.
			getSystemMemory: vi.fn(() => Promise.resolve(null)),
			setTaskPriority: vi.fn(() => Promise.resolve([])),
			resolveTaskPrRef: vi.fn(() => Promise.resolve({ kind: "task", taskId: "task-1", projectId: "proj-1", projectName: "dev-3.0", seq: 7, title: "Fix the parser", status: "todo" })),
		},
	},
}));

// The Provider→Model→Mode cascade is a shared launch-surface component with its
// own coverage; stub it so these tests assert the dialog's contract (who asked,
// which task, what the answer carries) instead of re-testing the picker.
let pickerHooks: {
	onChange?: (next: { agentId: string | null; configId: string | null }) => void;
	onAccountChange?: (accountId: string | null | undefined) => void;
	onThinkingLevelChange?: (level: string | null | undefined) => void;
	taskThinkingLevel?: string | null;
} = {};
vi.mock("../components/AgentConfigPicker", () => ({
	default: (props: {
		onChange?: (next: { agentId: string | null; configId: string | null }) => void;
		onAccountChange?: (accountId: string | null | undefined) => void;
		onThinkingLevelChange?: (level: string | null | undefined) => void;
		taskThinkingLevel?: string | null;
	}) => {
		pickerHooks = { onChange: props.onChange, onAccountChange: props.onAccountChange, onThinkingLevelChange: props.onThinkingLevelChange, taskThinkingLevel: props.taskThinkingLevel };
		return <div data-testid="agent-config-picker" />;
	},
}));

// The account pill has its own suite; this stub shows the value and offers one pick.
const dev3Blocked = vi.hoisted(() => ({ value: false, rows: [] as unknown[] }));
vi.mock("../harness/use-dev3-launch", () => ({
	useDev3LaunchBlocked: (rows: unknown[]) => {
		dev3Blocked.rows = rows;
		return dev3Blocked.value;
	},
}));
vi.mock("../components/AgentAccountIndicator", () => ({
	default: ({ value, onSelect, allowAuto }: { value?: string | null; onSelect?: (id: string | null) => void; allowAuto?: boolean }) => (
		<button type="button" data-testid="account-pill" data-allow-auto={String(allowAuto)} onClick={() => onSelect?.("acct-2")}>
			{value === undefined ? "default" : value === null ? "system" : value}
		</button>
	),
}));

import AgentLaunchRequestModal from "../components/AgentLaunchRequestModal";
import { api } from "../rpc";
import { RPC_STATUS_EVENT } from "../diagnostics";

import { setDialogKeyboardGuardClock } from "../utils/dialog-keyboard-guard";

/** The asker line; its `#3` is a link, so the text spans elements. */
const askedByTask3 = (_: string, el: Element | null) => el?.tagName === "P" && /Asked by task #3/.test(el.textContent ?? "");

function makeRequest(overrides?: Partial<AgentLaunchRequest>): AgentLaunchRequest {
	return {
		requestId: "req-1",
		taskId: "task-1",
		projectId: "proj-1",
		taskTitle: "Fix the parser",
		targetStatus: "in-progress",
		scratch: false,
		requesterSeq: 3,
		requesterTitle: "Asking task",
		defaultPriority: "P2",
		canAddVariants: true,
		autoApproveAt: null,
		subject: {
			seqLabel: "7",
			projectName: "dev-3.0",
			priority: "P2",
			labels: [],
			overview: "Parser drops trailing commas",
		},
		...overrides,
	};
}

function renderModal(request = makeRequest()) {
	const onRespond = vi.fn();
	const { unmount } = render(
		<I18nProvider>
			<AgentLaunchRequestModal request={request} onRespond={onRespond} />
		</I18nProvider>,
	);
	return { onRespond, unmount };
}

describe("AgentLaunchRequestModal", () => {
	beforeEach(() => vi.clearAllMocks());

	it("opens the task to launch from its title behind the dialog, without answering", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal();
		await user.click(await screen.findByRole("button", { name: "Open task: Fix the parser" }));
		expect(api.request.resolveTaskPrRef).toHaveBeenCalledWith({ ref: "seq:7", contextProjectId: "proj-1", taskId: "task-1" });
		expect(onRespond).not.toHaveBeenCalled();
		expect(screen.getByRole("button", { name: "Open task: Fix the parser" })).toBeInTheDocument();
	});

	it("lets an extra-agent request re-prioritise the running task in place, outside the answer", async () => {
		const user = userEvent.setup();
		const spawn = { choice: { agentId: "builtin-claude", configId: "claude-plan", accountId: null }, prompt: "Review this task", handoff: false };
		const { onRespond } = renderModal(makeRequest({ defaultPriority: "P4", spawn }));
		await user.click(await screen.findByRole("button", { name: /^Priority P2/ }));
		await user.click(screen.getByRole("menuitemradio", { name: /P0/ }));
		expect(api.request.setTaskPriority).toHaveBeenCalledWith({ taskId: "task-1", projectId: "proj-1", priority: "P0" });
		expect(screen.getByRole("button", { name: /^Priority P0/ })).toBeInTheDocument();
		expect(onRespond).not.toHaveBeenCalled();
	});

	it("shows an extra-agent request without variants", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal(makeRequest({ spawn: { choice: { agentId: "builtin-claude", configId: "claude-plan", accountId: null }, prompt: "Review this task", handoff: true } }));
		expect(await screen.findByRole("heading", { name: "Agent wants to add an agent to this task" })).toBeInTheDocument();
		expect(screen.getByText("Review this task")).toBeInTheDocument();
		expect(screen.queryByTestId("agent-launch-add-variant")).not.toBeInTheDocument();
		const accept = screen.getByTestId("agent-launch-accept");
		await waitFor(() => expect(accept).toBeEnabled());
		await user.click(accept);
		expect(onRespond).toHaveBeenCalledWith(true, { variants: [{ agentId: "builtin-claude", configId: "claude-plan", accountId: null }] });
	});

	it("names the separate tab an extra agent will open in", async () => {
		const choice = { agentId: "builtin-claude", configId: "claude-plan", accountId: null };
		renderModal(makeRequest({ spawn: { choice, prompt: "Review this task", handoff: false, window: "Agents" } }));
		expect(await screen.findByText("Opens in a separate tab: Agents")).toBeInTheDocument();
	});

	it("says a terminal agent joining a dev3 task opens beside dev3 Agent, which stays primary", async () => {
		const choice = { agentId: "builtin-claude", configId: "claude-plan", accountId: null };
		renderModal(makeRequest({ spawn: { choice, prompt: "Review this task", handoff: false, joinsDev3: true } }));
		expect(await screen.findByText("Opens in a terminal tab beside dev3 Agent, which stays primary.")).toBeInTheDocument();
	});

	it("shows no tab line for a plain split", async () => {
		renderModal(makeRequest({ spawn: { choice: { agentId: "builtin-claude", configId: "claude-plan", accountId: null }, prompt: "Review this task", handoff: false } }));
		await screen.findByRole("heading", { name: "Agent wants to add an agent to this task" });
		expect(screen.queryByText(/Opens in a separate tab/)).not.toBeInTheDocument();
		expect(screen.queryByText(/beside dev3 Agent/)).not.toBeInTheDocument();
	});

	it("shows a resume request as the saved panes, with no agent choice, and answers without one", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal(makeRequest({
			canAddVariants: false,
			resume: { panes: [
				{ agentId: "builtin-claude", configId: "claude-plan", sessionId: "1160218f-85f5-4a45-8032-ced3af5a532b", agentCmd: "claude", accountId: "acct-1" },
				{ agentId: "builtin-claude", configId: "claude-auto", sessionId: null, agentCmd: "claude" },
			] },
		}));
		expect(await screen.findByRole("heading", { name: "Agent wants to resume this task's saved session" })).toBeInTheDocument();
		await waitFor(() => expect(screen.getByText("· Opus · plan")).toBeInTheDocument());
		expect(screen.getByText("Conversation 1160218f")).toBeInTheDocument();
		expect(screen.getByText("No saved conversation id — the agent opens its latest")).toBeInTheDocument();
		expect(screen.queryByTestId("agent-config-picker")).not.toBeInTheDocument();
		expect(screen.queryByTestId("agent-launch-add-variant")).not.toBeInTheDocument();
		const accept = screen.getByTestId("agent-launch-accept");
		expect(accept).toHaveTextContent("Resume");
		await waitFor(() => expect(accept).toBeEnabled());
		await user.click(accept);
		expect(onRespond).toHaveBeenCalledWith(true, undefined);
		expect(api.request.updateAgentLaunchChoice).not.toHaveBeenCalled();
	});

	const claudeResume = (extra: Partial<NonNullable<AgentLaunchRequest["resume"]>> = {}) => makeRequest({
		canAddVariants: false,
		resume: { panes: [{ agentId: "builtin-claude", configId: "claude-plan", sessionId: "s1", agentCmd: "claude", accountId: "acct-1" }], ...extra },
	});

	it("offers the Claude account of a resume, without Auto, preselected to the saved one", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal(claudeResume());
		const pill = await screen.findByTestId("account-pill");
		expect(pill).toHaveTextContent("acct-1");
		expect(screen.getByText(/Claude panes can move to another account below/)).toBeInTheDocument();
		expect(pill).toHaveAttribute("data-allow-auto", "false");
		await user.click(pill);
		expect(pill).toHaveTextContent("acct-2");
		const accept = screen.getByTestId("agent-launch-accept");
		await waitFor(() => expect(accept).toBeEnabled());
		await user.click(accept);
		expect(onRespond).toHaveBeenCalledWith(true, { variants: [], resumeAccountId: "acct-2" });
	});

	it("preselects the account the asking agent requested and answers with it", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal(claudeResume({ accountId: null }));
		expect(await screen.findByTestId("account-pill")).toHaveTextContent("system");
		const accept = screen.getByTestId("agent-launch-accept");
		await waitFor(() => expect(accept).toBeEnabled());
		await user.click(accept);
		expect(onRespond).toHaveBeenCalledWith(true, { variants: [], resumeAccountId: null });
	});

	it("lets a resume through when the agent list never loads, keeping the saved account and saying why", async () => {
		// A remote socket that drops mid-request rejects both reads; the dialog must not wait forever.
		vi.mocked(api.request.getAgents).mockRejectedValueOnce(new Error("RPC connection closed (code 1006)"));
		vi.mocked(api.request.getGlobalSettings).mockRejectedValueOnce(new Error("RPC connection closed (code 1006)"));
		const user = userEvent.setup();
		const { onRespond } = renderModal(claudeResume());
		const accept = await screen.findByTestId("agent-launch-accept");
		await waitFor(() => expect(accept).toBeEnabled());
		expect(await screen.findByTestId("agent-launch-load-failed")).toHaveTextContent("Couldn’t load the account list");
		expect(screen.queryByTestId("account-pill")).not.toBeInTheDocument();
		await user.click(accept);
		expect(onRespond).toHaveBeenCalledWith(true, undefined);
	});

	it("retries a failed agent list when the connection comes back", async () => {
		vi.mocked(api.request.getAgents).mockRejectedValueOnce(new Error("RPC connection closed (code 1006)"));
		renderModal();
		expect(await screen.findByTestId("agent-launch-load-failed")).toBeInTheDocument();
		const accept = screen.getByTestId("agent-launch-accept");
		expect(accept).toBeDisabled();
		window.dispatchEvent(new CustomEvent(RPC_STATUS_EVENT, { detail: { state: "connected" } }));
		await waitFor(() => expect(accept).toBeEnabled());
		expect(screen.queryByTestId("agent-launch-load-failed")).not.toBeInTheDocument();
		expect(screen.getByTestId("agent-config-picker")).toBeInTheDocument();
	});

	it("names the requested account, not the saved one, when the list fails for a resume that asked for one", async () => {
		vi.mocked(api.request.getAgents).mockRejectedValueOnce(new Error("RPC connection closed (code 1006)"));
		const user = userEvent.setup();
		const { onRespond } = renderModal(claudeResume({ accountId: "acct-OTHER" }));
		expect(await screen.findByTestId("agent-launch-load-failed")).toHaveTextContent("Resume uses the account this request asked for");
		expect(screen.queryByText(/saved account/)).not.toBeInTheDocument();
		// No picker renders below, so the note above must not promise one.
		expect(screen.queryByText(/can move to another account below/)).not.toBeInTheDocument();
		await user.click(screen.getByTestId("agent-launch-accept"));
		expect(onRespond).toHaveBeenCalledWith(true, { variants: [], resumeAccountId: "acct-OTHER" });
	});

	it("recovers a failed launch through Retry without waiting for a reconnect", async () => {
		vi.mocked(api.request.getGlobalSettings).mockRejectedValueOnce(new Error("handler threw"));
		const user = userEvent.setup();
		renderModal();
		expect(await screen.findByTestId("agent-launch-load-failed")).toHaveTextContent("Couldn’t load the agent list.");
		const accept = screen.getByTestId("agent-launch-accept");
		expect(accept).toBeDisabled();
		await user.click(screen.getByTestId("agent-launch-load-retry"));
		await waitFor(() => expect(accept).toBeEnabled());
		expect(screen.queryByTestId("agent-launch-load-failed")).not.toBeInTheDocument();
	});

	it("enables a session action while its reads are still pending", async () => {
		vi.mocked(api.request.getAgents).mockReturnValueOnce(new Promise(() => {}));
		vi.mocked(api.request.getGlobalSettings).mockReturnValueOnce(new Promise(() => {}));
		renderModal(makeRequest({ canAddVariants: false, sessionAction: { kind: "hibernate", paneCount: 1 } }));
		expect(await screen.findByTestId("agent-launch-accept")).toBeEnabled();
	});

	it("retries agent availability with the load when only that read failed", async () => {
		vi.mocked(api.request.checkAgentAvailability).mockRejectedValueOnce(new Error("RPC connection closed (code 1006)"));
		renderModal();
		const accept = screen.getByTestId("agent-launch-accept");
		await waitFor(() => expect(accept).toBeEnabled());
		expect(api.request.checkAgentAvailability).toHaveBeenCalledTimes(1);
		window.dispatchEvent(new CustomEvent(RPC_STATUS_EVENT, { detail: { state: "connected" } }));
		await waitFor(() => expect(api.request.checkAgentAvailability).toHaveBeenCalledTimes(2));
		// Agents already landed, so only the missing read goes out again.
		expect(api.request.getAgents).toHaveBeenCalledTimes(1);
	});

	it("stops retrying once the dialog is gone", async () => {
		vi.mocked(api.request.getAgents).mockRejectedValueOnce(new Error("RPC connection closed (code 1006)"));
		const { unmount } = renderModal();
		expect(await screen.findByTestId("agent-launch-load-failed")).toBeInTheDocument();
		unmount();
		window.dispatchEvent(new CustomEvent(RPC_STATUS_EVENT, { detail: { state: "connected" } }));
		expect(api.request.getAgents).toHaveBeenCalledTimes(1);
	});

	it("offers no account for a resume with no Claude pane", async () => {
		renderModal(makeRequest({
			canAddVariants: false,
			resume: { panes: [{ agentId: "builtin-claude", configId: "claude-plan", sessionId: "s1", agentCmd: "codex" }] },
		}));
		expect(await screen.findByRole("heading", { name: "Agent wants to resume this task's saved session" })).toBeInTheDocument();
		expect(screen.queryByTestId("account-pill")).not.toBeInTheDocument();
		expect(screen.getByText("Reopens the saved conversations, each with its own agent, preset and account.")).toBeInTheDocument();
	});

	it("shows a hibernate request with what survives, no agent choice, and its own countdown", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal(makeRequest({
			canAddVariants: false,
			autoApproveAt: Date.now() + 5 * 60_000,
			sessionAction: { kind: "hibernate", paneCount: 2 },
		}));
		expect(await screen.findByRole("heading", { name: "Agent wants to hibernate this task" })).toBeInTheDocument();
		const body = screen.getByTestId("agent-launch-session-action");
		expect(body).toHaveTextContent("the terminal scrollback is not");
		expect(body).toHaveTextContent("This task is running 2 agents");
		expect(screen.getByTestId("agent-launch-countdown")).toHaveTextContent(/Hibernates on its own in (5:00|4:59)/);
		expect(screen.queryByTestId("agent-config-picker")).not.toBeInTheDocument();
		expect(screen.queryByTestId("agent-launch-add-variant")).not.toBeInTheDocument();
		const accept = screen.getByTestId("agent-launch-accept");
		expect(accept).toHaveTextContent("Hibernate");
		await waitFor(() => expect(accept).toBeEnabled());
		await user.click(accept);
		expect(onRespond).toHaveBeenCalledWith(true, undefined);
	});

	it("shows the agent's reason as plain text", async () => {
		const reason = "Weekly limit hit on this account.\n<b>move</b> **off** it";
		renderModal(makeRequest({ canAddVariants: false, sessionAction: { kind: "hibernate", paneCount: 1 }, reason: { text: reason } }));
		const note = await screen.findByTestId("approval-reason");
		expect(note).toHaveTextContent("Agent's reason");
		expect(note.querySelector("blockquote")?.textContent).toBe(reason);
		expect(note.querySelector("b, strong")).toBeNull();
	});

	it("shows no reason block when the agent gave none", async () => {
		renderModal(makeRequest({ canAddVariants: false, sessionAction: { kind: "hibernate", paneCount: 1 } }));
		await screen.findByRole("heading", { name: "Agent wants to hibernate this task" });
		expect(screen.queryByTestId("approval-reason")).not.toBeInTheDocument();
	});

	it("says which task of a one-at-a-time bulk start this is, next to the agent's reason", async () => {
		renderModal(makeRequest({ queuePosition: { index: 1, size: 4 }, reason: { text: "Triage picked these" } }));
		expect(await screen.findByTestId("agent-launch-queue-position")).toHaveTextContent("Task 2 of 4 in this request");
		expect(screen.getByTestId("approval-reason")).toHaveTextContent("Triage picked these");
	});

	it("says which task of a one-at-a-time bulk wake this is, on the resume and plain-shell dialogs", async () => {
		const resume = renderModal(makeRequest({
			canAddVariants: false, queuePosition: { index: 0, size: 2 },
			resume: { panes: [{ agentId: "builtin-claude", configId: "claude-auto", sessionId: null, agentCmd: "claude" }] },
		}));
		await screen.findByRole("heading", { name: "Agent wants to resume this task's saved session" });
		expect(screen.getByTestId("agent-launch-queue-position")).toHaveTextContent("Task 1 of 2 in this request");
		resume.unmount();

		renderModal(makeRequest({ canAddVariants: false, sessionAction: { kind: "wake-shell" }, queuePosition: { index: 1, size: 2 } }));
		await screen.findByRole("heading", { name: "Agent wants to wake this task with a plain shell" });
		expect(screen.getByTestId("agent-launch-queue-position")).toHaveTextContent("Task 2 of 2 in this request");
	});

	it("shows no queue position for a single start", async () => {
		renderModal(makeRequest());
		await screen.findByRole("heading");
		expect(screen.queryByTestId("agent-launch-queue-position")).not.toBeInTheDocument();
	});

	it("shows a plain-shell wake request", async () => {
		renderModal(makeRequest({ canAddVariants: false, sessionAction: { kind: "wake-shell" } }));
		expect(await screen.findByRole("heading", { name: "Agent wants to wake this task with a plain shell" })).toBeInTheDocument();
		expect(screen.getByTestId("agent-launch-session-action")).toHaveTextContent("no agent");
		expect(screen.getByTestId("agent-launch-accept")).toHaveTextContent("Wake with a plain shell");
	});

	it("shows a dev3 task's wake and hibernate without promising a terminal", async () => {
		const { unmount } = renderModal(makeRequest({ canAddVariants: false, autoApproveAt: Date.now() + 5 * 60_000, sessionAction: { kind: "wake-dev3" } }));
		expect(await screen.findByRole("heading", { name: "Agent wants to wake this task" })).toBeInTheDocument();
		expect(screen.getByTestId("agent-launch-session-action")).toHaveTextContent("answers the messages that waited");
		expect(screen.getByTestId("agent-launch-countdown")).toHaveTextContent(/Wakes on its own in/);
		expect(screen.getByTestId("agent-launch-accept")).toHaveTextContent(/^Wake$/);
		unmount();
		renderModal(makeRequest({ canAddVariants: false, sessionAction: { kind: "hibernate", paneCount: 1, dev3: true } }));
		await screen.findByRole("heading", { name: "Agent wants to hibernate this task" });
		const body = screen.getByTestId("agent-launch-session-action");
		expect(body).toHaveTextContent("messages from other agents wait until you wake it or write to it");
		expect(body).not.toHaveTextContent("terminal");
	});

	it("names what still runs in the user's terminal when an agent asks to hibernate a dev3 task", async () => {
		vi.mocked(api.request.getUnsavedWork).mockResolvedValueOnce({ terminalCommands: ["bun test --watch"] } as never);
		renderModal(makeRequest({ canAddVariants: false, sessionAction: { kind: "hibernate", paneCount: 1, dev3: true } }));
		expect(await screen.findByText(/Your terminal closes too\. Still running in it: bun test --watch\./)).toBeInTheDocument();
		expect(api.request.getUnsavedWork).toHaveBeenLastCalledWith({ taskId: "task-1", projectId: "proj-1", terminalOnly: true });
	});

	it("shows a close-extra-agent request that names the agent and keeps the conversation", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal(makeRequest({
			canAddVariants: false,
			autoApproveAt: Date.now() + 5 * 60_000,
			sessionAction: { kind: "close-agent", paneId: "%7", agentLabel: "Codex / High" },
		}));
		expect(await screen.findByRole("heading", { name: "Agent wants to close an extra agent" })).toBeInTheDocument();
		const body = screen.getByTestId("agent-launch-session-action");
		expect(body).toHaveTextContent("Codex / High (pane %7)");
		expect(body).toHaveTextContent("The task and its main agent keep running");
		expect(body).toHaveTextContent("stays saved on disk");
		expect(screen.getByTestId("agent-launch-countdown")).toHaveTextContent(/Closes on its own in (5:00|4:59)/);
		expect(screen.queryByTestId("agent-config-picker")).not.toBeInTheDocument();
		const accept = screen.getByTestId("agent-launch-accept");
		expect(accept).toHaveTextContent("Close agent");
		await waitFor(() => expect(accept).toBeEnabled());
		await user.click(accept);
		expect(onRespond).toHaveBeenCalledWith(true, undefined);
	});

	it("names the asking task and the task to be launched", async () => {
		renderModal();

		expect(await screen.findByText(askedByTask3)).toBeInTheDocument();
		expect(screen.getByText("Fix the parser")).toBeInTheDocument();
		expect(screen.getByText("Parser drops trailing commas")).toBeInTheDocument();
		// Identity row: which board this task lives on.
		expect(screen.getByText("#7")).toBeInTheDocument();
		expect(screen.getByText("dev-3.0")).toBeInTheDocument();
	});

	it("links the asking task's number and title only when its board is known", async () => {
		const { unmount } = renderModal(makeRequest({ requesterProjectId: "asker-board" }));
		const line = await screen.findByText(askedByTask3);
		expect(line.querySelector("[data-task-seq-link='3']:not([data-task-title-link])")).toHaveTextContent("#3");
		// The asker's title opens it too, the same way.
		expect(line.querySelector("[data-task-seq-link='3'][data-task-title-link]")).toHaveTextContent("Asking task");
		unmount();

		// No board: `#3` on the target's board is a different task, so it stays plain text.
		renderModal(makeRequest({ requesterProjectId: undefined }));
		expect((await screen.findByText(askedByTask3)).querySelector("[data-task-seq-link]")).toBeNull();
		expect(screen.getByText(askedByTask3)).toHaveTextContent("Asked by task #3 — Asking task");
	});

	it("names an external sender instead of a task when one asked", async () => {
		renderModal(makeRequest({
			requesterSeq: 0,
			requesterTitle: "OpenClaw main (home)",
			requesterSender: { senderId: "openclaw:home:main", label: "OpenClaw main (home)" },
		}));
		expect(await screen.findByText("Asked by external sender OpenClaw main (home) (openclaw:home:main)")).toBeInTheDocument();
		expect(screen.queryByText(/Asked by task #/)).not.toBeInTheDocument();
	});

	it("marks the dialog as an AI-agent request", async () => {
		renderModal();
		expect(await screen.findByText(/AI agent request/i)).toBeInTheDocument();
	});

	it("autofocuses Decline so muscle memory cannot rubber-stamp the launch", async () => {
		renderModal();
		await waitFor(() => expect(screen.getByRole("button", { name: "Decline" })).toHaveFocus());
	});

	it("answers with the picked agent and config on Launch", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal();

		const launch = await screen.findByTestId("agent-launch-accept");
		await waitFor(() => expect(launch).toBeEnabled());
		await user.click(launch);

		expect(onRespond).toHaveBeenCalledWith(true, {
			variants: [{ agentId: "builtin-claude", configId: "claude-auto" }],
			priority: "P2",
		});
	});

	it("starts on the requester's suggested agent/config instead of the global default (issue #1911)", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal(makeRequest({ suggested: { agentId: "builtin-claude", configId: "claude-plan" } }));

		const launch = await screen.findByTestId("agent-launch-accept");
		await waitFor(() => expect(launch).toBeEnabled());
		await user.click(launch);

		expect(onRespond).toHaveBeenCalledWith(true, {
			variants: [{ agentId: "builtin-claude", configId: "claude-plan" }],
			priority: "P2",
		});
	});

	it("falls back to the global default when the suggested agent no longer exists", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal(makeRequest({ suggested: { agentId: "gone-agent", configId: "gone-config" } }));

		const launch = await screen.findByTestId("agent-launch-accept");
		await waitFor(() => expect(launch).toBeEnabled());
		await user.click(launch);

		expect(onRespond).toHaveBeenCalledWith(true, {
			variants: [{ agentId: "builtin-claude", configId: "claude-auto" }],
			priority: "P2",
		});
	});

	it("answers with a refusal on Decline, carrying no launch choice", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal();

		await user.click(await screen.findByRole("button", { name: "Decline" }));

		expect(onRespond).toHaveBeenCalledWith(false);
	});

	// A blocked CLI is waiting on this answer, and the dialog can arrive while the
	// user is clicking somewhere else entirely. Dismissing it as a decline threw
	// away launches the user never even read.
	it("stays open on a click outside, leaving the request unanswered", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal();

		const backdrop = (await screen.findByRole("dialog")).parentElement!;
		await user.click(backdrop);

		expect(screen.getByRole("dialog")).toBeInTheDocument();
		expect(onRespond).not.toHaveBeenCalled();
	});

	it("keeps focus on Decline when the click outside lands", async () => {
		const user = userEvent.setup();
		renderModal();

		const decline = await screen.findByRole("button", { name: "Decline" });
		await waitFor(() => expect(decline).toHaveFocus());
		await user.click((await screen.findByRole("dialog")).parentElement!);

		expect(decline).toHaveFocus();
	});

	it("stays open when a drag starts outside and is released inside", async () => {
		const { onRespond } = renderModal();

		const dialog = await screen.findByRole("dialog");
		const backdrop = dialog.parentElement!;
		fireEvent.mouseDown(backdrop);
		fireEvent.mouseUp(dialog);
		fireEvent.click(dialog);

		expect(screen.getByRole("dialog")).toBeInTheDocument();
		expect(onRespond).not.toHaveBeenCalled();
	});

	it("stays open when a drag starts inside and is released outside", async () => {
		const { onRespond } = renderModal();

		const dialog = await screen.findByRole("dialog");
		const backdrop = dialog.parentElement!;
		fireEvent.mouseDown(dialog);
		fireEvent.mouseUp(backdrop);
		fireEvent.click(backdrop);

		expect(screen.getByRole("dialog")).toBeInTheDocument();
		expect(onRespond).not.toHaveBeenCalled();
	});

	it("seeds the priority picker with the priority the launch would use", async () => {
		// The requester's band when the target never had one of its own (#1496).
		renderModal(makeRequest({ defaultPriority: "P0", subject: { ...makeRequest().subject, priority: "P3" } }));

		expect(await screen.findByRole("button", { name: /^Priority P0/ })).toBeInTheDocument();
	});

	it("launches with the priority the user picked instead of the default", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal(makeRequest({ defaultPriority: "P3" }));

		await user.click(await screen.findByRole("button", { name: /^Priority P3/ }));
		await user.click(await screen.findByRole("menuitemradio", { name: /P1/ }));

		// Kept for a dialog drawn again, deadline or not.
		expect(api.request.updateAgentLaunchChoice).toHaveBeenLastCalledWith({ requestId: "req-1", launch: expect.objectContaining({ priority: "P1" }) });

		const launch = await screen.findByTestId("agent-launch-accept");
		await waitFor(() => expect(launch).toBeEnabled());
		await user.click(launch);

		expect(onRespond).toHaveBeenCalledWith(true, expect.objectContaining({ priority: "P1" }));
	});

	it("opens again on the draft the user left, without agents that are gone", async () => {
		const pinned = { agentId: "builtin-dev3", configId: "dev3-ask-changes|model=anthropic/claude-opus-5-6", accountId: "acct-2", harnessThinkingLevel: "high" as const };
		vi.mocked(api.request.getAgents).mockResolvedValueOnce([...AGENTS, { id: "builtin-dev3", name: "dev3", baseCommand: "", configurations: [] }] as never);
		const { onRespond } = renderModal(makeRequest({ draft: { variants: [pinned, { agentId: "gone", configId: "x" }], priority: "P0" } }));
		expect(await screen.findByRole("button", { name: /^Priority P0/ })).toBeInTheDocument();
		await waitFor(() => expect(dev3Blocked.rows).toEqual([pinned]));
		await userEvent.setup().click(screen.getByTestId("agent-launch-accept"));
		expect(onRespond).toHaveBeenCalledWith(true, { variants: [pinned], priority: "P0" });
	});

	it("mirrors a priority change to the pending request so an auto-approval uses it", async () => {
		const user = userEvent.setup();
		renderModal(makeRequest({ defaultPriority: "P3", autoApproveAt: Date.now() + 5 * 60_000 }));

		await user.click(await screen.findByRole("button", { name: /^Priority P3/ }));
		await user.click(await screen.findByRole("menuitemradio", { name: /P0/ }));

		expect(api.request.updateAgentLaunchChoice).toHaveBeenCalledWith({
			requestId: "req-1",
			launch: expect.objectContaining({ priority: "P0" }),
		});
	});

	it("closes the priority picker on Escape without declining the launch", async () => {
		// The dialog's own Esc handler mounts first; only the overlay-layer stack
		// keeps it from throwing away the whole request (utils/overlay-layers.ts).
		const user = userEvent.setup();
		const { onRespond } = renderModal();

		await user.click(await screen.findByRole("button", { name: /^Priority P2/ }));
		await screen.findByRole("menu");
		await user.keyboard("{Escape}");

		expect(screen.queryByRole("menu")).toBeNull();
		expect(onRespond).not.toHaveBeenCalled();
	});

	it("says a scratch task starts with no prompt", async () => {
		renderModal(makeRequest({ scratch: true, taskTitle: "Scratch — 14:32" }));

		expect(await screen.findByText(/Agent wants a scratch task/)).toBeInTheDocument();
		expect(screen.getByText(/Starts with no prompt/)).toBeInTheDocument();
	});
});

describe("AgentLaunchRequestModal — auto-approve countdown", () => {
	// These assert on call counts, and the module-level mocks are shared.
	beforeEach(() => vi.clearAllMocks());

	it("says when the launch will happen on its own", async () => {
		renderModal(makeRequest({ autoApproveAt: Date.now() + 5 * 60_000 }));

		const countdown = await screen.findByTestId("agent-launch-countdown");
		// Rendered from the deadline, so a backgrounded window cannot drift.
		expect(countdown).toHaveTextContent(/Starts on its own in 5:00|Starts on its own in 4:59/);
	});

	it("shows nothing when auto-approval is off", async () => {
		renderModal(makeRequest({ autoApproveAt: null }));

		await screen.findByText(askedByTask3);
		expect(screen.queryByTestId("agent-launch-countdown")).toBeNull();
	});

	it("keeps counting down while nobody touches the dialog", async () => {
		renderModal(makeRequest({ autoApproveAt: Date.now() + 5 * 60_000 }));

		// Mount, autofocus and the picker's own effects are not user activity.
		await screen.findByTestId("agent-launch-countdown");
		await waitFor(() => expect(screen.getByTestId("agent-launch-accept")).toBeEnabled());
		expect(api.request.holdAgentLaunchAutoApprove).not.toHaveBeenCalled();
	});

	it("stops the countdown for good on the first click inside the dialog", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal(makeRequest({ autoApproveAt: Date.now() + 5 * 60_000 }));

		await user.click(await screen.findByText("Fix the parser"));

		// The timer that launches lives in bun — hiding the countdown is not enough.
		expect(api.request.holdAgentLaunchAutoApprove).toHaveBeenCalledWith({ requestId: "req-1" });
		expect(screen.queryByTestId("agent-launch-countdown")).toBeNull();
		expect(await screen.findByTestId("agent-launch-held")).toHaveTextContent("Waiting for your answer");
		expect(onRespond).not.toHaveBeenCalled();
	});

	it("stops the countdown on a key press too", async () => {
		const user = userEvent.setup();
		renderModal(makeRequest({ autoApproveAt: Date.now() + 5 * 60_000 }));

		await waitFor(() => expect(screen.getByRole("button", { name: "Decline" })).toHaveFocus());
		await user.keyboard("{Tab}");

		expect(api.request.holdAgentLaunchAutoApprove).toHaveBeenCalledWith({ requestId: "req-1" });
		expect(screen.queryByTestId("agent-launch-countdown")).toBeNull();
	});

	// seq 2165: the request lands while the user types elsewhere. Their next keys
	// must neither decline nor launch, yet still hold the countdown.
	it("keys typed right after it appears answer nothing but hold the countdown", async () => {
		setDialogKeyboardGuardClock(() => 1_000);
		try {
			const user = userEvent.setup();
			const { onRespond } = renderModal(makeRequest({ autoApproveAt: Date.now() + 5 * 60_000 }));
			await waitFor(() => expect(screen.getByRole("button", { name: "Decline" })).toHaveFocus());
			await user.keyboard(" {Enter}{Escape}{Tab}{Enter}");
			expect(onRespond).not.toHaveBeenCalled();
			expect(api.request.holdAgentLaunchAutoApprove).toHaveBeenCalledWith({ requestId: "req-1" });
		} finally {
			setDialogKeyboardGuardClock(null);
		}
	});

	it("asks the bun side to hold only once, however much the user clicks", async () => {
		const user = userEvent.setup();
		renderModal(makeRequest({ autoApproveAt: Date.now() + 5 * 60_000 }));

		const title = await screen.findByText("Fix the parser");
		await user.click(title);
		await user.click(title);
		await user.click(await screen.findByTestId("agent-launch-add-variant"));

		expect(api.request.holdAgentLaunchAutoApprove).toHaveBeenCalledTimes(1);
	});

	it("does not let a late deadline from markAgentRequestShown revive a held countdown", async () => {
		// The re-arm answer can land after the user has already taken over: the
		// dialog reports itself on screen on mount, and the reply is a round trip.
		let land!: (value: { autoApproveAt: number | null }) => void;
		vi.mocked(api.request.markAgentRequestShown).mockReturnValueOnce(
			new Promise((resolve) => { land = resolve; }),
		);
		const user = userEvent.setup();
		renderModal(makeRequest({ autoApproveAt: Date.now() + 5 * 60_000 }));

		await user.click(await screen.findByText("Fix the parser"));
		land({ autoApproveAt: Date.now() + 5 * 60_000 });

		await screen.findByTestId("agent-launch-held");
		expect(screen.queryByTestId("agent-launch-countdown")).toBeNull();
	});

	it("stops its countdown when another window takes the request over", async () => {
		renderModal(makeRequest({ autoApproveAt: Date.now() + 5 * 60_000 }));
		await screen.findByTestId("agent-launch-countdown");

		window.dispatchEvent(new CustomEvent("rpc:agentLaunchAutoApproveHeld", { detail: { requestId: "req-1" } }));

		await waitFor(() => expect(screen.queryByTestId("agent-launch-countdown")).toBeNull());
		expect(screen.getByTestId("agent-launch-held")).toBeInTheDocument();
	});

	it("ignores a hold that belongs to another request", async () => {
		renderModal(makeRequest({ autoApproveAt: Date.now() + 5 * 60_000 }));
		await screen.findByTestId("agent-launch-countdown");

		window.dispatchEvent(new CustomEvent("rpc:agentLaunchAutoApproveHeld", { detail: { requestId: "req-other" } }));

		expect(screen.getByTestId("agent-launch-countdown")).toBeInTheDocument();
	});

	it("still launches on the button after a hold", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal(makeRequest({ autoApproveAt: Date.now() + 5 * 60_000 }));

		await user.click(await screen.findByText("Fix the parser"));
		const launch = screen.getByTestId("agent-launch-accept");
		await waitFor(() => expect(launch).toBeEnabled());
		await user.click(launch);

		expect(onRespond).toHaveBeenCalledWith(true, expect.objectContaining({ priority: "P2" }));
	});

	it("declines on the Decline button after a hold", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal(makeRequest({ autoApproveAt: Date.now() + 5 * 60_000 }));

		await user.click(await screen.findByText("Fix the parser"));
		await user.click(screen.getByRole("button", { name: "Decline" }));

		expect(onRespond).toHaveBeenCalledWith(false);
	});
});

describe("AgentLaunchRequestModal — variants", () => {
	it("approves ONE task when the user never touches the variant control", async () => {
		// The whole point of the default: someone who just wants to say yes must
		// not end up with three worktrees.
		const user = userEvent.setup();
		const { onRespond } = renderModal();

		const launch = await screen.findByTestId("agent-launch-accept");
		await waitFor(() => expect(launch).toBeEnabled());
		expect(launch).toHaveTextContent("Launch");
		expect(screen.queryByLabelText("Variant 1")).toBeNull();
		await user.click(launch);

		expect(onRespond).toHaveBeenCalledWith(true, expect.objectContaining({
			variants: [{ agentId: "builtin-claude", configId: "claude-auto" }],
		}));
	});

	it("hands back one variant per row the user added, and says so on the button", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal();

		const add = await screen.findByTestId("agent-launch-add-variant");
		await user.click(add);
		await user.click(add);

		// Numbered rows only appear once there is more than one to tell apart.
		expect(await screen.findByLabelText("Variant 1")).toBeInTheDocument();
		expect(screen.getByLabelText("Variant 3")).toBeInTheDocument();

		const launch = screen.getByTestId("agent-launch-accept");
		expect(launch).toHaveTextContent("Launch 3 variants");
		await user.click(launch);

		expect(onRespond).toHaveBeenCalledWith(true, expect.objectContaining({
			variants: [
				{ agentId: "builtin-claude", configId: "claude-auto" },
				{ agentId: "builtin-claude", configId: "claude-auto" },
				{ agentId: "builtin-claude", configId: "claude-auto" },
			],
		}));
	});

	it("drops a row again on Remove, back to a single unnumbered launch", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal();

		await user.click(await screen.findByTestId("agent-launch-add-variant"));
		const removes = await screen.findAllByRole("button", { name: "Remove" });
		await user.click(removes[1]!);

		expect(screen.queryByLabelText("Variant 1")).toBeNull();
		await user.click(screen.getByTestId("agent-launch-accept"));

		expect(onRespond).toHaveBeenCalledWith(true, expect.objectContaining({
			variants: [{ agentId: "builtin-claude", configId: "claude-auto" }],
		}));
	});

	it("offers no variant control when the target cannot be spawned as a group", async () => {
		// A task that is already running, or already in a variant group, has
		// nothing for spawnVariants to branch from — so the affordance is absent
		// rather than failing on approval.
		renderModal(makeRequest({ canAddVariants: false }));

		await waitFor(() => expect(screen.getByTestId("agent-launch-accept")).toBeEnabled());
		expect(screen.queryByTestId("agent-launch-add-variant")).toBeNull();
	});

	it("mirrors an added variant to the pending request so an auto-approval uses it", async () => {
		const user = userEvent.setup();
		renderModal(makeRequest({ autoApproveAt: Date.now() + 5 * 60_000 }));

		await user.click(await screen.findByTestId("agent-launch-add-variant"));

		expect(api.request.updateAgentLaunchChoice).toHaveBeenCalledWith({
			requestId: "req-1",
			launch: expect.objectContaining({ variants: [expect.anything(), expect.anything()] }),
		});
	});

	it("blurs the subject card for a task on a sensitive board in streamer mode", async () => {
		setStreamerMode(true);
		setSensitiveProjectIds(["proj-1"], true);
		try {
			renderModal();
			expect((await screen.findByText("Fix the parser")).className).toContain("streamer-private");
			expect(screen.getByText("Parser drops trailing commas").className).toContain("streamer-private");
		} finally {
			setStreamerMode(false);
			setSensitiveProjectIds([], true);
		}
	});

	it("clears the previous harness's account when switching harnesses in a single tick (Claude → Codex and Codex → Claude)", async () => {
		const { act } = await import("@testing-library/react");
		const user = userEvent.setup();
		const cases = [
			{
				initial: { agentId: "builtin-claude", configId: "claude-auto" },
				oldAccount: "b3cc59f4-d5b7-46c0-98d6-a3ea71ae1d53",
				next: { agentId: "builtin-codex", configId: "codex-astra" },
			},
			{
				initial: { agentId: "builtin-codex", configId: "codex-astra" },
				oldAccount: "codex-acct-1",
				next: { agentId: "builtin-claude", configId: "claude-auto" },
			},
		];
		for (const { initial, oldAccount, next } of cases) {
			const { onRespond, unmount } = renderModal(makeRequest({
				canAddVariants: false,
				spawn: { choice: initial, prompt: "Review", handoff: false },
			}));
			const launch = await screen.findByTestId("agent-launch-accept");
			await waitFor(() => expect(launch).toBeEnabled());

			// First pick an account for the initial harness, then switch harness the
			// exact way AgentConfigPicker does: onAccountChange(undefined) followed
			// synchronously by onChange(next) in the same render.
			act(() => {
				pickerHooks.onAccountChange?.(oldAccount);
			});
			act(() => {
				pickerHooks.onAccountChange?.(undefined);
				pickerHooks.onChange?.(next);
			});

			await user.click(launch);
			expect(onRespond).toHaveBeenCalledWith(true, { variants: [next] });
			expect(onRespond.mock.calls[0][1].variants[0]).not.toHaveProperty("accountId");
			unmount();
		}
	});

	it("blurs the reason, the spawn prompt and its tab for a task on a sensitive board", async () => {
		setStreamerMode(true);
		setSensitiveProjectIds(["proj-1"], true);
		try {
			const choice = { agentId: "builtin-claude", configId: "claude-plan", accountId: null };
			renderModal(makeRequest({ reason: { text: "Secret reason" }, spawn: { choice, prompt: "Secret prompt", handoff: false, window: "Secret tab" } }));
			expect((await screen.findByText("Secret reason")).className).toContain("streamer-private");
			expect(screen.getByText("Secret prompt").className).toContain("streamer-private");
			expect(screen.getByText("Opens in a separate tab: Secret tab").className).toContain("streamer-private");
			expect(screen.getByText(/Asking task/).closest("p")?.className).toContain("streamer-private");
		} finally {
			setStreamerMode(false);
			setSensitiveProjectIds([], true);
		}
	});

	it("blurs the asker's line and reason when only the asker's board is sensitive", async () => {
		setStreamerMode(true);
		setSensitiveProjectIds(["asker-board"], true);
		try {
			const choice = { agentId: "builtin-claude", configId: "claude-plan", accountId: null };
			renderModal(makeRequest({ requesterProjectId: "asker-board", reason: { text: "Asker reason" }, spawn: { choice, prompt: "Target prompt", handoff: false } }));
			expect((await screen.findByText("Asker reason")).className).toContain("streamer-private");
			expect(screen.getByText(/Asking task/).closest("p")?.className).toContain("streamer-private");
			expect(screen.getByText("Target prompt").className).not.toContain("streamer-private");
		} finally {
			setStreamerMode(false);
			setSensitiveProjectIds([], true);
		}
	});

	it("leaves the reason and the spawn prompt readable for a board that is not sensitive", async () => {
		setStreamerMode(true);
		setSensitiveProjectIds(["other-board"], true);
		try {
			const choice = { agentId: "builtin-claude", configId: "claude-plan", accountId: null };
			renderModal(makeRequest({ reason: { text: "Open reason" }, spawn: { choice, prompt: "Open prompt", handoff: false } }));
			expect((await screen.findByText("Open reason")).className).not.toContain("streamer-private");
			expect(screen.getByText("Open prompt").className).not.toContain("streamer-private");
			expect(screen.getByText(/Asking task/).closest("p")?.className).not.toContain("streamer-private");
		} finally {
			setStreamerMode(false);
			setSensitiveProjectIds([], true);
		}
	});
});

describe("AgentLaunchRequestModal — dev3", () => {
	const DEV3 = { id: "builtin-dev3", name: "dev3", baseCommand: "", configurations: [{ id: "dev3-never-ask", name: "Never ask" }], defaultConfigId: "dev3-never-ask" };
	beforeEach(() => {
		vi.clearAllMocks();
		dev3Blocked.value = false;
		vi.mocked(api.request.getAgents).mockResolvedValueOnce([...AGENTS, DEV3] as never);
		vi.mocked(api.request.getGlobalSettings).mockResolvedValueOnce({
			...SETTINGS, experimentalOwnHarness: true, defaultLaunchAgentId: "builtin-dev3", defaultLaunchConfigId: "dev3-ask-changes",
		} as never);
	});

	it("opens on Auto when it is the saved default", async () => {
		const configId = "dev3-ask-changes|model=fake/demo";
		vi.mocked(api.request.getGlobalSettings).mockReset().mockResolvedValue({ ...SETTINGS, experimentalOwnHarness: true, defaultLaunchAgentId: "builtin-dev3", defaultLaunchConfigId: configId, defaultLaunchAccountId: "auto" } as never);
		const { onRespond } = renderModal(makeRequest({}));
		await waitFor(() => expect(screen.getByTestId("agent-launch-accept")).toBeEnabled());
		await userEvent.setup().click(screen.getByTestId("agent-launch-accept"));
		expect(onRespond).toHaveBeenCalledWith(true, expect.objectContaining({ variants: [{ agentId: "builtin-dev3", configId, accountId: "auto" }] }));
	});

	it("launches a review in exactly the mode the host proposes", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal(makeRequest({
			foreignCode: true, suggested: { agentId: "builtin-dev3", configId: "dev3-never-ask|model=fake/demo" },
		}));
		const accept = screen.getByTestId("agent-launch-accept");
		await waitFor(() => expect(accept).toBeEnabled());
		await user.click(accept);
		expect(onRespond).toHaveBeenCalledWith(true, expect.objectContaining({
			variants: [{ agentId: "builtin-dev3", configId: "dev3-never-ask|model=fake/demo" }],
		}));
	});

	it.each(["dev3-never-ask", "dev3-ask-changes"])("draws a review's draft again in the mode the user left: %s", async (mode) => {
		const left = { agentId: "builtin-dev3", configId: `${mode}|model=fake/demo` };
		const other = mode === "dev3-never-ask" ? "dev3-ask-changes" : "dev3-never-ask";
		const { onRespond } = renderModal(makeRequest({ foreignCode: true, suggested: { ...left, configId: `${other}|model=fake/demo` }, draft: { variants: [left], priority: "P2" } }));
		await waitFor(() => expect(screen.getByTestId("agent-launch-accept")).toBeEnabled());
		await userEvent.setup().click(screen.getByTestId("agent-launch-accept"));
		expect(onRespond).toHaveBeenCalledWith(true, expect.objectContaining({ variants: [left] }));
	});

	it("starts a task launch on the dev3 launch default", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal();
		const accept = screen.getByTestId("agent-launch-accept");
		await waitFor(() => expect(accept).toBeEnabled());
		await user.click(accept);
		expect(onRespond).toHaveBeenCalledWith(true, expect.objectContaining({ variants: [{ agentId: "builtin-dev3", configId: "dev3-ask-changes" }] }));
	});

	it("sends the effort picked in the row with the launch (review 2680 S2)", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal();
		const accept = screen.getByTestId("agent-launch-accept");
		await waitFor(() => expect(accept).toBeEnabled());
		act(() => pickerHooks.onThinkingLevelChange?.("high"));
		await user.click(accept);
		expect(onRespond).toHaveBeenCalledWith(true, expect.objectContaining({ variants: [{ agentId: "builtin-dev3", configId: "dev3-ask-changes", harnessThinkingLevel: "high" }] }));
	});

	it("starts the effort row on the task's stored level, not Default (review 2680 delta N-b)", async () => {
		renderModal(makeRequest({ taskThinkingLevel: "high" }));
		await waitFor(() => expect(pickerHooks.taskThinkingLevel).toBe("high"));
	});

	it("offers Default when the task stores no level (review 2680 delta N-b)", async () => {
		renderModal();
		await waitFor(() => expect(screen.getByTestId("agent-config-picker")).toBeInTheDocument());
		expect(pickerHooks.taskThinkingLevel).toBeNull();
	});

	it("blocks approval and holds the countdown while a dev3 row has no signed-in account (review-2583 W5)", async () => {
		dev3Blocked.value = true;
		renderModal(makeRequest({ autoApproveAt: Date.now() + 60_000 }));
		await waitFor(() => expect(api.request.holdAgentLaunchAutoApprove).toHaveBeenCalledWith({ requestId: "req-1" }));
		expect(screen.getByTestId("agent-launch-accept")).toBeDisabled();
	});
});

