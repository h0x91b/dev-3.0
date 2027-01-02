import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DEV3_AGENT_ID } from "../../../shared/dev3-agent";
import { harnessConversationKey } from "../../../shared/harness-chats";
import type { HarnessConversation } from "../../../shared/harness-conversation";
import type { Task, TmuxWindowEntry } from "../../../shared/types";
import { _resetHarnessChatSelectionForTests, focusHarnessChat } from "../../harness/chat-selection";
import { _resetComposerMemory } from "../../harness/HarnessComposer";
import { HARNESS_EVENT } from "../../harness/useHarnessConversation";
import { _resetUnsentText } from "../../unsent-text";
import { fetchPaneState } from "../../pane-state-bus";
import { I18nProvider } from "../../i18n";
import { activeDockKey, getTaskDock } from "../../task-panels/dock-store";
import { installTaskPanelBuiltins } from "../../task-panels/__tests__/install-builtins";
import { SESSION_PANEL_ID } from "../../task-panels/session-panel";
import TaskPanelInstances from "../../task-panels/TaskPanelInstances";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";
import TaskWorkspacePane from "../TaskWorkspacePane";
import { subscribeTaskTerminalFocus } from "../../terminal-focus-request";
import { _resetTerminalWidthForTests } from "../../terminal-width";
import { notifyTmuxWindowsChanged } from "../../terminal-window-nav";
import { applyBuiltinPlugins } from "../../plugins/runtime";
import { BUILTIN_TERMINAL_TAB_DECORATIONS_PLUGIN } from "../../terminal-tab-decorations/builtins";
import { BUILTIN_TERMINAL_WINDOW_MENU_PLUGIN } from "../../terminal-window-menu/builtins";
import { OWN_AGENT_NAME } from "../../../shared/own-agent-name";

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
	closeHarnessChat: vi.fn(),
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
const terminal = vi.hoisted(() => ({ props: null as null | { taskId: string; background?: boolean; secondary?: boolean; workspaceTabs?: boolean; toolbarSlot?: HTMLElement | null; activeWindowId?: string | null; onEnded?: () => void }, mounts: 0 }));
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
		interrupted: false, newerVersion: false, queued: 0, questions: { open: [], settled: [] }, approval: null,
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
	_resetUnsentText();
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
	mount();
	const terminal = screen.getByTestId("tmux");
	await screen.findByRole("tab", { name: "Terminal Primary", selected: true });
	act(() => focusHarnessChat(task.id, "first"));
	await user.type(await composer(), "first draft");
	expect(terminal.closest("[inert]")).toBeTruthy();
	expect(activeDockKey(task.id)).toBe(first);
	expect(getTaskDock(first).open).toContain(SESSION_PANEL_ID);
	expect(screen.getByTestId("task-dock")).not.toHaveAttribute("data-drawer");
	expect(screen.getByTestId("session-panel")).toBeInTheDocument();
	await user.click(screen.getByRole("tab", { name: `${OWN_AGENT_NAME} 2` }));
	expect(await composer()).toHaveValue("");
	await user.type(await composer(), "second draft");
	await user.click(screen.getByRole("tab", { name: "Terminal Primary" }));
	expect(screen.getByTestId("tmux")).toBe(terminal);
	expect(terminal.closest("[inert]")).toBeNull();
	expect(activeDockKey(task.id)).toBe(task.id);
	expect(request.exitCopyModeAllPanes).toHaveBeenCalledTimes(1);
	await user.keyboard("{ArrowRight}");
	expect(screen.getByRole("tab", { name: `${OWN_AGENT_NAME} 1`, selected: false })).toHaveFocus();
	await user.keyboard("{Enter}");
	expect(screen.getByRole("tab", { name: `${OWN_AGENT_NAME} 1`, selected: true })).toHaveFocus();
	expect(await composer()).toHaveValue("first draft");
	await user.keyboard("{End}{Enter}");
	expect(await composer()).toHaveValue("second draft");
	await user.click(screen.getByTestId("harness-send"));
	expect(request.sendHarnessMessage).toHaveBeenCalledWith(expect.objectContaining({ projectId: ids.projectId, taskId: second, text: "second draft" }));
	expect(request.setPrimaryChat).not.toHaveBeenCalled();
	await waitFor(async () => expect(await composer()).toHaveValue(""));
	await user.click(screen.getByRole("tab", { name: `${OWN_AGENT_NAME} 1` }));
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
	await user.click(screen.getByRole("tab", { name: `${OWN_AGENT_NAME} 2` }));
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
	await screen.findByRole("tab", { name: `${OWN_AGENT_NAME} 2 Primary` });
	expect(screen.queryByRole("button", { name: "Stop agent" })).toBeNull();
	expect(screen.queryByRole("button", { name: "Make primary" })).toBeNull();
});

