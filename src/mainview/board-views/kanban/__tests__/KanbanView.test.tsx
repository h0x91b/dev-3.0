import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
// The board renders through its host, which owns the shared filter row.
import BoardHost from "../../BoardHost";
import { I18nProvider } from "../../../i18n";
import { api } from "../../../rpc";
import { toast } from "../../../toast";
import type { CustomColumn, Project, Task } from "../../../../shared/types";

vi.mock("../../../rpc", () => ({
	api: {
		request: {
			getAgents: vi.fn().mockResolvedValue([]),
			getGlobalSettings: vi.fn().mockResolvedValue({
				defaultAgentId: "builtin-claude",
				defaultConfigId: "claude-default",
				taskSortOrder: "oldest-first",
				updateChannel: "stable",
			}),
			reorderColumns: vi.fn().mockResolvedValue(undefined),
			createCustomColumn: vi.fn(),
			updateCustomColumn: vi.fn(),
			getTipState: vi.fn().mockResolvedValue({ snoozedUntil: 0, seen: {}, rotationIndex: 0 }),
			updateTipState: vi.fn().mockResolvedValue({ snoozedUntil: 0, seen: {}, rotationIndex: 0 }),
			resetTipState: vi.fn().mockResolvedValue({ snoozedUntil: 0, seen: {}, rotationIndex: 0 }),
			getProjectCurrentBranch: vi.fn().mockResolvedValue({ branch: "main", isBaseBranch: true, isDirty: false }),
			getProjectPRs: vi.fn().mockResolvedValue([]),
			getBoardFilterState: vi.fn().mockResolvedValue({ visibility: "all" }),
			setBoardFilterState: vi.fn(async ({ state }: { state: unknown }) => state),
			moveTaskToCustomColumn: vi.fn(async ({ taskId }: { taskId: string }) => ({ id: taskId })),
		},
	},
}));

vi.mock("../../../analytics", () => ({ trackEvent: vi.fn() }));

vi.mock("../../../toast", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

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

const customColA: CustomColumn = { id: "col-a", name: "Alpha", color: "#ff0000", llmInstruction: "" };

function makeTask(overrides: Partial<Task> = {}): Task {
	return {
		id: "task-1",
		seq: 1,
		projectId: "p1",
		title: "Test Task",
		description: "Test Task",
		status: "in-progress",
		baseBranch: "main",
		worktreePath: null,
		branchName: null,
		groupId: null,
		variantIndex: null,
		agentId: null,
		configId: null,
		createdAt: "2025-01-01T00:00:00Z",
		updatedAt: "2025-01-01T00:00:00Z",
		customColumnId: null,
		labelIds: [],
		notes: [],
		history: [],
		...overrides,
	};
}

function makeDt(data: Record<string, string> = {}): DataTransfer {
	return {
		types: Object.keys(data),
		getData: (key: string) => data[key] ?? "",
		setData: vi.fn((k: string, v: string) => { data[k] = v; }),
		effectAllowed: "move" as const,
		dropEffect: "move" as const,
	} as unknown as DataTransfer;
}

function dispatchDrag(el: Element, type: string, opts: { clientX?: number; dataTransfer?: DataTransfer } = {}): boolean {
	const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: opts.clientX ?? 0 });
	Object.defineProperty(event, "dataTransfer", { value: opts.dataTransfer ?? makeDt() });
	let prevented = false;
	act(() => { prevented = !el.dispatchEvent(event); });
	return prevented;
}

function getColumnEl(name: string) {
	return screen.getByText(name).closest("[class*='glass-column']") as HTMLElement;
}

function getHandle(name: string) {
	// The drag handle is inside the column with the given label text
	const col = getColumnEl(name);
	return col.querySelector("[title='Drag to reorder']") as Element;
}

function startColumnDrag(handle: Element) {
	const dt = makeDt();
	dispatchDrag(handle, "dragstart", { dataTransfer: dt });
}

