import { act, fireEvent, render, screen } from "@testing-library/react";
import type { Context } from "cordis";
import { I18nProvider } from "../../i18n";
import { getAppRoot } from "../../plugins/root";
import TaskDock, { DEV3_AUTO_WIDTH, DEV3_CHAT_MIN, dev3DockWidth, maxDockWidth } from "../TaskDock";
import TaskPanelInstances from "../TaskPanelInstances";
import { getTaskDock, getTaskDockSide, isTaskDockDrawerOpen, isTaskDockHidden, openTaskPanel, resetTaskDocksForTests, setTaskDockHidden, setTaskDockSide, toggleTaskDockHiddenFor } from "../dock-store";
import { handleSidePanelsShortcut } from "../side-panels-shortcut";
import type { TaskPanelProps } from "../registry";
import { installTaskPanelBuiltins } from "./install-builtins";
import { decisionCount, publishDecisionCount, resetDecisionCounts, subscribeDecisionCounts } from "../../harness/decision-count";

function Probe({ taskId, presentation, openDiff }: TaskPanelProps) {
	return <div data-testid={`probe-${taskId}`} data-presentation={presentation} data-open-diff={openDiff ? "yes" : "no"} />;
}

function PinProbe({ taskId, presentation }: TaskPanelProps) {
	return <div data-testid={`pin-${taskId}`} data-presentation={presentation} />;
}

