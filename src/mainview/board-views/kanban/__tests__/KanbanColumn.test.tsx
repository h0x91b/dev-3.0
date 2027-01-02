/**
 * KanbanColumn — column drag-and-drop reordering tests.
 *
 * These tests specify the exact events and behaviors required for column
 * reordering to work. If any test fails the drag-and-drop is broken.
 *
 * Testing approach:
 * - Use native `dispatchEvent` + `Object.defineProperty` for `dataTransfer`
 *   because happy-dom doesn't reliably set `dataTransfer` via event init.
 * - Wrap all dispatches in `act()` so React flushes state updates before assertions.
 * - Simulate the real user flow: dispatch `dragstart` on the drag handle first,
 *   which sets the module-level `_activeDragColumnId` variable used for detection.
 * - Happy-dom elements have zero bounding rects (center=0): clientX<0 → "before",
 *   clientX>0 → "after".
 */
import { act } from "@testing-library/react";
import { render, screen } from "@testing-library/react";
import { createPortal } from "react-dom";
import KanbanColumn from "../KanbanColumn";
import { I18nProvider } from "../../../i18n";
import userEvent from "@testing-library/user-event";
import type { Task } from "../../../../shared/types";
import type { BoardTaskCardProps } from "../../board-service";

/** The column only places cards; the real card is `ctx.board.TaskCard`, covered with the host. */
function StubCard({ task }: BoardTaskCardProps) {
	return <div data-testid="stub-card">{task.title}</div>;
}

vi.mock("../../../rpc", () => ({
	api: { request: { moveTask: vi.fn(), deleteTask: vi.fn() } },
}));
vi.mock("../../../analytics", () => ({ trackEvent: vi.fn() }));
vi.mock("../../../utils/confirmTaskCompletion", () => ({
	confirmTaskCompletion: vi.fn().mockResolvedValue(true),
}));
vi.mock("../../../utils/ansi-to-html", () => ({ ansiToHtml: vi.fn((s: string) => s) }));
vi.mock("../../../components/TaskDetailModal", () => ({ default: () => null }));
vi.mock("../../../components/LabelPicker", () => ({ default: () => null, LabelPickerPanel: () => null }));

// Default viewport in happy-dom is 1024px which would trigger the compact-empty
// column mode and hide chrome these tests assert against. Force a desktop width.
beforeAll(() => {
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

function makeDt(data: Record<string, string> = {}): DataTransfer {
	return {
		types: Object.keys(data),
		getData: (key: string) => data[key] ?? "",
		setData: vi.fn((k: string, v: string) => { data[k] = v; }),
		effectAllowed: "move" as const,
		dropEffect: "move" as const,
	} as unknown as DataTransfer;
}

/** Dispatch a drag event with a properly-set dataTransfer; returns defaultPrevented. */
function dispatch(el: Element, type: string, opts: { clientX?: number; dataTransfer?: DataTransfer; relatedTarget?: Element | null } = {}): boolean {
	const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: opts.clientX ?? 0 });
	// Always attach a dataTransfer so handlers can safely set dropEffect etc.
	Object.defineProperty(event, "dataTransfer", { value: opts.dataTransfer ?? makeDt() });
	if (opts.relatedTarget !== undefined) Object.defineProperty(event, "relatedTarget", { value: opts.relatedTarget });
	let prevented = false;
	act(() => { prevented = !el.dispatchEvent(event); });
	return prevented;
}

/** Simulate starting a column drag from this column's handle (sets _activeDragColumnId). */
function startColumnDrag(handle: Element) {
	const dt = makeDt();
	dispatch(handle, "dragstart", { dataTransfer: dt });
}

/** Simulate ending a column drag (clears _activeDragColumnId). */
function endColumnDrag(handle: Element) {
	dispatch(handle, "dragend");
}

function getColumn() {
	return screen.getByText("My Column").closest("[class*='glass-column']") as HTMLElement;
}