async function renderBoardWith(props: Partial<React.ComponentProps<typeof BoardHost>> = {}) {
	let result: ReturnType<typeof render>;
	await act(async () => {
		result = render(
			<I18nProvider>
				<BoardHost
					project={props.project ?? project}
					space={props.space}
					memberProjects={props.memberProjects}
					tasks={props.tasks ?? []}
					dispatch={props.dispatch ?? vi.fn()}
					navigate={props.navigate ?? vi.fn()}
					bellCounts={props.bellCounts ?? new Map()}
					taskPorts={props.taskPorts ?? new Map()}
					taskDevServers={props.taskDevServers ?? new Map()}
					onOpenUnresolvedComments={props.onOpenUnresolvedComments}
					detailTaskId={props.detailTaskId}
					onCloseTaskDetail={props.onCloseTaskDetail}
				/>
			</I18nProvider>,
		);
	});
	return result!;
}

function getColumnLabels() {
	const columns = document.querySelectorAll("[class*='glass-column']");
	return Array.from(columns).map((c) => {
		// Expanded column: normal header label
		const expanded = c.querySelector(".text-fg.text-sm.font-semibold");
		if (expanded) return expanded.textContent ?? "";
		// Collapsed column: vertical label
		const collapsed = c.querySelector(".kanban-col-vertical-label");
		if (collapsed) return collapsed.textContent ?? "";
		return "";
	});
}

describe("column ordering", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
	});

	it("virtual board hides AI/PR review but keeps Your Review (finished ops tasks land there)", async () => {
		await renderBoardWith({ project: { ...project, kind: "virtual" } });
		const labels = getColumnLabels();
		expect(labels).not.toContain("AI Review");
		expect(labels).not.toContain("PR Review");
		expect(labels).toContain("Your Review");
		expect(labels).toContain("To Do");
		expect(labels).toContain("Agent is Working");
		expect(labels).toContain("Completed");
	});

	it("review-by-colleague is inserted before completed when missing from stored columnOrder", async () => {
		await renderBoardWith({
			project: {
				...project,
				columnOrder: ["todo", "in-progress", "user-questions", "review-by-user", "completed", "cancelled", "review-by-ai"],
			},
		});
		const labels = getColumnLabels();
		const colleagueIdx = labels.findIndex((l) => l === "PR Review");
		const completedIdx = labels.findIndex((l) => l === "Completed");
		expect(colleagueIdx).toBeGreaterThan(0);
		expect(colleagueIdx).toBeLessThan(completedIdx);
	});

	it("handleColumnDrop moves custom column before a built-in column", async () => {
		const dispatch = vi.fn();
		await renderBoardWith({
			project: { ...project, customColumns: [customColA] },
			dispatch,
		});
		// Drag "Alpha" (custom col) and drop it BEFORE "To Do" (built-in)
		const handle = getHandle("Alpha");
		startColumnDrag(handle);
		const todoCol = getColumnEl("To Do");
		// clientX < 0 → "before" (happy-dom rect center is 0)
		dispatchDrag(todoCol, "dragover", { clientX: -1 });
		dispatchDrag(todoCol, "drop");

		// dispatch should have been called with updateProject containing the new columnOrder
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const updateProjectCalls = dispatch.mock.calls.filter((call: any[]) => call[0]?.type === "updateProject");
		expect(updateProjectCalls.length).toBeGreaterThan(0);
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const newOrder = (updateProjectCalls[updateProjectCalls.length - 1] as any[])[0].project.columnOrder as string[];
		const alphaIdx = newOrder.indexOf("col-a");
		const todoIdx = newOrder.indexOf("todo");
		expect(alphaIdx).toBeLessThan(todoIdx);
	});

	it("dragging a collapsed built-in column reorders columnOrder", async () => {
		const dispatch = vi.fn();
		await renderBoardWith({ dispatch });
		// Cancelled starts collapsed by default; drag it before To Do
		const cancelledCol = getColumnEl("Cancelled");
		expect(cancelledCol).toHaveAttribute("data-collapsed-column");
		startColumnDrag(cancelledCol);
		const todoCol = getColumnEl("To Do");
		dispatchDrag(todoCol, "dragover", { clientX: -1 });
		dispatchDrag(todoCol, "drop");
		dispatchDrag(cancelledCol, "dragend");

		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const updateProjectCalls = dispatch.mock.calls.filter((call: any[]) => call[0]?.type === "updateProject");
		expect(updateProjectCalls.length).toBeGreaterThan(0);
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const newOrder = (updateProjectCalls[updateProjectCalls.length - 1] as any[])[0].project.columnOrder as string[];
		expect(newOrder.indexOf("cancelled")).toBeLessThan(newOrder.indexOf("todo"));
	});

	it("collapses and re-expands a custom column", async () => {
		await renderBoardWith({ project: { ...project, customColumns: [customColA] } });
		const alphaCol = getColumnEl("Alpha");
		await userEvent.click(within(alphaCol).getByLabelText("Collapse column"));
		expect(getColumnEl("Alpha")).toHaveAttribute("data-collapsed-column");

		await userEvent.click(getColumnEl("Alpha"));
		expect(getColumnEl("Alpha")).not.toHaveAttribute("data-collapsed-column");
	});
});

