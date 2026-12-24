import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DEV3_AGENT_ID } from "../../../shared/dev3-agent";
import type { HarnessConversation } from "../../../shared/harness-conversation";
import type { Task } from "../../../shared/types";
import { focusHarnessChat } from "../../harness/chat-selection";
import { _noteGestureForTests, _resetComposerEntryForTests, requestComposerEntry } from "../../harness/composer-entry-focus";
import { harnessConversationKey } from "../../../shared/harness-chats";
import { _resetComposerMemory } from "../../harness/HarnessComposer";
import { I18nProvider } from "../../i18n";
import { installTaskPanelBuiltins } from "../../task-panels/__tests__/install-builtins";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";
import TaskWorkspacePane from "../TaskWorkspacePane";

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
}));
vi.mock("../../confirm", () => ({ confirm: vi.fn() }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false, getRpcConnectionState: () => "connected" }));
vi.mock("../TaskTerminal", () => ({ default: () => <div data-testid="tmux" /> }));
installImmediateIntersectionObserver();

const ids = { projectId: "project", taskId: "example" };
const task: Task = {
	id: ids.taskId, projectId: ids.projectId, seq: 1, title: "Example", description: "", status: "in-progress",
	baseBranch: "main", branchName: "topic", groupId: null, variantIndex: null, worktreePath: "/tmp/example",
	agentId: "synthetic", configId: null, createdAt: "", updatedAt: "",
	sessionState: { panes: [{ main: true, paneId: "%3", agentId: "synthetic", agentCmd: "synthetic", configId: null, sessionId: null }] },
	harnessChats: ["first", "second"].map((id) => ({ id, accountId: "fake", accountLabel: "Fake", configId: "dev3-never-ask" })),
};

const conversation = (): HarnessConversation => ({
	messages: [], truncated: false, sessionId: "session-1", runningRunId: null, runningMessage: null, runStarts: {}, runStats: {},
	interrupted: false, newerVersion: false, queued: 0, questions: { open: [], settled: [] }, approval: null, extensionFailure: null,
	unsentTurn: null, queue: { items: [], together: true, held: false, waitsFor: null },
	composer: {
		account: { id: "fake", label: "Fake", signedIn: true, status: "ready" },
		choice: { accountId: "fake", model: { provider: "fake", id: "text" }, thinkingLevel: null },
	},
});

const composer = () => screen.queryByTestId("harness-composer-input");
const tab = (name: string) => screen.getByRole("tab", { name: new RegExp(`^${name}`) });

/** A mouse click as the app sees one: a trusted press first, then a click with a click count. */
function clickTab(name: string) {
	_noteGestureForTests();
	fireEvent.click(tab(name), { detail: 1 });
}

function workspace(shown: Task = task) {
	return (
		<I18nProvider>
			<TaskWorkspacePane {...ids} tasks={[shown]} projects={[]} navigate={vi.fn()} dispatch={vi.fn()} inlineDiffRequest={null} onCloseInlineDiff={vi.fn()} />
		</I18nProvider>
	);
}

function mount() {
	return render(workspace());
}

beforeEach(async () => {
	vi.clearAllMocks();
	sessionStorage.clear();
	_resetComposerMemory();
	_resetComposerEntryForTests();
	focusHarnessChat(task.id, null);
	await installTaskPanelBuiltins();
	request.getAgents.mockResolvedValue([{ id: DEV3_AGENT_ID }]);
	request.taskPaneState.mockResolvedValue({ agentPanes: [{ paneId: "%3", main: false, agent: "Synthetic" }] });
	request.getHarnessConversation.mockImplementation(async () => conversation());
});