function renderColumn(overrides: {
	onColumnDrop?: (side: "before" | "after") => void;
	isDraggedColumn?: boolean;
	customColumnId?: string;
	label?: string;
	onRenameColumn?: (name: string | null) => void;
	onDeleteColumn?: () => void;
	autoStartEditing?: boolean;
	onAutoEditConsumed?: () => void;
} = {}) {
	return render(
		<I18nProvider>
			<KanbanColumn
				status="todo"
				label={overrides.label ?? "My Column"}
				tasks={[]}
				TaskCard={StubCard}
				onAddTask={vi.fn()}
				onTaskDrop={vi.fn()}
				dragFromStatus={null}
				dragFromCustomColumnId={null}
				onDragStart={vi.fn()}
				movingTaskIds={new Set()}
				onSetMoving={vi.fn()}
				isCustomColumn
				customColumnId={overrides.customColumnId ?? "col-aaa"}
				colorOverride="#ff0000"
				onColumnDragStart={vi.fn()}
				onColumnDragEnd={vi.fn()}
				onColumnDrop={overrides.onColumnDrop}
				isDraggedColumn={overrides.isDraggedColumn}
				onRenameColumn={overrides.onRenameColumn}
				onDeleteColumn={overrides.onDeleteColumn}
				autoStartEditing={overrides.autoStartEditing}
				onAutoEditConsumed={overrides.onAutoEditConsumed}
			/>
		</I18nProvider>,
	);
}

function renderBuiltinColumn(overrides: {
	onColumnDrop?: (side: "before" | "after") => void;
	onAddTask?: () => void;
	label?: string;
	status?: "todo" | "in-progress" | "completed" | "cancelled" | "user-questions" | "review-by-ai" | "review-by-user";
	tasks?: Task[];
	isCustomColumn?: boolean;
	customColumnId?: string;
	dragFromStatus?: Task["status"] | null;
	dragFromDraft?: boolean;
	onTaskDrop?: (taskId: string, targetStatus: Task["status"]) => void;
} = {}) {
	return render(
		<I18nProvider>
			<KanbanColumn
				status={overrides.status ?? "todo"}
				label={overrides.label ?? "To Do"}
				tasks={overrides.tasks ?? []}
				TaskCard={StubCard}
				onAddTask={overrides.onAddTask ?? vi.fn()}
				onTaskDrop={overrides.onTaskDrop ?? vi.fn()}
				dragFromStatus={overrides.dragFromStatus ?? null}
				dragFromCustomColumnId={null}
				dragFromDraft={overrides.dragFromDraft}
				onDragStart={vi.fn()}
				movingTaskIds={new Set()}
				onSetMoving={vi.fn()}
				onColumnDrop={overrides.onColumnDrop}
				isCustomColumn={overrides.isCustomColumn}
				customColumnId={overrides.customColumnId}
			/>
		</I18nProvider>,
	);
}

afterEach(() => {
	// Reset module-level _activeDragColumnId between tests by simulating dragend
	// Render a throwaway column, start drag on it, then end it
	const { unmount } = renderColumn();
	const handle = document.querySelector("[title='Drag to reorder']");
	if (handle) endColumnDrag(handle);
	unmount();
});

describe("KanbanColumn — column drag-and-drop", () => {
	describe("drop", () => {
		function setupColumnDragFromOther() {
			const { container, unmount } = renderColumn({ label: "Source", customColumnId: "col-source", onColumnDrop: vi.fn() });
			startColumnDrag(container.querySelector("[title='Drag to reorder']") as Element);
			unmount();
		}

		it("calls onColumnDrop('before') when dropped on left half", () => {
			const onColumnDrop = vi.fn();
			renderColumn({ onColumnDrop, customColumnId: "col-target" });
			setupColumnDragFromOther();
			dispatch(getColumn(), "dragover", { clientX: -1 });  // set side = "before"
			dispatch(getColumn(), "drop");
			expect(onColumnDrop).toHaveBeenCalledTimes(1);
			expect(onColumnDrop).toHaveBeenCalledWith("before");
		});

		it("does NOT call onColumnDrop for task drops (no active column drag)", () => {
			const onColumnDrop = vi.fn();
			renderColumn({ onColumnDrop });
			// No startColumnDrag → _activeDragColumnId is null
			dispatch(getColumn(), "drop", { dataTransfer: makeDt({ "text/plain": "task-id-123" }) });
			expect(onColumnDrop).not.toHaveBeenCalled();
		});
	});
});

