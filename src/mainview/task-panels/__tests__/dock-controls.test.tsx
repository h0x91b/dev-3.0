import { act, fireEvent, render, screen } from "@testing-library/react";
import type { Context } from "cordis";
import { I18nProvider } from "../../i18n";
import { getAppRoot } from "../../plugins/root";
import TaskDock from "../TaskDock";
import TaskPanelInstances from "../TaskPanelInstances";
import { getTaskDock, isTaskDockHidden, openTaskPanel, setTaskDockHidden } from "../dock-store";
import type { TaskPanelProps } from "../registry";
import { installTaskPanelBuiltins } from "./install-builtins";

function Probe({ taskId, presentation }: TaskPanelProps) {
	return <div data-testid={`probe-${taskId}`} data-presentation={presentation} />;
}

async function registerPanels() {
	getAppRoot().plugin({
		name: "test-dock-controls",
		inject: ["taskPanels"],
		apply(ctx: Context) {
			ctx.taskPanels.register({ id: "ext:open", order: 1, title: () => "Open one", component: Probe });
			ctx.taskPanels.register({ id: "ext:addable", order: 2, title: () => "Addable", component: Probe, openable: () => true });
			ctx.taskPanels.register({ id: "ext:never", order: 3, title: () => "Never", component: Probe, openable: () => false });
		},
	});
	for (let tick = 0; tick < 50 && !getAppRoot().taskPanels.get("ext:never"); tick++) await Promise.resolve();
}

function Screen({ dev3 = false }: { dev3?: boolean }) {
	return (
		<I18nProvider>
			<TaskPanelInstances tasks={[]} />
			<div className="relative flex"><TaskDock taskId="t1" covered={false} canDock dev3={dev3} /></div>
		</I18nProvider>
	);
}

beforeEach(async () => {
	localStorage.clear();
	await installTaskPanelBuiltins();
	await registerPanels();
});

describe("task dock controls", () => {
	it("offers only the openable panels that are not open yet under +, and opens the pick in front", () => {
		act(() => openTaskPanel("t1", "ext:open"));
		render(<Screen />);
		fireEvent.click(screen.getByTestId("task-dock-add"));
		const items = screen.getAllByRole("menuitem").map((item) => item.textContent);
		expect(items).toEqual(["Addable"]);
		fireEvent.click(screen.getByRole("menuitem", { name: "Addable" }));
		expect(getTaskDock("t1")).toMatchObject({ open: ["ext:open", "ext:addable"], active: "ext:addable" });
		expect(screen.queryByTestId("task-dock-add")).toBeNull();
	});

	it("hides the dock, parks its panels offscreen instead of popping them up, and shows it again", () => {
		act(() => openTaskPanel("t1", "ext:open"));
		render(<Screen />);
		expect(screen.getByTestId("probe-t1").dataset.presentation).toBe("docked");

		fireEvent.click(screen.getByTestId("task-dock-hide"));
		expect(isTaskDockHidden()).toBe(true);
		expect(localStorage.getItem("dev3-task-dock-hidden")).toBe("1");
		expect(screen.queryByTestId("task-dock")).toBeNull();
		expect(screen.getByTestId("probe-t1").dataset.presentation).toBe("offscreen");

		fireEvent.click(screen.getByTestId("task-dock-show"));
		expect(isTaskDockHidden()).toBe(false);
		expect(localStorage.getItem("dev3-task-dock-hidden")).toBeNull();
		expect(screen.getByTestId("task-dock")).toBeTruthy();
		expect(screen.getByTestId("probe-t1").dataset.presentation).toBe("docked");
	});

	it("shows a hidden dock again when a panel is brought to the front, not when one opens behind", () => {
		act(() => {
			openTaskPanel("t1", "ext:open");
			setTaskDockHidden(true);
		});
		act(() => openTaskPanel("t1", "ext:addable", { activate: false }));
		expect(isTaskDockHidden()).toBe(true);
		act(() => openTaskPanel("t1", "ext:addable"));
		expect(isTaskDockHidden()).toBe(false);
	});

	it("draws no show button when the task has nothing open in its dock", () => {
		act(() => setTaskDockHidden(true));
		render(<Screen />);
		expect(screen.queryByTestId("task-dock-show")).toBeNull();
	});

	it("sizes a dev3 task's dock to 42 % of the pane and keeps its width only once the user sizes it", () => {
		localStorage.setItem("dev3-artifact-panel-width", "360");
		act(() => openTaskPanel("t1", "ext:open"));
		// The task record can arrive after the dock mounts: it is a dev3 task only from the second render.
		const { rerender } = render(<Screen />);
		expect(parseFloat(screen.getByTestId("task-dock").style.width)).toBe(360);
		rerender(<Screen dev3 />);
		const dock = screen.getByTestId("task-dock");
		const share = Math.max(420, window.innerWidth * 0.42);
		expect(parseFloat(dock.style.width)).toBeCloseTo(share, 0);
		expect(localStorage.getItem("dev3-conversation-dock-width")).toBeNull();

		fireEvent.keyDown(screen.getByRole("separator"), { key: "ArrowLeft" });
		expect(localStorage.getItem("dev3-conversation-dock-width")).toBe(String(Math.round(share + 24)));
		expect(localStorage.getItem("dev3-artifact-panel-width")).toBe("360");
	});
});
