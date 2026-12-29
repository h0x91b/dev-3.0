// dev3-test: real-locales (reads non-English dictionaries; see src/mainview/i18n/test-dictionaries.ts)
import type { MockInstance } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import type { Context } from "cordis";
import { Component, type ReactNode } from "react";
import type { Task } from "../../../shared/types";
import { defaultBoardViewState } from "../../../shared/board-view-state";
import { I18nProvider } from "../../i18n";
import { api } from "../../rpc";
import { getAppRoot } from "../root";
import { applyBuiltinPlugins, resetPluginsForTests } from "../runtime";
import { resetBoardViewStateCacheForTests } from "../../board-views/useBoardViewState";
import { resetTaskVisibilityForTests } from "../../board-views/useTaskVisibility";
import { resetBoardViewCommandsForTests } from "../../board-views/view-commands";
import { resetPreviousBoardViewsForTests } from "../../board-views/BoardHost";
import { BUILTIN_COMMANDS_PLUGIN } from "../../commands/builtins";
import TaskDock from "../../task-panels/TaskDock";
import TaskPanelInstances from "../../task-panels/TaskPanelInstances";
import { getTaskDock, openTaskPanel, resetTaskDocksForTests } from "../../task-panels/dock-store";
import TerminalWindowNav from "../../components/TerminalWindowNav";
import { BUILTIN_TERMINAL_TAB_DECORATIONS_PLUGIN } from "../../terminal-tab-decorations/builtins";
import { resetDecorationFailuresForTests } from "../../terminal-tab-decorations/registry";
import { notifyTmuxWindowsChanged } from "../../terminal-window-nav";
import type { TmuxWindowEntry } from "../../../shared/types";
import { resetTipFailuresForTests } from "../../tips/rotation";
import { resetOpenInTargetFailuresForTests } from "../../open-in-targets/rows";
import { invalidateAvailableApps } from "../../hooks/useAvailableApps";
import { importAppSlots } from "./app-slots";
import { resetTaskDetailFailuresForTests } from "../../task-detail-sections/TaskDetailSections";
import { BUILTIN_FILE_MENU_PLUGIN } from "../../file-menu/builtins";
import { BUILTIN_TERMINAL_WINDOW_MENU_PLUGIN } from "../../terminal-window-menu/builtins";
import FileExplorer from "../../components/FileExplorer";
import { HarnessReplyMarkdown } from "../../components/pr-review/markdown";
import { ToolCardChain } from "../../harness-slots/tool-renderers";
import { BUILTIN_HARNESS_SLOTS_PLUGIN } from "../../harness-slots/panels";

vi.mock("../../rpc", () => ({
	getRpcConnectionState: () => "connected",
	isElectrobun: false,
	api: {
		request: {
			getAgents: vi.fn().mockResolvedValue([]),
			getProjectPRs: vi.fn().mockResolvedValue([]),
			getTaskLineage: vi.fn().mockResolvedValue({ nodes: [] }),
			getEpics: vi.fn().mockResolvedValue({ version: 1, epics: [] }),
			getEpicMembers: vi.fn().mockResolvedValue([]),
			getBoardViewState: vi.fn(),
			setBoardViewState: vi.fn(async ({ state }) => state),
			getBoardFilterState: vi.fn().mockResolvedValue({ visibility: "all" }),
			setBoardFilterState: vi.fn(async ({ state }) => state),
			getGlobalSettings: vi.fn().mockResolvedValue({ taskSortOrder: "oldest-first" }),
			tmuxWindowNavigate: vi.fn(),
			getAvailableApps: vi.fn().mockResolvedValue([{ id: "finder", name: "Finder", macAppName: "Finder" }, { id: "my-editor", name: "My Editor", macAppName: "My Editor" }]),
			openInApp: vi.fn(),
			listExplorerDirectory: vi.fn(),
			readFilePreview: vi.fn(),
			getWindowsHostOpen: vi.fn(),
			getTipState: vi.fn().mockResolvedValue({ snoozedUntil: 0, seen: {}, rotationIndex: 0 }),
			updateTipState: vi.fn(),
			getSpaces: vi.fn(() => Promise.resolve({ version: 1, spaces: [], order: [] })),
			getAllProjectTasks: vi.fn(() => Promise.resolve([])),
			getTaskTerminalBackend: vi.fn(() => new Promise(() => {})),
			getNativeTerminalAvailability: vi.fn(() => new Promise(() => {})),
			checkHarnessReadiness: vi.fn(() => Promise.resolve({ harnesses: [], usable: ["builtin-claude"], noneInstalled: false })),
			getHarnessConversation: vi.fn(() => new Promise(() => {})),
		},
	},
}));
vi.mock("../../analytics", () => ({ trackEvent: vi.fn() }));

/** Anything that reaches it escaped the slot: the host surface itself went down. */
class EscapeBoundary extends Component<{ children: ReactNode }, { escaped: boolean }> {
	state = { escaped: false };
	static getDerivedStateFromError() {
		return { escaped: true };
	}
	render() {
		return this.state.escaped ? <div data-testid="escaped" /> : this.props.children;
	}
}