describe("a hibernated task", () => {
	const asleep = { ...task, primaryChatId: "second", hibernated: true };
	const follow = () => { _resetHarnessChatSelectionForTests(); sessionStorage.clear(); };

	it("opens its main dev3 chat asleep, mounts no terminal behind it, and sends to that chat with the wake", async () => {
		const user = userEvent.setup();
		follow();
		mount(asleep);
		await screen.findByRole("tab", { name: `${OWN_AGENT_NAME} 2 Primary`, selected: true });
		expect(await screen.findByTestId("harness-hibernated")).toHaveTextContent("terminal agents stay stopped");
		expect(screen.queryByTestId("tmux")).toBeNull();
		expect(request.wakeDev3Task).not.toHaveBeenCalled();
		await user.type(await composer(), "carry on");
		await user.click(screen.getByRole("button", { name: "Wake and send" }));
		expect(request.sendHarnessMessage).toHaveBeenCalledWith(expect.objectContaining({ ...ids, taskId: second, text: "carry on", wake: true }));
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

const windowTab = (name: string | RegExp) => screen.getByRole("tab", { name });

describe("one row for chats and tmux windows", () => {
	const migrated = { ...task, primaryChatId: "second" };
	const two = () => [win(1, "zsh", { home: true, active: true }), win(2, "Carbon")];
	const follow = () => { _resetHarnessChatSelectionForTests(); sessionStorage.clear(); };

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
		fireEvent.click(windowTab(`${OWN_AGENT_NAME} 1`));
		await act(async () => answer());
		expect(windowTab(`${OWN_AGENT_NAME} 1`)).toHaveAttribute("aria-selected", "true");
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
		expect(windowTab(`${OWN_AGENT_NAME} 2 Primary`)).toHaveAttribute("aria-selected", "true");
		request.tmuxNewWindow.mockRejectedValue(new Error("no server"));
		await user.click(screen.getByRole("button", { name: "New window" }));
		expect(windowTab(`${OWN_AGENT_NAME} 2 Primary`)).toHaveAttribute("aria-selected", "true");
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
});

describe("closing a chat tab", () => {
	const second = `${OWN_AGENT_NAME} 2`;
	const left = { ...task, harnessChats: [task.harnessChats![0]] };

	it("closes an idle chat at once with Delete, and asks before it cuts off work or unsent text", async () => {
		const user = userEvent.setup();
		request.closeHarnessChat.mockResolvedValue({ closed: true, task: left });
		const { dispatch } = mount();
		const tab = await screen.findByRole("tab", { name: second });
		act(() => tab.focus());
		await user.keyboard("{Delete}");
		expect(request.closeHarnessChat).toHaveBeenCalledExactlyOnceWith({ ...ids, chatId: "second" });
		expect(confirm).not.toHaveBeenCalled();
		await waitFor(() => expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", task: left }));

		request.closeHarnessChat.mockClear().mockResolvedValueOnce({ closed: false });
		confirm.mockResolvedValueOnce(false);
		await user.click(screen.getByRole("button", { name: `Close ${second}` }));
		await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
		expect(request.closeHarnessChat).toHaveBeenCalledOnce();

		request.closeHarnessChat.mockClear();
		act(() => focusHarnessChat(task.id, "second"));
		await user.type(await composer(), "half a thought");
		confirm.mockResolvedValueOnce(true);
		await user.click(screen.getByRole("button", { name: `Close ${second}` }));
		await waitFor(() => expect(request.closeHarnessChat).toHaveBeenCalledExactlyOnceWith({ ...ids, chatId: "second", force: true }));
	});

	it("asks before it drops a draft set aside with Ctrl+S, and Cancel leaves it there to take back", async () => {
		const user = userEvent.setup();
		focusHarnessChat(task.id, "second");
		mount();
		await user.type(await composer(), "set aside");
		await user.keyboard("{Control>}s{/Control}");
		await waitFor(async () => expect(await composer()).toHaveValue(""));
		confirm.mockResolvedValueOnce(false);
		await user.click(screen.getByRole("button", { name: `Close ${second}` }));
		await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
		expect(request.closeHarnessChat).not.toHaveBeenCalled();
		await user.click(await composer());
		await user.keyboard("{Control>}s{/Control}");
		await waitFor(async () => expect(await composer()).toHaveValue("set aside"));
	});

	it("offers no close on the primary, and shows it once the chat on screen is closed", async () => {
		windowsAre([win(1, "zsh", { home: true, active: true })]);
		focusHarnessChat(task.id, "second");
		const record = { ...task, primaryChatId: "first" };
		const view = mount(record);
		await screen.findByRole("tab", { name: second, selected: true });
		expect(screen.queryByRole("button", { name: `Close ${OWN_AGENT_NAME} 1` })).toBeNull();
		const closed = { ...record, harnessChats: left.harnessChats };
		view.rerender(
			<I18nProvider>
				<TaskWorkspacePane {...ids} tasks={[closed]} projects={[]} navigate={vi.fn()} dispatch={vi.fn()} inlineDiffRequest={null} onCloseInlineDiff={vi.fn()} />
			</I18nProvider>,
		);
		await screen.findByRole("tab", { name: `${OWN_AGENT_NAME} 1 Primary`, selected: true });
	});
});

it("drops the row for a chat left alone and brings it back for a new terminal, keeping the text and focus in the message box", async () => {
	_resetHarnessChatSelectionForTests();
	sessionStorage.clear();
	mount({ ...task, harnessChats: task.harnessChats!.slice(0, 1), primaryChatId: "first" });
	const box = await composer();
	expect(screen.queryByRole("tablist", { name: "Agents and terminals" })).toBeNull();
	await userEvent.setup().type(box, "half a thought");
	const reread = () => act(async () => { notifyTmuxWindowsChanged(task.id); });
	windowsAre([win(1, "zsh", { active: true })]);
	await reread();
	expect(await screen.findByRole("tab", { name: "zsh" })).toBeInTheDocument();
	windowsAre([]);
	await reread();
	await waitFor(() => expect(screen.queryByRole("tab", { name: "zsh" })).toBeNull());
	expect(await composer()).toBe(box);
	expect(box).toHaveFocus();
	expect(box).toHaveValue("half a thought");
});

describe("a dev3 task's terminal tabs", () => {
	const joined = (paneId: string) => ({ ...task.sessionState!.panes[0], paneId, main: false });
	const dev3 = (panes: ReturnType<typeof joined>[], extra: Partial<Task> = {}): Task => ({ ...task, agentId: "builtin-dev3", harnessChats: undefined, sessionState: { panes }, ...extra });

	it("goes to the terminal and back to the conversation", async () => {
		const user = userEvent.setup();
		_resetHarnessChatSelectionForTests();
		sessionStorage.clear();
		mount(dev3([joined("%5")]));
		await user.click(await screen.findByRole("tab", { name: "Terminal" }));
		expect(screen.getByRole("tab", { name: "Terminal" })).toHaveAttribute("aria-selected", "true");
		expect(screen.getByTestId("tmux").closest("[inert]")).toBeNull();
		await user.click(screen.getByRole("tab", { name: `${OWN_AGENT_NAME} Primary` }));
		expect(screen.getByRole("tab", { name: `${OWN_AGENT_NAME} Primary` })).toHaveAttribute("aria-selected", "true");
		expect(screen.getByTestId("tmux").closest("[inert]")).not.toBeNull();
	});
});
