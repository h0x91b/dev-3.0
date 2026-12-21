import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "../../i18n";
import { ToolCard, type ToolCardProps } from "../../harness/HarnessBlocks";
import { MAX_ITEM_TABS, itemPanelId, setHarnessItemRegistrar } from "../../harness/item-tabs";
import { getAppRoot } from "../../plugins/root";
import TaskDock from "../TaskDock";
import TaskPanelInstances from "../TaskPanelInstances";
import { activateTaskPanel, getTaskDock, isTaskDockDrawerOpen, openTaskPanel, setTaskDockHidden } from "../dock-store";
import { clipMiddle } from "../harness-item-panel";
import { SESSION_PANEL_ID } from "../session-panel";
import { installTaskPanelBuiltins } from "./install-builtins";

const BASH: ToolCardProps = { id: "call-1", name: "bash", args: { command: "npm test" }, result: { text: "all green", isError: false }, state: "done", projectId: "p1", taskId: "t1" };
const EDIT: ToolCardProps = {
	id: "call-2",
	name: "edit",
	args: { path: "src/app/main.ts" },
	result: { text: "", isError: false, patch: "--- a\n+++ b\n-old line\n+new line" },
	state: "done",
	projectId: "p1",
	taskId: "t1",
};

function Screen({ cards, canDock = true, paneWidth = 1600 }: { cards: readonly ToolCardProps[]; canDock?: boolean; paneWidth?: number }) {
	return (
		<I18nProvider>
			<TaskPanelInstances tasks={[]} />
			<div data-task-workspace="t1" className="relative flex">
				<div data-testid="chat">
					{cards.map((card) => (
						<ToolCard key={card.id} {...card} />
					))}
				</div>
				<TaskDock taskId="t1" covered={false} canDock={canDock} dev3 paneWidth={paneWidth} />
			</div>
		</I18nProvider>
	);
}

function row(id: string): HTMLButtonElement {
	const card = document.querySelector<HTMLElement>(`[data-tool-call-id="${id}"]`);
	if (!card) throw new Error(`no row for ${id}`);
	return within(card).getAllByRole("button")[0] as HTMLButtonElement;
}

beforeEach(async () => {
	localStorage.clear();
	await installTaskPanelBuiltins();
});