describe("dangling customColumnId render fallback", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
	});

	// Returns the header label of the column that currently renders the given task,
	// or null if the task is not rendered in any column. Scoped to the card's own
	// column so it never trips over duplicate label text elsewhere on the board.
	function columnLabelOf(taskId: string): string | null {
		const card = document.querySelector(`[data-task-id="${taskId}"]`);
		const col = card?.closest("[class*='glass-column']");
		return col?.querySelector(".text-fg.text-sm.font-semibold")?.textContent ?? null;
	}

	it("renders a task whose customColumnId points to a deleted column in its underlying status column", async () => {
		// "col-deleted" is NOT in project.customColumns — simulates a column that
		// was deleted (or a multi-instance write referencing a column this instance
		// never had). The task must NOT vanish from the board.
		const danglingTask = makeTask({
			id: "task-dangling",
			status: "in-progress",
			customColumnId: "col-deleted",
		});
		await renderBoardWith({
			project: { ...project, customColumns: [customColA] },
			tasks: [danglingTask],
		});
		// Invariant: every non-deleted task renders in SOME column.
		expect(document.querySelector('[data-task-id="task-dangling"]')).not.toBeNull();
		// Specifically, in its underlying status column ("Agent is Working").
		expect(columnLabelOf("task-dangling")).toBe("Agent is Working");
	});
});

describe("status filter with a custom column (issue #1804)", () => {
	const waitingCol: CustomColumn = { id: "col-wait", name: "Waiting on Others", color: "#abcdef", llmInstruction: "" };
	const statusTasks = [
		makeTask({ id: "plain", seq: 1, status: "review-by-user" }),
		makeTask({ id: "working", seq: 2, status: "in-progress" }),
		makeTask({ id: "parked", seq: 3, status: "review-by-user", customColumnId: "col-wait" }),
		makeTask({ id: "orphan", seq: 4, status: "review-by-user", customColumnId: "col-gone" }),
	];

	async function filterBoard(query: string) {
		await renderBoardWith({ project: { ...project, customColumns: [waitingCol] }, tasks: statusTasks });
		fireEvent.change(screen.getByPlaceholderText("Search tasks..."), { target: { value: query } });
	}

	function visibleTaskIds(): string[] {
		const ids = document.querySelectorAll("[data-task-id]");
		return [...new Set(Array.from(ids, (el) => el.getAttribute("data-task-id")!))].sort();
	}

	it("hides a custom-column task when only built-in statuses are selected", async () => {
		await filterBoard("status:review-by-user status:in-progress");
		// The deleted-column task falls back to its built-in status and still matches.
		expect(visibleTaskIds()).toEqual(["orphan", "plain", "working"]);
	});
});

