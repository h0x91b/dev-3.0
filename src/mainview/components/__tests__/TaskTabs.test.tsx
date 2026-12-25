import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DEV3_AGENT_ID } from "../../../shared/dev3-agent";
import { harnessConversationKey } from "../../../shared/harness-chats";
import type { HarnessConversation } from "../../../shared/harness-conversation";
import type { Task, TmuxWindowEntry } from "../../../shared/types";
import { _resetHarnessChatSelectionForTests, focusHarnessChat } from "../../harness/chat-selection";
import { _resetComposerMemory } from "../../harness/HarnessComposer";
import { HARNESS_EVENT } from "../../harness/useHarnessConversation";
import { fetchPaneState } from "../../pane-state-bus";
import { I18nProvider } from "../../i18n";
import { activeDockKey, getTaskDock } from "../../task-panels/dock-store";
import { installTaskPanelBuiltins } from "../../task-panels/__tests__/install-builtins";
import { SESSION_PANEL_ID } from "../../task-panels/session-panel";
import TaskPanelInstances from "../../task-panels/TaskPanelInstances";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";
import TaskWorkspacePane from "../TaskWorkspacePane";
import { FILE_EXPLORER_DEFAULT_WIDTH, setFileExplorerMode, setFileExplorerWidth } from "../../file-explorer-prefs";
import { subscribeTaskTerminalFocus } from "../../terminal-focus-request";
import { _resetTerminalWidthForTests, lastKnownSideBySide } from "../../terminal-width";
import { notifyTmuxWindowsChanged } from "../../terminal-window-nav";
import { pasteTargetKind, requestTerminalPaste } from "../../terminal-paste-request";
import { applyBuiltinPlugins } from "../../plugins/runtime";
import { BUILTIN_TERMINAL_TAB_DECORATIONS_PLUGIN } from "../../terminal-tab-decorations/builtins";
import { BUILTIN_TERMINAL_WINDOW_MENU_PLUGIN } from "../../terminal-window-menu/builtins";

const request = vi.hoisted(() => ({
	exitCopyModeAllPanes: vi.fn().mockResolvedValue(undefined),
	getAgents: vi.fn(),
	taskPaneState: vi.fn(),
	getAgentRateLimits: async () => null,
	getHarnessConversation: vi.fn(),
	getTaskReview: vi.fn().mockResolvedValue(null),
	listHarnessSkills: vi.fn().mockResolvedValue({ scope: "own:", skills: [] }),
	listHarnessModels: vi.fn().mockResolvedValue([]),
	listRecalledHarnessSteers: vi.fn().mockResolvedValue([]),
	getHarnessUsage: vi.fn(() => new Promise(() => {})),
	sendHarnessMessage: vi.fn().mockResolvedValue({ runId: "run" }),
	retryHarnessTurn: vi.fn(),
	abortHarnessTurn: vi.fn().mockResolvedValue({ aborted: true }),
	setPrimaryChat: vi.fn(),
	wakeDev3Task: vi.fn(),
	stopFormerPrimary: vi.fn(),
	tmuxWindowNavigate: vi.fn(),
	tmuxCloseWindow: vi.fn(),
	tmuxNewWindow: vi.fn(),
	tmuxRenameWindow: vi.fn(),
}));
const confirm = vi.hoisted(() => vi.fn());
vi.mock("../../confirm", () => ({ confirm }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false, getRpcConnectionState: () => "connected" }));
const terminal = vi.hoisted(() => ({ props: null as null | { taskId: string; background?: boolean; secondary?: boolean; reopened?: boolean; workspaceTabs?: boolean; toolbarSlot?: HTMLElement | null; activeWindowId?: string | null; onEnded?: () => void }, mounts: 0 }));
vi.mock("../TaskTerminal", async () => {
	const { useEffect } = await import("react");
	const { subscribeTerminalPaste } = await import("../../terminal-paste-request");
	return {
		default: (props: NonNullable<typeof terminal.props>) => {
			terminal.props = props;
			useEffect(() => { terminal.mounts += 1; }, []);
			// Like the real terminal: it takes inserted paths only while in front.
			useEffect(() => (props.background ? undefined : subscribeTerminalPaste(props.taskId, () => {})), [props.taskId, props.background]);
			return <div data-testid="tmux" />;
		},
	};
});
vi.mock("../FileExplorer", () => ({
	default: ({ onOpenYazi }: { onOpenYazi?: () => void }) => <div data-testid="explorer-tree" data-yazi={String(!!onOpenYazi)} />,
	ExplorerRailGlyph: () => null,
}));
installImmediateIntersectionObserver();

const ids = { projectId: "project", taskId: "example" };
const task: Task = {
	id: ids.taskId, projectId: ids.projectId, seq: 1, title: "Example", description: "", status: "in-progress",
	baseBranch: "main", branchName: "topic", groupId: null, variantIndex: null, worktreePath: "/tmp/example",
	agentId: "synthetic", configId: null, createdAt: "", updatedAt: "",
	sessionState: { panes: [{ main: true, paneId: "%3", agentId: "synthetic", agentCmd: "synthetic", configId: null, sessionId: null }] },
	harnessChats: ["first", "second"].map((id) => ({ id, accountId: "fake", accountLabel: "Fake", configId: "dev3-never-ask" })),
};
const first = harnessConversationKey(task.id, "first");
const second = harnessConversationKey(task.id, "second");

function conversation(overrides: Partial<HarnessConversation> = {}): HarnessConversation {
	return {
		messages: [], truncated: false, sessionId: "session-1", runningRunId: null, runningMessage: null, runStarts: {}, runStats: {},
		interrupted: false, newerVersion: false, queued: 0, questions: { open: [], settled: [] }, approval: null, extensionFailure: null,
		unsentTurn: null, queue: { items: [], together: true, held: false, waitsFor: null },
		composer: {
			account: { id: "fake", label: "Fake", signedIn: true, status: "ready" },
			choice: { accountId: "fake", model: { provider: "fake", id: "model" }, thinkingLevel: null },
		},
		...overrides,
	};
}

function mount(record = task) {
	const dispatch = vi.fn();
	const view = render(
		<I18nProvider>
			<TaskPanelInstances tasks={[record]} />
			<TaskWorkspacePane {...ids} tasks={[record]} projects={[]} navigate={vi.fn()} dispatch={dispatch} inlineDiffRequest={null} onCloseInlineDiff={vi.fn()} />
		</I18nProvider>,
	);
	return { ...view, dispatch };
}

const composer = () => screen.findByRole("textbox", { name: "Message" });
function push(taskId: string, event: object) {
	act(() => { window.dispatchEvent(new CustomEvent(HARNESS_EVENT, { detail: { ...ids, taskId, ...event } })); });
}

beforeEach(async () => {
	vi.clearAllMocks();
	sessionStorage.clear();
	_resetComposerMemory();
	_resetHarnessChatSelectionForTests();
	_resetTerminalWidthForTests();
	terminal.props = null;
	terminal.mounts = 0;
	focusHarnessChat(task.id, null);
	await installTaskPanelBuiltins();
	applyBuiltinPlugins([], [BUILTIN_TERMINAL_TAB_DECORATIONS_PLUGIN, BUILTIN_TERMINAL_WINDOW_MENU_PLUGIN]);
	request.getAgents.mockResolvedValue([{ id: DEV3_AGENT_ID }]);
	request.taskPaneState.mockResolvedValue({ agentPanes: [{ paneId: "%3", main: false, agent: "Synthetic" }] });
	request.getHarnessConversation.mockResolvedValue(conversation());
	request.tmuxCloseWindow.mockResolvedValue({ closed: true });
	request.tmuxNewWindow.mockResolvedValue(undefined);
	request.tmuxRenameWindow.mockResolvedValue({ renamed: true });
	// No session by default: the row stands on its one "Terminal" tab.
	windowsAre([]);
});

