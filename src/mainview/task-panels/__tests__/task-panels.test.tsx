import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import type { Context } from "cordis";
import { I18nProvider } from "../../i18n";
import { getAppRoot } from "../../plugins/root";
import TaskDock, {} from "../TaskDock";
import TaskPanelInstances from "../TaskPanelInstances";
import { activateTaskPanel, closeTaskPanel, getTaskDock, openTaskPanel } from "../dock-store";
import type { TaskPanelProps } from "../registry";
import { installTaskPanelBuiltins } from "./install-builtins";

/** An extension-shaped panel: non-builtin id, its own state, registered from a plugin. */
function Notes({ taskId, presentation }: TaskPanelProps) {
	const [count, setCount] = useState(0);
	return (
		<div data-testid={`notes-${taskId}`} data-presentation={presentation}>
			<button type="button" onClick={() => setCount((value) => value + 1)}>bump</button>
			<span data-testid={`notes-count-${taskId}`}>{count}</span>
		</div>
	);
}

async function registerPanels(ids: string[]) {
	getAppRoot().plugin({
		name: "test-panels",
		inject: ["taskPanels"],
		apply(ctx: Context) {
			ids.forEach((id, order) => ctx.taskPanels.register({ id, order: order + 1, title: () => id.replace("ext:", ""), component: Notes }));
		},
	});
	for (let tick = 0; tick < 50 && !ids.every((id) => getAppRoot().taskPanels.get(id)); tick++) await Promise.resolve();
}

function Screen({ taskId, covered = false, canDock = true }: { taskId: string | null; covered?: boolean; canDock?: boolean }) {
	return (
		<I18nProvider>
			<TaskPanelInstances tasks={[]} />
			{taskId && <div className="flex"><TaskDock taskId={taskId} covered={covered} canDock={canDock} /></div>}
		</I18nProvider>
	);
}

beforeEach(async () => {
	localStorage.clear();
	await installTaskPanelBuiltins();
});

describe("dock store", () => {
	it("opens behind the active tab unless asked to activate, and closes back to the remembered pick", () => {
		openTaskPanel("t1", "ext:a");
		openTaskPanel("t1", "ext:b", { activate: false });
		expect(getTaskDock("t1")).toEqual({ open: ["ext:a", "ext:b"], recent: ["ext:a", "ext:b"], active: "ext:a", floating: [] });
		openTaskPanel("t1", "ext:c");
		expect(getTaskDock("t1").active).toBe("ext:c");
		activateTaskPanel("t1", "ext:b");
		closeTaskPanel("t1", "ext:c");
		expect(getTaskDock("t1").active).toBe("ext:b");
		closeTaskPanel("t1", "ext:a");
		closeTaskPanel("t1", "ext:b");
		expect(getTaskDock("t1")).toEqual({ open: [], recent: [], active: null, floating: [] });
	});

	it("remembers the picked tab per task across a reload of the docks", async () => {
		openTaskPanel("t1", "ext:a");
		openTaskPanel("t1", "ext:b");
		activateTaskPanel("t1", "ext:a");
		await installTaskPanelBuiltins();
		openTaskPanel("t1", "ext:b");
		openTaskPanel("t1", "ext:a", { activate: false });
		expect(getTaskDock("t1").active).toBe("ext:a");
		openTaskPanel("t2", "ext:b");
		openTaskPanel("t2", "ext:a", { activate: false });
		expect(getTaskDock("t2").active).toBe("ext:b");
	});
});

describe("task dock", () => {
	it("keeps an extension panel's state across a task switch and back", async () => {
		await registerPanels(["ext:notes"]);
		const { rerender } = render(<Screen taskId="t1" />);
		act(() => openTaskPanel("t1", "ext:notes"));
		fireEvent.click(within(screen.getByTestId("task-dock")).getByRole("button", { name: "bump" }));
		expect(screen.getByTestId("notes-count-t1")).toHaveTextContent("1");

		rerender(<Screen taskId="t2" />);
		expect(screen.queryByTestId("task-dock")).toBeNull();
		const parked = screen.getByTestId("notes-t1");
		expect(parked).toHaveAttribute("data-presentation", "offscreen");
		expect(screen.getByTestId("task-panels-parking")).toContainElement(parked);

		rerender(<Screen taskId="t1" />);
		expect(screen.getByTestId("task-dock")).toContainElement(screen.getByTestId("notes-t1"));
		expect(screen.getByTestId("notes-t1")).toHaveAttribute("data-presentation", "docked");
		expect(screen.getByTestId("notes-count-t1")).toHaveTextContent("1");
	});

	function registerCrashing(id: string) {
		getAppRoot().plugin({
			name: `crashing-${id}`,
			inject: ["taskPanels"],
			apply(ctx: Context) {
				ctx.taskPanels.register({ id, title: () => "boom", component: () => { throw new Error("boom"); } });
			},
		});
	}

	it("drops a crashed extension panel from the dock and brings a live tab forward", async () => {
		const spy = vi.spyOn(console, "error").mockImplementation(() => {});
		registerCrashing("ext:boom");
		await registerPanels(["ext:fine"]);
		render(<Screen taskId="t1" />);
		act(() => {
			openTaskPanel("t1", "ext:fine");
			openTaskPanel("t1", "ext:boom");
		});
		expect(getTaskDock("t1").open).toEqual(["ext:fine"]);
		expect(screen.getByRole("tab", { selected: true })).toHaveTextContent("fine");
		expect(screen.getByTestId("notes-t1")).toHaveAttribute("data-presentation", "docked");
		spy.mockRestore();
	});

	it("[dispose] re-picks the front tab when the active panel's plugin goes away", async () => {
		await registerPanels(["ext:stay"]);
		const fiber = getAppRoot().plugin({
			name: "leaving",
			inject: ["taskPanels"],
			apply(ctx: Context) {
				ctx.taskPanels.register({ id: "ext:gone", title: () => "gone", component: Notes });
			},
		});
		for (let tick = 0; tick < 50 && !getAppRoot().taskPanels.get("ext:gone"); tick++) await Promise.resolve();
		render(<Screen taskId="t1" />);
		act(() => {
			openTaskPanel("t1", "ext:stay");
			openTaskPanel("t1", "ext:gone");
		});
		await act(async () => {
			await fiber.dispose();
		});
		const tab = screen.getByRole("tab", { selected: true });
		expect(tab).toHaveTextContent("stay");
		expect(tab).toHaveAttribute("tabindex", "0");
		expect(screen.queryByRole("tab", { name: /gone/ })).toBeNull();
		expect(screen.getByTestId("notes-t1")).toHaveAttribute("data-presentation", "docked");
	});
});
