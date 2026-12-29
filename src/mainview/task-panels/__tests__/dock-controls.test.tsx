import { act, fireEvent, render, screen } from "@testing-library/react";
import type { Context } from "cordis";
import { I18nProvider } from "../../i18n";
import { getAppRoot } from "../../plugins/root";
import { harnessConversationKey } from "../../../shared/harness-chats";
import TaskDock from "../TaskDock";
import TaskPanelInstances from "../TaskPanelInstances";
import { getTaskDockSide, setTaskDockSide } from "../dock-layout";
import { getTaskDock, isTaskDockHidden, openTaskPanel, resetTaskDocksForTests, setTaskDockHidden, toggleTaskDockHiddenFor } from "../dock-store";
import { DEV3_CHAT_MIN } from "../dock-widths";
import { handleSidePanelsShortcut } from "../side-panels-shortcut";
import type { TaskPanelProps } from "../registry";
import { installTaskPanelBuiltins } from "./install-builtins";
import { decisionCount, publishDecisionCount, resetDecisionCounts, subscribeDecisionCounts } from "../../harness/decision-count";

function Probe({ taskId, presentation, openDiff }: TaskPanelProps) {
	return <div data-testid={`probe-${taskId}`} data-presentation={presentation} data-open-diff={openDiff ? "yes" : "no"} />;
}

async function registerPanels() {
	getAppRoot().plugin({
		name: "test-dock-controls",
		inject: ["taskPanels"],
		apply(ctx: Context) {
			ctx.taskPanels.register({ id: "ext:open", order: 1, title: () => "Open one", component: Probe });
			ctx.taskPanels.register({ id: "ext:addable", order: 2, title: () => "Addable", component: Probe, openable: () => true, closable: false });
			ctx.taskPanels.register({ id: "ext:never", order: 3, title: () => "Never", component: Probe, openable: () => false });
			ctx.taskPanels.register({ id: "ext:badged", order: 4, title: () => "Badged", component: Probe, badge: { count: decisionCount, subscribe: subscribeDecisionCounts, label: (_t, count) => `${count} waiting on you` } });
		},
	});
	for (let tick = 0; tick < 50 && !getAppRoot().taskPanels.get("ext:never"); tick++) await Promise.resolve();
}

function Screen({ dev3 = false, paneWidth, explorerWidth }: { dev3?: boolean; paneWidth?: number; explorerWidth?: number }) {
	return (
		<I18nProvider>
			<TaskPanelInstances tasks={[]} />
			<div data-task-workspace="t1" className="relative flex">
				<div data-testid="chat" tabIndex={-1} />
				<TaskDock taskId="t1" covered={false} canDock dev3={dev3} paneWidth={paneWidth} explorerWidth={explorerWidth} />
			</div>
		</I18nProvider>
	);
}

beforeEach(async () => {
	localStorage.clear();
	resetDecisionCounts();
	await installTaskPanelBuiltins();
	await registerPanels();
});

