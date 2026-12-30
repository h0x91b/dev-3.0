import { act, fireEvent, render, screen } from "@testing-library/react";
import type { Context } from "cordis";
import { I18nProvider } from "../../i18n";
import { getAppRoot } from "../../plugins/root";
import TaskDock from "../TaskDock";
import TaskPanelInstances from "../TaskPanelInstances";
import { hideTab, setTaskPanelSide, taskPanelSide } from "../dock-layout";
import { activateTaskPanel, getTaskDock, isTaskDockHidden, moveTaskDockPanel, openTaskPanel, resetTaskDocksForTests, setTaskDockHidden } from "../dock-store";
import type { TaskPanelProps } from "../registry";
import { installTaskPanelBuiltins } from "./install-builtins";

const NAMES = ["a", "b", "c"];

async function registerPanels() {
	getAppRoot().plugin({
		name: "test-dock-layout",
		inject: ["taskPanels"],
		apply(ctx: Context) {
			NAMES.forEach((name, order) => {
				const Probe = ({ taskId, presentation }: TaskPanelProps) => <div data-testid={`${name}-${taskId}`} data-presentation={presentation} />;
				ctx.taskPanels.register({ id: `ext:${name}`, order: order + 1, title: () => name, component: Probe, closable: false, arrangeable: true, openable: () => true });
			});
		},
	});
	for (let tick = 0; tick < 50 && !getAppRoot().taskPanels.get("ext:c"); tick++) await Promise.resolve();
}

function Screen({ taskId, dev3 = false, paneWidth }: { taskId: string; dev3?: boolean; paneWidth?: number }) {
	return (
		<I18nProvider>
			<TaskPanelInstances tasks={[]} />
			<div data-task-workspace={taskId} className="relative flex">
				<TaskDock key={taskId} taskId={taskId} covered={false} canDock dev3={dev3} paneWidth={paneWidth} />
			</div>
		</I18nProvider>
	);
}

/** Every tab of `NAMES` docked for the task, the first one in front. */
function openAll(taskId: string) {
	NAMES.forEach((name, index) => openTaskPanel(taskId, `ext:${name}`, { activate: index === 0 }));
}

const tabNames = () => screen.queryAllByRole("tab").map((tab) => tab.textContent);
const tab = (name: string) => screen.getByRole("tab", { name });
const pick = (name: string) => fireEvent.click(screen.getByRole("menuitem", { name }));
const presentation = (name: string, taskId: string) => screen.getByTestId(`${name}-${taskId}`).dataset.presentation;

beforeEach(async () => {
	localStorage.clear();
	await installTaskPanelBuiltins();
	await registerPanels();
});