it("keeps tmux mounted and restores separate drafts and Session docks, independently of primary", async () => {
	const user = userEvent.setup();
	const { unmount } = mount();
	const terminal = screen.getByTestId("tmux");
	await screen.findByRole("tab", { name: "Terminal Primary", selected: true });
	act(() => focusHarnessChat(task.id, "first"));
	await user.type(await composer(), "first draft");
	expect(terminal.closest("[inert]")).toBeTruthy();
	expect(activeDockKey(task.id)).toBe(first);
	expect(getTaskDock(first).open).toContain(SESSION_PANEL_ID);
	expect(screen.getByTestId("task-dock")).not.toHaveAttribute("data-drawer");
	expect(screen.getByTestId("session-panel")).toBeInTheDocument();
	await user.click(screen.getByRole("tab", { name: "dev3 Agent 2" }));
	expect(await composer()).toHaveValue("");
	await user.type(await composer(), "second draft");
	await user.click(screen.getByRole("tab", { name: "Terminal Primary" }));
	expect(screen.getByTestId("tmux")).toBe(terminal);
	expect(terminal.closest("[inert]")).toBeNull();
	expect(activeDockKey(task.id)).toBe(task.id);
	expect(request.exitCopyModeAllPanes).toHaveBeenCalledTimes(1);
	await user.keyboard("{ArrowRight}");
	expect(screen.getByRole("tab", { name: "dev3 Agent 1", selected: false })).toHaveFocus();
	await user.keyboard("{Enter}");
	expect(screen.getByRole("tab", { name: "dev3 Agent 1", selected: true })).toHaveFocus();
	expect(await composer()).toHaveValue("first draft");
	await user.keyboard("{End}{Enter}");
	expect(await composer()).toHaveValue("second draft");
	unmount();
	_resetComposerMemory();
	const restored = mount();
	expect(await composer()).toHaveValue("second draft");
	await user.click(screen.getByTestId("harness-send"));
	expect(request.sendHarnessMessage).toHaveBeenCalledWith({ projectId: ids.projectId, taskId: second, text: "second draft" });
	expect(request.setPrimaryChat).not.toHaveBeenCalled();
	restored.unmount();
	_resetComposerMemory();
	mount();
	expect(await composer()).toHaveValue("");
	await user.click(screen.getByRole("tab", { name: "dev3 Agent 1" }));
	expect(await composer()).toHaveValue("first draft");
});

it("routes a running conversation's stream and stop to that chat and only promotes on explicit action", async () => {
	const user = userEvent.setup();
	const primary = { ...task, primaryChatId: "first" };
	request.setPrimaryChat.mockResolvedValue(primary);
	request.getHarnessConversation.mockImplementation(async ({ taskId }) => conversation(taskId === first
		? { runningRunId: "run", runningMessage: [{ kind: "text", text: "In flight" }] }
		: {}));
	focusHarnessChat(task.id, "first");
	const { dispatch } = mount();
	await screen.findByText("In flight");
	push(second, { kind: "assistant-delta", runId: "run", delta: "wrong chat" });
	push(first, { kind: "assistant-delta", runId: "run", delta: " here" });
	expect(screen.getByText("In flight here")).toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "Make primary" }));
	expect(request.setPrimaryChat).toHaveBeenCalledExactlyOnceWith({ ...ids, chatId: "first" });
	expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", task: primary });
	expect(request.abortHarnessTurn).not.toHaveBeenCalled();
	expect(request.sendHarnessMessage).not.toHaveBeenCalled();
	await user.click(screen.getByTestId("harness-stop"));
	expect(request.abortHarnessTurn).toHaveBeenCalledExactlyOnceWith({ projectId: ids.projectId, taskId: first, runId: "run" });
	await user.click(screen.getByRole("tab", { name: "dev3 Agent 2" }));
	await composer();
	expect(screen.queryByText(/In flight/)).toBeNull();
	expect(screen.queryByTestId("harness-stop")).toBeNull();
});

it("retries the displayed chat while another chat is primary, keeping both drafts across a switch", async () => {
	const user = userEvent.setup();
	focusHarnessChat(task.id, "first");
	request.getHarnessConversation.mockImplementation(async ({ taskId }) => conversation(taskId === first
		? { recovery: { reason: "interrupted", runId: "lost", action: "retry", retries: 0 } }
		: {}));
	let finish!: () => void;
	request.retryHarnessTurn.mockReturnValue(new Promise((resolve) => { finish = () => resolve({ retried: true }); }));
	mount({ ...task, primaryChatId: "second" });
	await user.type(await composer(), "first draft");
	await user.click(screen.getByRole("button", { name: "Retry" }));
	expect(request.retryHarnessTurn).toHaveBeenCalledExactlyOnceWith({ projectId: ids.projectId, taskId: first, runId: "lost" });
	act(() => focusHarnessChat(task.id, "second"));
	await user.type(await composer(), "second draft");
	push(first, { kind: "turn-started", runId: "retry", prompt: "wrong chat", at: "" });
	await act(async () => finish());
	expect(await composer()).toHaveValue("second draft");
	expect(screen.queryByText("wrong chat")).toBeNull();
	expect(screen.queryByTestId("harness-stop")).toBeNull();
	expect(request.sendHarnessMessage).not.toHaveBeenCalled();
	expect(request.setPrimaryChat).not.toHaveBeenCalled();
	act(() => focusHarnessChat(task.id, "first"));
	expect(await composer()).toHaveValue("first draft");
});

it("leaves a preparing draft editable, presents one collapsed partial handoff, and allows manual recovery", async () => {
	const user = userEvent.setup();
	focusHarnessChat(task.id, "first", "follow-up");
	request.getHarnessConversation.mockResolvedValue(conversation({ handoff: { state: "preparing" } }));
	mount();
	await screen.findByText(/Summarizing the earlier conversation/);
	await user.type(await composer(), "hello{Enter}");
	expect(screen.getByTestId("harness-send")).toBeDisabled();
	expect(request.sendHarnessMessage).not.toHaveBeenCalled();
	request.getHarnessConversation.mockResolvedValue(conversation({ handoff: { state: "partial", summary: "Full summary\nSecond line" } }));
	push(first, { kind: "restarted" });
	const summary = await screen.findByText("Conversation handoff");
	expect(summary.closest("details")).not.toHaveAttribute("open");
	expect(screen.getByText(/only part of the earlier conversation/)).toBeInTheDocument();
	await user.click(summary);
	expect(summary.closest("details")).toHaveAttribute("open");
	expect(screen.getByText(/Full summary/).textContent).toBe("Full summary\nSecond line");
	expect(await composer()).toHaveValue("hello");
	request.getHarnessConversation.mockResolvedValue(conversation({ handoff: { state: "failed", error: "INTERNAL_ERROR" } }));
	push(first, { kind: "restarted" });
	await screen.findByText("Could not summarize the earlier conversation");
	expect(screen.queryByText("INTERNAL_ERROR")).toBeNull();
	expect(await composer()).toHaveValue("follow-up\n\nhello");
	await user.click(screen.getByTestId("harness-send"));
	expect(request.sendHarnessMessage).toHaveBeenCalledWith({ projectId: ids.projectId, taskId: first, text: "follow-up\n\nhello" });
});

