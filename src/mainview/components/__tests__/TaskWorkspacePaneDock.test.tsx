import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Project, Task } from "../../../shared/types";
import { I18nProvider } from "../../i18n";
import TaskWorkspacePane from "../TaskWorkspacePane";
import TaskPanelInstances from "../../task-panels/TaskPanelInstances";
import { installTaskPanelBuiltins } from "../../task-panels/__tests__/install-builtins";

vi.mock("../../rpc", () => ({
	api: { request: {
		exitCopyModeAllPanes: vi.fn(() => Promise.resolve()),
		readArtifactContent: vi.fn(() => Promise.resolve({ html: "<p>hi</p>", assets: [], downloadKind: "html" })),
		getTaskReview: vi.fn(() => Promise.resolve(null)),
		wakeDev3Task: vi.fn(() => Promise.resolve({ id: "t1", hibernated: false })),
		getAgentRateLimits: async () => null,
		getHarnessConversation: vi.fn(() => new Promise(() => {})),
		getBranchStatus: vi.fn(() => new Promise(() => {})),
		getAgents: vi.fn(() => Promise.resolve([])),
		tmuxWindowNavigate: vi.fn(() => Promise.resolve({ windows: [] })),
	} },
	isElectrobun: false,
}));

vi.mock("../TaskTerminal", () => ({
	default: ({ taskId }: { taskId: string }) => <div data-testid="terminal-view">terminal:{taskId}</div>,
}));

vi.mock("../HarnessConversationView", () => ({
	default: ({ taskId, hibernated, onWake }: { taskId: string; hibernated?: boolean; onWake?: () => Promise<void> }) => (
		<div data-testid="harness-conversation-view">
			harness:{taskId}
			{hibernated && <button type="button" onClick={() => void onWake?.()}>wake</button>}
		</div>
	),
}));

vi.mock("../FileExplorer", () => ({
	default: ({ taskId, onOpenYazi }: { taskId?: string | null; onOpenYazi?: () => void }) => <div data-testid="file-explorer-tree" data-yazi={String(!!onOpenYazi)}>tree:{taskId}</div>,
	ExplorerRailGlyph: () => null,
}));

vi.mock("../TaskPreparingView", () => ({
	default: ({ task }: { task: Task }) => <div data-testid="preparing-view">preparing:{task.id}</div>,
}));

vi.mock("../TaskDiffViewer", () => ({
	default: () => <div data-testid="diff-viewer" />,
}));

const project: Project = {
	id: "p1",
	name: "Test Project",
	path: "/tmp/test",
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "2025-01-01T00:00:00Z",
};

const task: Task = {
	id: "t1",
	seq: 1,
	projectId: "p1",
	title: "Task",
	description: "",
	status: "in-progress",
	baseBranch: "main",
	worktreePath: "/tmp/wt/t1",
	branchName: "dev3/task-t1",
	groupId: null,
	variantIndex: null,
	agentId: null,
	configId: null,
	createdAt: "2025-06-15T10:30:00Z",
	updatedAt: "2025-06-15T12:00:00Z",
};

function renderPane(props: Partial<React.ComponentProps<typeof TaskWorkspacePane>> = {}) {
	return render(
		<I18nProvider>
			<TaskPanelInstances tasks={[task]} />
			<TaskWorkspacePane
				projectId="p1"
				taskId="t1"
				tasks={[task]}
				projects={[project]}
				navigate={vi.fn()}
				dispatch={vi.fn()}
				inlineDiffRequest={null}
				onCloseInlineDiff={vi.fn()}
				{...props}
			/>
		</I18nProvider>,
	);
}

/** Make `useNarrowViewport` report a phone-width viewport. */
function forceNarrow(narrow: boolean) {
	Object.defineProperty(window, "matchMedia", {
		configurable: true,
		writable: true,
		value: (query: string) => ({
			matches: query.includes("max-width") ? narrow : query.includes("prefers-reduced-motion"),
			media: query,
			onchange: null,
			addEventListener: () => {},
			removeEventListener: () => {},
			addListener: () => {},
			removeListener: () => {},
			dispatchEvent: () => false,
		}),
	});
}

beforeEach(installTaskPanelBuiltins);
afterEach(() => forceNarrow(false));

describe("TaskWorkspacePane — harness task", () => {
	it("shows the conversation view instead of a terminal and leaves tmux alone", async () => {
		const { api } = await import("../../rpc");
		vi.mocked(api.request.exitCopyModeAllPanes).mockClear();
		const harnessTask = { ...task, agentId: "builtin-dev3" };
		renderPane({ tasks: [harnessTask] });
		expect(screen.getByTestId("harness-conversation-view")).toBeInTheDocument();
		expect(screen.getByTestId("harness-conversation-view")).toHaveTextContent("harness:t1");
		expect(screen.queryByTestId("terminal-view")).toBeNull();
		expect(api.request.exitCopyModeAllPanes).not.toHaveBeenCalled();
	});

	it("keeps a file dropped on a dev3 task's dock from leaving the app, and leaves a terminal task's drops alone (review 2693 N8)", () => {
		const files = { types: ["Files"], files: [] };
		const { unmount } = renderPane({ tasks: [{ ...task, agentId: "builtin-dev3" }] });
		const tab = screen.getByRole("tab", { name: "Session" });
		expect(fireEvent.dragOver(tab, { dataTransfer: files })).toBe(false);
		expect(fireEvent.drop(tab, { dataTransfer: files })).toBe(false);
		expect(fireEvent.drop(tab, { dataTransfer: { types: ["text/plain"], files: [] } })).toBe(true);
		unmount();
		renderPane();
		// A terminal task's own drop goes on to the terminal's worktree upload.
		const row = document.querySelector("[data-task-workspace] > div") as HTMLElement;
		expect(fireEvent.drop(row, { dataTransfer: files })).toBe(true);
	});

	it("tells a hibernated dev3 task's conversation so, and its Wake wakes the task and updates the board", async () => {
		const { api } = await import("../../rpc");
		const dispatch = vi.fn();
		renderPane({ tasks: [{ ...task, agentId: "builtin-dev3", hibernated: true }], dispatch });
		fireEvent.click(screen.getByRole("button", { name: "wake" }));
		await waitFor(() => expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", task: { id: "t1", hibernated: false } }));
		expect(api.request.wakeDev3Task).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1" });
	});
});