async function registerPanels() {
	getAppRoot().plugin({
		name: "test-dock-controls",
		inject: ["taskPanels"],
		apply(ctx: Context) {
			ctx.taskPanels.register({ id: "ext:open", order: 1, title: () => "Open one", component: Probe });
			ctx.taskPanels.register({ id: "ext:addable", order: 2, title: () => "Addable", component: Probe, openable: () => true, closable: false });
			ctx.taskPanels.register({ id: "ext:never", order: 3, title: () => "Never", component: Probe, openable: () => false });
			ctx.taskPanels.register({ id: "ext:pin", order: 0, title: () => "Pinned", component: PinProbe, pinned: true });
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

function withWindowWidth(width: number, run: () => void) {
	const original = window.innerWidth;
	Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
	try {
		run();
	} finally {
		Object.defineProperty(window, "innerWidth", { value: original, configurable: true });
	}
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

	it("counts on the tab what the panel says waits, live, and on the Show rail once the dock is hidden", () => {
		act(() => {
			openTaskPanel("t1", "ext:open");
			openTaskPanel("t1", "ext:badged");
			openTaskPanel("t1", "ext:open");
		});
		render(<Screen dev3 paneWidth={1400} />);
		expect(screen.queryByTestId("task-dock-badge")).toBeNull();

		act(() => publishDecisionCount("t1", 2));
		const tab = screen.getByRole("tab", { name: /Badged/ });
		expect(tab.querySelector('[data-testid="task-dock-badge"]')?.textContent).toBe("2");
		expect(tab.textContent).toContain("2 waiting on you");
		// Another task's count stays on its own tab.
		act(() => publishDecisionCount("t2", 5));
		expect(tab.querySelector('[data-testid="task-dock-badge"]')?.textContent).toBe("2");

		fireEvent.click(screen.getByTestId("task-dock-hide"));
		const show = screen.getByTestId("task-dock-show");
		expect(screen.getByTestId("task-dock-show-badge").textContent).toBe("2");
		expect(show.getAttribute("aria-label")).toBe("Show side panels, 2 waiting");

		act(() => publishDecisionCount("t1", 0));
		expect(screen.queryByTestId("task-dock-show-badge")).toBeNull();
		expect(show.getAttribute("aria-label")).toBe("Show side panels");
		act(() => setTaskDockHidden(false));
	});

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

	it("starts a dev3 task's dock at the auto width and keeps its width only once the user sizes it", () => {
		localStorage.setItem("dev3-artifact-panel-width", "360");
		act(() => openTaskPanel("t1", "ext:open"));
		// The task record can arrive after the dock mounts: it is a dev3 task only from the second render.
		const { rerender } = render(<Screen />);
		expect(parseFloat(screen.getByTestId("task-dock").style.width)).toBe(360);
		rerender(<Screen dev3 />);
		const dock = screen.getByTestId("task-dock");
		expect(parseFloat(dock.style.width)).toBe(DEV3_AUTO_WIDTH);
		expect(localStorage.getItem("dev3-conversation-dock-width")).toBeNull();

		fireEvent.keyDown(screen.getByRole("separator"), { key: "ArrowLeft" });
		expect(localStorage.getItem("dev3-conversation-dock-width")).toBe(String(DEV3_AUTO_WIDTH + 24));
		expect(localStorage.getItem("dev3-artifact-panel-width")).toBe("360");
	});

	it("moves focus with the dock: Hide to the Show button, Show to the active tab, a + pick to its new tab", () => {
		act(() => openTaskPanel("t1", "ext:open"));
		render(<Screen dev3 />);
		fireEvent.click(screen.getByTestId("task-dock-hide"));
		expect(document.activeElement).toBe(screen.getByTestId("task-dock-show"));

		fireEvent.click(screen.getByTestId("task-dock-show"));
		expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Open one" }));

		fireEvent.click(screen.getByTestId("task-dock-add"));
		fireEvent.click(screen.getByRole("menuitem", { name: "Addable" }));
		// "+" is gone now (nothing left to add), so focus cannot go back to it.
		expect(screen.queryByTestId("task-dock-add")).toBeNull();
		expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Addable" }));
	});

	it("moves focus out of the dock on Cmd+Backslash only when the dock had it", () => {
		act(() => openTaskPanel("t1", "ext:open"));
		render(<><input data-testid="composer" /><Screen dev3 /></>);
		screen.getByTestId("composer").focus();
		act(() => toggleTaskDockHiddenFor("t1"));
		expect(document.activeElement).toBe(screen.getByTestId("composer"));
		act(() => toggleTaskDockHiddenFor("t1"));
		expect(document.activeElement).toBe(screen.getByTestId("composer"));

		screen.getByRole("tab", { name: "Open one" }).focus();
		act(() => toggleTaskDockHiddenFor("t1"));
		expect(document.activeElement).toBe(screen.getByTestId("task-dock-show"));
	});

	it("focuses the first item when the + menu opens, so the arrows work from the keyboard", () => {
		act(() => openTaskPanel("t1", "ext:open"));
		render(<Screen />);
		fireEvent.click(screen.getByTestId("task-dock-add"));
		expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Addable" }));
	});

	it("does not take a plain click on the resize handle as the user choosing a width", () => {
		act(() => openTaskPanel("t1", "ext:open"));
		render(<Screen dev3 />);
		const handle = screen.getByRole("separator");
		handle.setPointerCapture = () => {};
		handle.hasPointerCapture = () => false;
		fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 500 });
		fireEvent.pointerUp(handle, { pointerId: 1, clientX: 500 });
		expect(localStorage.getItem("dev3-conversation-dock-width")).toBeNull();

		fireEvent.pointerDown(handle, { button: 0, pointerId: 2, clientX: 500 });
		fireEvent.pointerMove(handle, { pointerId: 2, clientX: 460 });
		fireEvent.pointerUp(handle, { pointerId: 2, clientX: 460 });
		expect(localStorage.getItem("dev3-conversation-dock-width")).not.toBeNull();
	});

	it("puts the Show button on its own rail beside a terminal and beside a conversation at every width, never over the chat", () => {
		act(() => {
			openTaskPanel("t1", "ext:open");
			setTaskDockHidden(true);
		});
		const { rerender } = render(<Screen />);
		// A class token, not a substring: the rail button's hit area is an `after:absolute` pseudo-element.
		const positioned = () => screen.getByTestId("task-dock-show").className.split(" ").includes("absolute");
		expect(positioned()).toBe(false);
		// The chat's column runs to the pane edge at every width, so a floating button would sit on its Copy buttons and tool rows.
		rerender(<Screen dev3 paneWidth={1920} />);
		expect(positioned()).toBe(false);
		rerender(<Screen dev3 paneWidth={1000} />);
		expect(positioned()).toBe(false);
		expect(screen.getByTestId("task-dock-show").getAttribute("aria-expanded")).toBe("false");
	});
});

describe("dev3 dock across pane widths", () => {
	it("is a closed drawer under 1180 px: Show opens it over the chat without touching Hide", () => {
		act(() => openTaskPanel("t1", "ext:open", { activate: false }));
		render(<Screen dev3 paneWidth={1000} />);
		expect(screen.queryByTestId("task-dock")).toBeNull();
		expect(screen.getByTestId("probe-t1").dataset.presentation).toBe("offscreen");

		fireEvent.click(screen.getByTestId("task-dock-show"));
		const drawer = screen.getByTestId("task-dock");
		expect(drawer.hasAttribute("data-drawer")).toBe(true);
		expect(screen.queryByRole("separator")).toBeNull();
		expect(screen.getByTestId("probe-t1").dataset.presentation).toBe("docked");
		expect(isTaskDockHidden()).toBe(false);
		expect(localStorage.getItem("dev3-task-dock-hidden")).toBeNull();
	});

	it("closes the drawer on Escape (focus back on Show), on Cmd+Backslash, and once the user works in the chat", () => {
		act(() => openTaskPanel("t1", "ext:open"));
		render(<Screen dev3 paneWidth={1000} />);
		// No drawer yet when the panel opened, so it starts closed.
		act(() => toggleTaskDockHiddenFor("t1"));
		expect(isTaskDockDrawerOpen("t1")).toBe(true);

		fireEvent.keyDown(screen.getByRole("tab", { name: "Open one" }), { key: "Escape" });
		expect(isTaskDockDrawerOpen("t1")).toBe(false);
		expect(document.activeElement).toBe(screen.getByTestId("task-dock-show"));

		act(() => toggleTaskDockHiddenFor("t1"));
		act(() => toggleTaskDockHiddenFor("t1"));
		expect(isTaskDockDrawerOpen("t1")).toBe(false);
		expect(isTaskDockHidden()).toBe(false);

		act(() => toggleTaskDockHiddenFor("t1"));
		fireEvent.pointerDown(screen.getByTestId("chat"));
		expect(isTaskDockDrawerOpen("t1")).toBe(false);

		act(() => toggleTaskDockHiddenFor("t1"));
		act(() => screen.getByTestId("chat").focus());
		expect(isTaskDockDrawerOpen("t1")).toBe(false);
	});

	it("opens the drawer only for a panel the user asked for; an agent's push marks the Show rail and leaves Hide alone", () => {
		act(() => {
			openTaskPanel("t1", "ext:open", { activate: false });
			setTaskDockHidden(true);
		});
		render(<Screen dev3 paneWidth={1000} />);
		act(() => openTaskPanel("t1", "ext:addable"));
		expect(screen.queryByTestId("task-dock")).toBeNull();
		expect(getTaskDock("t1").active).toBe("ext:addable");
		expect(screen.getByTestId("task-dock-show-unseen")).toBeTruthy();
		expect(screen.getByTestId("task-dock-show").getAttribute("aria-label")).toBe("Show side panels: something new");
		expect(isTaskDockHidden()).toBe(true);

		act(() => openTaskPanel("t1", "ext:open", { reveal: true }));
		expect(screen.getByTestId("task-dock").hasAttribute("data-drawer")).toBe(true);
		expect(isTaskDockHidden()).toBe(true);
		act(() => toggleTaskDockHiddenFor("t1"));
		expect(screen.queryByTestId("task-dock-show-unseen")).toBeNull();
	});

	it("gives focus back to + when its menu is dismissed with Escape, so the drawer keeps it", () => {
		act(() => openTaskPanel("t1", "ext:open"));
		render(<Screen dev3 paneWidth={1000} />);
		act(() => toggleTaskDockHiddenFor("t1"));
		fireEvent.click(screen.getByTestId("task-dock-add"));
		expect(document.activeElement?.getAttribute("role")).toBe("menuitem");
		fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
		expect(screen.queryByRole("menu")).toBeNull();
		expect(document.activeElement).toBe(screen.getByTestId("task-dock-add"));
		expect(isTaskDockDrawerOpen("t1")).toBe(true);
	});

	it("keeps a narrow terminal task's dock beside it, never a drawer", () => {
		act(() => openTaskPanel("t1", "ext:open"));
		render(<Screen paneWidth={1000} />);
		expect(screen.getByTestId("task-dock").hasAttribute("data-drawer")).toBe(false);
		expect(screen.getByRole("separator")).toBeTruthy();
	});

	it("keeps the panels beside the chat on a wide pane while the user works in the chat, until Hide", () => {
		act(() => openTaskPanel("t1", "ext:open"));
		render(<Screen dev3 paneWidth={1400} />);
		expect(screen.getByTestId("task-dock").hasAttribute("data-drawer")).toBe(false);

		fireEvent.pointerDown(screen.getByTestId("chat"));
		act(() => screen.getByTestId("chat").focus());
		expect(screen.getByTestId("probe-t1").dataset.presentation).toBe("docked");

		fireEvent.click(screen.getByTestId("task-dock-hide"));
		expect(screen.queryByTestId("task-dock")).toBeNull();
	});

	it("keeps Hide on a dev3 dock with one fixed panel and nothing to add; a terminal task's shows no strip", () => {
		act(() => openTaskPanel("t1", "ext:addable"));
		const { rerender } = render(<Screen dev3 paneWidth={1400} />);
		expect(screen.getByTestId("task-dock-hide")).toBeTruthy();
		rerender(<Screen paneWidth={1400} />);
		expect(screen.getByTestId("task-dock")).toBeTruthy();
		expect(screen.queryByRole("tablist")).toBeNull();
	});

	it("fits and resizes a dev3 dock within what a pinned Explorer leaves, keeping the saved width", () => {
		withWindowWidth(1600, () => {
			localStorage.setItem("dev3-conversation-dock-width", "900");
			act(() => openTaskPanel("t1", "ext:open"));
			const { rerender } = render(<Screen dev3 paneWidth={1600} explorerWidth={500} />);
			const width = () => parseFloat(screen.getByTestId("task-dock").style.width);
			const most = 1600 - 500 - DEV3_CHAT_MIN;
			expect(width()).toBe(most);
			expect(screen.getByRole("separator").getAttribute("aria-valuemax")).toBe(String(most));
			rerender(<Screen dev3 paneWidth={1600} />);
			expect(width()).toBe(900);

			rerender(<Screen dev3 paneWidth={1600} explorerWidth={500} />);
			fireEvent.keyDown(screen.getByRole("separator"), { key: "ArrowLeft" });
			expect(localStorage.getItem("dev3-conversation-dock-width")).toBe(String(most));
		});
	});

	it("is a drawer on a wide pane too when a pinned Explorer leaves no room for both columns", () => {
		act(() => openTaskPanel("t1", "ext:open"));
		const { rerender } = render(<Screen dev3 paneWidth={1180} explorerWidth={560} />);
		expect(screen.queryByTestId("task-dock")).toBeNull();
		fireEvent.click(screen.getByTestId("task-dock-show"));
		expect(screen.getByTestId("task-dock").hasAttribute("data-drawer")).toBe(true);

		// The default Explorer leaves exactly the 920 px both columns need; one pixel more does not.
		rerender(<Screen dev3 paneWidth={1180} explorerWidth={260} />);
		expect(screen.getByTestId("task-dock").hasAttribute("data-drawer")).toBe(false);
		expect(screen.getByTestId("task-dock").style.width).toBe("360px");
		rerender(<Screen dev3 paneWidth={1180} explorerWidth={261} />);
		expect(screen.queryByTestId("task-dock")).toBeNull();

		rerender(<Screen paneWidth={1180} explorerWidth={560} />);
		expect(screen.getByTestId("task-dock").hasAttribute("data-drawer")).toBe(false);
	});

	it("starts compact on every pane width, a 2560 px monitor included", () => {
		for (const pane of [1440, 1920, 2560, 3840]) {
			withWindowWidth(pane, () => {
				act(() => openTaskPanel("t1", "ext:open"));
				const { unmount } = render(<Screen dev3 paneWidth={pane} />);
				expect(parseFloat(screen.getByTestId("task-dock").style.width)).toBe(DEV3_AUTO_WIDTH);
				unmount();
			});
		}
	});

	it("pins the Session-like panel in a column of its own once the user widens the dock past 900 px", () => {
		withWindowWidth(2560, () => {
			localStorage.setItem("dev3-conversation-dock-width", "1000");
			act(() => {
				openTaskPanel("t1", "ext:pin");
				openTaskPanel("t1", "ext:open");
			});
			render(<Screen dev3 paneWidth={2560} />);
			expect(parseFloat(screen.getByTestId("task-dock").style.width)).toBe(1000);
			const pinned = screen.getByTestId("task-dock-pinned");
			expect(pinned.contains(screen.getByTestId("pin-t1"))).toBe(true);
			expect(screen.getByTestId("pin-t1").dataset.presentation).toBe("docked");
			expect(screen.getByTestId("probe-t1").dataset.presentation).toBe("docked");
			expect(screen.queryByRole("tab", { name: "Pinned" })).toBeNull();
			expect(screen.getByRole("tab", { name: "Open one" }).getAttribute("aria-selected")).toBe("true");
		});
	});

	it("keeps the pinned panel a tab at the auto width, where two columns do not fit", () => {
		withWindowWidth(2560, () => {
			act(() => {
				openTaskPanel("t1", "ext:pin");
				openTaskPanel("t1", "ext:open");
			});
			render(<Screen dev3 paneWidth={2560} />);
			expect(screen.queryByTestId("task-dock-pinned")).toBeNull();
			expect(screen.getByRole("tab", { name: "Pinned" })).toBeTruthy();
		});
	});

	it("fits a saved width to a narrower pane without overwriting it, and restores it when the pane widens", () => {
		withWindowWidth(2560, () => {
			localStorage.setItem("dev3-conversation-dock-width", "1360");
			act(() => {
				openTaskPanel("t1", "ext:pin");
				openTaskPanel("t1", "ext:open");
			});
			const { rerender } = render(<Screen dev3 paneWidth={2560} />);
			expect(parseFloat(screen.getByTestId("task-dock").style.width)).toBe(1360);
			rerender(<Screen dev3 paneWidth={1440} />);
			expect(parseFloat(screen.getByTestId("task-dock").style.width)).toBe(1440 - DEV3_CHAT_MIN);
			expect(screen.queryByTestId("task-dock-pinned")).toBeNull();
			rerender(<Screen dev3 paneWidth={2560} />);
			expect(parseFloat(screen.getByTestId("task-dock").style.width)).toBe(1360);
			expect(screen.getByTestId("task-dock-pinned")).toBeTruthy();
			expect(localStorage.getItem("dev3-conversation-dock-width")).toBe("1360");
		});
	});

	it("shows an oversized saved width at the pane's bound and leaves the saved value alone", () => {
		withWindowWidth(1920, () => {
			localStorage.setItem("dev3-conversation-dock-width", "5000");
			act(() => openTaskPanel("t1", "ext:open"));
			render(<Screen dev3 paneWidth={1920} />);
			expect(parseFloat(screen.getByTestId("task-dock").style.width)).toBe(1920 - DEV3_CHAT_MIN);
			expect(localStorage.getItem("dev3-conversation-dock-width")).toBe("5000");
			// The keyboard steps from the width on screen, not from the stored 5000.
			fireEvent.keyDown(screen.getByRole("separator"), { key: "ArrowRight" });
			expect(localStorage.getItem("dev3-conversation-dock-width")).toBe(String(1920 - DEV3_CHAT_MIN - 24));
		});
	});

	it("puts the auto width back on a double-click of the handle", () => {
		withWindowWidth(1920, () => {
			localStorage.setItem("dev3-conversation-dock-width", "900");
			act(() => openTaskPanel("t1", "ext:open"));
			render(<Screen dev3 paneWidth={1920} />);
			fireEvent.doubleClick(screen.getByRole("separator"));
			expect(parseFloat(screen.getByTestId("task-dock").style.width)).toBe(DEV3_AUTO_WIDTH);
			expect(localStorage.getItem("dev3-conversation-dock-width")).toBeNull();
		});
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
		return screen.getByRole("tab", { name: "Addable" });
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
		const reloaded = await import("../dock-store");
		expect(reloaded.getTaskDockSide()).toBe("left");
	});

	it("follows a drag of the tab strip past the middle, without picking the tab it started on", () => {
		const tab = twoTabs();
		press(tab);
		moveTo(tab, 200);
		expect(screen.getByTestId("task-dock-drag-preview").dataset.side).toBe("left");
		release(tab);
		expect(screen.queryByTestId("task-dock-drag-shield")).toBeNull();
		expect(getTaskDockSide()).toBe("left");
		expect(getTaskDock("t1").active).toBe("ext:open");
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
		expect(getTaskDock("t1").active).toBe("ext:open");
	});
});

describe("dock width bounds", () => {
	it("leaves a dev3 chat its minimum and a terminal task its 80 % share", () => {
		expect(maxDockWidth(2560, true)).toBe(2560 - DEV3_CHAT_MIN);
		expect(maxDockWidth(2560, false)).toBe(2048);
		// Never under the dock's own minimum, however narrow the pane.
		expect(maxDockWidth(600, true)).toBe(360);
	});

	it("shows the auto width without a choice and fits any choice into the pane", () => {
		expect(dev3DockWidth(null, 1920)).toBe(DEV3_AUTO_WIDTH);
		expect(dev3DockWidth(null, 3840)).toBe(DEV3_AUTO_WIDTH);
		expect(dev3DockWidth(200, 1920)).toBe(360);
		expect(dev3DockWidth(900, 1920)).toBe(900);
		expect(dev3DockWidth(5000, 1920)).toBe(1920 - DEV3_CHAT_MIN);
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
		expect(isTaskDockHidden()).toBe(true);
	});

	it("takes Ctrl+Shift+\\ off macOS, where Ctrl+\\ belongs to the terminal", () => {
		onPlatform("Linux x86_64");
		act(() => openTaskPanel("t1", "ext:open"));
		render(<Screen />);
		expect(handleSidePanelsShortcut(backslash({ ctrlKey: true }), "t1", false)).toBe(false);
		act(() => {
			expect(handleSidePanelsShortcut(backslash({ ctrlKey: true, shiftKey: true }), "t1", false)).toBe(true);
		});
		expect(isTaskDockHidden()).toBe(true);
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
		expect(isTaskDockHidden()).toBe(false);
	});

	it("does nothing on a task with no dock to hide, so the choice never flips unseen", () => {
		onPlatform("MacIntel");
		render(<Screen />);
		act(() => {
			handleSidePanelsShortcut(backslash({ metaKey: true }), "t1", false);
		});
		expect(isTaskDockHidden()).toBe(false);
		act(() => toggleTaskDockHiddenFor("t-not-on-screen"));
		expect(isTaskDockHidden()).toBe(false);
	});
});
