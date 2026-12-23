import { act, fireEvent, render, screen } from "@testing-library/react";
import type { Context } from "cordis";
import { I18nProvider } from "../../i18n";
import { getAppRoot } from "../../plugins/root";
import TaskDock from "../TaskDock";
import TaskPanelInstances from "../TaskPanelInstances";
import { openTaskPanel } from "../dock-store";
import type { TaskPanelProps } from "../registry";
import { installTaskPanelBuiltins } from "./install-builtins";

function Probe({ taskId }: TaskPanelProps) {
	return <div data-testid={`probe-${taskId}`} />;
}

function Screen({ dev3, paneWidth, chatTab }: { dev3?: boolean; paneWidth?: number; chatTab?: boolean }) {
	return (
		<I18nProvider>
			<TaskPanelInstances tasks={[]} />
			<div data-task-workspace="t1" className="relative flex">
				<TaskDock taskId="t1" covered={false} canDock dev3={dev3} paneWidth={paneWidth} chatTab={chatTab} />
			</div>
		</I18nProvider>
	);
}

beforeEach(async () => {
	localStorage.clear();
	await installTaskPanelBuiltins();
	getAppRoot().plugin({
		name: "test-dock-glass",
		inject: ["taskPanels"],
		apply(ctx: Context) {
			ctx.taskPanels.register({ id: "ext:glass", order: 1, title: () => "Glass", component: Probe });
		},
	});
	for (let tick = 0; tick < 50 && !getAppRoot().taskPanels.get("ext:glass"); tick++) await Promise.resolve();
	act(() => openTaskPanel("t1", "ext:glass"));
});

describe("Inspector dock glass", () => {
	it("lets the app gradient through the docked Inspector, for dev3 and terminal tasks alike", () => {
		for (const dev3 of [true, false]) {
			const { unmount } = render(<Screen dev3={dev3} paneWidth={1600} />);
			const dock = screen.getByTestId("task-dock");
			expect(dock).toHaveClass("bg-glass-panel");
			expect(dock.className).not.toMatch(/bg-(base|raised|elevated|overlay)/);
			expect(screen.getByRole("tablist").parentElement?.className).not.toMatch(/(^| )bg-/);
			unmount();
		}
	});

	it("gives the drawer over a narrow chat the dense bar glass", () => {
		render(<Screen dev3 paneWidth={1000} />);
		fireEvent.click(screen.getByTestId("task-dock-show"));
		const drawer = screen.getByTestId("task-dock");
		expect(drawer.hasAttribute("data-drawer")).toBe(true);
		expect(drawer).toHaveClass("glass-bar");
	});
});