describe("create custom column from board (issue #222)", () => {
	const originalInnerWidth = window.innerWidth;
	const originalMatchMedia = window.matchMedia;

	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
		// Desktop width: the "+" affordance only renders on the multi-column board,
		// not the mobile carousel.
		Object.defineProperty(window, "innerWidth", { configurable: true, value: 1920 });
		Object.defineProperty(window, "matchMedia", {
			configurable: true,
			value: (query: string) => ({
				matches: false,
				media: query,
				onchange: null,
				addEventListener: vi.fn(),
				removeEventListener: vi.fn(),
				addListener: vi.fn(),
				removeListener: vi.fn(),
				dispatchEvent: vi.fn(),
			}),
		});
	});

	afterEach(() => {
		Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
		Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia });
	});

	it("clicking the add-column button creates a column immediately before Completed", async () => {
		const created: CustomColumn = { id: "col-new", name: "New Column", color: "#123456", llmInstruction: "" };
		(api.request.createCustomColumn as ReturnType<typeof vi.fn>).mockResolvedValue(created);
		const dispatch = vi.fn();
		await renderBoardWith({ dispatch });

		const addBtn = screen.getByLabelText("Add column");
		await userEvent.click(addBtn);

		await waitFor(() => expect(api.request.createCustomColumn).toHaveBeenCalledWith({ projectId: "p1", name: "New Column" }));
		await waitFor(() =>
			expect(dispatch).toHaveBeenCalledWith(
				expect.objectContaining({
					type: "updateProject",
					project: expect.objectContaining({
						customColumns: expect.arrayContaining([created]),
						columnOrder: expect.any(Array),
					}),
				}),
			),
		);
		await waitFor(() => expect(api.request.reorderColumns).toHaveBeenCalledWith({
			projectId: "p1",
			columnOrder: expect.arrayContaining(["col-new", "completed"]),
		}));
		const { columnOrder } = (api.request.reorderColumns as ReturnType<typeof vi.fn>).mock.calls[0][0] as { columnOrder: string[] };
		expect(columnOrder[columnOrder.indexOf("completed") - 1]).toBe("col-new");
	});

	it("shows an error toast when column creation fails", async () => {
		(api.request.createCustomColumn as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("boom"));
		await renderBoardWith();

		await userEvent.click(screen.getByLabelText("Add column"));

		await waitFor(() => expect(toast.error).toHaveBeenCalled());
	});
});

// ---- The board's subject is a space (the unified cross-project board) ----

describe("KanbanBoard — space as the subject", () => {
	const web: Project = { ...project, id: "p2", name: "web", customColumns: [{ id: "w-hold", name: "  ON   HOLD ", color: "#00f", llmInstruction: "" }] };
	// The FIRST project names the merged lane; the second one's stray capitals and
	// double spaces must not split it into a second lane.
	const api2: Project = { ...project, id: "p1", name: "api", customColumns: [{ id: "a-hold", name: "On hold", color: "#f00", llmInstruction: "" }] };
	const space = { id: "sp_1", name: "Client X", parentId: null, projectIds: ["p1", "p2"], createdAt: 1 };

	const apiTask = makeTask({ id: "t-api", seq: 1, projectId: "p1", title: "api work", description: "api work" });
	const webTask = makeTask({ id: "t-web", seq: 2, projectId: "p2", title: "web work", description: "web work" });

	async function renderSpaceBoard(tasks: Task[]) {
		return renderBoardWith({ project: api2, space, memberProjects: [api2, web], tasks });
	}

	it("merges two projects' same-named custom columns into ONE lane, however they were capitalised", async () => {
		await renderSpaceBoard([apiTask, webTask]);
		const holdLanes = getColumnLabels().filter((label) => label.toLowerCase().trim().replace(/\s+/g, " ") === "on hold");
		expect(holdLanes).toHaveLength(1);
	});

	it("a drop on a merged lane writes the dropped card's OWN project's column id", async () => {
		await renderSpaceBoard([webTask]);
		const card = screen.getByText("web work").closest("[data-task-id]")!;
		dispatchDrag(card, "dragstart", { dataTransfer: makeDt() });
		const lane = getColumnEl("On hold");
		dispatchDrag(lane, "drop", { dataTransfer: makeDt({ "text/plain": "t-web" }) });
		await waitFor(() =>
			expect(api.request.moveTaskToCustomColumn).toHaveBeenCalledWith({
				taskId: "t-web",
				projectId: "p2",
				customColumnId: "w-hold",
			}),
		);
	});

	it("dims a lane the dragged card's project has no column in, and refuses the drop", async () => {
		vi.mocked(api.request.moveTaskToCustomColumn).mockClear();
		const deployer: Project = { ...project, id: "p2", name: "web", customColumns: [{ id: "w-deploy", name: "Deploy", color: "#00f", llmInstruction: "" }] };
		await renderBoardWith({ project: api2, space, memberProjects: [api2, deployer], tasks: [apiTask, webTask] });

		const card = screen.getByText("api work").closest("[data-task-id]")!;
		dispatchDrag(card, "dragstart", { dataTransfer: makeDt() });

		// "Deploy" belongs to web only, so an api card cannot enter it...
		const deploy = getColumnEl("Deploy");
		expect(deploy.className).toContain("opacity-40");
		// ...while "On hold", which api does have, stays fully lit.
		expect(getColumnEl("On hold").className).not.toContain("opacity-40");

		dispatchDrag(deploy, "drop", { dataTransfer: makeDt({ "text/plain": "t-api" }) });
		await act(async () => {});
		expect(api.request.moveTaskToCustomColumn).not.toHaveBeenCalled();
	});
});

