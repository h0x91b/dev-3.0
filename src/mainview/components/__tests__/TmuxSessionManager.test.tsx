import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import TmuxSessionManager from "../TmuxSessionManager";
import { I18nProvider } from "../../i18n";
import type { TmuxSessionInfo } from "../../../shared/types";
import type { Route } from "../../state";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			listTmuxSessions: vi.fn(() => Promise.resolve([])),
			killTmuxSession: vi.fn(() => Promise.resolve()),
			setResourceMonitorBoost: vi.fn(() => Promise.resolve()),
		},
	},
}));

import { api } from "../../rpc";

const mockedApi = vi.mocked(api, true);

function renderManager(navigate?: (route: Route) => void) {
	return render(
		<I18nProvider>
			<TmuxSessionManager navigate={navigate ?? vi.fn()} />
		</I18nProvider>,
	);
}

const projectTerminalSession: TmuxSessionInfo = {
	name: "dev3-pt-a1c9fe4e",
	cwd: "/Users/test/projects/dev-3.0",
	createdAt: 1700000001,
	windowCount: 1,
	isCleanup: false,
	isProjectTerminal: true,
	projectName: "dev-3.0",
	projectId: "a1c9fe4e-full-uuid",
};

const taskSession: TmuxSessionInfo = {
	name: "dev3-abc12345",
	cwd: "/Users/test/worktrees/abc12345",
	createdAt: 1700000000,
	windowCount: 1,
	isCleanup: false,
	taskTitle: "Fix some bug",
	taskId: "abc12345-full-uuid",
	projectId: "a1c9fe4e-full-uuid",
};

describe("TmuxSessionManager", () => {
	beforeEach(() => vi.clearAllMocks());

	it("navigates to project-terminal when clicking a project terminal session", async () => {
		mockedApi.request.listTmuxSessions.mockResolvedValue([projectTerminalSession]);
		const navigate = vi.fn();
		const user = userEvent.setup();
		renderManager(navigate);

		// Wait for sessions to load
		await waitFor(() => {
			expect(screen.getByText("1")).toBeInTheDocument();
		});

		// Open popover
		await user.click(screen.getByLabelText("tmux Sessions"));

		// Click on the project name to navigate
		await user.click(screen.getByText("dev-3.0"));

		expect(navigate).toHaveBeenCalledWith({
			screen: "project-terminal",
			projectId: "a1c9fe4e-full-uuid",
		});
	});

	it("navigates to project with activeTaskId when clicking a task session", async () => {
		mockedApi.request.listTmuxSessions.mockResolvedValue([taskSession]);
		const navigate = vi.fn();
		const user = userEvent.setup();
		renderManager(navigate);

		await waitFor(() => {
			expect(screen.getByText("1")).toBeInTheDocument();
		});

		await user.click(screen.getByLabelText("tmux Sessions"));
		await user.click(screen.getByText("Fix some bug"));

		expect(navigate).toHaveBeenCalledWith({
			screen: "project",
			projectId: "a1c9fe4e-full-uuid",
			activeTaskId: "abc12345-full-uuid",
		});
	});
});
