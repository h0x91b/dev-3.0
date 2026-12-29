import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DEV3_AGENT_ID } from "../../../shared/dev3-agent";
import type { HarnessConversation } from "../../../shared/harness-conversation";
import type { Task } from "../../../shared/types";
import { focusHarnessChat } from "../../harness/chat-selection";
import { _noteGestureForTests, _resetComposerEntryForTests } from "../../harness/composer-entry-focus";
import { _resetComposerMemory } from "../../harness/HarnessComposer";
import { I18nProvider } from "../../i18n";
import { installTaskPanelBuiltins } from "../../task-panels/__tests__/install-builtins";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";
import TaskWorkspacePane from "../TaskWorkspacePane";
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
		await screen.findByRole("tab", { name: new RegExp(`^${OWN_AGENT_NAME} 1`) });
		clickTab(`${OWN_AGENT_NAME} 1`);
		await waitFor(() => expect(composer()).toHaveFocus());
		fireEvent.change(composer()!, { target: { value: "for the first chat" } });

		clickTab(`${OWN_AGENT_NAME} 2`);
		await waitFor(() => expect(composer()).toHaveFocus());
		expect((composer() as HTMLTextAreaElement).value).toBe("");

		clickTab(`${OWN_AGENT_NAME} 1`);
		await waitFor(() => expect(composer()).toHaveFocus());
		expect((composer() as HTMLTextAreaElement).value).toBe("for the first chat");
	});
});
