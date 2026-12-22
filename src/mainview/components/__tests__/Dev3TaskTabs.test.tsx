import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "../../i18n";
import type { Task } from "../../../shared/types";
import { _resetHarnessChatSelectionForTests, markDev3TerminalEnded, useDev3TaskTerminal } from "../../harness/chat-selection";
import { Dev3TaskTabs } from "../Dev3TaskTabs";

vi.mock("../../terminal-focus-request", () => ({ requestTaskTerminalFocus: vi.fn() }));

const joined = (paneId: string) => ({ paneId, main: false, agentCmd: "claude", sessionId: null, agentId: "builtin-claude", configId: "claude-default" });
const dev3Task = (extra: Partial<Task> = {}) => ({ id: "t1", projectId: "p1", title: "Task", status: "review-by-user", agentId: "builtin-dev3", worktreePath: "/wt", ...extra }) as Task;

function Workspace({ task }: { task: Task }) {
	const terminal = useDev3TaskTerminal(task);
	return (
		<>
			{terminal.shown && <Dev3TaskTabs task={task} terminalSelected={terminal.selected} />}
			<output data-testid="view">{terminal.selected ? "terminal" : "conversation"}</output>
		</>
	);
}

function renderWorkspace(task: Task) {
	return render(<I18nProvider><Workspace task={task} /></I18nProvider>);
}

const tab = (name: string) => screen.getByRole("tab", { name: new RegExp(name) });

beforeEach(() => {
	_resetHarnessChatSelectionForTests();
	sessionStorage.clear();
});
afterEach(cleanup);

describe("a dev3 task's Terminal tab", () => {
	it("stays away while no terminal agent joined, and from a parked or hibernated task", () => {
		for (const task of [dev3Task(), dev3Task({ sessionState: { panes: [{ ...joined("%5"), parked: true }] } }), dev3Task({ hibernated: true, sessionState: { panes: [joined("%5")] } })]) {
			renderWorkspace(task);
			expect(screen.queryByRole("tablist")).toBeNull();
			expect(screen.getByTestId("view")).toHaveTextContent("conversation");
			cleanup();
		}
	});

	it("sits after dev3 Agent, which stays primary and on screen until the user picks the terminal", () => {
		renderWorkspace(dev3Task({ sessionState: { panes: [joined("%5")] } }));
		expect(screen.getAllByRole("tab").map((el) => el.textContent)).toEqual(["dev3 AgentPrimary", "Terminal"]);
		expect(tab("dev3 Agent")).toHaveAttribute("aria-selected", "true");
		fireEvent.click(tab("Terminal"));
		expect(tab("Terminal")).toHaveAttribute("aria-selected", "true");
		expect(screen.getByTestId("view")).toHaveTextContent("terminal");
		fireEvent.keyDown(tab("Terminal"), { key: "Home" });
		expect(screen.getByTestId("view")).toHaveTextContent("conversation");
	});

	it("closes when the last agent's terminal ends, and comes back only for an agent that joins later", () => {
		const task = dev3Task({ sessionState: { panes: [joined("%5")] } });
		const view = renderWorkspace(task);
		fireEvent.click(tab("Terminal"));
		act(() => markDev3TerminalEnded(task));
		expect(screen.queryByRole("tablist")).toBeNull();
		expect(screen.getByTestId("view")).toHaveTextContent("conversation");
		view.rerender(<I18nProvider><Workspace task={dev3Task({ sessionState: { panes: [joined("%9")] } })} /></I18nProvider>);
		expect(screen.getByRole("tablist")).toBeInTheDocument();
		expect(tab("dev3 Agent")).toHaveAttribute("aria-selected", "true");
	});
});
