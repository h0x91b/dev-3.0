import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DEV3_AGENT_ID } from "../../../shared/dev3-agent";
import { harnessConversationKey } from "../../../shared/harness-chats";
import type { HarnessConversation } from "../../../shared/harness-conversation";
import type { Task } from "../../../shared/types";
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
import { pasteTargetKind, requestTerminalPaste } from "../../terminal-paste-request";

const request = vi.hoisted(() => ({
	exitCopyModeAllPanes: vi.fn().mockResolvedValue(undefined),
	getAgents: vi.fn(),
	taskPaneState: vi.fn(),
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
}));
const confirm = vi.hoisted(() => vi.fn());
vi.mock("../../confirm", () => ({ confirm }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false, getRpcConnectionState: () => "connected" }));
const terminal = vi.hoisted(() => ({ props: null as null | { taskId: string; background?: boolean; secondary?: boolean; reopened?: boolean; onEnded?: () => void }, mounts: 0 }));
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
			account: { id: "fake", label: "Fake", email: null, signedIn: true, status: "ready" },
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
	terminal.props = null;
	terminal.mounts = 0;
	focusHarnessChat(task.id, null);
	await installTaskPanelBuiltins();
	request.getAgents.mockResolvedValue([{ id: DEV3_AGENT_ID }]);
	request.taskPaneState.mockResolvedValue({ agentPanes: [{ paneId: "%3", main: false, agent: "Synthetic" }] });
	request.getHarnessConversation.mockResolvedValue(conversation());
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
	expect(screen.getByRole("tab", { name: "dev3 Agent 1", selected: true })).toHaveFocus();
	expect(await composer()).toHaveValue("first draft");
	await user.keyboard("{End}");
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
	expect(screen.getByRole("status")).toHaveTextContent("Migrating to dev3 Agent");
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

it("ignores a removed chat and falls back to the original terminal when the harness is disabled", async () => {
	focusHarnessChat(task.id, "removed");
	mount();
	await screen.findByRole("tab", { name: "Terminal Primary", selected: true });
	act(() => { window.dispatchEvent(new CustomEvent("rpc:agentsUpdated", { detail: [] })); });
	await waitFor(() => expect(screen.queryByRole("tablist")).toBeNull());
	expect(request.getHarnessConversation).not.toHaveBeenCalled();
	expect(screen.getByTestId("tmux").closest("[inert]")).toBeNull();
});

const tabNames = () => within(screen.getByRole("tablist", { name: "Task conversations" })).getAllByRole("tab").map((tab) => tab.textContent);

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
		expect(screen.queryByRole("button", { name: "Hide terminal" })).toBeNull();
	});

	it("drops an ended terminal for the primary chat without lifecycle offers, and reopens it only on request", async () => {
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
		await user.click(screen.getByRole("button", { name: "Show terminal" }));
		await screen.findByRole("tab", { name: "Terminal", selected: true });
		expect(terminal.props).toMatchObject({ secondary: true, reopened: true });
		expect(terminal.mounts).toBe(2);
	});

	it("hides a running terminal without stopping anything and brings it back", async () => {
		const user = userEvent.setup();
		mount(migrated);
		await screen.findByRole("tab", { name: "Terminal", selected: true });
		const mounted = screen.getByTestId("tmux");
		await user.click(screen.getByRole("button", { name: "Hide terminal" }));
		await screen.findByRole("tab", { name: "dev3 Agent 2 Primary", selected: true });
		expect(screen.queryByRole("tab", { name: "Terminal" })).toBeNull();
		expect(screen.getByTestId("tmux")).toBe(mounted);
		expect(request.stopFormerPrimary).not.toHaveBeenCalled();
		expect(request.abortHarnessTurn).not.toHaveBeenCalled();
		await user.click(screen.getByRole("button", { name: "Show terminal" }));
		await screen.findByRole("tab", { name: "Terminal", selected: true });
		expect(screen.getByTestId("tmux")).toBe(mounted);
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

	it("keeps the terminal's own wake screen one tab away, even after that terminal ended or was hidden", async () => {
		const user = userEvent.setup();
		follow();
		const view = mount({ ...asleep, hibernated: false });
		await screen.findByRole("tab", { name: "Terminal" });
		act(() => terminal.props?.onEnded?.());
		view.unmount();
		mount(asleep);
		await user.click(await screen.findByRole("button", { name: "Show terminal" }));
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