describe("task dock controls", () => {
	it("hands openDiff only to the panels of the task whose diff can open", () => {
		act(() => {
			openTaskPanel("t1", "ext:open");
			openTaskPanel("t2", "ext:open");
		});
		render(
			<I18nProvider>
				<TaskPanelInstances tasks={[]} diffTaskId="t1" onOpenDiff={() => {}} />
			</I18nProvider>,
		);
		expect(screen.getByTestId("probe-t1").dataset.openDiff).toBe("yes");
		// Another task's panel would open the diff on the route's task, at a path it may not have.
		expect(screen.getByTestId("probe-t2").dataset.openDiff).toBe("no");
	});

	it("hides the dock, parks its panels offscreen instead of popping them up, and shows it again", () => {
		act(() => openTaskPanel("t1", "ext:open"));
		render(<Screen />);
		expect(screen.getByTestId("probe-t1").dataset.presentation).toBe("docked");

		fireEvent.click(screen.getByTestId("task-dock-hide"));
		expect(isTaskDockHidden("t1", "right")).toBe(true);
		expect(screen.queryByTestId("task-dock")).toBeNull();
		expect(screen.getByTestId("probe-t1").dataset.presentation).toBe("offscreen");

		fireEvent.click(screen.getByTestId("task-dock-show"));
		expect(isTaskDockHidden("t1", "right")).toBe(false);
		expect(screen.getByTestId("task-dock")).toBeTruthy();
		expect(screen.getByTestId("probe-t1").dataset.presentation).toBe("docked");
	});

	it("keeps Hide per task, shared by the task's chats, across a reload", async () => {
		setTaskDockHidden(harnessConversationKey("t1", "c1"), true);
		expect(isTaskDockHidden("t2")).toBe(false);
		setTaskDockHidden("t2", true);
		openTaskPanel("t2", "ext:open");
		expect(isTaskDockHidden("t2")).toBe(false);
		expect(isTaskDockHidden("t1")).toBe(true);
		expect(isTaskDockHidden(harnessConversationKey("t1", "c1"))).toBe(true);

		vi.resetModules();
		const reloaded = await import("../dock-store");
		expect(reloaded.isTaskDockHidden("t1")).toBe(true);
		expect(reloaded.isTaskDockHidden("t2")).toBe(false);

		// The old app-wide value hides nothing.
		localStorage.setItem("dev3-task-dock-hidden", "1");
		vi.resetModules();
		expect((await import("../dock-store")).isTaskDockHidden("t1")).toBe(false);
	});
});

describe("a panel's badge", () => {
	it("shows no dot for a panel that has none, on its tab and on the Show rail", () => {
		publishDecisionCount("t1", 2);
		act(() => openTaskPanel("t1", "ext:badged"));
		render(<Screen />);
		expect(screen.getByTestId("task-dock-badge")).toHaveTextContent("2");
		expect(screen.queryByTestId("task-dock-dot")).toBeNull();

		fireEvent.click(screen.getByTestId("task-dock-hide"));
		expect(screen.queryByTestId("task-dock-show-dot")).toBeNull();
	});
});

describe("dev3 dock across pane widths", () => {
	it("opens the drawer only for a panel the user asked for; an agent's push marks the Show rail and leaves Hide alone", () => {
		act(() => {
			openTaskPanel("t1", "ext:open", { activate: false });
			setTaskDockHidden("t1", true);
		});
		render(<Screen dev3 paneWidth={1000} />);
		act(() => openTaskPanel("t1", "ext:addable"));
		expect(screen.queryByTestId("task-dock")).toBeNull();
		expect(getTaskDock("t1").recent[0]).toBe("ext:addable");
		expect(screen.getByTestId("task-dock-show-unseen")).toBeTruthy();
		expect(screen.getByTestId("task-dock-show").getAttribute("aria-label")).toBe("Show side panels: something new");
		expect(isTaskDockHidden("t1")).toBe(true);

		act(() => openTaskPanel("t1", "ext:open", { reveal: true }));
		expect(screen.getByTestId("task-dock").hasAttribute("data-drawer")).toBe(true);
		expect(isTaskDockHidden("t1")).toBe(true);
		act(() => toggleTaskDockHiddenFor("t1"));
		expect(screen.queryByTestId("task-dock-show-unseen")).toBeNull();
	});

	it("fits a saved width to a narrower pane without overwriting it, and restores it when the pane widens", () => {
		const saved = JSON.stringify({ t1: { right: 1360 } });
		localStorage.setItem("dev3-task-dock-widths", saved);
		// Widths are read at start.
		resetTaskDocksForTests();
		act(() => openTaskPanel("t1", "ext:open"));
		const { rerender } = render(<Screen dev3 paneWidth={2560} />);
		expect(parseFloat(screen.getByTestId("task-dock").style.width)).toBe(1360);
		rerender(<Screen dev3 paneWidth={1440} />);
		expect(parseFloat(screen.getByTestId("task-dock").style.width)).toBe(1440 - DEV3_CHAT_MIN);
		rerender(<Screen dev3 paneWidth={2560} />);
		expect(parseFloat(screen.getByTestId("task-dock").style.width)).toBe(1360);
		expect(localStorage.getItem("dev3-task-dock-widths")).toBe(saved);
	});
});