it("centers a migration's wait with its source and true clock, then names its failure and keeps the draft", async () => {
	const user = userEvent.setup();
	const startedAt = new Date(Date.now() - 95_000).toISOString();
	request.getAgents.mockResolvedValue([{ id: DEV3_AGENT_ID }, { id: "synthetic", name: "Synthetic CLI" }]);
	const migrating = { ...task, harnessChats: [{ ...task.harnessChats![0], handoff: { state: "preparing" as const, startedAt }, promoteOnHandoff: { from: null, migrate: true as const } }] };
	focusHarnessChat(task.id, "first");
	request.getHarnessConversation.mockResolvedValue(conversation({ handoff: { state: "preparing", startedAt } }));
	const view = mount(migrating);
	const panel = await screen.findByTestId("harness-handoff-progress");
	expect(panel).toHaveTextContent("Migrating to dev3 Agent");
	expect(await screen.findByLabelText("From Synthetic CLI to dev3 Agent")).toBeInTheDocument();
	expect(screen.getByTestId("harness-handoff-elapsed").textContent).toMatch(/^Working for 1:3\d$/);
	expect(screen.getByTestId("harness-handoff-slow")).toBeInTheDocument();
	expect(screen.getAllByRole("status").some((node) => node.textContent?.includes("Migrating to dev3 Agent"))).toBe(true);
	await user.type(await composer(), "keep me");
	expect(screen.getByTestId("harness-send")).toBeDisabled();
	// The host clears the migration mark when the summary settles: the failure still says it was a migration.
	const settled = { ...task, harnessChats: [{ ...task.harnessChats![0], handoff: { state: "failed" as const, error: "interrupted" } }] };
	view.rerender(
		<I18nProvider>
			<TaskPanelInstances tasks={[settled]} />
			<TaskWorkspacePane {...ids} tasks={[settled]} projects={[]} navigate={vi.fn()} dispatch={view.dispatch} inlineDiffRequest={null} onCloseInlineDiff={vi.fn()} />
		</I18nProvider>,
	);
	request.getHarnessConversation.mockResolvedValue(conversation({ handoff: { state: "failed", error: "interrupted" } }));
	push(first, { kind: "restarted" });
	const failed = await screen.findByTestId("harness-handoff-failed");
	expect(screen.getByRole("alert")).toBe(failed.firstElementChild);
	expect(failed).toHaveTextContent("Migration to dev3 Agent did not finish");
	expect(failed).toHaveTextContent("dev3 restarted before the summary finished.");
	expect(screen.queryByTestId("harness-handoff-progress")).toBeNull();
	expect(await composer()).toHaveValue("keep me");
	expect(screen.getByTestId("harness-send")).toBeEnabled();
});

it("shows the ordinary handoff wait for a chat that only asked to become main", async () => {
	const startedAt = new Date().toISOString();
	const asMain = { ...task, harnessChats: [{ ...task.harnessChats![0], id: "third", handoff: { state: "preparing" as const, startedAt }, promoteOnHandoff: { from: null } }] };
	focusHarnessChat(task.id, "third");
	request.getHarnessConversation.mockResolvedValue(conversation({ handoff: { state: "preparing", startedAt } }));
	mount(asMain);
	const panel = await screen.findByTestId("harness-handoff-progress");
	expect(panel).toHaveTextContent("Summarizing the earlier conversation");
	expect(panel).not.toHaveTextContent("Migrating");
});

it("stops calling it a migration once a newer choice dropped the mark", async () => {
	const startedAt = new Date().toISOString();
	const chat = { ...task.harnessChats![0], id: "fourth", handoff: { state: "preparing" as const, startedAt } };
	focusHarnessChat(task.id, "fourth");
	request.getHarnessConversation.mockResolvedValue(conversation({ handoff: { state: "preparing", startedAt } }));
	const view = mount({ ...task, harnessChats: [{ ...chat, promoteOnHandoff: { from: null, migrate: true as const } }] });
	expect(await screen.findByTestId("harness-handoff-progress")).toHaveTextContent("Migrating to dev3 Agent");
	const dropped = { ...task, harnessChats: [chat] };
	view.rerender(
		<I18nProvider>
			<TaskPanelInstances tasks={[dropped]} />
			<TaskWorkspacePane {...ids} tasks={[dropped]} projects={[]} navigate={vi.fn()} dispatch={view.dispatch} inlineDiffRequest={null} onCloseInlineDiff={vi.fn()} />
		</I18nProvider>,
	);
	await waitFor(() => expect(screen.getByTestId("harness-handoff-progress")).toHaveTextContent("Summarizing the earlier conversation"));
	expect(screen.getByTestId("harness-handoff-progress")).not.toHaveTextContent("Migrating");
});

it("names no source it cannot be sure of, starts the clock quietly and announces a ready summary", async () => {
	const mixed = {
		...task,
		sessionState: { panes: [...task.sessionState!.panes, { paneId: "%4", agentId: "other", agentCmd: "other", configId: null, sessionId: null }] },
		harnessChats: [task.harnessChats![0], { ...task.harnessChats![1], handoff: { state: "preparing" as const } }],
	};
	request.getAgents.mockResolvedValue([{ id: DEV3_AGENT_ID }, { id: "synthetic", name: "Synthetic CLI" }, { id: "other", name: "Other CLI" }]);
	focusHarnessChat(task.id, "second");
	request.getHarnessConversation.mockResolvedValue(conversation({ handoff: { state: "preparing", error: "summary" } }));
	mount(mixed);
	const panel = await screen.findByTestId("harness-handoff-progress");
	expect(panel).toHaveTextContent("Summarizing the earlier conversation");
	expect(screen.getByLabelText("From Earlier agent to dev3 Agent")).toBeInTheDocument();
	expect(screen.getByTestId("harness-handoff-elapsed")).toHaveTextContent("Started just now");
	expect(screen.queryByTestId("harness-handoff-slow")).toBeNull();
	request.getHarnessConversation.mockResolvedValue(conversation({ handoff: { state: "ready", summary: "Done so far" } }));
	push(second, { kind: "restarted" });
	expect(await screen.findByText("Conversation handoff")).toBeInTheDocument();
	expect(screen.queryByTestId("harness-handoff-progress")).toBeNull();
	expect(screen.getByText("The summary of the earlier conversation is ready.")).toBeInTheDocument();
});

it("can explicitly return routing to the terminal without stopping either conversation", async () => {
	const user = userEvent.setup();
	request.setPrimaryChat.mockResolvedValue(task);
	const { dispatch } = mount({ ...task, primaryChatId: "first" });
	await user.click(await screen.findByRole("button", { name: "Make primary" }));
	expect(request.setPrimaryChat).toHaveBeenCalledExactlyOnceWith({ ...ids, chatId: null });
	expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", task });
	expect(request.stopFormerPrimary).not.toHaveBeenCalled();
	expect(request.abortHarnessTurn).not.toHaveBeenCalled();
});

it("confirms the exact former primary pane and hides its actions after it exits", async () => {
	const user = userEvent.setup();
	const primary = { ...task, primaryChatId: "second" };
	mount(primary);
	const stop = await screen.findByRole("button", { name: "Stop agent" });
	confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
	await user.click(stop);
	expect(request.stopFormerPrimary).not.toHaveBeenCalled();
	await user.click(stop);
	expect(request.stopFormerPrimary).toHaveBeenCalledExactlyOnceWith({ ...ids, paneId: "%3" });
	expect(request.setPrimaryChat).not.toHaveBeenCalled();
	request.taskPaneState.mockResolvedValue({ agentPanes: [] });
	await act(async () => { await fetchPaneState(task.id); });
	await screen.findByRole("tab", { name: "dev3 Agent 2 Primary" });
	expect(screen.queryByRole("button", { name: "Stop agent" })).toBeNull();
	expect(screen.queryByRole("button", { name: "Make primary" })).toBeNull();
});

it("drops the terminal agent's actions once the task record shows it was stopped", async () => {
	const primary = { ...task, primaryChatId: "second" };
	const { rerender, dispatch } = mount(primary);
	await screen.findByRole("button", { name: "Stop agent" });
	request.taskPaneState.mockResolvedValue({ agentPanes: [] });
	const stopped = { ...primary, updatedAt: "2026-01-01T00:00:00.000Z" };
	rerender(
		<I18nProvider>
			<TaskPanelInstances tasks={[stopped]} />
			<TaskWorkspacePane {...ids} tasks={[stopped]} projects={[]} navigate={vi.fn()} dispatch={dispatch} inlineDiffRequest={null} onCloseInlineDiff={vi.fn()} />
		</I18nProvider>,
	);
	await waitFor(() => expect(screen.queryByRole("button", { name: "Stop agent" })).toBeNull());
	expect(screen.queryByRole("button", { name: "Make primary" })).toBeNull();
});

