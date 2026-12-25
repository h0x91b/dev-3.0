import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "../i18n";
import TrafficTerminalPeek from "../components/agent-traffic/TrafficTerminalPeek";
import type { TaskPeekSnapshot } from "../../shared/task-peek";
import { api } from "../rpc";

vi.mock("../rpc", () => ({
	api: { request: { peekTaskTerminal: vi.fn() } },
}));

const peek = api.request.peekTaskTerminal as unknown as ReturnType<typeof vi.fn>;

function snapshot(over: Partial<TaskPeekSnapshot> = {}): TaskPeekSnapshot {
	return {
		taskId: "task-a",
		seq: 11,
		title: "A task",
		status: "in-progress",
		backend: "tmux",
		observedAt: new Date().toISOString(),
		sessionPresent: true,
		unavailable: null,
		panes: [
			{
				index: 1,
				paneId: "%1",
				label: "claude",
				alive: true,
				focused: true,
				lastOutputAt: null,
				lastOutputAgeMs: null,
				granularity: "window",
			},
		],
		tail: { paneIndex: 1, paneId: "%1", lines: 2, text: "> running tests\nall green" },
		...over,
	};
}

function renderPeek(taskId = "task-a") {
	return render(
		<I18nProvider>
			<TrafficTerminalPeek taskId={taskId} projectId="proj-1" />
		</I18nProvider>,
	);
}

beforeEach(() => {
	peek.mockReset();
});

it("reads nothing until the user asks, then shows the tail", async () => {
	peek.mockResolvedValue(snapshot());
	renderPeek();

	expect(peek).not.toHaveBeenCalled();

	await userEvent.click(screen.getByRole("button", { name: /Terminal snapshot/ }));

	expect(await screen.findByText(/all green/)).toBeTruthy();
	expect(peek).toHaveBeenCalledWith(
		expect.objectContaining({ taskId: "task-a", projectId: "proj-1" }),
	);
});

it("drops an answer that is about a different task", async () => {
	peek.mockResolvedValue(snapshot({ taskId: "task-OTHER", tail: { paneIndex: 1, paneId: "%1", lines: 1, text: "secret from elsewhere" } }));
	renderPeek("task-a");
	await userEvent.click(screen.getByRole("button", { name: /Terminal snapshot/ }));

	await waitFor(() => expect(peek).toHaveBeenCalled());
	expect(screen.queryByText(/secret from elsewhere/)).toBeNull();
});