describe("the dock's side", () => {
	function twoTabs() {
		act(() => {
			openTaskPanel("t1", "ext:open");
			openTaskPanel("t1", "ext:addable", { activate: false });
		});
		render(<Screen dev3 paneWidth={1400} />);
		const pane = screen.getByTestId("task-dock").parentElement as HTMLElement;
		pane.getBoundingClientRect = () => ({ left: 0, width: 1000 }) as DOMRect;
	}
	const press = (on: Element) => fireEvent.pointerDown(on, { button: 0, pointerId: 1, pointerType: "mouse", clientX: 900, clientY: 10 });
	const moveTo = (on: Element, clientX: number) => fireEvent.pointerMove(on, { pointerId: 1, clientX, clientY: 10 });
	const release = (on: Element) => {
		fireEvent.pointerUp(on, { pointerId: 1 });
		fireEvent.click(on, { detail: 1 });
	};

	it("is the right one until the user moves the dock, and that choice survives a reload", async () => {
		expect(getTaskDockSide()).toBe("right");
		act(() => setTaskDockSide("left"));
		vi.resetModules();
		const reloaded = await import("../dock-layout");
		expect(reloaded.getTaskDockSide()).toBe("left");
	});

	it("follows a drag of the blank strip past the middle", () => {
		twoTabs();
		const strip = screen.getByTestId("task-dock-strip");
		press(strip);
		moveTo(strip, 200);
		release(strip);
		expect(getTaskDockSide()).toBe("left");
		expect(getTaskDock("t1").recent[0]).toBe("ext:open");
	});
});

describe("the tab a task's dock comes back to", () => {
	it("is what the user opened, never what an agent opened or a tab that will not come back", () => {
		openTaskPanel("t1", "ext:open", { reveal: true });
		openTaskPanel("t1", "ext:addable");
		openTaskPanel("t1", "ext:badged", { reveal: true, remember: false });
		resetTaskDocksForTests();
		openTaskPanel("t1", "ext:addable", { activate: false });
		openTaskPanel("t1", "ext:open", { activate: false });
		openTaskPanel("t1", "ext:badged", { activate: false });
		expect(getTaskDock("t1").recent[0]).toBe("ext:open");
	});
});

describe("toggle-side-panels shortcut", () => {
	const backslash = (init: KeyboardEventInit) => new KeyboardEvent("keydown", { code: "Backslash", key: "\\", cancelable: true, ...init });

	function onPlatform(platform: "MacIntel" | "Linux x86_64") {
		vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
	}

	afterEach(() => vi.restoreAllMocks());

	it("toggles the dock of the task on screen and consumes the key", () => {
		onPlatform("MacIntel");
		act(() => openTaskPanel("t1", "ext:open"));
		render(<Screen />);
		const event = backslash({ metaKey: true });
		act(() => {
			expect(handleSidePanelsShortcut(event, "t1", false)).toBe(true);
		});
		expect(event.defaultPrevented).toBe(true);
		expect(isTaskDockHidden("t1", "right")).toBe(true);
	});

	it("lets the key through off a task, and swallows it without acting behind the quit dialog", () => {
		onPlatform("MacIntel");
		act(() => openTaskPanel("t1", "ext:open"));
		render(<Screen />);
		const offTask = backslash({ metaKey: true });
		expect(handleSidePanelsShortcut(offTask, null, false)).toBe(false);
		expect(offTask.defaultPrevented).toBe(false);
		const blocked = backslash({ metaKey: true });
		expect(handleSidePanelsShortcut(blocked, "t1", true)).toBe(true);
		expect(blocked.defaultPrevented).toBe(true);
		expect(isTaskDockHidden("t1")).toBe(false);
	});
});
