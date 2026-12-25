import { act, fireEvent, render, screen } from "@testing-library/react";
import type { Project, Task } from "../../../shared/types";
import { I18nProvider } from "../../i18n";
import TaskWorkspacePane from "../TaskWorkspacePane";
import TaskPanelInstances from "../../task-panels/TaskPanelInstances";
import { installTaskPanelBuiltins } from "../../task-panels/__tests__/install-builtins";
import { _resetHarnessChatSelectionForTests } from "../../harness/chat-selection";

const mounts = vi.hoisted(() => ({ conversation: 0 }));

vi.mock("../../rpc", () => ({
	api: { request: {
		exitCopyModeAllPanes: vi.fn(() => Promise.resolve()),
		getTaskReview: vi.fn(() => Promise.resolve(null)),
		getAgentRateLimits: async () => null,
		getHarnessConversation: vi.fn(() => new Promise(() => {})),
		getBranchStatus: vi.fn(() => new Promise(() => {})),
		getAgents: vi.fn(() => Promise.resolve([])),
		tmuxWindowNavigate: vi.fn(() => Promise.resolve({ windows: [] })),
	} },
	isElectrobun: false,
}));

vi.mock("../TaskTerminal", () => ({
	default: ({ secondary, onEnded }: { secondary?: boolean; onEnded?: () => void }) => (
		<div data-testid="terminal-view" data-secondary={String(!!secondary)}>
			<button type="button" onClick={onEnded}>end terminal</button>
		</div>
	),
}));

vi.mock("../HarnessConversationView", async () => {
	const { useEffect } = await import("react");
	return {
		default: () => {
			useEffect(() => { mounts.conversation++; }, []);
			return <textarea aria-label="draft" defaultValue="" />;
		},
	};
});

vi.mock("../terminal-focus-request", () => ({ requestTaskTerminalFocus: vi.fn() }));

const project = { id: "p1", name: "P", path: "/tmp/p", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" } as Project;
const joined = (paneId: string) => ({ paneId, main: false, agentCmd: "claude", sessionId: null, agentId: "builtin-claude", configId: "claude-default" });
const dev3 = (panes: ReturnType<typeof joined>[]) => ({
	id: "t1", seq: 1, projectId: "p1", title: "Task", description: "", status: "review-by-user", baseBranch: "main", worktreePath: "/tmp/wt",
	branchName: "b", groupId: null, variantIndex: null, agentId: "builtin-dev3", configId: "dev3-never-ask", createdAt: "", updatedAt: "",
	sessionState: { panes },
}) as unknown as Task;

function pane(task: Task) {
	return (
		<I18nProvider>
			<TaskPanelInstances tasks={[task]} />
			<TaskWorkspacePane projectId="p1" taskId="t1" tasks={[task]} projects={[project]} navigate={vi.fn()} dispatch={vi.fn()} inlineDiffRequest={null} onCloseInlineDiff={vi.fn()} />
		</I18nProvider>
	);
}

beforeAll(() => installTaskPanelBuiltins());
beforeEach(() => {
	_resetHarnessChatSelectionForTests();
	sessionStorage.clear();
	mounts.conversation = 0;
});

describe("terminal agents joining a dev3 task", () => {
	it("keep the one conversation mounted with its draft through join, the Terminal tab and the last exit", () => {
		const view = render(pane(dev3([])));
		expect(screen.queryByTestId("terminal-view")).toBeNull();
		fireEvent.change(screen.getByLabelText("draft"), { target: { value: "half-written reply" } });

		view.rerender(pane(dev3([joined("%5"), joined("%6")])));
		fireEvent.click(screen.getByRole("tab", { name: "Terminal" }));
		expect(screen.getByTestId("terminal-view")).toHaveAttribute("data-secondary", "true");

		act(() => { fireEvent.click(screen.getByRole("button", { name: "end terminal" })); });
		expect(screen.queryByTestId("terminal-view")).toBeNull();
		expect(screen.queryByRole("tablist", { name: "Agents and terminals" })).toBeNull();
		expect(screen.getByLabelText("draft")).toHaveValue("half-written reply");
		expect(mounts.conversation).toBe(1);
	});
});

describe("the user's own terminal in a dev3 task", () => {
	const shell = (openedAt: string | null) => ({ ...dev3([]), userTerminal: openedAt ? { backend: "tmux", openedAt } : null }) as Task;
	const end = () => act(() => { fireEvent.click(screen.getByRole("button", { name: "end terminal" })); });

	it("has a tab with no agent there, drops it when the shell ends, and shows it again for a new one", () => {
		const view = render(pane(shell("a")));
		fireEvent.click(screen.getByRole("tab", { name: "Terminal" }));
		expect(screen.getByTestId("terminal-view")).toBeInTheDocument();
		end();
		expect(screen.queryByTestId("terminal-view")).toBeNull();
		view.rerender(pane(shell("b")));
		expect(screen.getByRole("tab", { name: "Terminal" })).toBeInTheDocument();
	});

	it("shows an agent's tab again when a restarted tmux gives it the pane id of one that ended", () => {
		const view = render(pane(dev3([joined("%0")])));
		end();
		expect(screen.queryByTestId("terminal-view")).toBeNull();
		view.rerender(pane(dev3([])));
		view.rerender(pane(dev3([joined("%0")])));
		expect(screen.getByRole("tab", { name: "Terminal" })).toBeInTheDocument();
	});
});
