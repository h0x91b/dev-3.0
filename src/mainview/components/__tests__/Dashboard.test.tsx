import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Dashboard from "../Dashboard";
import { I18nProvider } from "../../i18n";
import type { Project } from "../../../shared/types";
import type { AppAction, Route } from "../../state";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			removeProject: vi.fn(),
			reorderProjects: vi.fn(),
			getAllProjectTasks: vi.fn(() => Promise.resolve([])),
			getSpaces: vi.fn(() => Promise.resolve({ version: 1, spaces: [], order: [] })),
			reorderSpaces: vi.fn(),
			reorderSpaceProjects: vi.fn(),
			setProjectSpaces: vi.fn(),
			createSpace: vi.fn(),
			getGlobalSettings: vi.fn(() => Promise.resolve({ tipsDisabled: true })),
			getTipState: vi.fn(() => Promise.resolve({ snoozedUntil: 0, seen: {}, rotationIndex: 0 })),
			updateTipState: vi.fn((s) => Promise.resolve({ snoozedUntil: 0, seen: {}, rotationIndex: 0, ...s })),
			setTaskPriority: vi.fn(() => Promise.resolve([])),
			getTerminalPreview: vi.fn(),
		},
	},
}));

import { api } from "../../rpc";
import { confirm } from "../../confirm";

vi.mock("../../confirm", () => ({
	confirm: vi.fn(),
	ConfirmHost: () => null,
}));

const mockedApi = vi.mocked(api, true);

function renderDashboard(
	projects: Project[] = [],
	dispatch?: React.Dispatch<AppAction>,
	navigate?: (route: Route) => void,
	onOpenAddProject?: () => void,
	digitsFollowSpaces = false,
) {
	return render(
		<I18nProvider>
			<Dashboard
				projects={projects}
				dispatch={dispatch ?? vi.fn()}
				navigate={navigate ?? vi.fn()}
				bellCounts={new Map()}
				onOpenAddProject={onOpenAddProject ?? vi.fn()}
				digitsFollowSpaces={digitsFollowSpaces}
			/>
		</I18nProvider>,
	);
}

const mockProject: Project = {
	id: "p1",
	name: "My Project",
	path: "/home/user/my-project",
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "2025-01-01T00:00:00Z",
};

describe("Dashboard", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getAllProjectTasks.mockResolvedValue([]);
	});

	describe("project list", () => {
		it("moves a project up and persists the new order", async () => {
			const user = userEvent.setup();
			const dispatch = vi.fn();
			const projects = [
				mockProject,
				{ ...mockProject, id: "p2", name: "Second", path: "/home/user/second" },
				{ ...mockProject, id: "p3", name: "Third", path: "/home/user/third" },
			];
			mockedApi.request.reorderProjects.mockResolvedValue([projects[1], projects[0], projects[2]]);

			renderDashboard(projects, dispatch, vi.fn(), vi.fn());
			await screen.findByText("Second");
			await user.click(screen.getAllByTitle("Move project up")[1]);

			expect(dispatch).toHaveBeenCalledWith({
				type: "reorderProjects",
				projectIds: ["p2", "p1", "p3"],
			});
			expect(mockedApi.request.reorderProjects).toHaveBeenCalledWith({
				projectIds: ["p2", "p1", "p3"],
			});
			await waitFor(() => {
				expect(dispatch).toHaveBeenCalledWith({
					type: "setProjects",
					projects: [projects[1], projects[0], projects[2]],
				});
			});
		});
	});

	describe("remove project flow", () => {
		it("dispatches removeProject after confirm", async () => {
			const user = userEvent.setup();
			const dispatch = vi.fn();

			vi.mocked(confirm).mockResolvedValue(true);
			mockedApi.request.removeProject.mockResolvedValue(undefined);

			renderDashboard([mockProject], dispatch, vi.fn(), vi.fn());
			await screen.findByText("My Project");
			await user.click(screen.getByTitle("Remove"));

			expect(vi.mocked(confirm)).toHaveBeenCalled();
			expect(mockedApi.request.removeProject).toHaveBeenCalledWith({
				projectId: "p1",
			});
			expect(dispatch).toHaveBeenCalledWith({
				type: "removeProject",
				projectId: "p1",
			});
		});

		it("does nothing when confirm is cancelled", async () => {
			const user = userEvent.setup();
			const dispatch = vi.fn();

			vi.mocked(confirm).mockResolvedValue(false);

			renderDashboard([mockProject], dispatch, vi.fn(), vi.fn());
			await screen.findByText("My Project");
			await user.click(screen.getByTitle("Remove"));

			expect(mockedApi.request.removeProject).not.toHaveBeenCalled();
			expect(dispatch).not.toHaveBeenCalled();
		});
	});
});