describe("dock layout", () => {
	it("dock layout hides a front tab in every task, across a reload, and restores it at its side and place", async () => {
		act(() => {
			for (const name of NAMES) setTaskPanelSide(`ext:${name}`, "left");
			openAll("t1");
			activateTaskPanel("t1", "ext:b");
		});
		const { rerender } = render(<Screen taskId="t1" />);
		fireEvent.contextMenu(tab("b"));
		pick("Hide in all tasks");
		expect(tabNames()).toEqual(["a", "c"]);
		expect(tab("c")).toHaveAttribute("aria-selected", "true");

		act(() => openAll("t2"));
		rerender(<Screen taskId="t2" />);
		expect(tabNames()).toEqual(["a", "c"]);
		vi.resetModules();
		expect((await import("../dock-layout")).isTabShown("t3", "ext:b")).toBe(false);

		rerender(<Screen taskId="t1" />);
		fireEvent.contextMenu(screen.getByTestId("task-dock-strip"));
		pick("b");
		expect(tabNames()).toEqual(["a", "b", "c"]);
		expect(tab("b")).toHaveAttribute("aria-selected", "true");
		expect(screen.getByTestId("task-dock-strip").dataset.dockStrip).toBe("left");
	});

	it("dock layout keeps one rail when every tab is hidden, and its menu brings one back", () => {
		act(() => {
			openAll("t1");
			for (const name of NAMES) hideTab(`ext:${name}`);
		});
		render(<Screen taskId="t1" />);
		expect(screen.queryByTestId("task-dock")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Hidden tabs" }));
		pick("a");
		expect(tabNames()).toEqual(["a"]);
		expect(presentation("a", "t1")).toBe("docked");
	});

	it("dock layout moves one tab across, each side showing its own front tab, in every task", () => {
		act(() => openAll("t1"));
		const { rerender } = render(<Screen taskId="t1" />);
		fireEvent.contextMenu(tab("a"));
		pick("Move to the left of the chat");
		expect(screen.getAllByTestId("task-dock")).toHaveLength(2);
		expect(presentation("a", "t1")).toBe("docked");
		expect(presentation("b", "t1")).toBe("docked");

		act(() => openAll("t2"));
		rerender(<Screen taskId="t2" />);
		expect(screen.getAllByTestId("task-dock")).toHaveLength(2);
		expect(presentation("a", "t2")).toBe("docked");
	});

	it("dock layout shows every tab in one panel where two do not fit, and keeps the saved sides", () => {
		act(() => {
			setTaskPanelSide("ext:c", "left");
			openAll("t1");
		});
		const { rerender } = render(<Screen taskId="t1" paneWidth={1000} />);
		expect(screen.getAllByTestId("task-dock")).toHaveLength(1);
		expect(tabNames()).toEqual(["c", "a", "b"]);
		expect(taskPanelSide("ext:c")).toBe("left");

		rerender(<Screen taskId="t1" paneWidth={1600} />);
		expect(screen.getAllByTestId("task-dock")).toHaveLength(2);

		rerender(<Screen taskId="t1" paneWidth={1000} />);
		fireEvent.contextMenu(screen.getByTestId("task-dock-strip"));
		pick("Move whole panel to the left");
		rerender(<Screen taskId="t1" paneWidth={1600} />);
		expect(screen.getAllByTestId("task-dock")).toHaveLength(1);
		expect(NAMES.map((name) => taskPanelSide(`ext:${name}`))).toEqual(["left", "left", "left"]);
	});

	it("dock layout starts a task at the width saved for every task, until it has its own or asks for the standard", () => {
		localStorage.setItem("dev3-conversation-dock-width", "420");
		// Widths are read at start.
		resetTaskDocksForTests();
		act(() => {
			openAll("t1");
			openAll("t2");
		});
		const { rerender } = render(<Screen taskId="t1" dev3 paneWidth={1600} />);
		expect(screen.getByTestId("task-dock").style.width).toBe("420px");
		fireEvent.keyDown(screen.getByRole("separator"), { key: "ArrowLeft" });
		expect(screen.getByTestId("task-dock").style.width).toBe("444px");

		rerender(<Screen taskId="t2" dev3 paneWidth={1600} />);
		expect(screen.getByTestId("task-dock").style.width).toBe("420px");
		rerender(<Screen taskId="t1" dev3 paneWidth={1600} />);
		expect(screen.getByTestId("task-dock").style.width).toBe("444px");
		fireEvent.doubleClick(screen.getByRole("separator"));
		expect(screen.getByTestId("task-dock").style.width).toBe("400px");
	});

	it("dock layout saves the order after Move earlier from the menu button", () => {
		act(() => openAll("t1"));
		render(<Screen taskId="t1" />);
		fireEvent.click(tab("b"));
		fireEvent.click(screen.getByTestId("task-dock-menu"));
		pick("Move earlier");
		expect(tabNames()).toEqual(["b", "a", "c"]);
		const { order } = JSON.parse(localStorage.getItem("dev3-task-dock-layout")!) as { order: string[] };
		expect(order.filter((id) => id.startsWith("ext:"))).toEqual(["ext:b", "ext:a", "ext:c"]);
	});

	it("dock layout shows a hidden tab a link opened in that task only", () => {
		act(() => {
			hideTab("ext:c");
			openAll("t1");
			openAll("t2");
		});
		const { rerender } = render(<Screen taskId="t1" />);
		act(() => openTaskPanel("t1", "ext:c", { reveal: true }));
		expect(presentation("c", "t1")).toBe("docked");

		rerender(<Screen taskId="t2" />);
		expect(tabNames()).toEqual(["a", "b"]);
		expect(presentation("c", "t2")).toBe("offscreen");
	});

	it("dock layout keeps a tab the user did not pick in front through a remount", () => {
		openTaskPanel("t1", "ext:a", { reveal: true });
		openTaskPanel("t1", "ext:b", { reveal: true });
		openTaskPanel("t1", "ext:c", { reveal: true, remember: false });
		openTaskPanel("t1", "ext:a", { activate: false });
		expect(getTaskDock("t1").recent[0]).toBe("ext:c");
	});

	it("dock layout takes a Hide along with the whole panel, in every task", () => {
		openAll("t1");
		openAll("t2");
		setTaskDockHidden("t2", true, { side: "right" });
		moveTaskDockPanel("t1", "right", NAMES.map((name) => `ext:${name}`));
		expect(isTaskDockHidden("t2", "left")).toBe(true);
		expect(isTaskDockHidden("t2", "right")).toBe(false);
		expect(isTaskDockHidden("t1", "left")).toBe(false);
	});

	it("dock layout saves the order after a tab is dragged along its strip", () => {
		act(() => openAll("t1"));
		render(<Screen taskId="t1" />);
		const at = (element: Element, left: number, width: number) => {
			element.getBoundingClientRect = () => ({ left, right: left + width, width, top: 0, bottom: 37, height: 37 }) as DOMRect;
		};
		at(screen.getByTestId("task-dock-strip"), 0, 300);
		NAMES.forEach((name, index) => at(tab(name).parentElement!, index * 100, 100));

		const dragged = tab("c");
		fireEvent.pointerDown(dragged, { button: 0, pointerId: 1, pointerType: "mouse", clientX: 250, clientY: 15 });
		fireEvent.pointerMove(dragged, { pointerId: 1, clientX: 20, clientY: 15 });
		fireEvent.pointerUp(dragged, { pointerId: 1 });
		expect(tabNames()).toEqual(["c", "a", "b"]);
		const { order } = JSON.parse(localStorage.getItem("dev3-task-dock-layout")!) as { order: string[] };
		expect(order.filter((id) => id.startsWith("ext:"))).toEqual(["ext:c", "ext:a", "ext:b"]);
	});
});