describe("chat tabs and the composer", () => {
	it("puts the keyboard in the composer of each chat tab the user clicks", async () => {
		mount();
		await screen.findByRole("tab", { name: /^dev3 Agent 1/ });
		clickTab("dev3 Agent 1");
		await waitFor(() => expect(composer()).toHaveFocus());
		fireEvent.change(composer()!, { target: { value: "for the first chat" } });

		clickTab("dev3 Agent 2");
		await waitFor(() => expect(composer()).toHaveFocus());
		expect((composer() as HTMLTextAreaElement).value).toBe("");

		clickTab("dev3 Agent 1");
		await waitFor(() => expect(composer()).toHaveFocus());
		expect((composer() as HTMLTextAreaElement).value).toBe("for the first chat");
	});

	it("keeps focus on the tab strip when chats are switched with the arrow keys", async () => {
		mount();
		await screen.findByRole("tab", { name: /^dev3 Agent 1/ });
		tab("Terminal").focus();
		_noteGestureForTests();
		fireEvent.keyDown(tab("Terminal"), { key: "ArrowRight" });
		expect(tab("dev3 Agent 1")).toHaveFocus();
		// Enter on the focused tab: a click with no pointer behind it.
		fireEvent.click(tab("dev3 Agent 1"), { detail: 0 });
		await screen.findByTestId("harness-composer");
		await act(async () => {});
		expect(tab("dev3 Agent 1")).toHaveFocus();
	});

	it("never focuses a chat's composer when the Terminal tab is chosen", async () => {
		mount();
		await screen.findByRole("tab", { name: /^dev3 Agent 1/ });
		clickTab("dev3 Agent 1");
		await waitFor(() => expect(composer()).toHaveFocus());
		clickTab("Terminal");
		await waitFor(() => expect(composer()).toBeNull());
		expect(document.activeElement?.closest("[data-testid=harness-composer]")).toBeNull();
	});

	it("leaves a chat alone when it opens without the user choosing it", async () => {
		mount();
		await screen.findByRole("tab", { name: /^dev3 Agent 1/ });
		act(() => focusHarnessChat(task.id, "second"));
		await screen.findByTestId("harness-composer");
		await act(async () => {});
		expect(composer()).not.toHaveFocus();
	});
	it("does not take focus back when the same chat remounts in the background right after a click in its text", async () => {
		const view = mount();
		await screen.findByRole("tab", { name: /^dev3 Agent 1/ });
		clickTab("dev3 Agent 1");
		await waitFor(() => expect(composer()).toHaveFocus());
		// A click in the transcript: a trusted press inside this task's chat, which leaves focus on the page.
		_noteGestureForTests(performance.now(), screen.getByTestId("harness-conversation-view"));
		composer()!.blur();
		// A wake or status change hides the chat tabs and brings them back: the chat mounts again on its own.
		view.rerender(workspace({ ...task, hibernated: true }));
		await waitFor(() => expect(composer()).toBeNull());
		view.rerender(workspace());
		await screen.findByTestId("harness-composer");
		await act(async () => {});
		expect(document.activeElement).toBe(document.body);
	});

	it("focuses a dev3 task's conversation on the first click back from its terminal tab", async () => {
		render(workspace({ ...task, agentId: DEV3_AGENT_ID, harnessChats: undefined, sessionState: { panes: [{ ...task.sessionState!.panes[0], paneId: "%5", main: false }] } }));
		await screen.findByRole("tab", { name: /^dev3 Agent/ });
		// Mounted behind the terminal, as it stays while the user works there.
		await waitFor(() => expect(composer()).not.toBeNull());
		clickTab("Terminal");
		expect(composer()).not.toHaveFocus();

		clickTab("dev3 Agent");
		await waitFor(() => expect(composer()).toHaveFocus());
	});

	it("still focuses a chat the user launches, even right after working in another chat of the task", async () => {
		mount();
		await screen.findByRole("tab", { name: /^dev3 Agent 1/ });
		clickTab("dev3 Agent 1");
		await waitFor(() => expect(composer()).toHaveFocus());
		_noteGestureForTests(performance.now(), composer());
		requestComposerEntry(harnessConversationKey(task.id, "second"));
		act(() => focusHarnessChat(task.id, "second"));
		await waitFor(() => expect(composer()).toHaveFocus());
		expect(tab("dev3 Agent 2").getAttribute("aria-selected")).toBe("true");
	});
});
