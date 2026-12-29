import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "../../i18n";
import { ToolCard, type ToolCardProps } from "../../harness/HarnessBlocks";
import { itemPanelId, setHarnessItemRegistrar } from "../../harness/item-tabs";
import { getAppRoot } from "../../plugins/root";
import TaskDock from "../TaskDock";
import TaskPanelInstances from "../TaskPanelInstances";
import { activateTaskPanel, getTaskDock, openTaskPanel } from "../dock-store";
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
		expect(getTaskDock("t1").recent[0]).toBe(itemPanelId("t1", "call-1"));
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

	it("drops the panel when its tab closes, and the row opens it again", () => {
		render(<Screen cards={[BASH]} />);
		fireEvent.click(row("call-1"));
		const panelId = itemPanelId("t1", "call-1");
		fireEvent.click(screen.getByRole("button", { name: /bash · npm test/ }));
		expect(getTaskDock("t1").open).not.toContain(panelId);
		expect(getAppRoot().taskPanels.get(panelId)).toBeUndefined();
		expect(row("call-1").hasAttribute("aria-current")).toBe(false);

		fireEvent.click(row("call-1"));
		expect(getTaskDock("t1").recent[0]).toBe(panelId);
		expect(screen.getByTestId("harness-item-panel")).toBeTruthy();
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
});