function mount(ui: ReactNode) {
	return render(
		<I18nProvider>
			<EscapeBoundary>{ui}</EscapeBoundary>
		</I18nProvider>,
	);
}

async function settle(): Promise<void> {
	for (let tick = 0; tick < 50; tick++) await act(async () => {});
}

const boom = (): never => {
	throw new Error("contribution boom");
};
const Boom = () => boom();

let user: UserEvent;
let errors: MockInstance<typeof console.error>;

/** The console lines that mention `text`: how a guard proves it caught the throw. */
const logged = (text: string) => errors.mock.calls.filter((call) => call.some((arg) => String(arg).includes(text)));

const task = { id: "t1", projectId: "p1", title: "Task", description: "Task", status: "in-progress", branchName: "feat/x", worktreePath: "/tmp/wt", terminalBackend: "native" } as Task;

/** One throwing contribution, on one slot's real host surface. */
interface CrashCase {
	slot: string;
	/** Which of the contribution's callbacks throws. */
	callback: string;
	builtins?: Parameters<typeof applyBuiltinPlugins>[1];
	contribute(ctx: Context): void;
	render(): void;
	/** Drives the surface into calling the callback, when rendering alone does not. */
	interact?(): Promise<void>;
	/** The host's own content, still drawn. */
	alive(): Promise<void> | void;
	/** Part of the line the guard logs: a throw in an event handler never reaches a boundary, so this is the proof. */
	logs?: string;
}

const win = (index: number, extra: Partial<TmuxWindowEntry>): TmuxWindowEntry => ({ windowId: `@${index}`, index, label: `w${index}`, active: false, home: false, paneIds: [], panes: 1, sideBySide: false, activity: 100, bell: false, ...extra });