describe("KanbanColumn — double-click empty space to add task", () => {
	it("calls onAddTask when double-clicking empty space in Todo column", async () => {
		const onAddTask = vi.fn();
		renderBuiltinColumn({ onAddTask, status: "todo" });
		const noTasksText = screen.getByText("No tasks");
		await userEvent.dblClick(noTasksText);
		expect(onAddTask).toHaveBeenCalledTimes(1);
	});

	it("does NOT call onAddTask when double-clicking inside a modal a card portals to body", async () => {
		// The real card portals TaskDetailModal; React bubbles its events up to the column.
		function PortalCard({ task }: BoardTaskCardProps) {
			return createPortal(<textarea aria-label="description" defaultValue={task.description} />, document.body);
		}
		const onAddTask = vi.fn();
		const task = { id: "t1", projectId: "p1", seq: 1, title: "T", description: "edit me", status: "todo" } as Task;
		render(
			<I18nProvider>
				<KanbanColumn
					status="todo"
					label="To Do"
					tasks={[task]}
					TaskCard={PortalCard}
					onAddTask={onAddTask}
					onTaskDrop={vi.fn()}
					dragFromStatus={null}
					dragFromCustomColumnId={null}
					onDragStart={vi.fn()}
					movingTaskIds={new Set()}
					onSetMoving={vi.fn()}
				/>
			</I18nProvider>,
		);
		await userEvent.dblClick(screen.getByLabelText("description"));
		expect(onAddTask).not.toHaveBeenCalled();
	});
});

describe("KanbanColumn — same-column drop is inert", () => {
	function makeTasks(n: number, status: Task["status"] = "in-progress"): Task[] {
		return Array.from({ length: n }, (_, i) => ({
			id: `t${i}`,
			projectId: "p1",
			seq: i + 1,
			title: `Task ${i}`,
			description: "",
			status,
			baseBranch: "main",
			worktreePath: null,
			branchName: null,
			groupId: null,
			variantIndex: null,
			agentId: null,
			configId: null,
			createdAt: "2025-01-01T00:00:00Z",
			updatedAt: "2025-01-01T00:00:00Z",
		}));
	}

	function makeDt(data: Record<string, string> = {}) {
		return { dropEffect: "", getData: (k: string) => data[k] ?? "", setData: vi.fn(), types: Object.keys(data) };
	}

	function dropTask(column: HTMLElement, taskId: string) {
		const event = new MouseEvent("drop", { bubbles: true, cancelable: true });
		Object.defineProperty(event, "dataTransfer", { value: makeDt({ "text/plain": taskId }) });
		act(() => { column.dispatchEvent(event); });
	}

	// In-column order is derived from priority + the activity clock, so dragging a
	// card onto its own column must do nothing at all — no reorder, no status move.
	it("dropping a card back on its own column moves nothing", () => {
		const onTaskDrop = vi.fn();
		const { container } = render(
			<I18nProvider>
				<KanbanColumn
					status="in-progress"
					label="In Progress"
					tasks={makeTasks(3)}
					TaskCard={StubCard}
					onAddTask={vi.fn()}
					onTaskDrop={onTaskDrop}
					dragFromStatus="in-progress"
					dragFromCustomColumnId={null}
					onDragStart={vi.fn()}
					movingTaskIds={new Set()}
					onSetMoving={vi.fn()}
				/>
			</I18nProvider>,
		);
		const column = container.querySelector(".glass-column") as HTMLElement;

		dropTask(column, "t0");

		expect(onTaskDrop).not.toHaveBeenCalled();
	});
});