// Agent traffic (and any other off-board caller) opens a finished task by id.
// The card itself may not be on screen at all — a column renders only its first
// 15 cards until expanded — so the modal must come from the task list, not the
// rendered card.
describe("detail modal requested by id", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
	});

	const buried = Array.from({ length: 20 }, (_, i) =>
		makeTask({
			id: `done-${i}`,
			seq: 100 + i,
			status: "completed",
			title: `Finished ${i}`,
			description: `Finished ${i}`,
		}),
	);

	it("opens a completed task that no rendered card holds", async () => {
		await renderBoardWith({ tasks: buried, detailTaskId: "done-19" });
		const dialog = await screen.findByRole("dialog");
		expect(within(dialog).getByText("Finished 19")).toBeTruthy();
		// Proof the card is genuinely off-screen: the column stops at 15.
		expect(screen.getAllByText("Finished 19")).toHaveLength(1);
	});
});

describe("KanbanBoard filter memory", () => {
	const projectB: Project = { ...project, id: "proj-b", name: "Other" };
	const searchInput = () => screen.getByPlaceholderText("Search tasks...") as HTMLInputElement;

	function boardFor(p: Project) {
		return (
			<I18nProvider>
				<BoardHost
					project={p}
					tasks={[]}
					dispatch={vi.fn()}
					navigate={vi.fn()}
					bellCounts={new Map()}
					taskPorts={new Map()}
					taskDevServers={new Map()}
				/>
			</I18nProvider>
		);
	}

	it("keeps a separate filter per board when switching projects", async () => {
		const { rerender } = await renderBoardWith();
		fireEvent.change(searchInput(), { target: { value: "label:Bug" } });

		await act(async () => rerender(boardFor(projectB)));
		expect(searchInput().value).toBe("");
		fireEvent.change(searchInput(), { target: { value: "is:attention" } });

		await act(async () => rerender(boardFor(project)));
		expect(searchInput().value).toBe("label:Bug");
		await act(async () => rerender(boardFor(projectB)));
		expect(searchInput().value).toBe("is:attention");
	});
});

describe("mobile carousel fallback", () => {
	const originalMatchMedia = window.matchMedia;

	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
		window.matchMedia = vi.fn().mockImplementation((query: string) => ({
			matches: query.includes("max-width"),
			media: query,
			onchange: null,
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
			addListener: vi.fn(),
			removeListener: vi.fn(),
			dispatchEvent: vi.fn(),
		}));
	});

	afterEach(() => {
		window.matchMedia = originalMatchMedia;
	});

	it("keeps the board reachable when switching to Active hides the only checked column", async () => {
		// Only Completed is left unchecked-collapsed; all active columns are user-collapsed.
		localStorage.setItem(
			`dev3-kanban-user-collapsed-${project.id}`,
			JSON.stringify(["todo", "in-progress", "user-questions", "review-by-ai", "review-by-user", "review-by-colleague", "cancelled"]),
		);

		await renderBoardWith({ project, tasks: [] });
		expect(screen.getByText("1 / 1")).toBeTruthy();
		expect(screen.getByText("Completed")).toBeTruthy();

		// Switching to Active hides the empty Completed lane, leaving zero eligible checked lanes;
		// the carousel falls back to eligible lanes instead of disappearing.
		await userEvent.click(screen.getByRole("radio", { name: "Active" }));
		await waitFor(() => expect(screen.getByText("1 / 6")).toBeTruthy());
		expect(screen.getByText("To Do")).toBeTruthy();
	});
});