it("ignores a removed chat and falls back to the original terminal when the harness is disabled", async () => {
	focusHarnessChat(task.id, "removed");
	mount();
	await screen.findByRole("tab", { name: "Terminal Primary", selected: true });
	act(() => { window.dispatchEvent(new CustomEvent("rpc:agentsUpdated", { detail: [] })); });
	await waitFor(() => expect(screen.queryByRole("tablist")).toBeNull());
	expect(request.getHarnessConversation).not.toHaveBeenCalled();
	expect(screen.getByTestId("tmux").closest("[inert]")).toBeNull();
});

/** The one row, never a task panel's tab list. */
const row = () => screen.queryByRole("tablist", { name: "Agents and terminals" });
const rowTabs = () => within(row()!).getAllByRole("tab");
const tabNames = () => rowTabs().map((tab) => tab.textContent);

describe("a chat that took over from the terminal", () => {
	const migrated = { ...task, primaryChatId: "second" };

	it("leads with the primary chat and opens it when this window made no choice", async () => {
		_resetHarnessChatSelectionForTests();
		sessionStorage.clear();
		mount(migrated);
		await screen.findByRole("tab", { name: "dev3 Agent 2 Primary", selected: true });
		expect(tabNames()).toEqual(["dev3 Agent 2Primary", "dev3 Agent 1", "Terminal"]);
		expect(await composer()).toBeInTheDocument();
		expect(terminal.props).toMatchObject({ secondary: true, reopened: false });
	});

	it("keeps the terminal first and selected while it is still primary", async () => {
		_resetHarnessChatSelectionForTests();
		sessionStorage.clear();
		mount();
		await screen.findByRole("tab", { name: "Terminal Primary", selected: true });
		expect(tabNames()).toEqual(["TerminalPrimary", "dev3 Agent 1", "dev3 Agent 2"]);
		expect(terminal.props).toMatchObject({ secondary: false });
		expect(screen.queryByRole("button", { name: /^Close / })).toBeNull();
	});

	it("drops an ended terminal for the primary chat without lifecycle offers; + asks for it back and × lets it go", async () => {
		const user = userEvent.setup();
		mount(migrated);
		await screen.findByRole("tab", { name: "Terminal", selected: true });
		act(() => terminal.props?.onEnded?.());
		await screen.findByRole("tab", { name: "dev3 Agent 2 Primary", selected: true });
		expect(screen.queryByRole("tab", { name: "Terminal" })).toBeNull();
		expect(screen.queryByTestId("tmux")).toBeNull();
		expect(screen.queryByText(/Complete|Cancel Task|Resume/)).toBeNull();
		expect(request.setPrimaryChat).not.toHaveBeenCalled();
		expect(request.stopFormerPrimary).not.toHaveBeenCalled();
		expect(await composer()).toBeEnabled();

		const focus = vi.fn();
		const unsubscribe = subscribeTaskTerminalFocus(task.id, focus);
		await user.click(screen.getByRole("button", { name: "New window" }));
		await screen.findByRole("tab", { name: "Terminal", selected: true });
		expect(focus).toHaveBeenCalledWith({ currentPane: true });
		unsubscribe();
		expect(terminal.props).toMatchObject({ secondary: true, reopened: true });
		expect(terminal.mounts).toBe(2);
		expect(request.tmuxNewWindow).not.toHaveBeenCalled();
		// Nothing to open a window in while the resume offer stands.
		expect(screen.queryByRole("button", { name: "New window" })).toBeNull();

		await user.click(screen.getByRole("button", { name: "Close Terminal" }));
		await screen.findByRole("tab", { name: "dev3 Agent 2 Primary", selected: true });
		expect(screen.queryByRole("tab", { name: "Terminal" })).toBeNull();
		expect(screen.queryByTestId("tmux")).toBeNull();
	});

	it("keeps a chat the user is reading when the terminal ends behind it", async () => {
		focusHarnessChat(task.id, "first");
		mount(migrated);
		await typeUnsentDraft();
		act(() => terminal.props?.onEnded?.());
		expect(screen.getByRole("tab", { name: "dev3 Agent 1", selected: true })).toBeInTheDocument();
		expect(await composer()).toHaveValue("unsent");
	});
});

describe("a hibernated task", () => {
	const asleep = { ...task, primaryChatId: "second", hibernated: true };
	const follow = () => { _resetHarnessChatSelectionForTests(); sessionStorage.clear(); };

	it("opens its main dev3 chat asleep, mounts no terminal behind it, and sends to that chat with the wake", async () => {
		const user = userEvent.setup();
		follow();
		mount(asleep);
		await screen.findByRole("tab", { name: "dev3 Agent 2 Primary", selected: true });
		expect(await screen.findByTestId("harness-hibernated")).toHaveTextContent("terminal agents stay stopped");
		expect(screen.queryByTestId("tmux")).toBeNull();
		expect(request.wakeDev3Task).not.toHaveBeenCalled();
		await user.type(await composer(), "carry on");
		await user.click(screen.getByRole("button", { name: "Wake and send" }));
		expect(request.sendHarnessMessage).toHaveBeenCalledWith({ ...ids, taskId: second, text: "carry on", wake: true });
		expect(screen.queryByTestId("tmux")).toBeNull();
	});

	it("wakes the owning task from the chat's own button", async () => {
		const user = userEvent.setup();
		follow();
		request.wakeDev3Task.mockResolvedValue({ ...asleep, hibernated: false });
		const { dispatch } = mount(asleep);
		await user.click(await screen.findByRole("button", { name: "Wake task" }));
		expect(request.wakeDev3Task).toHaveBeenCalledWith(ids);
		expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", task: expect.objectContaining({ hibernated: false }) });
	});

	it("keeps the terminal's own wake screen one tab away, even after that terminal ended", async () => {
		const user = userEvent.setup();
		follow();
		const view = mount({ ...asleep, hibernated: false });
		await screen.findByRole("tab", { name: "Terminal" });
		act(() => terminal.props?.onEnded?.());
		view.unmount();
		mount(asleep);
		await user.click(await screen.findByRole("tab", { name: "Terminal" }));
		expect(await screen.findByTestId("tmux")).toBeInTheDocument();
		expect(terminal.props).toMatchObject({ background: false });
		await user.click(screen.getByRole("tab", { name: "dev3 Agent 2 Primary" }));
		expect(screen.queryByTestId("tmux")).toBeNull();
	});

	it("offers neither to change the main agent nor to stop the old one", async () => {
		focusHarnessChat(task.id, "first");
		mount(asleep);
		await screen.findByRole("tab", { name: "dev3 Agent 1", selected: true });
		expect(screen.queryByRole("button", { name: "Make primary" })).toBeNull();
		expect(screen.queryByRole("button", { name: /Stop/ })).toBeNull();
	});

	it("keeps one Terminal tab, with no + or ×, and reads no windows", async () => {
		follow();
		windowsAre([win(1, "zsh", { active: true })]);
		mount(asleep);
		await screen.findByRole("tab", { name: "Terminal" });
		expect(tabNames()).toEqual(["dev3 Agent 2Primary", "dev3 Agent 1", "Terminal"]);
		expect(screen.queryByRole("button", { name: "New window" })).toBeNull();
		expect(screen.queryByRole("button", { name: /^Close / })).toBeNull();
		expect(request.tmuxWindowNavigate).not.toHaveBeenCalled();
	});

	it("shows only the terminal's wake screen while a terminal agent leads", async () => {
		follow();
		mount({ ...task, hibernated: true });
		expect(await screen.findByTestId("tmux")).toBeInTheDocument();
		await waitFor(() => expect(request.getAgents).toHaveBeenCalled());
		expect(screen.queryByRole("tab", { name: /dev3 Agent/ })).toBeNull();
		expect(screen.queryByTestId("harness-composer")).toBeNull();
	});
});