describe("custom column inline rename (issue #222)", () => {
	it("commits a renamed value through onRenameColumn", async () => {
		const onRenameColumn = vi.fn();
		renderColumn({ label: "Alpha", onRenameColumn });
		await userEvent.click(screen.getByLabelText("Rename column"));
		const input = screen.getByDisplayValue("Alpha") as HTMLInputElement;
		await userEvent.clear(input);
		await userEvent.type(input, "Beta{Enter}");
		expect(onRenameColumn).toHaveBeenCalledWith("Beta");
	});
});

// The mouse must not become a loophole around the draft rule: only To Do may
// accept a draft card as a drop target.
describe("KanbanColumn — draft drop targets", () => {
	function columnFor(label: string) {
		return screen.getByText(label).closest("[class*='glass-column']") as HTMLElement;
	}

	it("refuses a dragged draft on an active column", () => {
		renderBuiltinColumn({ status: "in-progress", label: "Agent is Working", dragFromStatus: "todo", dragFromDraft: true });

		expect(dispatch(columnFor("Agent is Working"), "dragover")).toBe(false);
	});
});

describe("KanbanColumn — collapsed drag and column resize", () => {
	it("dragging a column over a collapsed column does not trigger task auto-expand", () => {
		const onDragEnter = vi.fn();
		const { container } = render(
			<I18nProvider>
				<KanbanColumn
					status="cancelled"
					label="Cancelled"
					tasks={[]}
					TaskCard={StubCard}
					onAddTask={vi.fn()}
					onTaskDrop={vi.fn()}
					dragFromStatus={null}
					dragFromCustomColumnId={null}
					onDragStart={vi.fn()}
					movingTaskIds={new Set()}
					onSetMoving={vi.fn()}
					collapsed
					onCollapseToggle={vi.fn()}
					onColumnDragStart={vi.fn()}
					onColumnDragEnd={vi.fn()}
					onColumnDrop={vi.fn()}
					collapseDragHandlers={{ onDragEnter, onDragLeave: vi.fn(), onDragEnd: vi.fn() }}
				/>
			</I18nProvider>,
		);
		// Start dragging another column
		const { container: srcContainer, unmount: unmountSrc } = renderColumn({ label: "Source", customColumnId: "col-src" });
		startColumnDrag(srcContainer.querySelector("[title='Drag to reorder']") as Element);
		unmountSrc();

		const collapsedEl = container.querySelector("[data-collapsed-column]") as HTMLElement;
		dispatch(collapsedEl, "dragenter");
		expect(onDragEnter).not.toHaveBeenCalled();
	});

	it("commits resized column width on pointer drag and resets on double-click", async () => {
		const onWidthCommit = vi.fn();
		const { container } = render(
			<I18nProvider>
				<KanbanColumn
					status="todo"
					label="To Do"
					tasks={[]}
					TaskCard={StubCard}
					onAddTask={vi.fn()}
					onTaskDrop={vi.fn()}
					dragFromStatus={null}
					dragFromCustomColumnId={null}
					onDragStart={vi.fn()}
					movingTaskIds={new Set()}
					onSetMoving={vi.fn()}
					width={304}
					onWidthCommit={onWidthCommit}
				/>
			</I18nProvider>,
		);
		const handle = container.querySelector("[data-column-resize-handle]") as HTMLElement;
		act(() => {
			handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 300 }));
		});
		act(() => {
			window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 380 }));
		});
		act(() => {
			window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: 380 }));
		});
		expect(onWidthCommit).toHaveBeenCalledWith(384);

		await userEvent.dblClick(handle);
		expect(onWidthCommit).toHaveBeenLastCalledWith(null);
	});
});