describe("conversation items as dock tabs", () => {
	it("opens a tool row as a tab in front and marks the row while its tab is in front", () => {
		render(<Screen cards={[BASH]} />);
		fireEvent.click(row("call-1"));
		expect(getTaskDock("t1").active).toBe(itemPanelId("t1", "call-1"));
		expect(screen.getByRole("tab", { name: "bash · npm test" }).getAttribute("aria-selected")).toBe("true");
		const panel = screen.getByTestId("harness-item-panel");
		// The heading carries a one-line command whole; the tab adds no second "$ npm test" copy.
	expect(panel.textContent).toContain("npm test");
		expect(within(panel).getByTestId("harness-tool-output").textContent).toBe("all green");
		expect(row("call-1").getAttribute("aria-current")).toBe("true");
		expect(row("call-1").hasAttribute("aria-expanded")).toBe(false);
		expect(screen.queryByTestId("harness-tool-body")).toBeNull();

		act(() => openTaskPanel("t1", SESSION_PANEL_ID));
		act(() => activateTaskPanel("t1", SESSION_PANEL_ID));
		expect(row("call-1").hasAttribute("aria-current")).toBe(false);
	});

	it("shows a change as its diff, the tab named after the file", () => {
		render(<Screen cards={[EDIT]} />);
		fireEvent.click(row("call-2"));
		screen.getByRole("tab", { name: "edit · main.ts" });
		const diff = within(screen.getByTestId("harness-item-panel")).getByTestId("harness-tool-diff");
		expect(diff.textContent).toContain("+new line");
	});

	it("follows a running tool into its result", () => {
		const running: ToolCardProps = { ...BASH, result: undefined, tail: "step 1", state: "running" };
		const view = render(<Screen cards={[running]} />);
		fireEvent.click(row("call-1"));
		expect(within(screen.getByTestId("harness-item-panel")).getByTestId("harness-tool-output").textContent).toBe("step 1");
		view.rerender(<Screen cards={[BASH]} />);
		expect(within(screen.getByTestId("harness-item-panel")).getByTestId("harness-tool-output").textContent).toBe("all green");
	});

	it("drops the panel when its tab closes, and the row opens it again", () => {
		render(<Screen cards={[BASH]} />);
		fireEvent.click(row("call-1"));
		const panelId = itemPanelId("t1", "call-1");
		fireEvent.click(screen.getByRole("button", { name: /bash · npm test/ }));
		expect(getTaskDock("t1").open).not.toContain(panelId);
		expect(getAppRoot().taskPanels.get(panelId)).toBeUndefined();
		expect(row("call-1").hasAttribute("aria-current")).toBe(false);

		fireEvent.click(row("call-1"));
		expect(getTaskDock("t1").active).toBe(panelId);
		expect(screen.getByTestId("harness-item-panel")).toBeTruthy();
	});

	it("keeps at most six item tabs, closing the oldest, and folds them into More", () => {
		const cards = Array.from({ length: MAX_ITEM_TABS + 1 }, (_, index) => ({ ...BASH, id: `c${index}`, args: { command: `echo ${index}` } }));
		render(<Screen cards={cards} />);
		for (const card of cards) fireEvent.click(row(card.id));
		const open = getTaskDock("t1").open;
		expect(open).toHaveLength(MAX_ITEM_TABS);
		expect(open).not.toContain(itemPanelId("t1", "c0"));
		expect(getAppRoot().taskPanels.get(itemPanelId("t1", "c0"))).toBeUndefined();
		expect(screen.getAllByRole("tab").length).toBeLessThanOrEqual(4);
		expect(screen.getByRole("tab", { name: `bash · echo ${MAX_ITEM_TABS}` }).getAttribute("aria-selected")).toBe("true");
	});

	it("opens the drawer of a narrow pane on the item's tab", () => {
		act(() => openTaskPanel("t1", SESSION_PANEL_ID));
		render(<Screen cards={[BASH]} paneWidth={1000} />);
		expect(isTaskDockDrawerOpen("t1")).toBe(false);
		fireEvent.click(row("call-1"));
		expect(isTaskDockDrawerOpen("t1")).toBe(true);
		expect(screen.getByRole("tab", { name: "bash · npm test" }).getAttribute("aria-selected")).toBe("true");
		expect(screen.getByTestId("harness-item-panel")).toBeTruthy();
	});

	it("takes a keyboard open in a drawer to the new tab, and Escape back to the row (review 2681 W1)", () => {
		act(() => openTaskPanel("t1", SESSION_PANEL_ID));
		render(<Screen cards={[BASH]} paneWidth={1000} />);
		row("call-1").focus();
		fireEvent.click(row("call-1"), { detail: 0 });
		const tab = screen.getByRole("tab", { name: "bash · npm test" });
		expect(document.activeElement).toBe(tab);
		fireEvent.keyDown(tab, { key: "Escape" });
		expect(isTaskDockDrawerOpen("t1")).toBe(false);
		expect(document.activeElement).toBe(row("call-1"));
	});

	it("takes a keyboard open to the tab in a docked column too, but leaves a mouse click's focus alone", () => {
		render(<Screen cards={[BASH, EDIT]} />);
		row("call-1").focus();
		fireEvent.click(row("call-1"), { detail: 1 });
		expect(document.activeElement).toBe(row("call-1"));
		fireEvent.click(row("call-2"), { detail: 0 });
		expect(document.activeElement).toBe(screen.getByRole("tab", { name: "edit · main.ts" }));
	});

	it("shows a bidi override as its escape in the title, close label, heading, path and output (review 2681 W2)", () => {
		const rlo = "\u202E";
		const tricky: ToolCardProps = { ...EDIT, id: "call-3", name: "write", args: { path: `docs/invoice${rlo}fdp.exe`, content: `${rlo}esrever` }, result: { text: "", isError: false } };
		render(<Screen cards={[tricky]} />);
		fireEvent.click(row("call-3"));
		const tab = screen.getByRole("tab", { name: "write · invoice⟨U+202E⟩fdp.exe" });
		expect(screen.getByRole("button", { name: /Close write · invoice⟨U\+202E⟩fdp\.exe/ })).toBeTruthy();
		const panel = screen.getByTestId("harness-item-panel");
		expect(panel.textContent).toContain("docs/invoice⟨U+202E⟩fdp.exe");
		expect(panel.textContent).toContain("+⟨U+202E⟩esrever");
		expect(panel.textContent).not.toContain(rlo);
		expect(tab.textContent).not.toContain(rlo);
		expect(document.querySelector('[data-tool-call-id="call-3"]')?.textContent).not.toContain(rlo);
	});

	it("shows a bidi override in a command, its output and the tool's name as its escape", () => {
		const grep: ToolCardProps = { ...BASH, id: "call-5", name: "gr\u202Eep", args: {}, result: { text: "", isError: false } };
		render(<Screen cards={[{ ...BASH, args: { command: "cat \u202Etxt.exe" }, result: { text: "\u202Eesrever", isError: false } }, grep]} />);
		fireEvent.click(row("call-1"));
		const panel = screen.getByTestId("harness-item-panel");
		expect(within(panel).getByTestId("harness-tool-output").textContent).toBe("⟨U+202E⟩esrever");
		expect(panel.textContent).toContain("cat ⟨U+202E⟩txt.exe");
		expect(panel.textContent).not.toContain("\u202E");
		fireEvent.click(row("call-5"));
		screen.getByRole("tab", { name: "gr⟨U+202E⟩ep" });
	});

	it("names a long file by its middle, keeping the extension and whole code points", () => {
		expect(clipMiddle("very-long-component-file-name-number-1.tsx", 20)).toBe("very-long-…ber-1.tsx");
		expect([...clipMiddle("😀".repeat(30), 9)].length).toBe(9);
		expect(clipMiddle("short.ts", 20)).toBe("short.ts");
		expect(clipMiddle(`${"a".repeat(10)}⟨U+202E⟩${"b".repeat(10)}`, 11)).toBe("aaaaa…bbbbb");
		expect(clipMiddle(`${"a".repeat(4)}⟨U+202E⟩${"b".repeat(10)}`, 11)).toBe("aaaa⟨U+202E⟩…bbbbb");
	});

	it("unmarks the row while its tab is out of sight behind Hide (review 2681 W3)", () => {
		render(<Screen cards={[BASH]} />);
		fireEvent.click(row("call-1"));
		expect(row("call-1").getAttribute("aria-current")).toBe("true");
		act(() => setTaskDockHidden(true));
		expect(row("call-1").hasAttribute("aria-current")).toBe(false);
		act(() => setTaskDockHidden(false));
		expect(row("call-1").getAttribute("aria-current")).toBe("true");
	});

	it("drops every item panel when its owner goes away, and opens them again once it is back (review 2681 W3)", async () => {
		render(<Screen cards={[BASH]} />);
		fireEvent.click(row("call-1"));
		const panelId = itemPanelId("t1", "call-1");
		expect(getAppRoot().taskPanels.get(panelId)).toBeDefined();
		act(() => setHarnessItemRegistrar(null));
		expect(getAppRoot().taskPanels.get(panelId)).toBeUndefined();
		act(() => setHarnessItemRegistrar((id) => getAppRoot().taskPanels.register({ id, title: () => id, component: () => <p data-testid="again" /> })));
		fireEvent.click(row("call-1"));
		expect(getAppRoot().taskPanels.get(panelId)).toBeDefined();
	});

	it("never remembers an item tab as the task's last pick: it is gone after a reload", () => {
		act(() => openTaskPanel("t1", SESSION_PANEL_ID));
		render(<Screen cards={[BASH]} />);
		fireEvent.click(row("call-1"));
		fireEvent.click(screen.getByRole("tab", { name: "Session" }));
		fireEvent.click(screen.getByRole("tab", { name: "bash · npm test" }));
		expect(localStorage.getItem("dev3-task-dock-active") ?? "").not.toContain("harness-item");
	});

	it("opens the row in place when the task has no room for a dock", () => {
		render(<Screen cards={[BASH]} canDock={false} />);
		fireEvent.click(row("call-1"));
		expect(row("call-1").getAttribute("aria-expanded")).toBe("true");
		expect(getTaskDock("t1").open).toEqual([]);
		expect(screen.getByTestId("harness-tool-body").textContent).toContain("all green");
	});
});