async function typeUnsentDraft() {
	await userEvent.setup().type(await composer(), "unsent");
}

describe("the file explorer beside the terminal and its chats", () => {
	const migrated = { ...task, primaryChatId: "second" };
	beforeEach(() => act(() => setFileExplorerMode("pinned")));
	afterEach(() => act(() => setFileExplorerMode("hidden")));

	it("stays beside a chat tab, keeps tmux mounted across tabs, and inserts a path into the chat on screen", async () => {
		const user = userEvent.setup();
		mount();
		const tmux = screen.getByTestId("tmux");
		expect(screen.getByTestId("explorer-tree").dataset.yazi).toBe("true");
		await user.click(await screen.findByRole("tab", { name: "dev3 Agent 1" }));
		const box = await composer();
		expect(screen.getByTestId("explorer-tree").dataset.yazi).toBe("false");
		expect(screen.getByTestId("file-explorer-pinned")).toContainElement(screen.getByTestId("explorer-tree"));
		expect(screen.getByTestId("file-explorer-pinned").closest("[inert], .hidden")).toBeNull();
		expect(pasteTargetKind(task.id)).toBe("message");
		act(() => requestTerminalPaste(task.id, "src/app.ts "));
		expect(box).toHaveValue("src/app.ts ");
		await user.click(screen.getByRole("tab", { name: "Terminal Primary" }));
		expect(screen.getByTestId("tmux")).toBe(tmux);
		expect(screen.getByTestId("explorer-tree").dataset.yazi).toBe("true");
		expect(pasteTargetKind(task.id)).toBe("terminal");
		expect(screen.getAllByTestId("explorer-tree")).toHaveLength(1);
	});

	it("leaves a chat tab its room beside a wide saved dock", async () => {
		const measured = HTMLElement.prototype.getBoundingClientRect;
		const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
			return this.hasAttribute("data-task-workspace") ? new DOMRect(0, 0, 1400, 800) : measured.call(this);
		});
		localStorage.setItem("dev3-conversation-dock-width", "800");
		act(() => setFileExplorerWidth(400));
		try {
			mount();
			await userEvent.setup().click(await screen.findByRole("tab", { name: "dev3 Agent 1" }));
			await composer();
			expect(screen.getByTestId("task-dock").style.width).toBe("440px");
		} finally {
			rect.mockRestore();
			localStorage.removeItem("dev3-conversation-dock-width");
			act(() => setFileExplorerWidth(FILE_EXPLORER_DEFAULT_WIDTH));
		}
	});

	it("keeps the explorer, without yazi, once the terminal of a migrated task ended", async () => {
		mount(migrated);
		await screen.findByRole("tab", { name: "Terminal", selected: true });
		act(() => terminal.props?.onEnded?.());
		await screen.findByRole("tab", { name: "dev3 Agent 2 Primary", selected: true });
		expect(screen.queryByTestId("tmux")).toBeNull();
		expect(screen.getByTestId("explorer-tree").dataset.yazi).toBe("false");
	});
});

function win(index: number, label: string, extra: Partial<TmuxWindowEntry> = {}): TmuxWindowEntry {
	// The home window holds the task's main pane unless a case says otherwise.
	return { windowId: `@${index}`, index, label, active: false, home: false, paneIds: extra.home ? ["%3"] : [], panes: 1, sideBySide: false, activity: 100, bell: false, ...extra };
}

/** The tmux session as the host answers for it: a switch moves the active mark, later reads keep it. */
function windowsAre(list: TmuxWindowEntry[]) {
	let windows = list;
	request.tmuxWindowNavigate.mockImplementation(async ({ windowId }: { windowId?: string }) => {
		if (windowId) windows = windows.map((w) => ({ ...w, active: w.windowId === windowId }));
		return { windows };
	});
}

const reread = () => act(async () => { notifyTmuxWindowsChanged(task.id); });
const tabLabels = () => rowTabs().map((tab) => tab.getAttribute("aria-label") ?? tab.textContent);
const windowTab = (name: string | RegExp) => screen.getByRole("tab", { name });
/** The row's controls in document order: tab labels, "|" for the divider, "+". */
const rowOrder = () => [...row()!.parentElement!.querySelectorAll('[role="tab"], [data-tab-divider], [data-window-new]')]
	.map((el) => el.hasAttribute("data-tab-divider") ? "|" : el.hasAttribute("data-window-new") ? "+" : el.getAttribute("aria-label") ?? el.textContent);

