import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import TaskTerminalBackendRow from "../TaskTerminalBackendRow";
import { I18nProvider } from "../../i18n";
import type { NativeTerminalAvailability, Project, Task, TaskTerminalBackendInfo } from "../../../shared/types";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			getTaskTerminalBackend: vi.fn(),
			getNativeTerminalAvailability: vi.fn(),
			setTaskTerminalBackend: vi.fn(),
		},
	},
}));

vi.mock("../../toast", () => ({
	toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

import { api } from "../../rpc";

const mockedApi = vi.mocked(api, true);

const project = { id: "p1", name: "P", path: "/p" } as Project;
const task = { id: "t1", projectId: "p1", title: "T", status: "todo" } as Task;

function setup(
	info: TaskTerminalBackendInfo,
	availability: NativeTerminalAvailability = { available: true, tmuxSupported: true, diagnostics: [] },
) {
	mockedApi.request.getTaskTerminalBackend.mockResolvedValue(info);
	mockedApi.request.getNativeTerminalAvailability.mockResolvedValue(availability);
	const dispatch = vi.fn();
	render(
		<I18nProvider>
			<TaskTerminalBackendRow task={task} project={project} dispatch={dispatch} />
		</I18nProvider>,
	);
	return { dispatch };
}

function option(name: RegExp): HTMLElement {
	return screen.getByRole("radio", { name });
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe("TaskTerminalBackendRow", () => {
	it("switches a stopped task and pushes the updated task into app state", async () => {
		const updated = { ...task, terminalBackend: "native" as const };
		mockedApi.request.setTaskTerminalBackend.mockResolvedValue(updated);
		const { dispatch } = setup({ backend: "tmux", explicit: false, liveBackend: null });
		await waitFor(() => expect(option(/native/)).toBeEnabled());

		await userEvent.click(option(/native/));

		await waitFor(() =>
			expect(mockedApi.request.setTaskTerminalBackend).toHaveBeenCalledWith({
				taskId: "t1",
				projectId: "p1",
				backend: "native",
			}),
		);
		expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", task: updated });
	});

	// Backend-neutral: the lock reads the same whichever side is alive.
	it.each([
		{ live: "tmux" as const, other: /native/ },
		{ live: "native" as const, other: /tmux/ },
	])("locks the switch while a live $live terminal owns the task", async ({ live, other }) => {
		setup({ backend: live, explicit: true, liveBackend: live });
		await waitFor(() => expect(option(other)).toBeDisabled());

		await userEvent.click(option(other));
		expect(mockedApi.request.setTaskTerminalBackend).not.toHaveBeenCalled();
		expect(screen.getByText(/stop it before switching/i)).toBeInTheDocument();
	});
});