const CASES: CrashCase[] = [
	{
		slot: "harnessMarkdownBlocks",
		callback: "render",
		contribute(ctx) {
			ctx.harnessMarkdownBlocks.register({ id: "crash:block", languages: ["csv"], order: 1, render: boom });
			ctx.harnessMarkdownBlocks.register({ id: "fine:block", languages: ["csv"], order: 2, render: () => <p data-testid="fine-block">fine</p> });
		},
		render() {
			mount(<HarnessReplyMarkdown projectId="p1" taskId="t1" body={"Reply\n\n```csv\na,b\n```"} />);
		},
		async alive() {
			expect(await screen.findByTestId("fine-block")).toBeInTheDocument();
			expect(screen.getByText("Reply")).toBeInTheDocument();
		},
		logs: "[harnessMarkdownBlocks] crash:block render() threw",
	},
	{
		slot: "harnessToolRenderers",
		callback: "render",
		contribute(ctx) {
			ctx.harnessToolRenderers.register({ id: "crash:tool", tools: ["bash"], order: 1, render: boom });
			ctx.harnessToolRenderers.register({ id: "fine:tool", tools: ["bash"], order: 2, render: (_call, next) => <div data-testid="fine-tool">{next()}</div> });
		},
		render() {
			mount(<ToolCardChain id="call-1" name="bash" args={{ command: "ls" }} state="done" result={{ text: "ok", isError: false }} projectId="p1" taskId="t1" />);
		},
		alive() {
			expect(within(screen.getByTestId("fine-tool")).getByTestId("harness-tool-card")).toBeInTheDocument();
		},
		logs: "[harnessToolRenderers] crash:tool render() threw",
	},
	{
		slot: "harnessPanels",
		callback: "component",
		builtins: [BUILTIN_COMMANDS_PLUGIN, BUILTIN_HARNESS_SLOTS_PLUGIN],
		contribute(ctx) {
			ctx.harnessPanels.register({ id: "crash:panel", title: "Crash panel", component: Boom });
			ctx.harnessPanels.register({ id: "fine:panel", title: "Fine panel", component: () => <div data-testid="fine-harness-panel" /> });
		},
		render() {
			mount(
				<>
					<TaskPanelInstances tasks={[{ ...task, agentId: "builtin-dev3" } as Task]} />
					<div className="flex"><TaskDock taskId="t1" covered={false} canDock /></div>
				</>,
			);
			act(() => {
				openTaskPanel("t1", "crash:panel");
				openTaskPanel("t1", "fine:panel");
			});
		},
		async alive() {
			expect(await screen.findByTestId("fine-harness-panel")).toBeInTheDocument();
			await waitFor(() => expect(getTaskDock("t1").open).toEqual(["fine:panel"]));
		},
		logs: "[slots] harnessPanels item crash:panel crashed",
	},
	{
		slot: "terminalTabDecorations",
		callback: "render",
		builtins: [BUILTIN_TERMINAL_TAB_DECORATIONS_PLUGIN],
		contribute(ctx) {
			ctx.terminalTabDecorations.register({ id: "crash:decoration", when: () => true, label: () => "crash", component: Boom });
		},
		render() {
			resetDecorationFailuresForTests();
			vi.mocked(api.request.tmuxWindowNavigate).mockResolvedValue({ windows: [win(1, { active: true, home: true }), win(2, { bell: true }), win(3, { bell: true })] } as never);
			mount(
				<TerminalWindowNav taskId="t1">
					<div data-testid="terminal" />
				</TerminalWindowNav>,
			);
		},
		async interact() {
			// Re-reads redraw every tab: a broken decoration is logged once, not once per tab or poll.
			for (let round = 0; round < 2; round++) {
				await act(async () => {
					notifyTmuxWindowsChanged("t1");
				});
				await settle();
			}
		},
		async alive() {
			expect(screen.getByTestId("terminal")).toBeInTheDocument();
			expect(await screen.findAllByRole("tab")).toHaveLength(3);
			expect(document.querySelectorAll('[data-window-marker="bell"]')).toHaveLength(2);
			expect(logged("render of terminal tab decoration crash:decoration threw")).toHaveLength(1);
		},
		logs: "render of terminal tab decoration crash:decoration threw",
	},
	{
		slot: "fileMenu",
		callback: "run",
		builtins: [BUILTIN_FILE_MENU_PLUGIN],
		contribute(ctx) {
			ctx.fileMenu.register({ id: "crash:item", region: "open", when: () => true, label: () => "Crash item", run: boom });
		},
		render() {
			const readme = { name: "README.md", path: "/wt/README.md", relPath: "README.md", kind: "file", ignored: false };
			vi.mocked(api.request.listExplorerDirectory).mockImplementation((async ({ relPath }: { relPath?: string }) => ({ root: "/wt", relPath: relPath ?? "", entries: relPath ? [] : [readme] })) as never);
			mount(<FileExplorer projectId="p1" taskId="t1" rootLabel="branch" pinned onTogglePin={vi.fn()} onHide={vi.fn()} />);
		},
		async interact() {
			fireEvent.contextMenu(await screen.findByRole("treeitem", { name: /README\.md/ }));
			await user.click(screen.getByRole("menuitem", { name: "Crash item" }));
		},
		alive() {
			expect(screen.getByRole("treeitem", { name: /README\.md/ })).toBeInTheDocument();
		},
		logs: '[fileMenu] "crash:item" failed',
	},
	{
		slot: "terminalWindowMenu",
		callback: "run",
		builtins: [BUILTIN_TERMINAL_WINDOW_MENU_PLUGIN],
		contribute(ctx) {
			ctx.terminalWindowMenu.register({ id: "crash:item", region: "window", when: () => true, label: () => "Crash item", run: boom });
		},
		render() {
			vi.mocked(api.request.tmuxWindowNavigate).mockResolvedValue({ windows: [win(1, { active: true, home: true }), win(2, {})] } as never);
			mount(
				<TerminalWindowNav taskId="t1">
					<div data-testid="terminal" />
				</TerminalWindowNav>,
			);
		},
		async interact() {
			fireEvent.contextMenu(await screen.findByRole("tab", { name: "w2" }));
			await user.click(screen.getByRole("menuitem", { name: "Crash item" }));
		},
		alive() {
			expect(screen.getByTestId("terminal")).toBeInTheDocument();
			expect(screen.getAllByRole("tab")).toHaveLength(2);
		},
		logs: '[terminalWindowMenu] "crash:item" failed',
	},
];

beforeAll(importAppSlots, 30_000);

beforeEach(() => {
	user = userEvent.setup();
	errors = vi.spyOn(console, "error").mockImplementation(() => {});
	resetPluginsForTests();
	resetBoardViewStateCacheForTests();
	resetTaskVisibilityForTests();
	resetBoardViewCommandsForTests();
	resetPreviousBoardViewsForTests();
	resetTaskDocksForTests();
	resetTipFailuresForTests();
	resetOpenInTargetFailuresForTests();
	resetTaskDetailFailuresForTests();
	invalidateAvailableApps();
	localStorage.clear();
	vi.mocked(api.request.getBoardViewState).mockResolvedValue(defaultBoardViewState());
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("slot crash escape", () => {
	it.each(CASES.map((c) => [c.slot, c.callback, c] as const))("%s: a throwing %s never takes down the host surface", async (_slot, _callback, crash) => {
		const uncaught: unknown[] = [];
		const onError = (event: ErrorEvent) => uncaught.push(event.error);
		window.addEventListener("error", onError);
		if (crash.builtins) applyBuiltinPlugins([], crash.builtins);
		getAppRoot().plugin({ name: "crashing", inject: [crash.slot], apply: (ctx: Context) => crash.contribute(ctx) });
		await settle();
		crash.render();
		await settle();
		await crash.interact?.();
		await waitFor(() => expect(screen.queryByTestId("escaped")).toBeNull());
		await crash.alive();
		expect(screen.queryByTestId("escaped")).toBeNull();
		window.removeEventListener("error", onError);
		expect(uncaught).toEqual([]);
		if (crash.logs) expect(logged(crash.logs).length, `no "${crash.logs}" in the console`).toBeGreaterThan(0);
	});
});