describe("one row for chats and tmux windows", () => {
	const migrated = { ...task, primaryChatId: "second" };
	const two = () => [win(1, "zsh", { home: true, active: true }), win(2, "Carbon")];
	const follow = () => { _resetHarnessChatSelectionForTests(); sessionStorage.clear(); };

	it("leads with the chats when a chat leads: primary, others, divider, windows, +", async () => {
		follow();
		windowsAre(two());
		mount(migrated);
		await screen.findByRole("tab", { name: "Carbon" });
		expect(rowOrder()).toEqual(["dev3 Agent 2Primary", "dev3 Agent 1", "|", "zsh", "Carbon", "+"]);
		expect(screen.getAllByRole("tablist", { name: "Agents and terminals" })).toHaveLength(1);
		// Home is not special when a chat leads.
		expect(screen.queryByText("✦")).toBeNull();
		expect(terminal.props).toMatchObject({ workspaceTabs: true });
	});

	it("leads with the windows and marks the agent's home when a terminal agent leads", async () => {
		windowsAre(two());
		mount();
		await screen.findByRole("tab", { name: "Carbon" });
		expect(rowOrder()).toEqual(["zsh, Primary, agent, working", "Carbon", "|", "dev3 Agent 1", "dev3 Agent 2", "+"]);
		expect(windowTab("zsh, Primary, agent, working")).toHaveTextContent("✦");
		expect(screen.queryByRole("button", { name: "Make primary" })).toBeNull();
	});

	it("puts a dev3 task's own conversation first, then the joined agents' windows", async () => {
		follow();
		windowsAre(two());
		mount({ ...task, agentId: "builtin-dev3", harnessChats: undefined, sessionState: { panes: [{ ...task.sessionState!.panes[0], main: false }] } });
		await screen.findByRole("tab", { name: "Carbon" });
		expect(rowOrder()).toEqual(["dev3 AgentPrimary", "|", "zsh", "Carbon", "+"]);
		expect(windowTab("dev3 Agent Primary")).toHaveAttribute("aria-selected", "true");
		await userEvent.setup().click(windowTab("Carbon"));
		await waitFor(() => expect(windowTab("Carbon")).toHaveAttribute("aria-selected", "true"));
		expect(screen.getByTestId("tmux").closest("[inert]")).toBeNull();
		expect(screen.queryByRole("button", { name: /primary|Stop/i })).toBeNull();
	});

	it("shows a new window on the next poll without touching the chat, its focus or its draft", async () => {
		follow();
		windowsAre([win(1, "zsh", { home: true, active: true })]);
		mount(migrated);
		await screen.findByRole("tab", { name: "zsh" });
		const box = await composer();
		await userEvent.setup().type(box, "half");
		windowsAre(two());
		await reread();
		expect(windowTab("Carbon")).toHaveAttribute("aria-selected", "false");
		expect(windowTab("dev3 Agent 2 Primary")).toHaveAttribute("aria-selected", "true");
		expect(box).toHaveFocus();
		expect(box).toHaveValue("half");
		expect(screen.getByText("Window opened: Carbon")).toBeInTheDocument();
	});

	it("switches tmux, shows the terminal and hands it the keyboard in one click", async () => {
		follow();
		windowsAre(two());
		mount(migrated);
		await screen.findByRole("tab", { name: "Carbon" });
		const focus = vi.fn();
		const unsubscribe = subscribeTaskTerminalFocus(task.id, focus);
		await userEvent.setup().click(windowTab("Carbon"));
		expect(request.tmuxWindowNavigate).toHaveBeenCalledWith({ taskId: task.id, windowId: "@2" });
		await waitFor(() => expect(focus).toHaveBeenCalledWith({ currentPane: true }));
		unsubscribe();
		expect(windowTab("Carbon")).toHaveAttribute("aria-selected", "true");
		expect(screen.getByTestId("tmux").closest("[inert]")).toBeNull();
		// The terminal panel is labelled by the window tab on screen.
		expect(screen.getByTestId("tmux").closest('[role="tabpanel"]')).toHaveAttribute("aria-labelledby", windowTab("Carbon").id);
		expect(windowTab("Carbon")).toHaveAttribute("aria-controls", `${windowTab("Carbon").id}-panel`);
	});

	it("lets a newer tab click win over a window switch that answers late", async () => {
		follow();
		windowsAre(two());
		mount(migrated);
		await screen.findByRole("tab", { name: "Carbon" });
		let answer!: () => void;
		const switched = [win(1, "zsh", { home: true }), win(2, "Carbon", { active: true })];
		request.tmuxWindowNavigate.mockImplementation(() => new Promise((resolve) => { answer = () => resolve({ windows: switched }); }));
		fireEvent.click(windowTab("Carbon"));
		fireEvent.click(windowTab("dev3 Agent 1"));
		await act(async () => answer());
		expect(windowTab("dev3 Agent 1")).toHaveAttribute("aria-selected", "true");
	});

	it("keeps one tab for a window with several splits", async () => {
		follow();
		windowsAre([win(1, "zsh", { home: true, active: true, panes: 3 })]);
		mount(migrated);
		await screen.findByRole("tab", { name: "zsh, 3 panes" });
		expect(rowTabs()).toHaveLength(3);
	});

	it("dots any window that printed or rang while a chat is on screen, the active and home one too", async () => {
		follow();
		windowsAre(two());
		mount(migrated);
		await screen.findByRole("tab", { name: "Carbon" });
		windowsAre(two().map((w) => ({ ...w, activity: 200 })));
		await reread();
		expect(windowTab("zsh, new output")).toBeInTheDocument();
		expect(windowTab("Carbon, new output")).toBeInTheDocument();
		windowsAre(two().map((w) => ({ ...w, activity: 200, bell: w.home })));
		await reread();
		expect(windowTab("zsh, bell").querySelector('[data-window-marker="bell"]')).not.toBeNull();

		// On screen, the active window counts as seen.
		await userEvent.setup().click(windowTab("zsh, bell"));
		await waitFor(() => expect(windowTab("zsh, bell").querySelector("[data-window-marker]")).toBeNull());
		expect(windowTab("Carbon, new output")).toBeInTheDocument();
	});

	it("drops the window tabs when the session ends, and brings them back with a new one, staying on the chat", async () => {
		follow();
		focusHarnessChat(task.id, null);
		windowsAre(two());
		mount(migrated);
		await screen.findByRole("tab", { name: "Carbon" });
		act(() => terminal.props?.onEnded?.());
		expect(screen.queryByRole("tab", { name: "Carbon" })).toBeNull();
		expect(windowTab("dev3 Agent 2 Primary")).toHaveAttribute("aria-selected", "true");
		expect(screen.getByRole("button", { name: "New window" })).toBeInTheDocument();

		// A read that still lists the dying session changes nothing.
		await reread();
		expect(screen.queryByRole("tab", { name: "Carbon" })).toBeNull();

		windowsAre([]);
		await reread();
		windowsAre(two());
		await reread();
		expect(windowTab("Carbon")).toBeInTheDocument();
		expect(windowTab("dev3 Agent 2 Primary")).toHaveAttribute("aria-selected", "true");
	});

	it("brings the tabs back for an unknown window id", async () => {
		follow();
		windowsAre(two());
		mount(migrated);
		await screen.findByRole("tab", { name: "Carbon" });
		act(() => terminal.props?.onEnded?.());
		windowsAre([win(7, "fresh", { home: true, active: true })]);
		await reread();
		expect(windowTab("fresh")).toBeInTheDocument();
		expect(windowTab("dev3 Agent 2 Primary")).toHaveAttribute("aria-selected", "true");
	});

	it("offers × on the last window when a chat leads", async () => {
		follow();
		windowsAre([win(1, "zsh", { home: true, active: true })]);
		mount(migrated);
		await screen.findByRole("tab", { name: "zsh" });
		await userEvent.setup().click(screen.getByRole("button", { name: "Close zsh" }));
		expect(request.tmuxCloseWindow).toHaveBeenCalledWith({ taskId: task.id, windowId: "@1" });
	});

	it("offers no × on the last window while a terminal agent leads", async () => {
		windowsAre([win(1, "zsh", { home: true, active: true })]);
		mount();
		await screen.findByRole("tab", { name: /^zsh/ });
		expect(screen.queryByRole("button", { name: "Close zsh" })).toBeNull();
		windowTab(/^zsh/).focus();
		await userEvent.setup().keyboard("{Delete}");
		expect(request.tmuxCloseWindow).not.toHaveBeenCalled();
	});

	it("keeps one Terminal tab, with no + or ×, on the native backend", async () => {
		follow();
		windowsAre(two());
		mount({ ...migrated, terminalBackend: "native" });
		await screen.findByRole("tab", { name: "Terminal" });
		expect(tabNames()).toEqual(["dev3 Agent 2Primary", "dev3 Agent 1", "Terminal"]);
		act(() => terminal.props?.onEnded?.());
		expect(windowTab("Terminal")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "New window" })).toBeNull();
		expect(screen.queryByRole("button", { name: /^Close / })).toBeNull();
		expect(request.tmuxWindowNavigate).not.toHaveBeenCalled();
		await userEvent.setup().click(windowTab("Terminal"));
		expect(await screen.findByTestId("tmux")).toBeInTheDocument();
		expect(terminal.props).toMatchObject({ reopened: true, background: false });
	});

	it("opens a new window from a chat and shows it", async () => {
		follow();
		windowsAre(two());
		mount(migrated);
		await screen.findByRole("tab", { name: "Carbon" });
		await userEvent.setup().click(screen.getByRole("button", { name: "New window" }));
		expect(request.tmuxNewWindow).toHaveBeenCalledWith({ taskId: task.id });
		await waitFor(() => expect(windowTab("zsh")).toHaveAttribute("aria-selected", "true"));
	});

	it("names every window after the agents in it, before and after the first read", async () => {
		const agents = [{ id: DEV3_AGENT_ID }, { id: "synthetic", name: "Neon" }, { id: "other", name: "Carbon" }, { id: "third", name: "Opus" }];
		request.getAgents.mockResolvedValue(agents);
		const pane = (paneId: string, agentId: string, extra: object = {}) => ({ paneId, agentId, agentCmd: agentId, configId: null, sessionId: null, ...extra });
		const crowded = {
			...task,
			sessionState: { panes: [
				pane("%3", "synthetic", { main: true }),
				pane("%4", "other"),
				pane("%5", "synthetic"),
				pane("%6", "third", { window: "Opus" }),
				pane("%7", "third", { parked: true }),
			] },
		};
		let answer!: () => void;
		const windows = [
			win(1, "zsh", { home: true, active: true, paneIds: ["%3", "%4", "%5"] }),
			win(2, "node", { paneIds: ["%6"] }),
		];
		request.tmuxWindowNavigate.mockImplementation(() => new Promise((resolve) => { answer = () => resolve({ windows }); }));
		mount(crowded);
		await screen.findByRole("tab", { name: "Neon + Carbon Primary" });
		await act(async () => answer());
		expect(windowTab("Neon + Carbon, Primary, agent, working")).toBeInTheDocument();
		await userEvent.setup().pointer({ keys: "[MouseRight]", target: windowTab("Opus") });
		expect(screen.getByRole("menu", { name: "Opus" })).toBeInTheDocument();
		await userEvent.setup().keyboard("{Escape}");
		await userEvent.setup().dblClick(windowTab("Neon + Carbon, Primary, agent, working"));
		expect(screen.getByRole("textbox", { name: /Window name/ })).toHaveValue("Neon + Carbon");
	});

	it("says Terminal once the session is known to be gone", async () => {
		request.getAgents.mockResolvedValue([{ id: DEV3_AGENT_ID }, { id: "synthetic", name: "Neon" }]);
		let answer!: () => void;
		request.tmuxWindowNavigate.mockImplementation(() => new Promise((resolve) => { answer = () => resolve({ windows: [] }); }));
		mount();
		await screen.findByRole("tab", { name: "Neon Primary" });
		await act(async () => answer());
		expect(screen.getByRole("tab", { name: "Terminal Primary" })).toBeInTheDocument();
	});

	it("shows the terminal's actions only with the main window selected", async () => {
		follow();
		focusHarnessChat(task.id, null);
		windowsAre(two());
		mount(migrated);
		await screen.findByRole("button", { name: "Stop agent" });
		expect(screen.getByRole("button", { name: "Make primary" })).toBeInTheDocument();
		await userEvent.setup().click(windowTab("Carbon"));
		await waitFor(() => expect(screen.queryByRole("button", { name: "Stop agent" })).toBeNull());
		expect(screen.queryByRole("button", { name: "Make primary" })).toBeNull();
	});

	it("puts the terminal's actions, badge and agent mark on the main window, not the home one", async () => {
		const user = userEvent.setup();
		const apart = [win(1, "other", { home: true, active: true, paneIds: ["%4"] }), win(2, "main", { paneIds: ["%3"] })];
		windowsAre(apart);
		const view = mount();
		await screen.findByRole("tab", { name: "main, Primary, agent, working" });
		expect(windowTab("other")).not.toHaveTextContent("✦");
		view.unmount();

		follow();
		focusHarnessChat(task.id, null);
		windowsAre(apart);
		mount(migrated);
		await screen.findByRole("tab", { name: "other" });
		await act(async () => { await fetchPaneState(task.id); });
		expect(screen.queryByRole("button", { name: "Stop agent" })).toBeNull();
		await user.click(windowTab("main"));
		expect(await screen.findByRole("button", { name: "Stop agent" })).toBeInTheDocument();
	});

	it("keeps tmux order and mutes only the leading agent's window when home sits on another agent", async () => {
		focusHarnessChat(task.id, "first");
		const apart = () => [win(1, "main", { active: true, paneIds: ["%3"] }), win(2, "other", { home: true, paneIds: ["%4"] })];
		windowsAre(apart());
		mount();
		await screen.findByRole("tab", { name: "other" });
		windowsAre(apart().map((w) => ({ ...w, activity: 200 })));
		await reread();
		expect(rowOrder().slice(0, 2)).toEqual(["main, Primary, agent, working", "other, new output"]);
	});

	it("stays on the chat when the window switch or the new window fails", async () => {
		const user = userEvent.setup();
		follow();
		windowsAre(two());
		mount(migrated);
		await screen.findByRole("tab", { name: "Carbon" });
		request.tmuxWindowNavigate.mockImplementation(async ({ windowId }: { windowId?: string }) => {
			if (windowId) throw new Error("gone");
			return { windows: two() };
		});
		await user.click(windowTab("Carbon"));
		expect(windowTab("dev3 Agent 2 Primary")).toHaveAttribute("aria-selected", "true");
		request.tmuxNewWindow.mockRejectedValue(new Error("no server"));
		await user.click(screen.getByRole("button", { name: "New window" }));
		expect(windowTab("dev3 Agent 2 Primary")).toHaveAttribute("aria-selected", "true");
	});

	it("offers × on a dead terminal nobody reopened, and dismissing it leaves the chat on screen", async () => {
		follow();
		focusHarnessChat(task.id, "first");
		mount(migrated);
		await screen.findByRole("tab", { name: "Terminal" });
		await userEvent.setup().click(await screen.findByRole("button", { name: "Close Terminal" }));
		expect(screen.queryByRole("tab", { name: "Terminal" })).toBeNull();
		expect(windowTab("dev3 Agent 1")).toHaveAttribute("aria-selected", "true");
	});

	it("dismisses the resume tab with Delete", async () => {
		follow();
		focusHarnessChat(task.id, null);
		mount(migrated);
		const close = await screen.findByRole("button", { name: "Close Terminal" });
		expect(close).toHaveAttribute("tabindex", "-1");
		windowTab("Terminal").focus();
		await userEvent.setup().keyboard("{Delete}");
		expect(screen.queryByRole("tab", { name: "Terminal" })).toBeNull();
		expect(windowTab("dev3 Agent 2 Primary")).toHaveAttribute("aria-selected", "true");
		expect(windowTab("dev3 Agent 2 Primary")).toHaveFocus();
	});

	it("keeps an implicit choice implicit when the session comes back", async () => {
		follow();
		windowsAre(two());
		mount(migrated);
		await screen.findByRole("tab", { name: "Carbon" });
		act(() => terminal.props?.onEnded?.());
		windowsAre([]);
		await reread();
		windowsAre(two());
		await reread();
		expect(windowTab("Carbon")).toBeInTheDocument();
		expect(windowTab("dev3 Agent 2 Primary")).toHaveAttribute("aria-selected", "true");
		expect(sessionStorage.getItem(`dev3-chat-tab:${task.id}`)).toBeNull();
	});

	it("keeps the terminal panel labelled while its tab is the rename field", async () => {
		follow();
		focusHarnessChat(task.id, null);
		windowsAre(two());
		mount(migrated);
		(await screen.findByRole("tab", { name: "zsh" })).focus();
		await userEvent.setup().keyboard("{F2}");
		expect(screen.getByRole("textbox", { name: /Window name/ })).toBeInTheDocument();
		const panel = screen.getByTestId("tmux").closest('[role="tabpanel"]')!;
		expect(document.getElementById(panel.getAttribute("aria-labelledby")!)).toHaveTextContent("zsh");
	});

	it("flashes no dead window when a sleeping task wakes", async () => {
		follow();
		windowsAre(two());
		const view = mount(migrated);
		await screen.findByRole("tab", { name: "Carbon" });
		const shown = (record: Task) => view.rerender(
			<I18nProvider>
				<TaskPanelInstances tasks={[record]} />
				<TaskWorkspacePane {...ids} tasks={[record]} projects={[]} navigate={vi.fn()} dispatch={view.dispatch} inlineDiffRequest={null} onCloseInlineDiff={vi.fn()} />
			</I18nProvider>,
		);
		shown({ ...migrated, hibernated: true });
		request.tmuxWindowNavigate.mockImplementation(() => new Promise(() => {}));
		shown(migrated);
		expect(screen.queryByRole("tab", { name: "Carbon" })).toBeNull();
		expect(windowTab("Terminal")).toBeInTheDocument();
	});

	it("closes the last window of a chat-led task from its context menu", async () => {
		const user = userEvent.setup();
		follow();
		windowsAre([win(1, "zsh", { home: true, active: true })]);
		mount(migrated);
		await user.pointer({ keys: "[MouseRight]", target: await screen.findByRole("tab", { name: "zsh" }) });
		await user.click(screen.getByRole("menuitem", { name: "Close window" }));
		expect(request.tmuxCloseWindow).toHaveBeenCalledWith({ taskId: task.id, windowId: "@1" });
	});

	it("remembers side-by-side panes for the terminal while a chat stays on screen", async () => {
		follow();
		windowsAre([win(1, "zsh", { home: true, active: true, sideBySide: true })]);
		mount(migrated);
		await screen.findByRole("tab", { name: "zsh" });
		await waitFor(() => expect(lastKnownSideBySide(task.id)).toBe(true));
		expect(windowTab("dev3 Agent 2 Primary")).toHaveAttribute("aria-selected", "true");
	});

	it("gives the terminal a toolbar slot in the row only while it is on screen", async () => {
		const user = userEvent.setup();
		follow();
		windowsAre(two());
		mount(migrated);
		await screen.findByRole("tab", { name: "Carbon" });
		expect(terminal.props?.toolbarSlot).toBeNull();
		await user.click(windowTab("Carbon"));
		await waitFor(() => expect(terminal.props?.toolbarSlot).toBeInstanceOf(HTMLElement));
		expect(row()!.parentElement!.parentElement).toContainElement(terminal.props!.toolbarSlot!);
		await user.click(windowTab("dev3 Agent 1"));
		expect(terminal.props?.toolbarSlot).toBeNull();
	});

	it("tells the terminal which window is active", async () => {
		follow();
		windowsAre(two());
		mount(migrated);
		await waitFor(() => expect(terminal.props?.activeWindowId).toBe("@1"));
		await userEvent.setup().click(windowTab("Carbon"));
		await waitFor(() => expect(terminal.props?.activeWindowId).toBe("@2"));
	});

	it("forgets the active window when the row goes away", async () => {
		follow();
		windowsAre(two());
		const view = mount(migrated);
		await waitFor(() => expect(terminal.props?.activeWindowId).toBe("@1"));
		const mounts = terminal.mounts;
		const chatless = { ...task, harnessChats: undefined };
		view.rerender(
			<I18nProvider>
				<TaskPanelInstances tasks={[chatless]} />
				<TaskWorkspacePane {...ids} tasks={[chatless]} projects={[]} navigate={vi.fn()} dispatch={vi.fn()} inlineDiffRequest={null} onCloseInlineDiff={vi.fn()} />
			</I18nProvider>,
		);
		await waitFor(() => expect(terminal.props?.activeWindowId).toBeNull());
		expect(row()).toBeNull();
		// The same workspace, not a new one that starts empty.
		expect(terminal.mounts).toBe(mounts);
	});

	it("moves focus over every tab with the arrows and acts on window tabs only", async () => {
		const user = userEvent.setup();
		follow();
		windowsAre(two());
		mount(migrated);
		await screen.findByRole("tab", { name: "Carbon" });
		expect(rowTabs().filter((tab) => tab.tabIndex === 0)).toEqual([windowTab("dev3 Agent 2 Primary")]);
		windowTab("dev3 Agent 1").focus();
		await user.keyboard("{F2}{Delete}");
		expect(screen.queryByRole("textbox", { name: /Window name/ })).toBeNull();
		expect(request.tmuxCloseWindow).not.toHaveBeenCalled();
		await user.keyboard("{ArrowRight}");
		expect(windowTab("zsh")).toHaveFocus();
		await user.keyboard("{End}");
		expect(windowTab("Carbon")).toHaveFocus();
		await user.keyboard("{ArrowRight}");
		expect(windowTab("dev3 Agent 2 Primary")).toHaveFocus();
		expect(request.tmuxWindowNavigate).not.toHaveBeenCalledWith(expect.objectContaining({ windowId: expect.anything() }));
		await user.keyboard("{End}{F2}");
		expect(screen.getByRole("textbox", { name: /Window name/ })).toHaveValue("Carbon");
		expect(tabLabels()).not.toContain("Carbon");
	});

	it("hides the row while the inline diff is open and keeps its unread dots", async () => {
		follow();
		windowsAre(two());
		const view = mount(migrated);
		await screen.findByRole("tab", { name: "Carbon" });
		windowsAre(two().map((w) => ({ ...w, activity: w.home ? w.activity : 200 })));
		await reread();
		expect(windowTab("Carbon, new output")).toBeInTheDocument();
		const withDiff = (inlineDiffRequest: unknown) => view.rerender(
			<I18nProvider>
				<TaskPanelInstances tasks={[migrated]} />
				<TaskWorkspacePane {...ids} tasks={[migrated]} projects={[]} navigate={vi.fn()} dispatch={view.dispatch} inlineDiffRequest={inlineDiffRequest as never} onCloseInlineDiff={vi.fn()} />
			</I18nProvider>,
		);
		withDiff({ mode: "branch" });
		expect(row()).toBeNull();
		withDiff(null);
		expect(windowTab("Carbon, new output")).toBeInTheDocument();
	});
});

describe("a dev3 task's terminal tabs", () => {
	const joined = (paneId: string) => ({ ...task.sessionState!.panes[0], paneId, main: false });
	const dev3 = (panes: ReturnType<typeof joined>[], extra: Partial<Task> = {}): Task => ({ ...task, agentId: "builtin-dev3", harnessChats: undefined, sessionState: { panes }, ...extra });
	const element = (record: Task) => (
		<I18nProvider>
			<TaskPanelInstances tasks={[record]} />
			<TaskWorkspacePane {...ids} tasks={[record]} projects={[]} navigate={vi.fn()} dispatch={vi.fn()} inlineDiffRequest={null} onCloseInlineDiff={vi.fn()} />
		</I18nProvider>
	);

	it("stays away while no terminal agent joined, and from a parked or hibernated task", () => {
		for (const record of [dev3([]), dev3([{ ...joined("%5"), parked: true } as ReturnType<typeof joined>]), dev3([joined("%5")], { hibernated: true })]) {
			const view = mount(record);
			expect(row()).toBeNull();
			view.unmount();
		}
	});

	it("closes when the last agent's terminal ends, and comes back only for an agent that joins later", async () => {
		const view = mount(dev3([joined("%5")]));
		await userEvent.setup().click(await screen.findByRole("tab", { name: "Terminal" }));
		expect(screen.getByRole("tab", { name: "Terminal", selected: true })).toBeInTheDocument();
		act(() => terminal.props?.onEnded?.());
		expect(row()).toBeNull();
		view.rerender(element(dev3([joined("%9")])));
		expect(screen.getByRole("tab", { name: "dev3 Agent Primary", selected: true })).toBeInTheDocument();
	});

	it("goes to the terminal and back to the conversation", async () => {
		const user = userEvent.setup();
		_resetHarnessChatSelectionForTests();
		sessionStorage.clear();
		mount(dev3([joined("%5")]));
		await user.click(await screen.findByRole("tab", { name: "Terminal" }));
		expect(screen.getByRole("tab", { name: "Terminal" })).toHaveAttribute("aria-selected", "true");
		expect(screen.getByTestId("tmux").closest("[inert]")).toBeNull();
		await user.click(screen.getByRole("tab", { name: "dev3 Agent Primary" }));
		expect(screen.getByRole("tab", { name: "dev3 Agent Primary" })).toHaveAttribute("aria-selected", "true");
		expect(screen.getByTestId("tmux").closest("[inert]")).not.toBeNull();
	});

	it("closes its last window from the row", async () => {
		windowsAre([win(1, "zsh", { home: true, active: true })]);
		mount(dev3([joined("%5")]));
		await userEvent.setup().click(await screen.findByRole("button", { name: "Close zsh" }));
		expect(request.tmuxCloseWindow).toHaveBeenCalledWith({ taskId: task.id, windowId: "@1" });
	});

	it("shows a native terminal as one tab it can close, with no new-tab button", async () => {
		mount(dev3([], { userTerminal: { backend: "native", openedAt: "x" } }));
		expect(screen.queryByRole("button", { name: /new/i })).toBeNull();
		await userEvent.setup().click(await screen.findByRole("button", { name: "Close Terminal" }));
		expect(request.tmuxCloseWindow).toHaveBeenCalledWith({ taskId: task.id, windowId: undefined });
	});
});
