import { render, screen, act, fireEvent, within } from "@testing-library/react";
import { setHeartbeatClientId } from "../../heartbeat-client";
import userEvent from "@testing-library/user-event";
import { syncHiddenControlsFromGlobalSettings } from "../../hidden-controls";
import GlobalHeader from "../GlobalHeader";
import { I18nProvider } from "../../i18n";
import { resetUserInputActivity } from "../../user-input-activity";
import { resetArtifactActivity } from "../../artifact-activity";
import type { CodingAgent, Project, Task, UpdateChangelog } from "../../../shared/types";
import type { Route } from "../../state";

vi.mock("../../rpc", () => ({
	// Browser mode: the fullscreen toggle row is visible in the action sheet.
	isElectrobun: false,
	// No round-trip probe: the connection-quality readout starts and stays silent,
	// which is what this suite wants — it is not the widget's test.
	getRoundTripProbe: () => null,
	api: {
		request: {
			getSystemMemory: vi.fn().mockResolvedValue(null),
			getSystemLoad: vi.fn().mockResolvedValue(null),
			getTmuxServerNotice: vi.fn().mockResolvedValue({ versionSkew: null }),
			isProjectTerminalRunning: vi.fn().mockResolvedValue(false),
			getTasks: vi.fn(),
			getAllProjectTasks: vi.fn().mockResolvedValue([]),
			applyUpdate: vi.fn(),
			// The update plaque asks what a restart would interrupt (and whether it keeps
			// the remote link) as soon as an update is offered.
			getUpdateRestartContext: vi.fn().mockResolvedValue({ headless: false, remoteActive: false, workingTasks: 0 }),
			saveLastRoute: vi.fn(),
			getRestartWait: vi.fn().mockResolvedValue({ phase: "idle", working: 0, source: null, since: null, failure: null }),
			cancelPendingRestart: vi.fn().mockResolvedValue({ cancelled: true }),
			discardDraftsAndRestart: vi.fn().mockResolvedValue({ agreed: true }),
			renameTask: vi.fn(),
			// `behindOrigin` > 0 keeps the pull button rendered — it hides when there is nothing to pull.
			getProjectCurrentBranch: vi.fn().mockResolvedValue({ branch: "main", isBaseBranch: true, isDirty: false, behindOrigin: 2 }),
			pullProjectMain: vi.fn(),
			getPreventSleepState: vi.fn().mockResolvedValue({ enabled: false, available: false, forcedByRemote: false }),
			setPreventSleep: vi.fn(),
			getAgentRateLimits: vi.fn().mockResolvedValue({ generatedAt: 0, snapshots: [] }),
			getRemoteAccessQR: vi.fn().mockResolvedValue({
				qrDataUrl: "data:image/png;base64,test",
				accessUrl: "http://192.168.0.1:1234/?token=test",
				tunnelState: "idle",
				tunnelBinaryInstalled: true,
				interfaces: [],
				selectedHost: "192.168.0.1",
			}),
			getSpaces: vi.fn().mockResolvedValue({ version: 1, spaces: [], order: [] }),
			listAgentAccounts: vi.fn().mockResolvedValue({
				claude: { accounts: [], activeId: null, systemConfigDir: "/home/me/.claude", systemIdentity: null },
				codex: { accounts: [], activeId: null, currentIdentity: null },
			}),
		},
	},
}));

vi.mock("../../confirm", async (original) => ({ ...(await original<typeof import("../../confirm")>()), confirm: vi.fn() }));
vi.mock("../../analytics", () => ({
	trackEvent: vi.fn(),
}));

vi.mock("../../toast", () => ({
	toast: {
		error: vi.fn(),
		info: vi.fn(),
		success: vi.fn(),
	},
	// Stands in for the real ToastHost slot, which no header test mounts. Body is
	// the honest substitute: the update prompt portals somewhere queryable, exactly
	// as it does in the app.
	usePinnedToastSlot: () => document.body,
}));

import { api } from "../../rpc";
import { toast } from "../../toast";
import { resetUpdateDownloadProgressForTests } from "../../hooks/useUpdateDownloadProgress";
import { resetRestartWaitForTests } from "../../hooks/useRestartWait";
import type { RestartWaitState } from "../../../shared/restart-wait";
import { confirm } from "../../confirm";
import { noteDraftProject, registerUnsentDraftSource } from "../../harness/unsent-drafts";
import { harnessConversationKey } from "../../../shared/harness-chats";

const mockedApi = vi.mocked(api, true);

/**
 * Stub window.innerWidth + matchMedia for a given viewport width. Each
 * `(max-width: Npx)` query is evaluated against the width, so the compact
 * (1600) and narrow (768) breakpoints resolve independently — both read
 * matchMedia now, so a single shared boolean is not enough.
 */
function mockViewport(width: number) {
	Object.defineProperty(window, "innerWidth", { writable: true, configurable: true, value: width });
	Object.defineProperty(window, "matchMedia", {
		writable: true,
		configurable: true,
		value: vi.fn((query: string) => {
			const m = query.match(/max-width:\s*(\d+)/);
			return {
				matches: m ? width <= Number(m[1]) : false,
				media: query,
				addEventListener: vi.fn(),
				removeEventListener: vi.fn(),
				addListener: vi.fn(),
				removeListener: vi.fn(),
				dispatchEvent: vi.fn(),
			};
		}),
	});
}

/** compact (1600) but NOT narrow (768) when `true`; fully roomy when `false`. */
function mockMatchMedia(compact: boolean) {
	mockViewport(compact ? 1024 : 1920);
}

// Default to the roomy layout (labels visible). happy-dom's default viewport is
// 1024px, which would otherwise trip the compact breakpoint and hide labels.
beforeEach(() => {
	mockMatchMedia(false);
	resetUpdateDownloadProgressForTests();
});

const project1: Project = {
	id: "p1",
	name: "Project Alpha",
	path: "/home/user/alpha",
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "2025-01-01T00:00:00Z",
};

const project2: Project = {
	id: "p2",
	name: "Project Beta",
	path: "/home/user/beta",
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "2025-01-02T00:00:00Z",
};

const project3Deleted: Project = {
	id: "p3",
	name: "Deleted Project",
	path: "/home/user/deleted",
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "2025-01-03T00:00:00Z",
	deleted: true,
};

/** The one breadcrumb-task fixture: inline rename and the backend marker share it. */
function makeBreadcrumbTask(overrides?: Partial<Task>): Task {
	return {
		id: "t1",
		seq: 42,
		projectId: "p1",
		title: "My Task Title",
		description: "",
		status: "in-progress",
		baseBranch: "main",
		worktreePath: "/tmp/wt",
		branchName: "feat/test",
		groupId: null,
		variantIndex: null,
		agentId: null,
		configId: null,
		createdAt: "2025-01-01T00:00:00Z",
		updatedAt: "2025-01-01T00:00:00Z",
		...overrides,
	};
}

function emitDownloadProgress(detail: { status: string; progress?: number }) {
	act(() => { window.dispatchEvent(new CustomEvent("rpc:updateDownloadProgress", { detail })); });
}

function renderHeader(
	route: Route,
	projects: Project[] = [project1, project2],
	navigate?: (route: Route) => void,
	tasks: Task[] = [],
	extra?: {
		updateVersion?: string | null;
		updateAnnouncement?: number;
		updateChangelog?: UpdateChangelog | null;
		remoteAccessActive?: boolean;
		suppressHelpCallout?: boolean;
		helpDiscovered?: boolean;
		goBack?: () => void;
		goForward?: () => void;
		canGoBack?: boolean;
		canGoForward?: boolean;
		agents?: CodingAgent[];
		digitsFollowSpaces?: boolean;
	},
) {
	return render(headerElement(route, projects, navigate, tasks, extra));
}

function headerElement(
	route: Route,
	projects: Project[] = [project1, project2],
	navigate?: (route: Route) => void,
	tasks: Task[] = [],
	extra?: Parameters<typeof renderHeader>[4],
) {
	return (
		<I18nProvider>
			<GlobalHeader
				route={route}
				projects={projects}
				tasks={tasks}
				agents={extra?.agents ?? []}
				navigate={navigate ?? vi.fn()}
				goBack={extra?.goBack ?? vi.fn()}
				goForward={extra?.goForward ?? vi.fn()}
				canGoBack={extra?.canGoBack ?? false}
				canGoForward={extra?.canGoForward ?? false}
				updateVersion={extra?.updateVersion}
				updateAnnouncement={extra?.updateAnnouncement}
				updateChangelog={extra?.updateChangelog}
				remoteAccessActive={extra?.remoteAccessActive ?? false}
				suppressHelpCallout={extra?.suppressHelpCallout}
				helpDiscovered={extra?.helpDiscovered}
				digitsFollowSpaces={extra?.digitsFollowSpaces}
			/>
		</I18nProvider>
	);
}

function getChevronButton() {
	return screen.getByLabelText("Switch project");
}

describe("GlobalHeader — project switcher dropdown", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getTasks.mockResolvedValue([]);
		mockedApi.request.getSpaces.mockResolvedValue({ version: 1, spaces: [], order: [] });
	});

	it("opens, highlights and closes the switcher: chevron menu trigger, non-deleted rows, Escape / chevron / outside click", async () => {
		const user = userEvent.setup();
		renderHeader({ screen: "project", projectId: "p1" }, [project1, project2, project3Deleted]);
		const chevron = getChevronButton();
		// Project name text is rendered separately from the chevron
		expect(screen.getByText("Project Alpha")).toBeInTheDocument();
		expect(chevron).toHaveAttribute("aria-haspopup", "menu");
		expect(chevron).toHaveAttribute("aria-expanded", "false");

		await user.click(chevron);
		expect(chevron).toHaveAttribute("aria-expanded", "true");
		// Project Alpha appears twice: once in breadcrumb, once in dropdown
		expect(screen.getAllByText("Project Alpha")).toHaveLength(2);
		expect(screen.getByText("Project Beta")).toBeInTheDocument();
		expect(screen.queryByText("Deleted Project")).not.toBeInTheDocument();
		// The current project carries the accent styling.
		const alphaBtn = screen.getAllByRole("button").find(
			(b) => b.textContent?.includes("Project Alpha") && b.className.includes("bg-accent"),
		);
		expect(alphaBtn).toBeDefined();

		await user.keyboard("{Escape}");
		expect(screen.queryByText("Project Beta")).not.toBeInTheDocument();

		// Repeated chevron clicks toggle it.
		await user.click(chevron);
		expect(screen.getByText("Project Beta")).toBeInTheDocument();
		await user.click(chevron);
		expect(screen.queryByText("Project Beta")).not.toBeInTheDocument();

		await user.click(chevron);
		expect(screen.getByText("Project Beta")).toBeInTheDocument();
		await user.click(document.body);
		expect(screen.queryByText("Project Beta")).not.toBeInTheDocument();
	});

	it("keeps the name, an accent link, and the chevron in one bordered control; the name returns to the board", async () => {
		const user = userEvent.setup();
		const navigate = vi.fn();
		renderHeader({ screen: "project", projectId: "p1", activeTaskId: "t1" }, [project1, project2], navigate, [
			{ id: "t1", seq: 1, title: "Task 1", status: "in-progress" } as Task,
		]);
		const shell = getChevronButton().parentElement!;
		expect(shell).toHaveClass("border-edge");
		// Both halves live in that shell — the chevron is no longer a loose glyph.
		const projectName = within(shell).getByRole("button", { name: "Project Alpha" });
		expect(projectName).toHaveClass("text-accent", "hover:text-accent-emphasis");
		expect(projectName).not.toHaveClass("text-fg-3");

		// Click the project name text (not the chevron): restores from split view.
		await user.click(screen.getByText("Project Alpha"));

		expect(navigate).toHaveBeenCalledWith({
			screen: "project",
			projectId: "p1",
		});
	});

	it("shows neither the project dropdown nor the terminal button on the dashboard", () => {
		renderHeader({ screen: "dashboard" });
		expect(screen.queryByLabelText("Switch project")).not.toBeInTheDocument();
		expect(screen.queryByText("Repo")).not.toBeInTheDocument();
	});

	it("project name is clickable in activity/task view with no task selected", async () => {
		const user = userEvent.setup();
		const navigate = vi.fn();
		renderHeader(
			{ screen: "project", projectId: "p1", taskView: true },
			[project1, project2],
			navigate,
		);

		// In task/activity view (taskView), the project name must navigate back to the kanban board
		await user.click(screen.getByText("Project Alpha"));

		expect(navigate).toHaveBeenCalledWith({
			screen: "project",
			projectId: "p1",
		});
	});

	it("navigates to selected project and closes dropdown", async () => {
		const user = userEvent.setup();
		const navigate = vi.fn();
		renderHeader({ screen: "project", projectId: "p1" }, [project1, project2], navigate);

		await user.click(getChevronButton());

		// Click on Project Beta in the dropdown
		const betaBtn = screen.getAllByRole("button").find(
			(b) => b.textContent?.includes("Project Beta"),
		);
		expect(betaBtn).toBeDefined();
		await user.click(betaBtn!);

		expect(navigate).toHaveBeenCalledWith({
			screen: "project",
			projectId: "p2",
		});
	});

	it("fetches task counts when dropdown opens", async () => {
		const user = userEvent.setup();
		mockedApi.request.getTasks.mockImplementation(async ({ projectId }) => {
			if (projectId === "p1") {
				return [
					{ id: "t1", status: "in-progress" } as Task,
					{ id: "t2", status: "completed" } as Task,
				];
			}
			return [
				{ id: "t3", status: "in-progress" } as Task,
				{ id: "t4", status: "user-questions" } as Task,
				{ id: "t5", status: "review-by-user" } as Task,
			];
		});

		renderHeader({ screen: "project", projectId: "p1" });
		await user.click(getChevronButton());

		// Wait for counts to load
		expect(await screen.findByText("1 active")).toBeInTheDocument();
		expect(await screen.findByText("3 active")).toBeInTheDocument();
	});

	it("shows 'No active tasks' for projects with zero active tasks", async () => {
		const user = userEvent.setup();
		mockedApi.request.getTasks.mockResolvedValue([
			{ id: "t1", status: "completed" } as Task,
		]);

		renderHeader({ screen: "project", projectId: "p1" });
		await user.click(getChevronButton());

		expect(await screen.findAllByText("No active tasks")).toHaveLength(2);
	});

	describe("space grouping", () => {
		const project4: Project = { ...project2, id: "p4", name: "Project Delta" };

		function withSpaces() {
			// Board order puts sp_other first; the current project (p1) is in sp_dev,
			// so sp_dev must still be rendered first.
			mockedApi.request.getSpaces.mockResolvedValue({
				version: 1,
				spaces: [
					{ id: "sp_dev", name: "Dev Space", parentId: null, projectIds: ["p1", "p2"], createdAt: 1 },
					{ id: "sp_other", name: "Other Space", parentId: null, projectIds: ["p2"], createdAt: 2 },
				],
				order: ["sp_other", "sp_dev"],
			});
		}

		async function openSwitcher() {
			const user = userEvent.setup();
			renderHeader({ screen: "project", projectId: "p1" }, [project1, project2, project4]);
			await user.click(getChevronButton());
			return await screen.findByRole("menu");
		}

		it("hoists the current space, Home last and inert; lists every membership; badges ⌘N in dashboard order", async () => {
			withSpaces();
			const menu = await openSwitcher();
			await within(menu).findByText("Dev Space");
			const headers = within(menu)
				.getAllByText(/Dev Space|Other Space|Home/)
				.map((el) => el.textContent);
			expect(headers).toEqual(["Dev Space", "Other Space", "Home"]);
			// Home names no space, so its heading leads nowhere.
			expect(within(menu).getByText("Home").closest("button")).toBeNull();
			// Beta is in both spaces → two rows; Delta has no space → the Home group.
			expect(within(menu).getAllByText("Project Beta")).toHaveLength(2);
			expect(within(menu).getAllByText("Project Delta")).toHaveLength(1);

			const rows = within(menu).getAllByRole("button");
			const badgeOf = (name: string) =>
				rows.find((r) => r.textContent?.includes(name))?.querySelector("kbd")?.textContent;
			// Dashboard: Other Space (Beta), Dev Space (Alpha, Beta again), Home (Delta).
			// The switcher hoists Dev Space; the digits stay on the dashboard.
			expect(badgeOf("Project Beta")).toBe("G 1");
			expect(badgeOf("Project Alpha")).toBe("G 2");
			expect(badgeOf("Project Delta")).toBe("G 3");
		});

		it("with number keys following spaces, badges the space heading and standalone projects, not the members", async () => {
			withSpaces();
			const user = userEvent.setup();
			renderHeader({ screen: "project", projectId: "p1" }, [project1, project2, project4], undefined, [], { digitsFollowSpaces: true });
			await user.click(getChevronButton());
			const menu = await screen.findByRole("menu");
			await within(menu).findByText("Dev Space");
			const kbdOf = (el: HTMLElement) => el.querySelector("kbd")?.textContent;
			// Board order: sp_dev (slot of Alpha), then sp_other (slot of Beta), then Delta.
			expect(kbdOf(screen.getByTestId("switcher-space-sp_dev"))).toBe("G 1");
			expect(kbdOf(screen.getByTestId("switcher-space-sp_other"))).toBe("G 2");
			const rows = within(menu).getAllByTestId("switcher-row");
			const rowOf = (name: string) => rows.find((r) => r.textContent?.includes(name))!;
			expect(kbdOf(rowOf("Project Delta"))).toBe("G 3");
			expect(kbdOf(rowOf("Project Alpha"))).toBeUndefined();
			expect(kbdOf(rowOf("Project Beta"))).toBeUndefined();
		});

		// A heading names a board of its own, so it has to lead somewhere. Before
		// this it was an inert label and the space board had exactly one entrance.
		it("opens the space board when its heading is clicked", async () => {
			withSpaces();
			const navigate = vi.fn();
			const user = userEvent.setup();
			renderHeader({ screen: "project", projectId: "p1" }, [project1, project2, project4], navigate);
			await user.click(getChevronButton());
			const menu = await screen.findByRole("menu");
			await within(menu).findByText("Dev Space");

			await user.click(screen.getByTestId("switcher-space-sp_dev"));

			expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "p1", spaceId: "sp_dev" });

			// It anchors on a member that still exists, not on the current project:
			// p1 is current but not in sp_other; p2 is its only member.
			expect(screen.queryByRole("menu")).not.toBeInTheDocument();
			await user.click(getChevronButton());
			await user.click(await screen.findByTestId("switcher-space-sp_other"));
			expect(navigate).toHaveBeenLastCalledWith({ screen: "project", projectId: "p2", spaceId: "sp_other" });
		});

		it("stays flat when no space holds a visible project", async () => {
			const menu = await openSwitcher();
			expect(within(menu).queryByText("Home")).not.toBeInTheDocument();
			// The search row's ⇧⌘K button is not a project row — count the rows only.
			expect(within(menu).getAllByTestId("switcher-row")).toHaveLength(3);
		});

		describe("collapsing groups", () => {
			const KEY = "dev3-switcher-collapsed-groups";
			beforeEach(() => localStorage.clear());
			afterEach(() => localStorage.clear());

			/** Row labels in render order. */
			function rowNames(menu: HTMLElement) {
				return within(menu).queryAllByTestId("switcher-row").map((row) => row.querySelector("span.flex-1")?.textContent ?? "");
			}

			it("starts expanded and folds a group from its chevron, keeping the heading", async () => {
				withSpaces();
				const user = userEvent.setup();
				const navigate = vi.fn();
				renderHeader({ screen: "project", projectId: "p1" }, [project1, project2, project4], navigate);
				await user.click(getChevronButton());
				const menu = await screen.findByRole("menu");
				await within(menu).findByText("Other Space");
				expect(rowNames(menu)).toEqual(["Project Alpha", "Project Beta", "Project Beta", "Project Delta"]);

				const toggle = screen.getByTestId("switcher-group-toggle-sp_other");
				expect(toggle).toHaveAttribute("aria-expanded", "true");
				await user.click(toggle);

				expect(toggle).toHaveAttribute("aria-expanded", "false");
				expect(rowNames(menu)).toEqual(["Project Alpha", "Project Beta", "Project Delta"]);
				expect(within(menu).getByText("Other Space")).toBeInTheDocument();
				// The chevron folds only; it never opens the board the heading names.
				expect(navigate).not.toHaveBeenCalled();
				expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual(["sp_other"]);
				expect(localStorage.getItem("dev3-collapsed-spaces")).toBeNull();
			});

			it("folds Home too", async () => {
				withSpaces();
				const user = userEvent.setup();
				renderHeader({ screen: "project", projectId: "p1" }, [project1, project2, project4]);
				await user.click(getChevronButton());
				const menu = await screen.findByRole("menu");
				await within(menu).findByText("Home");
				await user.click(screen.getByTestId("switcher-group-toggle-home"));
				expect(rowNames(menu)).not.toContain("Project Delta");
				expect(within(menu).getByText("Home")).toBeInTheDocument();
			});

			it("restores a stored fold and ignores the dashboard's own key", async () => {
				withSpaces();
				localStorage.setItem(KEY, JSON.stringify(["home"]));
				localStorage.setItem("dev3-collapsed-spaces", JSON.stringify(["sp_other"]));
				const menu = await openSwitcher();
				await within(menu).findByText("Other Space");
				expect(rowNames(menu)).toEqual(["Project Alpha", "Project Beta", "Project Beta"]);
			});

			it("keeps the current project's group open and its chevron inert", async () => {
				withSpaces();
				localStorage.setItem(KEY, JSON.stringify(["sp_dev"]));
				const user = userEvent.setup();
				renderHeader({ screen: "project", projectId: "p1" }, [project1, project2, project4]);
				await user.click(getChevronButton());
				const menu = await screen.findByRole("menu");
				await within(menu).findByText("Dev Space");
				const toggle = screen.getByTestId("switcher-group-toggle-sp_dev");
				expect(toggle).toHaveAttribute("aria-disabled", "true");
				expect(toggle).toHaveAttribute("aria-expanded", "true");
				await user.click(toggle);
				expect(rowNames(menu)).toContain("Project Alpha");
				expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual(["sp_dev"]);
			});

			it("shows every hit while a search is active, folded or not", async () => {
				withSpaces();
				localStorage.setItem(KEY, JSON.stringify(["home"]));
				const user = userEvent.setup();
				renderHeader({ screen: "project", projectId: "p1" }, [project1, project2, project4]);
				await user.click(getChevronButton());
				const menu = await screen.findByRole("menu");
				await within(menu).findByText("Home");
				await user.type(screen.getByTestId("project-switcher-search"), "delta");
				expect(rowNames(menu)).toEqual(["Project Delta"]);
				expect(screen.getByTestId("switcher-group-toggle-home")).toHaveAttribute("aria-disabled", "true");
			});

			it("skips folded rows on the arrow keys and Enter", async () => {
				withSpaces();
				localStorage.setItem(KEY, JSON.stringify(["sp_other"]));
				const user = userEvent.setup();
				const navigate = vi.fn();
				renderHeader({ screen: "project", projectId: "p1" }, [project1, project2, project4], navigate);
				await user.click(getChevronButton());
				const menu = await screen.findByRole("menu");
				await within(menu).findByText("Other Space");
				// Rows: Alpha, Beta (Dev Space), Delta. Unfolded, step two would be Beta under Other Space.
				await user.type(screen.getByTestId("project-switcher-search"), "{ArrowDown}{ArrowDown}{Enter}");
				expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "p4" });
			});
		});
	});

	describe("project switcher search", () => {
		const project4: Project = { ...project2, id: "p4", name: "Project Delta" };

		function withSpaces() {
			mockedApi.request.getSpaces.mockResolvedValue({
				version: 1,
				spaces: [
					{ id: "sp_dev", name: "Dev Space", parentId: null, projectIds: ["p1", "p2"], createdAt: 1 },
				],
				order: ["sp_dev"],
			});
		}

		async function openSwitcher() {
			const user = userEvent.setup();
			const navigate = vi.fn();
			renderHeader({ screen: "project", projectId: "p1" }, [project1, project2, project4], navigate);
			await user.click(getChevronButton());
			const menu = await screen.findByRole("menu");
			return { user, menu, navigate };
		}

		/** Row labels, read off textContent — a matched row splits its name per char. */
		function rowNames(menu: HTMLElement) {
			return within(menu)
				.getAllByTestId("switcher-row")
				.map((row) => row.querySelector("span.flex-1")?.textContent ?? "");
		}

		it("filters the rows down to the typed match, dropping a space group left with none", async () => {
			withSpaces();
			const { user, menu } = await openSwitcher();
			await within(menu).findByText("Dev Space");
			await user.type(screen.getByTestId("project-switcher-search"), "delta");
			expect(rowNames(menu)).toEqual(["Project Delta"]);
			expect(within(menu).queryByText("Dev Space")).not.toBeInTheDocument();
		});

		it("surfaces a space's members when the space name is typed", async () => {
			withSpaces();
			const { user, menu } = await openSwitcher();
			await within(menu).findByText("Dev Space");
			await user.type(screen.getByTestId("project-switcher-search"), "dev space");
			// Alpha and Beta are the members; Delta belongs to no space.
			expect(rowNames(menu)).toEqual(["Project Alpha", "Project Beta"]);
		});

		it("says so when nothing matches", async () => {
			const { user, menu } = await openSwitcher();
			await user.type(screen.getByTestId("project-switcher-search"), "zzzz");
			expect(within(menu).queryAllByTestId("switcher-row")).toHaveLength(0);
			expect(within(menu).getByText("No matching projects")).toBeInTheDocument();
		});

		it("opens the highlighted match on Enter", async () => {
			const { user, navigate } = await openSwitcher();
			const input = screen.getByTestId("project-switcher-search");
			await user.type(input, "beta");
			await user.type(input, "{Enter}");
			expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "p2" });
		});

		it("walks the rows with the arrow keys", async () => {
			const { user, navigate } = await openSwitcher();
			const input = screen.getByTestId("project-switcher-search");
			await user.type(input, "{ArrowDown}{Enter}");
			// Row 0 is Alpha; one step down lands on Beta.
			expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "p2" });
		});

		it("hands off to the ⇧⌘K palette and closes the menu", async () => {
			const onPalette = vi.fn();
			window.addEventListener("menu:open-project-switch", onPalette);
			const { user } = await openSwitcher();
			await user.click(screen.getByTestId("project-switcher-palette-hint"));
			window.removeEventListener("menu:open-project-switch", onPalette);
			expect(onPalette).toHaveBeenCalled();
			expect(screen.queryByRole("menu")).not.toBeInTheDocument();
		});
	});

	describe("Home ranked by recent task activity", () => {
		const dormant: Project = { ...project2, id: "p-dormant", name: "Dormant Project" };
		const never: Project = { ...project2, id: "p-never", name: "Never Project" };
		const finished: Project = { ...project2, id: "p-finished", name: "Finished Project" };
		const busy: Project = { ...project2, id: "p-busy", name: "Busy Project" };
		// Board order deliberately puts the stale ones first.
		const boardOrder = [project1, dormant, never, finished, busy];
		const tasksOf: Record<string, Task[]> = {
			p1: [{ id: "a", status: "in-progress", createdAt: "2026-10-20T00:00:00Z" } as Task],
			// A forgotten agent woken by a broadcast: fresh movedAt/updatedAt, old start.
			"p-dormant": [{
				id: "d", status: "review-by-user", createdAt: "2026-06-01T00:00:00Z",
				lifecycleStartedAt: "2026-06-01T00:00:00Z", movedAt: "2026-10-25T10:31:00Z", updatedAt: "2026-10-25T10:31:00Z",
			} as Task],
			"p-finished": [{ id: "f", status: "completed", createdAt: "2026-10-01T00:00:00Z", movedAt: "2026-10-23T00:00:00Z" } as Task],
			"p-busy": [{ id: "b", status: "in-progress", createdAt: "2026-10-24T00:00:00Z", lifecycleStartedAt: "2026-10-24T00:00:00Z" } as Task],
		};

		beforeEach(() => {
			// p1 alone sits in a space; everything else falls into Home.
			mockedApi.request.getSpaces.mockResolvedValue({
				version: 1,
				spaces: [{ id: "sp_dev", name: "Dev Space", parentId: null, projectIds: ["p1"], createdAt: 1 }],
				order: ["sp_dev"],
			});
		});

		function rowNames(menu: HTMLElement) {
			return within(menu)
				.getAllByTestId("switcher-row")
				.map((row) => row.querySelector("span.flex-1")?.textContent ?? "");
		}

		it("ranks active and recently finished projects first, and keeps that order while searching — search filters, never re-ranks", async () => {
			mockedApi.request.getTasks.mockImplementation(async ({ projectId }) => tasksOf[projectId] ?? []);
			const user = userEvent.setup();
			renderHeader({ screen: "project", projectId: "p1" }, boardOrder);
			await user.click(getChevronButton());
			const menu = await screen.findByRole("menu");
			await within(menu).findByText("Dev Space");
			// Active and recently finished projects rank above dormant and never-used ones.
			await vi.waitFor(() =>
				expect(rowNames(menu)).toEqual(["Project Alpha", "Busy Project", "Finished Project", "Dormant Project", "Never Project"]),
			);
			await user.type(screen.getByTestId("project-switcher-search"), "project");
			expect(rowNames(menu)).toEqual(["Project Alpha", "Busy Project", "Finished Project", "Dormant Project", "Never Project"]);
		});

		it("does not reshuffle rows the keyboard is already walking; the next opening is ranked", async () => {
			let release: () => void = () => {};
			const gate = new Promise<void>((resolve) => { release = resolve; });
			mockedApi.request.getTasks.mockImplementation(async ({ projectId }) => {
				await gate;
				return tasksOf[projectId] ?? [];
			});
			const navigate = vi.fn();
			const user = userEvent.setup();
			renderHeader({ screen: "project", projectId: "p1" }, boardOrder, navigate);
			await user.click(getChevronButton());
			const menu = await screen.findByRole("menu");
			await within(menu).findByText("Dev Space");
			const input = screen.getByTestId("project-switcher-search");
			await user.type(input, "{ArrowDown}");
			await act(async () => { release(); await gate; });
			await screen.findAllByText("1 active");

			expect(rowNames(menu)).toEqual(["Project Alpha", "Dormant Project", "Never Project", "Finished Project", "Busy Project"]);
			await user.type(input, "{Enter}");
			expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "p-dormant" });

			// Reopen: the cached activity ranks Home from the first frame.
			await user.click(getChevronButton());
			const reopened = await screen.findByRole("menu");
			expect(rowNames(reopened)).toEqual(["Project Alpha", "Busy Project", "Finished Project", "Dormant Project", "Never Project"]);
		});

		it("keeps board order when no space exists — there is no Home pile to rank", async () => {
			mockedApi.request.getSpaces.mockResolvedValue({ version: 1, spaces: [], order: [] });
			mockedApi.request.getTasks.mockImplementation(async ({ projectId }) => tasksOf[projectId] ?? []);
			const user = userEvent.setup();
			renderHeader({ screen: "project", projectId: "p1" }, boardOrder);
			await user.click(getChevronButton());
			const menu = await screen.findByRole("menu");
			await screen.findAllByText("1 active");
			expect(rowNames(menu)).toEqual(["Project Alpha", "Dormant Project", "Never Project", "Finished Project", "Busy Project"]);
		});
	});

	it("shows the downloading / checking indicator and nothing on error", () => {
		renderHeader({ screen: "dashboard" }, [project1, project2]);
		emitDownloadProgress({ status: "downloading" });
		expect(screen.getByText("Downloading...")).toBeInTheDocument();
		emitDownloadProgress({ status: "checking" });
		expect(screen.getByText("Checking...")).toBeInTheDocument();
		emitDownloadProgress({ status: "error" });
		expect(screen.queryByText("Downloading...")).not.toBeInTheDocument();
		expect(screen.queryByText("Checking...")).not.toBeInTheDocument();
	});

	it("does not show download indicator when updateVersion is set (ready state)", () => {
		renderHeader(
			{ screen: "dashboard" },
			[project1, project2],
			vi.fn(),
			[],
			{ updateVersion: "1.2.3" },
		);
		emitDownloadProgress({ status: "downloading" });
		expect(screen.queryByText("Downloading...")).not.toBeInTheDocument();
		// Should show the "Update" ready button instead
		expect(screen.getByText("Update")).toBeInTheDocument();
	});

	it("renders the what's-new changelog section in the update dropdown, linking to the changelog screen", async () => {
		const user = userEvent.setup();
		const navigate = vi.fn();
		const changelog: UpdateChangelog = {
			features: ["Terminal scrollback search", "PR review threads in diff"],
			featureCount: 5,
			fixCount: 4,
		};
		renderHeader({ screen: "dashboard" }, [project1, project2], navigate, [], {
			updateVersion: "1.38.0",
			updateChangelog: changelog,
		});

		// The auto-shown toast renders the same list; dismiss it so the queries
		// below target the dropdown only.
		await user.click(screen.getByText("Postpone"));
		await user.click(screen.getByRole("button", { name: /Version 1\.38\.0 is ready/i }));

		expect(screen.getByText("What's new in v1.38.0")).toBeInTheDocument();
		expect(screen.getByText("Terminal scrollback search")).toBeInTheDocument();
		expect(screen.getByText("PR review threads in diff")).toBeInTheDocument();
		// 5 total features, 2 shown → "+3 more features · 4 fixes"
		expect(screen.getByText("+3 more features · 4 fixes")).toBeInTheDocument();

		await user.click(screen.getByText(/See all changes/));
		expect(navigate).toHaveBeenCalledWith({ screen: "changelog" });
	});

	it("renders the what's-new changelog section in the auto-shown update toast", () => {
		const changelog: UpdateChangelog = {
			features: ["Terminal scrollback search", "PR review threads in diff"],
			featureCount: 5,
			fixCount: 4,
		};
		renderHeader({ screen: "dashboard" }, [project1, project2], vi.fn(), [], {
			updateVersion: "1.38.0",
			updateChangelog: changelog,
		});

		// Toast auto-shows on update-ready (no dropdown click); it must surface the
		// same preview as the dropdown — regression: the toast previously omitted it.
		expect(screen.getByText("What's new in v1.38.0")).toBeInTheDocument();
		expect(screen.getByText("Terminal scrollback search")).toBeInTheDocument();
		expect(screen.getByText("+3 more features · 4 fixes")).toBeInTheDocument();
	});

	it("omits the what's-new section when no changelog is provided", async () => {
		const user = userEvent.setup();
		renderHeader({ screen: "dashboard" }, [project1, project2], vi.fn(), [], {
			updateVersion: "1.38.0",
		});
		await user.click(screen.getByRole("button", { name: /Version 1\.38\.0 is ready/i }));
		expect(screen.queryByText("What's new in v1.38.0")).not.toBeInTheDocument();
		// The dropdown still opened — its restart button (exact, no countdown suffix) is present.
		expect(screen.getByText("Restart to Update")).toBeInTheDocument();
	});

});

describe("GlobalHeader — breadcrumb inline rename", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getTasks.mockResolvedValue([]);
	});

	it("shows the pencil in full-page view; editing opens the input, an unchanged Enter saves nothing, cancel restores", async () => {
		const user = userEvent.setup();
		renderHeader(
			{ screen: "task", projectId: "p1", taskId: "t1" },
			[project1],
			vi.fn(),
			[makeBreadcrumbTask()],
		);
		expect(screen.getByText("My Task Title")).toBeInTheDocument();
		await user.click(screen.getByTitle("Edit title"));
		expect(screen.getByDisplayValue("My Task Title")).toBeInTheDocument();
		await user.keyboard("{Enter}");
		expect(mockedApi.request.renameTask).not.toHaveBeenCalled();

		expect(screen.queryByDisplayValue("My Task Title")).not.toBeInTheDocument();
		await user.click(screen.getByTitle("Edit title"));
		await user.click(screen.getByTestId("rename-cancel"));
		expect(screen.queryByDisplayValue("My Task Title")).not.toBeInTheDocument();
		// Scoped to the breadcrumb: pointing at the title also opens the hover
		// card, which repeats the title in full.
		expect(within(screen.getByRole("navigation")).getByText("My Task Title")).toBeInTheDocument();
	});

	it("shows branch, seq and labels on the title hover card", async () => {
		const user = userEvent.setup();
		renderHeader(
			{ screen: "task", projectId: "p1", taskId: "t1" },
			[{ ...project1, labels: [{ id: "lbl1", name: "Bug", color: "#ef4444" }] }],
			vi.fn(),
			[makeBreadcrumbTask({ labelIds: ["lbl1"] })],
		);
		expect(screen.queryByTestId("task-title-hover-card")).not.toBeInTheDocument();

		await user.hover(screen.getByText("My Task Title"));

		const card = screen.getByTestId("task-title-hover-card");
		expect(within(card).getByText("feat/test")).toBeInTheDocument();
		expect(within(card).getByText("#42")).toBeInTheDocument();
		expect(within(card).getByText("Bug")).toBeInTheDocument();
	});

	it("shows the agent's account on the title hover card", async () => {
		const user = userEvent.setup();
		const claude = { id: "builtin-claude", name: "Claude Code", baseCommand: "claude", configurations: [] } as CodingAgent;
		const accounts = {
			claude: { accounts: [{ id: "a1", kind: "claude", label: "Work", identity: null, auth: "oauth", api: null, createdAt: 0 }], activeId: null, systemConfigDir: "/home/me/.claude", systemIdentity: null },
			codex: { accounts: [], activeId: null, currentIdentity: null },
			omp: { accounts: [], activeId: null },
			agy: { accounts: [], activeId: null },
			pi: { accounts: [], activeId: null },
		};
		const defaultImpl = mockedApi.request.listAgentAccounts.getMockImplementation()!;
		mockedApi.request.listAgentAccounts.mockResolvedValue(accounts as never);
		try {
			renderHeader(
				{ screen: "task", projectId: "p1", taskId: "t1" },
				[project1],
				vi.fn(),
				[makeBreadcrumbTask({ agentId: "builtin-claude", accountId: "a1" })],
				{ agents: [claude] },
			);
			await user.hover(screen.getByText("My Task Title"));
			const card = screen.getByTestId("task-title-hover-card");
			expect(await within(card).findByText("Work")).toBeInTheDocument();
		} finally {
			mockedApi.request.listAgentAccounts.mockImplementation(defaultImpl);
		}
	});

	it("shows pencil icon for task segment in split view", () => {
		renderHeader(
			{ screen: "project", projectId: "p1", activeTaskId: "t1" },
			[project1],
			vi.fn(),
			[makeBreadcrumbTask()],
		);
		expect(screen.getByText("My Task Title")).toBeInTheDocument();
		expect(screen.getByTitle("Edit title")).toBeInTheDocument();
	});

	it("saves new title on Enter", async () => {
		const user = userEvent.setup();
		const updatedTask = makeBreadcrumbTask({ customTitle: "New Name" });
		mockedApi.request.renameTask.mockResolvedValue(updatedTask);

		renderHeader(
			{ screen: "task", projectId: "p1", taskId: "t1" },
			[project1],
			vi.fn(),
			[makeBreadcrumbTask()],
		);
		await user.click(screen.getByTitle("Edit title"));
		const input = screen.getByDisplayValue("My Task Title");
		await user.clear(input);
		await user.type(input, "New Name{Enter}");

		expect(mockedApi.request.renameTask).toHaveBeenCalledWith({
			taskId: "t1",
			projectId: "p1",
			customTitle: "New Name",
		});
	});

});

describe("GlobalHeader — variant switcher on the task badge", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getTasks.mockResolvedValue([]);
		mockedApi.request.getSpaces.mockResolvedValue({ version: 1, spaces: [], order: [] });
	});

	/** Two live attempts of one task — the case that earns a chevron. */
	function variantPair(): Task[] {
		return [
			makeBreadcrumbTask({ id: "t1", groupId: "g1", variantIndex: 1 }),
			makeBreadcrumbTask({ id: "t2", groupId: "g1", variantIndex: 2, title: "Second Attempt" }),
		];
	}

	it("renders the plain badge without a chevron for a single-variant task", () => {
		renderHeader({ screen: "task", projectId: "p1", taskId: "t1" }, [project1], vi.fn(), [makeBreadcrumbTask()]);
		expect(within(screen.getByRole("navigation")).getByText("#42")).toBeInTheDocument();
		expect(screen.queryByTestId("variant-breadcrumb-toggle")).not.toBeInTheDocument();
	});

	it("keeps the badge plain when the only sibling is no longer live", () => {
		const [first, second] = variantPair();
		renderHeader({ screen: "task", projectId: "p1", taskId: "t1" }, [project1], vi.fn(), [
			first,
			{ ...second, status: "completed" },
		]);
		expect(screen.queryByTestId("variant-breadcrumb-toggle")).not.toBeInTheDocument();
	});

	it("shows the variant badge, lists the group, and stays on the fullscreen task screen when switching", async () => {
		const user = userEvent.setup();
		const navigate = vi.fn();
		renderHeader({ screen: "task", projectId: "p1", taskId: "t1" }, [project1], navigate, variantPair());
		expect(within(screen.getByRole("navigation")).getByText("#42-1")).toBeInTheDocument();

		await user.click(screen.getByTestId("variant-breadcrumb-toggle"));
		const menu = screen.getByRole("dialog", { name: "Siblings" });
		expect(within(menu).getByText("Second Attempt")).toBeInTheDocument();
		await user.click(screen.getByLabelText(/Switch to Variant 2/));

		expect(navigate).toHaveBeenCalledWith({ screen: "task", projectId: "p1", taskId: "t2" });
	});

	it("switches the active task in split view", async () => {
		const user = userEvent.setup();
		const navigate = vi.fn();
		renderHeader({ screen: "project", projectId: "p1", activeTaskId: "t1" }, [project1], navigate, variantPair());

		await user.click(screen.getByTestId("variant-breadcrumb-toggle"));
		await user.click(screen.getByLabelText(/Switch to Variant 2/));

		expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "p1", activeTaskId: "t2" });
	});

	it("sheds the chevron on a phone-width header, where the context bar owns switching", () => {
		mockViewport(390);
		renderHeader({ screen: "task", projectId: "p1", taskId: "t1" }, [project1], vi.fn(), variantPair());
		expect(within(screen.getByRole("navigation")).getByText("#42-1")).toBeInTheDocument();
		expect(screen.queryByTestId("variant-breadcrumb-toggle")).not.toBeInTheDocument();
	});

	it("closes the project switcher when the variant menu opens", async () => {
		const user = userEvent.setup();
		renderHeader({ screen: "task", projectId: "p1", taskId: "t1" }, [project1], vi.fn(), variantPair());

		await user.click(getChevronButton());
		expect(screen.getByRole("menu")).toBeInTheDocument();

		await user.click(screen.getByTestId("variant-breadcrumb-toggle"));
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
		expect(screen.getByRole("dialog", { name: "Siblings" })).toBeInTheDocument();
	});
});

describe("GlobalHeader — update countdown", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.useFakeTimers();
		resetUserInputActivity();
		resetArtifactActivity();
		mockedApi.request.getTasks.mockResolvedValue([]);
		mockedApi.request.applyUpdate.mockResolvedValue(undefined as any);
		mockedApi.request.saveLastRoute.mockResolvedValue(undefined as any);
		// Auto-restart now requires a KNOWN non-headless context, so each test states
		// it — `clearAllMocks` clears calls but not an implementation a sibling set.
		mockedApi.request.getUpdateRestartContext.mockResolvedValue({ headless: false, remoteActive: false, workingTasks: 0 });
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("shows countdown on restart button when update is available", () => {
		renderHeader(
			{ screen: "dashboard" },
			[project1],
			vi.fn(),
			[],
			{ updateVersion: "1.2.3" },
		);
		expect(screen.getByText(/Restart to Update \(300s\)/)).toBeInTheDocument();
	});

	it("decrements countdown every second", () => {
		renderHeader(
			{ screen: "dashboard" },
			[project1],
			vi.fn(),
			[],
			{ updateVersion: "1.2.3" },
		);
		expect(screen.getByText(/\(300s\)/)).toBeInTheDocument();

		act(() => { vi.advanceTimersByTime(3000); });
		expect(screen.getByText(/\(297s\)/)).toBeInTheDocument();
	});

	it("keeps counting down when a silent swap changes the version", () => {
		const view = renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3", updateAnnouncement: 1 });
		act(() => { vi.advanceTimersByTime(3000); });
		expect(screen.getByText(/\(297s\)/)).toBeInTheDocument();

		view.rerender(headerElement({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.4", updateAnnouncement: 1 }));

		expect(screen.getByText(/\(297s\)/)).toBeInTheDocument();
		act(() => { vi.advanceTimersByTime(1000); });
		expect(screen.getByText(/\(296s\)/)).toBeInTheDocument();
	});

	it("shows Postpone button instead of Later", () => {
		renderHeader(
			{ screen: "dashboard" },
			[project1],
			vi.fn(),
			[],
			{ updateVersion: "1.2.3" },
		);
		expect(screen.getByText("Postpone")).toBeInTheDocument();
		expect(screen.queryByText("Later")).not.toBeInTheDocument();
	});

	it("dismisses toast and stops countdown on Postpone click", () => {
		renderHeader(
			{ screen: "dashboard" },
			[project1],
			vi.fn(),
			[],
			{ updateVersion: "1.2.3" },
		);
		expect(screen.getByText(/Restart to Update/)).toBeInTheDocument();

		act(() => { fireEvent.click(screen.getByText("Postpone")); });

		// Toast should be dismissed
		expect(screen.queryByText(/Restart to Update \(\d+s\)/)).not.toBeInTheDocument();
	});

	it("re-opens the postponed toast when the same version is announced again (issue #1072)", () => {
		const view = render(
			headerElement({ screen: "dashboard" }, [project1], vi.fn(), [], {
				updateVersion: "1.2.3",
				updateAnnouncement: 1,
			}),
		);
		act(() => { fireEvent.click(screen.getByText("Postpone")); });
		expect(screen.queryByText(/Restart to Update \(\d+s\)/)).not.toBeInTheDocument();

		view.rerender(
			headerElement({ screen: "dashboard" }, [project1], vi.fn(), [], {
				updateVersion: "1.2.3",
				updateAnnouncement: 2,
			}),
		);

		expect(screen.getByText(/Restart to Update \(300s\)/)).toBeInTheDocument();
	});

	// Closing the prompt — by its X or by Postpone — is a postponement. Neither may
	// restart the app: not at the old deadline, and not when the 4-hour reminder
	// re-opens the prompt with the restart context already known.
	for (const [label, close] of [
		["the X button", () => screen.getByTestId("update-prompt-close")],
		["Postpone", () => screen.getByText("Postpone")],
	] as const) {
		it(`never restarts after closing with ${label}, past the deadline or on the reminder`, async () => {
			const view = render(
				headerElement({ screen: "dashboard" }, [project1], vi.fn(), [], {
					updateVersion: "1.2.3",
					updateAnnouncement: 1,
				}),
			);
			await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });

			act(() => { fireEvent.click(close()); });
			expect(screen.queryByTestId("update-prompt-pinned")).not.toBeInTheDocument();

			await act(async () => { await vi.advanceTimersByTimeAsync(600_000); });
			expect(mockedApi.request.applyUpdate).not.toHaveBeenCalled();

			view.rerender(
				headerElement({ screen: "dashboard" }, [project1], vi.fn(), [], {
					updateVersion: "1.2.3",
					updateAnnouncement: 2,
				}),
			);
			await act(async () => { await vi.advanceTimersByTimeAsync(0); });

			expect(mockedApi.request.applyUpdate).not.toHaveBeenCalled();
			expect(screen.getByText(/Restart to Update \(300s\)/)).toBeInTheDocument();
		});
	}

	it("restarts at once when Restart is clicked", async () => {
		renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" });
		await act(async () => { await vi.advanceTimersByTimeAsync(0); });

		act(() => { fireEvent.click(screen.getByText(/Restart to Update \(\d+s\)/)); });
		await act(async () => { await vi.advanceTimersByTimeAsync(0); });

		expect(mockedApi.request.applyUpdate).toHaveBeenCalledTimes(1);
	});

	describe("a restart that waits for dev3 Agent chats", () => {
		const chip = () => screen.getByTestId("update-chip");
		const waitState = (working: number): RestartWaitState => ({ phase: "waiting", working, chats: [], other: 0, typing: false, drafts: 0, source: "update", since: 1, failure: null });
		const pushWait = (state: RestartWaitState) => act(() => { window.dispatchEvent(new CustomEvent("rpc:restartWaitChanged", { detail: state })); });

		beforeEach(() => resetRestartWaitForTests());

		it("says it waits on the chip and in the popover, keeps the app usable, and cancels from there", async () => {
			renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" });
			mockedApi.request.applyUpdate.mockResolvedValue({ restarting: false, waiting: 2 });
			await act(async () => { await vi.advanceTimersByTimeAsync(0); });
			act(() => { fireEvent.click(screen.getByText(/Restart to Update \(\d+s\)/)); });
			await act(async () => { await vi.advanceTimersByTimeAsync(0); });
			pushWait(waitState(2));

			expect(mockedApi.request.applyUpdate).toHaveBeenCalledWith({ automatic: false });
			expect(toast.info).toHaveBeenCalledWith("dev3 restarts on its own once 2 dev3 Agent chats finish their turns and nobody has typed for 30 seconds. Their turns are not cut off.", { source: "update" });
			expect(chip()).toBeEnabled();
			expect(chip()).toHaveAttribute("aria-busy", "true");
			expect(chip()).toHaveTextContent("Waiting for 2 chats");
			expect(screen.queryByTestId("update-prompt-pinned")).not.toBeInTheDocument();

			pushWait(waitState(1));
			expect(chip()).toHaveTextContent("Waiting for 1 chat");

			act(() => { fireEvent.click(chip()); });
			expect(screen.getByTestId("update-waiting-for-agents")).toHaveTextContent("once 1 dev3 Agent chat finishes");
			expect(screen.queryByText("Restart to Update")).not.toBeInTheDocument();
			await act(async () => { fireEvent.click(screen.getByTestId("update-cancel-restart")); await vi.advanceTimersByTimeAsync(0); });
			expect(mockedApi.request.cancelPendingRestart).toHaveBeenCalledTimes(1);
			expect(toast.info).toHaveBeenCalledWith("Restart cancelled. The update stays ready.", { source: "update" });

			pushWait({ phase: "idle", working: 1, chats: [], other: 0, typing: false, drafts: 0, source: null, since: null, failure: null });
			expect(chip()).toHaveTextContent("Update");
			expect(mockedApi.request.applyUpdate).toHaveBeenCalledTimes(1);
		});

		it("lists the chats the host waits for; opening one closes the popover and leaves the restart pending", async () => {
			const navigate = vi.fn();
			mockedApi.request.cancelPendingRestart.mockClear();
			mockedApi.request.discardDraftsAndRestart.mockClear();
			mockedApi.request.applyUpdate.mockClear();
			renderHeader({ screen: "dashboard" }, [project1], navigate, [{ id: "t1", seq: 7, projectId: "p1", title: "Fix login", status: "in-progress" } as Task], { updateVersion: "1.2.3" });
			await act(async () => { await vi.advanceTimersByTimeAsync(0); });
			pushWait({ ...waitState(1), chats: [{ projectId: "p1", taskId: "t1", chatId: null }] });
			act(() => { fireEvent.click(chip()); });
			act(() => { fireEvent.click(screen.getByTestId("update-blockers-toggle")); });
			act(() => { fireEvent.click(screen.getByRole("button", { name: /#7 ?Fix login.*Working/ })); });

			expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "p1", activeTaskId: "t1" });
			expect(screen.queryByTestId("update-blockers")).not.toBeInTheDocument();
			expect(chip()).toHaveTextContent("Waiting for 1 chat");
			expect(mockedApi.request.cancelPendingRestart).not.toHaveBeenCalled();
			expect(mockedApi.request.discardDraftsAndRestart).not.toHaveBeenCalled();
			expect(mockedApi.request.applyUpdate).not.toHaveBeenCalled();
		});

		it("dev3's own short job holds the restart without being called a chat", async () => {
			renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" });
			await act(async () => { await vi.advanceTimersByTimeAsync(0); });
			pushWait({ ...waitState(0), other: 1 });
			expect(chip()).toHaveTextContent("Finishing up");
			act(() => { fireEvent.click(chip()); });
			expect(screen.getByTestId("update-waiting-for-agents")).toHaveTextContent("dev3 is finishing a short job of its own");
			expect(screen.queryByTestId("update-blockers")).not.toBeInTheDocument();
		});

		it("reads the counts and chats again when the popover opens", async () => {
			mockedApi.request.getUpdateRestartContext.mockResolvedValue({ headless: false, remoteActive: false, workingTasks: 8, chats: [] });
			renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" });
			await act(async () => { await vi.advanceTimersByTimeAsync(0); });
			act(() => { fireEvent.click(screen.getByText("Postpone")); });
			mockedApi.request.getUpdateRestartContext.mockResolvedValue({ headless: false, remoteActive: false, workingTasks: 1, chats: [] });
			act(() => { fireEvent.click(chip()); });
			await act(async () => { await vi.advanceTimersByTimeAsync(0); });
			expect(screen.getByTestId("update-terminal-agents-note")).toHaveTextContent("1 terminal agent is also working. It does not hold the restart.");
		});

		it("once the chats are done it says it waits for a pause in typing, that drafts hold it too, and still cancels", async () => {
			renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" });
			mockedApi.request.applyUpdate.mockResolvedValue({ restarting: false, waiting: 0 });
			await act(async () => { await vi.advanceTimersByTimeAsync(301_000); });
			expect(mockedApi.request.applyUpdate).toHaveBeenCalledWith({ automatic: true });
			pushWait({ phase: "waiting", working: 0, chats: [], other: 0, typing: true, drafts: 0, source: "update-auto", since: 1, failure: null });
			expect(chip()).toHaveTextContent("Waiting for a pause");
			expect(chip()).toBeEnabled();

			act(() => { fireEvent.click(chip()); });
			expect(screen.getByTestId("update-waiting-for-agents")).toHaveTextContent("dev3 Agent chats are done. dev3 restarts once nobody has typed for 30 seconds.");
			expect(screen.getByTestId("update-drafts-hold-note")).toHaveTextContent("Unsent text in a chat also holds the restart until it is sent or cleared.");
			expect(screen.getByTestId("update-cancel-restart")).toBeEnabled();
		});

		it("a window that learns of the wait after the update prompt drops the prompt, whose Restart could do nothing", async () => {
			renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" });
			await act(async () => { await vi.advanceTimersByTimeAsync(0); });
			expect(screen.getByText(/Restart to Update \(\d+s\)/)).toBeInTheDocument();
			pushWait(waitState(2));
			expect(screen.queryByText(/Restart to Update \(\d+s\)/)).not.toBeInTheDocument();
			expect(chip()).toHaveTextContent("Waiting for 2 chats");
			await act(async () => { await vi.advanceTimersByTimeAsync(301_000); });
			expect(mockedApi.request.applyUpdate).not.toHaveBeenCalled();
		});

		describe("unsent chat drafts", () => {
			const draftWait = (drafts: number): RestartWaitState => ({ phase: "waiting", working: 0, chats: [], other: 0, typing: false, drafts, source: "update", since: 1, failure: null });
			let unregister: () => void = () => {};
			beforeEach(() => {
				unregister = registerUnsentDraftSource(() => [{ chatKey: "t1", kind: "text" }, { chatKey: harnessConversationKey("t1", "side"), kind: "stash" }]);
				noteDraftProject("t1", "p1");
				vi.mocked(confirm).mockReset();
			});
			afterEach(() => unregister());

			it("says unsent text holds it, lists where in this window, opens the chat, and restarts anyway only after the user agrees", async () => {
				const navigate = vi.fn();
				renderHeader({ screen: "dashboard" }, [project1], navigate, [{ id: "t1", seq: 1, projectId: "p1", title: "Fix login", status: "in-progress" } as Task], { updateVersion: "1.2.3" });
				await act(async () => { await vi.advanceTimersByTimeAsync(0); });
				pushWait(draftWait(2));
				expect(chip()).toHaveTextContent("Waiting for unsent text");

				act(() => { fireEvent.click(chip()); });
				expect(screen.getByTestId("update-waiting-for-agents")).toHaveTextContent("Unsent text in dev3 Agent chats in 2 windows or tabs holds the restart");
				act(() => { fireEvent.click(screen.getByTestId("update-blockers-toggle")); });
				const rows = within(screen.getByTestId("update-blockers"));
				expect(rows.getByRole("button", { name: /Fix login.*Unsent message/ })).toBeInTheDocument();
				expect(rows.getByRole("button", { name: /Fix login.*Stashed draft/ })).toBeInTheDocument();
				expect(screen.getByTestId("update-cancel-restart")).toBeEnabled();

				vi.mocked(confirm).mockResolvedValueOnce(false);
				await act(async () => { fireEvent.click(screen.getByTestId("update-restart-anyway")); await vi.advanceTimersByTimeAsync(0); });
				expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "Restart and lose unsent text?", danger: true, focusCancel: true, cancelLabel: "Keep Waiting" }));
				expect(mockedApi.request.discardDraftsAndRestart).not.toHaveBeenCalled();

				vi.mocked(confirm).mockResolvedValueOnce(true);
				setHeartbeatClientId("win-a");
				await act(async () => { fireEvent.click(screen.getByTestId("update-restart-anyway")); await vi.advanceTimersByTimeAsync(0); });
				expect(mockedApi.request.discardDraftsAndRestart).toHaveBeenCalledOnce();
				expect(mockedApi.request.discardDraftsAndRestart).toHaveBeenCalledWith({ clientId: "win-a" });
				setHeartbeatClientId(null);

				act(() => { fireEvent.click(rows.getByRole("button", { name: /Unsent message/ })); });
				expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "p1", activeTaskId: "t1" });
			});

			it("a click on Restart that meets drafts asks at once; the countdown never asks and never agrees", async () => {
				renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" });
				mockedApi.request.applyUpdate.mockResolvedValue({ restarting: false, waiting: 0, drafts: 1 });
				vi.mocked(confirm).mockResolvedValue(true);
				await act(async () => { await vi.advanceTimersByTimeAsync(0); });
				await act(async () => { fireEvent.click(screen.getByText(/Restart to Update \(\d+s\)/)); await vi.advanceTimersByTimeAsync(0); });
				expect(mockedApi.request.applyUpdate).toHaveBeenCalledWith({ automatic: false });
				expect(confirm).toHaveBeenCalledOnce();
				expect(mockedApi.request.discardDraftsAndRestart).toHaveBeenCalledOnce();
			});

			it("the countdown that meets drafts waits without asking", async () => {
				renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" });
				mockedApi.request.applyUpdate.mockResolvedValue({ restarting: false, waiting: 0, drafts: 1 });
				await act(async () => { await vi.advanceTimersByTimeAsync(301_000); });
				expect(mockedApi.request.applyUpdate).toHaveBeenCalledWith({ automatic: true });
				expect(confirm).not.toHaveBeenCalled();
				expect(mockedApi.request.discardDraftsAndRestart).not.toHaveBeenCalled();
			});

			it("with nothing unsent here, it points at the other windows", async () => {
				unregister();
				renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" });
				await act(async () => { await vi.advanceTimersByTimeAsync(0); });
				pushWait(draftWait(1));
				act(() => { fireEvent.click(chip()); });
				expect(screen.getByTestId("update-drafts-none-here")).toHaveTextContent("Nothing unsent in this window. Look in your other windows and browser tabs.");
			});
		});

		it("on a phone the chip is a spinner with the number of chats, and a tap inside the sheet of chats keeps the popover", async () => {
			const width = window.innerWidth;
			const media = window.matchMedia;
			mockViewport(375);
			const navigate = vi.fn();
			renderHeader({ screen: "dashboard" }, [project1], navigate, [{ id: "t1", seq: 1, projectId: "p1", title: "Fix login", status: "in-progress" } as Task], { updateVersion: "1.2.3" });
			await act(async () => { await vi.advanceTimersByTimeAsync(0); });
			pushWait({ ...waitState(1), chats: [{ projectId: "p1", taskId: "t1", chatId: null }] });
			expect(chip().textContent).toBe("1");
			expect(chip()).toHaveAccessibleName(/once 1 dev3 Agent chat finishes/);

			act(() => { fireEvent.click(chip()); });
			act(() => { fireEvent.click(screen.getByTestId("update-blockers-toggle")); });
			const row = within(screen.getByTestId("update-blockers")).getByRole("button", { name: /Fix login/ });
			act(() => { fireEvent.mouseDown(row); fireEvent.click(row); });
			expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "p1", activeTaskId: "t1" });
			expect(screen.queryByTestId("update-waiting-for-agents")).toBeNull();
			pushWait({ ...waitState(0), other: 1 });
			expect(chip().textContent).toBe("");
			mockViewport(width);
			window.matchMedia = media;
		});

		it("a request that joins a restart already under way shows it running, not waiting", async () => {
			renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" });
			mockedApi.request.applyUpdate.mockResolvedValue({ restarting: false, waiting: 0 });
			await act(async () => { await vi.advanceTimersByTimeAsync(0); });
			pushWait({ phase: "restarting", working: 0, chats: [], other: 0, typing: false, drafts: 0, source: "update-cli", since: 1, failure: null });
			expect(chip()).toHaveTextContent("Restarting...");
			expect(chip()).toBeDisabled();
		});

		it("the countdown's own request is marked automatic and raises no toast", async () => {
			renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" });
			mockedApi.request.applyUpdate.mockResolvedValue({ restarting: false, waiting: 1 });
			await act(async () => { await vi.advanceTimersByTimeAsync(301_000); });
			expect(mockedApi.request.applyUpdate).toHaveBeenCalledWith({ automatic: true });
			expect(toast.info).not.toHaveBeenCalled();
		});

		it("warns before the click that the restart will wait, and tells a failure after the wait", async () => {
			mockedApi.request.getUpdateRestartContext.mockResolvedValue({ headless: false, remoteActive: false, workingTasks: 0, chats: ["a", "b", "c"].map((taskId) => ({ projectId: "p1", taskId, chatId: null })) });
			renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" });
			await act(async () => { await vi.advanceTimersByTimeAsync(0); });
			expect(screen.getByTestId("update-agents-wait-note")).toHaveTextContent("3 dev3 Agent chats are working. The restart waits for them to finish");

			pushWait({ phase: "restarting", working: 0, chats: [], other: 0, typing: false, drafts: 0, source: "update", since: 1, failure: null });
			expect(chip()).toHaveTextContent("Restarting...");
			pushWait({ phase: "idle", working: 0, chats: [], other: 0, typing: false, drafts: 0, source: null, since: null, failure: { message: "swap failed", at: Date.now() + 10 } });
			expect(toast.error).toHaveBeenCalledWith("Couldn't apply the update: swap failed", { background: true, source: "update" });
			expect(chip()).toHaveTextContent("Update");
		});
	});

	describe("install state on the Update chip", () => {
		const chip = () => screen.getByTestId("update-chip");

		async function clickToastRestart(view: ReturnType<typeof renderHeader>) {
			mockedApi.request.applyUpdate.mockReturnValue(new Promise(() => {}));
			await act(async () => { await vi.advanceTimersByTimeAsync(0); });
			act(() => { fireEvent.click(screen.getByText(/Restart to Update \(\d+s\)/)); });
			await act(async () => { await vi.advanceTimersByTimeAsync(0); });
			return view;
		}

		/** Restart from the chip's popover, so the pinned toast stays open underneath. */
		async function restartFromPopover() {
			mockedApi.request.applyUpdate.mockReturnValue(new Promise(() => {}));
			await act(async () => { await vi.advanceTimersByTimeAsync(0); });
			act(() => { fireEvent.click(chip()); });
			act(() => { fireEvent.click(screen.getByText("Restart to Update")); });
			await act(async () => { await vi.advanceTimersByTimeAsync(0); });
		}

		it("disables the chip and shows the restarting label after Restart is clicked", async () => {
			await clickToastRestart(renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" }));

			expect(chip()).toBeDisabled();
			expect(chip()).toHaveAttribute("aria-busy", "true");
			expect(chip()).toHaveTextContent("Restarting...");
			expect(chip()).toHaveAttribute("aria-label", "Restarting...");
		});

		it("shows the real download percent on the chip while the apply downloads", async () => {
			await clickToastRestart(renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" }));
			emitDownloadProgress({ status: "downloading", progress: 42 });

			expect(chip()).toHaveTextContent("Downloading 42%");
		});

		it("falls back to the plain label while the download has no percent yet", async () => {
			await clickToastRestart(renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" }));
			emitDownloadProgress({ status: "downloading", progress: 0 });

			expect(chip()).toHaveTextContent("Downloading...");
		});

		it("closes the toast and the popover, keeps the busy state on the chip, and applies once", async () => {
			renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" });
			await restartFromPopover();

			expect(screen.queryByTestId("update-prompt-pinned")).not.toBeInTheDocument();
			expect(screen.queryByText("Restart to Update")).not.toBeInTheDocument();
			expect(chip()).toBeDisabled();

			act(() => { fireEvent.click(chip()); });

			expect(screen.queryByText("Restart to Update")).not.toBeInTheDocument();
			expect(mockedApi.request.applyUpdate).toHaveBeenCalledTimes(1);
		});

		it("does not re-open the toast on a new announcement while restarting", async () => {
			const view = renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3", updateAnnouncement: 1 });
			await restartFromPopover();

			view.rerender(headerElement({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3", updateAnnouncement: 2 }));

			expect(screen.queryByTestId("update-prompt-pinned")).not.toBeInTheDocument();
		});

		it("re-enables the chip with the ready label when the apply fails", async () => {
			renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" });
			mockedApi.request.applyUpdate.mockRejectedValue(new Error("boom"));
			await act(async () => { await vi.advanceTimersByTimeAsync(0); });
			act(() => { fireEvent.click(screen.getByText(/Restart to Update \(\d+s\)/)); });
			await act(async () => { await vi.advanceTimersByTimeAsync(0); });

			expect(chip()).toBeEnabled();
			expect(chip()).toHaveAttribute("aria-label", "Version 1.2.3 is ready to install");
			expect(chip()).toHaveTextContent("Update");
		});

		it("names the percent on the standalone progress pill", () => {
			renderHeader({ screen: "dashboard" }, [project1]);
			emitDownloadProgress({ status: "downloading", progress: 7 });

			expect(screen.getByText("Downloading 7%")).toBeInTheDocument();
		});

		it("does not re-open a postponed toast when the version changes without an announcement", () => {
			const view = render(
				headerElement({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3", updateAnnouncement: 1 }),
			);
			act(() => { fireEvent.click(screen.getByText("Postpone")); });

			view.rerender(
				headerElement({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3+canary.bbbb111", updateAnnouncement: 1 }),
			);

			expect(screen.queryByTestId("update-prompt-pinned")).not.toBeInTheDocument();
		});
	});

	it("does not restart the moment remote access goes away — it starts a fresh timer", async () => {
		mockedApi.request.getUpdateRestartContext.mockResolvedValue({ headless: false, remoteActive: true, workingTasks: 0 });
		renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" });
		await act(async () => { await vi.advanceTimersByTimeAsync(0); });

		mockedApi.request.getUpdateRestartContext.mockResolvedValue({ headless: false, remoteActive: false, workingTasks: 0 });
		await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
		expect(mockedApi.request.applyUpdate).not.toHaveBeenCalled();

		await act(async () => { await vi.advanceTimersByTimeAsync(300_000); });
		expect(mockedApi.request.applyUpdate).toHaveBeenCalledTimes(1);
	});

	it("auto-restarts when countdown reaches 0", async () => {
		renderHeader(
			{ screen: "dashboard" },
			[project1],
			vi.fn(),
			[],
			{ updateVersion: "1.2.3" },
		);

		act(() => { vi.advanceTimersByTime(300_000); });
		// Flush the async handleRestart (saveLastRoute → applyUpdate)
		await act(async () => { await vi.advanceTimersByTimeAsync(0); });

		expect(mockedApi.request.applyUpdate).toHaveBeenCalled();
	});

	describe("while the user is active", () => {
		function type() {
			act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "a", code: "KeyA", bubbles: true })); });
			act(() => { document.body.dispatchEvent(new KeyboardEvent("keyup", { key: "a", code: "KeyA", bubbles: true })); });
		}

		function countdownAt12() {
			renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" });
			act(() => { vi.advanceTimersByTime(288_000); });
			expect(screen.getByText(/\(12s\)/)).toBeInTheDocument();
		}

		it("lifts the countdown to the 30 s left of the quiet window on typing, and again on every later input", async () => {
			countdownAt12();
			type();
			act(() => { vi.advanceTimersByTime(1000); });
			expect(screen.getByText(/\(29s\)/)).toBeInTheDocument();
			for (let i = 0; i < 5; i++) {
				act(() => { vi.advanceTimersByTime(10_000); });
				type();
			}
			act(() => { vi.advanceTimersByTime(1000); });
			expect(screen.getByText(/\(29s\)/)).toBeInTheDocument();
			expect(mockedApi.request.applyUpdate).not.toHaveBeenCalled();
		});

		it("restarts 30 s after the last input, not before", async () => {
			countdownAt12();
			type();
			await act(async () => { await vi.advanceTimersByTimeAsync(28_000); });
			expect(mockedApi.request.applyUpdate).not.toHaveBeenCalled();
			await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
			expect(mockedApi.request.applyUpdate).toHaveBeenCalledTimes(1);
		});

		it("holds the countdown at 30 s while a key stays down, and releases it afterwards", async () => {
			countdownAt12();
			act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", code: "AltLeft", altKey: true, bubbles: true })); });
			await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
			expect(screen.getByText(/\(30s\)/)).toBeInTheDocument();
			expect(mockedApi.request.applyUpdate).not.toHaveBeenCalled();

			act(() => { document.body.dispatchEvent(new KeyboardEvent("keyup", { key: "Alt", code: "AltLeft", bubbles: true })); });
			await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
			expect(mockedApi.request.applyUpdate).toHaveBeenCalledTimes(1);
		});

		it("waits out the quiet window when the restart context resolves only after the user started typing", async () => {
			let resolveContext: (context: { headless: boolean; remoteActive: boolean; workingTasks: number }) => void = () => {};
			mockedApi.request.getUpdateRestartContext.mockImplementation(() => new Promise((resolve) => { resolveContext = resolve; }));
			renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" });
			await act(async () => { await vi.advanceTimersByTimeAsync(300_000); });
			expect(screen.getByText(/Restart to Update/)).toBeInTheDocument();

			type();
			await act(async () => { resolveContext({ headless: false, remoteActive: false, workingTasks: 0 }); await vi.advanceTimersByTimeAsync(0); });
			expect(mockedApi.request.applyUpdate).not.toHaveBeenCalled();

			await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
			expect(mockedApi.request.applyUpdate).not.toHaveBeenCalled();
			await act(async () => { await vi.advanceTimersByTimeAsync(12_000); });
			expect(mockedApi.request.applyUpdate).toHaveBeenCalledTimes(1);
		});

		it("keeps a headless box's expired countdown at zero when the user types", async () => {
			mockedApi.request.getUpdateRestartContext.mockResolvedValue({ headless: true, remoteActive: false, workingTasks: 0 });
			renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" });
			await act(async () => { await vi.advanceTimersByTimeAsync(300_000); });
			type();
			await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
			expect(screen.getByText("Restart to Update")).toBeInTheDocument();
			expect(screen.queryByText(/Restart to Update \(\d+s\)/)).not.toBeInTheDocument();
			expect(mockedApi.request.applyUpdate).not.toHaveBeenCalled();
		});

		it("does not slow the countdown for pointer movement alone", async () => {
			countdownAt12();
			act(() => { window.dispatchEvent(new MouseEvent("pointermove", { screenX: 9, screenY: 9 })); });
			act(() => { vi.advanceTimersByTime(1000); });
			expect(screen.getByText(/\(11s\)/)).toBeInTheDocument();
		});
	});

	// The auto-restart gate must FAIL CLOSED. It reads the restart context over RPC;
	// while that is unknown — pending, or failed — the box may be a headless
	// `dev3 remote` server, where an unattended restart from a phone tab is exactly
	// what the quiet-window policy refuses. Not knowing means not restarting.
	it("does NOT auto-restart on a headless box", async () => {
		mockedApi.request.getUpdateRestartContext.mockResolvedValue({ headless: true, remoteActive: false, workingTasks: 0 });
		renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" });

		act(() => { vi.advanceTimersByTime(300_000); });
		await act(async () => { await vi.advanceTimersByTimeAsync(0); });

		expect(mockedApi.request.applyUpdate).not.toHaveBeenCalled();
	});

	it("does NOT auto-restart when the restart context could not be read", async () => {
		mockedApi.request.getUpdateRestartContext.mockRejectedValue(new Error("no answer"));
		renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" });

		act(() => { vi.advanceTimersByTime(300_000); });
		await act(async () => { await vi.advanceTimersByTimeAsync(0); });

		expect(mockedApi.request.applyUpdate).not.toHaveBeenCalled();
	});

	// Remote access on = somebody may be driving this machine from a browser or a phone.
	// They cannot see a countdown running on the desktop, so it must not run at all —
	// not "run and refuse to fire". The manual button stays, with a line saying why.
	it("never runs the countdown while remote access is engaged", async () => {
		mockedApi.request.getUpdateRestartContext.mockResolvedValue({ headless: false, remoteActive: true, workingTasks: 0 });
		renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" });
		await act(async () => { await vi.advanceTimersByTimeAsync(0); });

		expect(screen.queryByText(/Restart to Update \(\d+s\)/)).not.toBeInTheDocument();
		expect(screen.getByText("Restart to Update")).toBeInTheDocument();
		expect(screen.getByTestId("update-remote-no-countdown")).toBeInTheDocument();

		act(() => { vi.advanceTimersByTime(300_000); });
		await act(async () => { await vi.advanceTimersByTimeAsync(0); });
		expect(mockedApi.request.applyUpdate).not.toHaveBeenCalled();
	});

	it("stops a running countdown when a remote session appears mid-flight", async () => {
		renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" });
		await act(async () => { await vi.advanceTimersByTimeAsync(0); });
		act(() => { vi.advanceTimersByTime(10_000); });
		expect(screen.getByText(/Restart to Update \(\d+s\)/)).toBeInTheDocument();

		mockedApi.request.getUpdateRestartContext.mockResolvedValue({ headless: false, remoteActive: true, workingTasks: 0 });
		await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });

		expect(screen.queryByText(/Restart to Update \(\d+s\)/)).not.toBeInTheDocument();
		expect(screen.getByTestId("update-remote-no-countdown")).toBeInTheDocument();

		act(() => { vi.advanceTimersByTime(300_000); });
		await act(async () => { await vi.advanceTimersByTimeAsync(0); });
		expect(mockedApi.request.applyUpdate).not.toHaveBeenCalled();
	});

	// The other direction, and deliberately a FULL five minutes rather than the
	// remainder of an old one: the machine was just handed back.
	it("starts a fresh five minutes once remote access goes away", async () => {
		mockedApi.request.getUpdateRestartContext.mockResolvedValue({ headless: false, remoteActive: true, workingTasks: 0 });
		renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" });
		await act(async () => { await vi.advanceTimersByTimeAsync(0); });
		expect(screen.queryByText(/Restart to Update \(\d+s\)/)).not.toBeInTheDocument();

		mockedApi.request.getUpdateRestartContext.mockResolvedValue({ headless: false, remoteActive: false, workingTasks: 0 });
		await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });

		expect(screen.getByText(/Restart to Update \(300s\)/)).toBeInTheDocument();
		expect(screen.queryByTestId("update-remote-no-countdown")).not.toBeInTheDocument();
	});

	it("shows an error toast and re-enables restart when applyUpdate fails (issue #813)", async () => {
		mockedApi.request.applyUpdate.mockRejectedValue(new Error("Update not ready to apply"));
		renderHeader(
			{ screen: "dashboard" },
			[project1],
			vi.fn(),
			[],
			{ updateVersion: "1.2.3" },
		);

		act(() => { fireEvent.click(screen.getByText(/Restart to Update \(\d+s\)/)); });
		// Flush the async handleRestart (saveLastRoute → applyUpdate rejection)
		await act(async () => { await vi.advanceTimersByTimeAsync(0); });

		expect(toast.error).toHaveBeenCalledWith(
			expect.stringContaining("Update not ready to apply"),
			// The toast names where it came from, so it is not a bare sentence.
			{ source: "update" },
		);
		// The UI must not stay stuck on "Restarting..."
		expect(screen.queryByText("Restarting...")).not.toBeInTheDocument();
	});

	// An interactive `dev3 remote --no-detach` has no supervisor, so the server
	// installs the update and stays alive. The handler resolved without a value, so
	// the button spun "Restarting..." forever and the sentence explaining the manual
	// restart went nowhere.
	it("stops spinning and says so when the update installed but nothing restarts", async () => {
		mockedApi.request.applyUpdate.mockResolvedValue({
			restarting: false,
			message: "Installed 1.46.0. This server runs in the foreground, so restart it yourself.",
		} as never);
		renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" });

		act(() => { fireEvent.click(screen.getByText(/Restart to Update \(\d+s\)/)); });
		await act(async () => { await vi.advanceTimersByTimeAsync(0); });

		expect(toast.info).toHaveBeenCalledWith(
			expect.stringContaining("restart it yourself"),
			{ source: "update" },
		);
		expect(screen.queryByText("Restarting...")).not.toBeInTheDocument();
	});

	it("saves current route via RPC before applying update", async () => {
		renderHeader(
			{ screen: "project", projectId: "p1" },
			[project1],
			vi.fn(),
			[],
			{ updateVersion: "1.2.3" },
		);

		act(() => { vi.advanceTimersByTime(300_000); });
		// The gate waits for the restart context, so the auto-restart is one microtask
		// behind the countdown now.
		await act(async () => { await vi.advanceTimersByTimeAsync(0); });

		expect(mockedApi.request.saveLastRoute).toHaveBeenCalledWith({
			route: JSON.stringify({ screen: "project", projectId: "p1" }),
		});
	});
});

describe("GlobalHeader — project terminal button", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getTasks.mockResolvedValue([]);
	});
	afterEach(() => {
		mockedApi.request.isProjectTerminalRunning.mockResolvedValue(false);
	});

	it("shows the Repo button, keeps quick shell and tmux in the kebab, fires quick shell from it, and Repo opens the terminal", async () => {
		const user = userEvent.setup();
		const handler = vi.fn();
		const navigate = vi.fn();
		window.addEventListener("menu:open-quick-shell", handler);
		renderHeader({ screen: "project", projectId: "p1" }, [project1, project2], navigate);
		expect(screen.getByText("Repo")).toBeInTheDocument();
		expect(screen.queryByLabelText("Quick Shell — new scratch in Operations (⌘⇧`)")).not.toBeInTheDocument();
		expect(screen.queryByLabelText("tmux Sessions")).not.toBeInTheDocument();

		await user.click(screen.getByLabelText("More"));
		const quickShellButton = screen.getByLabelText("Quick Shell — new scratch in Operations (⌘⇧`)");
		expect(quickShellButton).toHaveAttribute("role", "menuitem");
		expect(quickShellButton.querySelector("svg")).toBeTruthy();
		expect(quickShellButton.className).toContain("header-anim");
		expect(screen.getByLabelText("tmux Sessions")).toHaveAttribute("role", "menuitem");

		await user.click(quickShellButton);
		expect(handler).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
		window.removeEventListener("menu:open-quick-shell", handler);

		await user.click(screen.getByLabelText("Repo: terminal and files (\u2318`)"));
		expect(navigate).toHaveBeenCalledWith({
			screen: "project-terminal",
			projectId: "p1",
		});
	});

	it("on the project-terminal screen the button is active and navigates back to the project", async () => {
		const user = userEvent.setup();
		const navigate = vi.fn();
		renderHeader({ screen: "project-terminal", projectId: "p1" }, [project1, project2], navigate);
		const btn = screen.getByLabelText("Repo: terminal and files (\u2318`)");
		expect(btn.className).toContain("text-accent");
		await user.click(btn);
		expect(navigate).toHaveBeenCalledWith({
			screen: "project",
			projectId: "p1",
		});
	});

	it("marks the Repo button while its shell still runs off the Repo screen", async () => {
		mockedApi.request.isProjectTerminalRunning.mockResolvedValue(true);
		renderHeader({ screen: "project", projectId: "p1" }, [project1, project2]);
		expect(await screen.findByTestId("repo-running-dot")).toBeInTheDocument();
		expect(mockedApi.request.isProjectTerminalRunning).toHaveBeenCalledWith({ projectId: "p1" });
		expect(screen.getByLabelText("Repo: terminal and files (\u2318`). A shell is still running")).toBeInTheDocument();
	});

	it("keeps the mark across a screen change while the re-read is pending", async () => {
		mockedApi.request.isProjectTerminalRunning.mockResolvedValue(true);
		const { rerender } = renderHeader({ screen: "project", projectId: "p1" }, [project1, project2]);
		await screen.findByTestId("repo-running-dot");
		mockedApi.request.isProjectTerminalRunning.mockReturnValue(new Promise(() => {}));
		rerender(headerElement({ screen: "project-settings", projectId: "p1", tab: "project" }, [project1, project2]));
		expect(screen.getByTestId("repo-running-dot")).toBeInTheDocument();
	});

	it("reads nothing while the Repo button is hidden", async () => {
		syncHiddenControlsFromGlobalSettings({ simplifiedMode: false, personalHiddenControls: ["project-terminal-button"] });
		try {
			renderHeader({ screen: "project", projectId: "p1" }, [project1, project2]);
			await act(async () => {});
			expect(mockedApi.request.isProjectTerminalRunning).not.toHaveBeenCalled();
		} finally {
			syncHiddenControlsFromGlobalSettings({ simplifiedMode: false, personalHiddenControls: [] });
		}
	});

	it("drops the mark when the shell dies", async () => {
		mockedApi.request.isProjectTerminalRunning.mockResolvedValue(true);
		renderHeader({ screen: "project", projectId: "p1" }, [project1, project2]);
		await screen.findByTestId("repo-running-dot");
		act(() => { window.dispatchEvent(new CustomEvent("rpc:projectPtyDied", { detail: { projectId: "p1" } })); });
		expect(screen.queryByTestId("repo-running-dot")).not.toBeInTheDocument();
	});

	it("shows no mark when no shell runs, or on the Repo screen itself", async () => {
		mockedApi.request.isProjectTerminalRunning.mockResolvedValue(false);
		const { unmount } = renderHeader({ screen: "project", projectId: "p1" }, [project1, project2]);
		await act(async () => {});
		expect(screen.queryByTestId("repo-running-dot")).not.toBeInTheDocument();
		unmount();
		mockedApi.request.isProjectTerminalRunning.mockResolvedValue(true);
		renderHeader({ screen: "project-terminal", projectId: "p1" }, [project1, project2]);
		await act(async () => {});
		expect(screen.queryByTestId("repo-running-dot")).not.toBeInTheDocument();
	});

});

describe("GlobalHeader — remote access indicator", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getTasks.mockResolvedValue([]);
		// The QR icon lives in the DESKTOP window. Seen from the far end of a remote
		// session it would offer a code for the connection already in use, so that
		// slot carries the connection-quality readout there instead.
		(window as any).__electrobunWebviewId = 1;
	});
	afterEach(() => {
		delete (window as any).__electrobunWebviewId;
	});

	it("hands the slot to the connection-quality readout in a remote tab", () => {
		delete (window as any).__electrobunWebviewId;
		renderHeader({ screen: "dashboard" });

		expect(
			screen.queryByLabelText("Open on your phone — scan QR code for remote access"),
		).not.toBeInTheDocument();
	});

	it("keeps the QR icon neutral until the tunnel is active", () => {
		renderHeader({ screen: "dashboard" });

		const remoteButton = screen.getByLabelText("Open on your phone — scan QR code for remote access");
		expect(remoteButton.className).not.toContain("remote-access-active");
		expect(remoteButton.querySelector(".hdr-qr1")).toBeInTheDocument();
	});

	it("uses the accent active state while the tunnel is connected", () => {
		renderHeader({ screen: "dashboard" }, undefined, undefined, [], { remoteAccessActive: true });

		const remoteButton = screen.getByLabelText("Open on your phone — scan QR code for remote access");
		expect(remoteButton.className).toContain("remote-access-active");
		expect(remoteButton.className).toContain("text-accent");
		expect(remoteButton.className).toContain("bg-accent/15");
	});
});

describe("GlobalHeader — compact layout", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getTasks.mockResolvedValue([]);
	});

	it("hides button text labels and folds external actions into an overflow menu when narrow", async () => {
		mockMatchMedia(true);
		const user = userEvent.setup();
		const navigate = vi.fn();
		renderHeader({ screen: "project", projectId: "p1" }, [project1, project2], navigate);
		// Buttons stay reachable by title, but their text labels collapse away.
		expect(screen.getByLabelText("Repo: terminal and files (⌘`)")).toBeInTheDocument();
		expect(screen.queryByText("Repo")).not.toBeInTheDocument();
		expect(screen.queryByText("Report")).not.toBeInTheDocument();
		expect(screen.queryByText("Change Log")).not.toBeInTheDocument();

		const more = screen.getByLabelText("More");
		expect(more).toBeInTheDocument();

		await user.click(more);
		const changelogItem = screen.getByText("Change Log");
		await user.click(changelogItem);
		expect(navigate).toHaveBeenCalledWith({ screen: "changelog" });
	});

	it("keeps labels and folds changelog and Agent sessions (project-scoped) into the kebab when roomy", async () => {
		mockMatchMedia(false);
		const user = userEvent.setup();
		const navigate = vi.fn();
		renderHeader({ screen: "project", projectId: "p1" }, [project1, project2], navigate);
		// Roomy layout keeps text labels (e.g. the project terminal's short
		// "Terminal" label). GitHub / Report / Changelog now always live in the
		// kebab ("More") menu — there is no standalone changelog button anymore,
		// so assert it via the opened menu instead.
		expect(screen.getByText("Repo")).toBeInTheDocument();
		expect(screen.queryByLabelText("View changelog")).not.toBeInTheDocument();
		const more = screen.getByLabelText("More");
		await user.click(more);
		expect(screen.getByText("Change Log")).toBeInTheDocument();
		// Agent sessions opens scoped to the current project.
		await user.click(screen.getByRole("menuitem", { name: "Agent sessions" }));
		expect(navigate).toHaveBeenCalledWith({ screen: "sessions", scopeProjectId: "p1" });
	});

	it("carries an Agent sessions row in the narrow sheet", async () => {
		mockMatchMedia(true);
		const user = userEvent.setup();
		const navigate = vi.fn();
		renderHeader({ screen: "dashboard" }, [project1, project2], navigate);
		await user.click(screen.getByLabelText("More"));
		await user.click(screen.getByText("Agent sessions"));
		expect(navigate).toHaveBeenCalledWith({ screen: "sessions" });
	});

	it("keeps prevent-sleep out of the roomy header bar and inside the kebab menu", async () => {
		mockMatchMedia(false);
		mockedApi.request.getPreventSleepState.mockResolvedValue({
			enabled: true,
			available: true,
			forcedByRemote: false,
		});
		const user = userEvent.setup();
		renderHeader({ screen: "project", projectId: "p1" });
		// Nobody switches it off, so the bar itself no longer carries it.
		await act(async () => {});
		expect(screen.queryByLabelText("No Sleep")).not.toBeInTheDocument();

		await user.click(screen.getByLabelText("More"));
		const toggle = await screen.findByLabelText("No Sleep");
		// Inside the menu, not merely somewhere on screen — that is the whole point.
		expect(toggle.closest("[role=menu]")).not.toBeNull();
		expect(toggle).toHaveAttribute("role", "menuitem");
	});

	it("leads the utilities cluster with the kebab, whose menu stays open while a portaled flyout is clicked", async () => {
		mockMatchMedia(false);
		const user = userEvent.setup();
		renderHeader({ screen: "project", projectId: "p1" });
		await act(async () => {});

		// The utilities cluster opens with the kebab — nothing sits left of it.
		const more = screen.getByLabelText("More");
		const cluster = document.querySelector('[data-help-id="header.utilities"]')!;
		expect(cluster).toContainElement(more);
		const others = [...cluster.querySelectorAll("button")].filter((b) => b !== more && !more.contains(b));
		expect(others.length).toBeGreaterThan(0);
		for (const other of others) {
			expect(more.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		}

		await user.click(more);
		expect(screen.getByText("Change Log")).toBeInTheDocument();

		// The memory / tmux detail panels render into <body>, so by DOM they are
		// "outside" the menu. Clicking one must not dismiss the menu underneath.
		const flyout = document.createElement("div");
		flyout.setAttribute("data-header-flyout", "true");
		const inner = document.createElement("button");
		flyout.appendChild(inner);
		document.body.appendChild(flyout);
		await act(async () => {
			fireEvent.mouseDown(inner);
		});
		expect(screen.getByText("Change Log")).toBeInTheDocument();

		// An ordinary outside click still closes it.
		await act(async () => {
			fireEvent.mouseDown(document.body);
		});
		expect(screen.queryByText("Change Log")).not.toBeInTheDocument();
		flyout.remove();
	});

});

describe("GlobalHeader — help mode button", () => {
	it("temporarily suppresses onboarding competition without marking help discovered", () => {
		mockMatchMedia(false);
		const props = { helpDiscovered: false, suppressHelpCallout: true };
		const view = renderHeader({ screen: "dashboard" }, [], undefined, [], props);
		expect(screen.queryByTestId("help-attractor-callout")).toBeNull();
		expect(screen.getByTestId("header-help-mode")).not.toHaveAttribute("data-help-attractor");
		view.rerender(headerElement({ screen: "dashboard" }, [], undefined, [], { ...props, suppressHelpCallout: false }));
		expect(screen.getByTestId("help-attractor-callout")).toBeInTheDocument();
		expect(screen.getByTestId("header-help-mode")).toHaveAttribute("data-help-attractor", "on");
	});

	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getTasks.mockResolvedValue([]);
	});

	it("stays inline even in compact layout (never folds into the kebab)", () => {
		mockMatchMedia(true);
		renderHeader({ screen: "project", projectId: "p1" });
		expect(screen.getByTestId("header-help-mode")).toBeInTheDocument();
	});

	it("renders the bright ? button and dispatches menu:enter-help-mode on click", async () => {
		mockMatchMedia(false);
		const user = userEvent.setup();
		const listener = vi.fn();
		window.addEventListener("menu:enter-help-mode", listener);
		try {
			renderHeader({ screen: "dashboard" });
			expect(screen.getByLabelText("Explain this screen")).toBeInTheDocument();
			await user.click(screen.getByTestId("header-help-mode"));
			expect(listener).toHaveBeenCalledTimes(1);
		} finally {
			window.removeEventListener("menu:enter-help-mode", listener);
		}
	});
});

describe("GlobalHeader — back/forward navigation", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getTasks.mockResolvedValue([]);
	});

	it("renders both navigation buttons, disabled with no history either way", () => {
		renderHeader({ screen: "dashboard" }, undefined, undefined, [], { canGoBack: false, canGoForward: false });
		expect(screen.getByLabelText("Back (⌘[)")).toBeDisabled();
		expect(screen.getByLabelText("Forward (⌘])")).toBeDisabled();
	});

	it("invokes goBack and goForward from their buttons", async () => {
		const user = userEvent.setup();
		const goBack = vi.fn();
		const goForward = vi.fn();
		renderHeader({ screen: "dashboard" }, undefined, undefined, [], { canGoBack: true, goBack, canGoForward: true, goForward });
		await user.click(screen.getByLabelText("Back (⌘[)"));
		expect(goBack).toHaveBeenCalledTimes(1);
		await user.click(screen.getByLabelText("Forward (⌘])"));
		expect(goForward).toHaveBeenCalledTimes(1);
	});

});

describe("GlobalHeader — virtual (Operations) board git affordances", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getTasks.mockResolvedValue([]);
	});

	const virtualProject: Project = {
		...project1,
		id: "vp1",
		name: "Operations",
		kind: "virtual",
	};

	const builtinOps: Project = {
		...project1,
		id: "ops",
		name: "Operations",
		kind: "virtual",
		builtin: true,
	};

	it("shows the Pull button for a git project with commits waiting upstream", async () => {
		renderHeader({ screen: "project", projectId: "p1" });
		expect(await screen.findByText("Pull")).toBeInTheDocument();
	});

	it("hides the Pull button for a virtual project", () => {
		renderHeader({ screen: "project", projectId: "vp1" }, [virtualProject]);
		expect(screen.queryByText("Pull")).not.toBeInTheDocument();
	});

	it("shows the bracketed board name in the breadcrumb for the built-in board", () => {
		renderHeader({ screen: "project", projectId: "ops" }, [project1, builtinOps]);
		expect(screen.getByText("[ Operations ]")).toBeInTheDocument();
	});

	it("pins the built-in board first in the switcher with a ⌘0 hint and SYSTEM badge", async () => {
		const user = userEvent.setup();
		// builtin passed LAST but must render FIRST in the dropdown.
		renderHeader({ screen: "project", projectId: "p1" }, [project1, project2, builtinOps]);
		await user.click(screen.getByLabelText("Switch project"));

		const rows = screen.getAllByRole("button").filter((b) => /Operations|Project Alpha|Project Beta/.test(b.textContent ?? ""));
		// First dropdown row is the pinned Operations board.
		expect(rows[0].textContent).toContain("[ Operations ]");
		expect(rows[0].textContent).toContain("G 0");
		expect(rows[0].textContent).toContain("System");
		// Ordinary projects keep 1, 2 (spelled G N on this remote test page).
		expect(rows[1].textContent).toContain("G 1");
		expect(rows[2].textContent).toContain("G 2");
	});
});

describe("GlobalHeader — narrow viewport action sheet", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getTasks.mockResolvedValue([]);
		mockViewport(390);
	});

	afterEach(() => mockMatchMedia(false));

	it("folds the right-side cluster and the stateful widgets into a kebab whose bottom sheet carries them, Repo included", async () => {
		const user = userEvent.setup();
		const navigate = vi.fn();
		renderHeader({ screen: "project", projectId: "p1" }, [project1, project2], navigate);
		expect(screen.getByLabelText("More")).toBeInTheDocument();
		// Inline simple-action buttons and the stateful widgets are gone (folded into the sheet).
		expect(screen.queryByLabelText("Repo: terminal and files (⌘`)")).not.toBeInTheDocument();
		expect(screen.queryByTestId("git-pull-button")).not.toBeInTheDocument();
		expect(screen.queryByTitle("tmux Sessions")).not.toBeInTheDocument();

		await user.click(screen.getByLabelText("More"));
		expect(screen.getByTestId("header-action-sheet")).toBeInTheDocument();
		expect(screen.getByText("Command palette")).toBeInTheDocument();
		expect(screen.getByText("Settings")).toBeInTheDocument();
		// Git pull + tmux manager now live in the sheet's controls strip.
		expect(await screen.findByTestId("git-pull-button")).toBeInTheDocument();
		expect(screen.getByLabelText("tmux Sessions")).toBeInTheDocument();

		await user.click(screen.getByText("Repo"));
		expect(navigate).toHaveBeenCalledWith({ screen: "project-terminal", projectId: "p1" });
	});

	// A server that lost folder access breaks every terminal; the phone is where the old toast went unseen.
	it("keeps the stale tmux server warning on the bar, icon-only, instead of folding it into the sheet", async () => {
		const user = userEvent.setup();
		mockedApi.request.getTmuxServerNotice.mockResolvedValueOnce({ versionSkew: { serverVersion: "3.6a", clientVersion: "3.7" } });
		renderHeader({ screen: "project", projectId: "p1" }, [project1, project2], vi.fn());
		const pill = await screen.findByTestId("tmux-server-pill");
		expect(pill).toHaveAccessibleName(/^Restart terminals: /);
		expect(pill).toHaveTextContent("");

		await user.click(screen.getByLabelText("More"));
		const sheet = screen.getByTestId("header-action-sheet");
		expect(within(sheet).queryByTestId("tmux-server-pill")).not.toBeInTheDocument();
		expect(screen.getAllByTestId("tmux-server-pill")).toEqual([pill]);
	});

	it("folds the memory readout off the header and into the sheet", async () => {
		const user = userEvent.setup();
		mockedApi.request.getSystemMemory.mockResolvedValue({
			headroom: 12 * 1024 ** 3,
			used: 52 * 1024 ** 3,
			total: 64 * 1024 ** 3,
			cached: 0,
			pressure: "normal",
			pressureEstimated: false,
			swapUsed: 0,
			swapTotal: 0,
			swapping: false,
			topConsumers: [],
			appRss: 0,
			activeTaskCount: 0,
			tasksRssApprox: 0,
			topTasks: [],
			medianTaskRss: null,
		});
		renderHeader({ screen: "project", projectId: "p1" });
		// Nothing but the breadcrumb and the kebab survives in a phone header.
		await act(async () => {});
		expect(screen.queryByTestId("memory-headroom-indicator")).not.toBeInTheDocument();

		await user.click(screen.getByLabelText("More"));
		expect(screen.getByTestId("memory-headroom-indicator")).toBeInTheDocument();
	});

	it("dispatches the command palette from its row and offers a Fullscreen toggle (browser mode)", async () => {
		const user = userEvent.setup();
		const requestFullscreen = vi.fn(async () => {});
		Object.defineProperty(document.documentElement, "requestFullscreen", {
			configurable: true,
			value: requestFullscreen,
		});
		const onPalette = vi.fn();
		window.addEventListener("menu:open-command-palette", onPalette);
		renderHeader({ screen: "dashboard" });
		await user.click(screen.getByLabelText("More"));
		await user.click(screen.getByText("Command palette"));
		expect(onPalette).toHaveBeenCalled();
		window.removeEventListener("menu:open-command-palette", onPalette);

		// The row closes the sheet; reopen it for the next one.
		expect(screen.queryByTestId("header-action-sheet")).not.toBeInTheDocument();
		await user.click(screen.getByLabelText("More"));
		await user.click(screen.getByText("Fullscreen"));
		expect(requestFullscreen).toHaveBeenCalledOnce();
	});

	it("hides the Fullscreen row where the API is unavailable (iPhone Safari)", async () => {
		const user = userEvent.setup();
		Object.defineProperty(document.documentElement, "requestFullscreen", {
			configurable: true,
			value: undefined,
		});
		renderHeader({ screen: "dashboard" });
		await user.click(screen.getByLabelText("More"));
		expect(screen.queryByText("Fullscreen")).not.toBeInTheDocument();
	});

});

describe("GlobalHeader — remote access button", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getTasks.mockResolvedValue([]);
	});

	it("opens instantly on the first click via a non-blocking local QR fetch", async () => {
		// Desktop: the QR button only exists there (see the remote-access suite).
		(window as any).__electrobunWebviewId = 1;
		const events: CustomEvent[] = [];
		const listener = (e: Event) => events.push(e as CustomEvent);
		window.addEventListener("rpc:showRemoteAccessQR", listener);
		try {
			renderHeader({ screen: "project", projectId: "p1" });
			await userEvent.click(
				screen.getByLabelText("Open on your phone — scan QR code for remote access"),
			);

			// The click must never trigger the blocking tunnel-start path
			// (default tunnel:true) that made the button need several clicks.
			expect(mockedApi.request.getRemoteAccessQR).toHaveBeenCalledWith({ tunnel: false });
			await vi.waitFor(() => expect(events).toHaveLength(1));
			expect(events[0].detail.autoStartTunnel).toBe(true);
		} finally {
			window.removeEventListener("rpc:showRemoteAccessQR", listener);
			delete (window as any).__electrobunWebviewId;
		}
	});
});

describe("GlobalHeader — native terminal backend mark", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getTasks.mockResolvedValue([]);
	});

	it("marks a native-backed task in the breadcrumb", () => {
		renderHeader({ screen: "task", projectId: "p1", taskId: "t1" }, [project1], vi.fn(), [
			makeBreadcrumbTask({ terminalBackend: "native" }),
		]);

		expect(screen.getByTestId("breadcrumb-native-backend")).toHaveAttribute(
			"aria-label",
			"Native terminal backend",
		);
	});

	it("stays quiet for an explicit tmux task and for a legacy unmarked one", () => {
		const { unmount } = renderHeader(
			{ screen: "task", projectId: "p1", taskId: "t1" },
			[project1],
			vi.fn(),
			[makeBreadcrumbTask({ terminalBackend: "tmux" })],
		);
		expect(screen.queryByTestId("breadcrumb-native-backend")).toBeNull();
		unmount();

		renderHeader({ screen: "task", projectId: "p1", taskId: "t1" }, [project1], vi.fn(), [
			makeBreadcrumbTask(),
		]);
		expect(screen.queryByTestId("breadcrumb-native-backend")).toBeNull();
	});
});

// ---- The space is a level of the trail, not a memory ----
//
// A project can sit in several spaces, so which one the user came through is not
// derivable from the project. The trail states it: `dev-3.0 / AI / Nanochat`,
// with the space a plain link and the tail always the switcher chip.
describe("GlobalHeader — the space segment", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getTasks.mockResolvedValue([]);
	});

	function withSpaces(sensitive = false) {
		mockedApi.request.getSpaces.mockResolvedValue({
			version: 1,
			spaces: [
				{ id: "sp_ai", name: "AI Space", parentId: null, projectIds: ["p1", "p2"], createdAt: 1, sensitive },
				{ id: "sp_other", name: "Other Space", parentId: null, projectIds: ["p1"], createdAt: 2 },
			],
			order: ["sp_ai", "sp_other"],
		});
	}

	const splitInSpace: Route = { screen: "project", projectId: "p1", spaceId: "sp_ai", activeTaskId: "t1" };

	it("names the space and the project, in that order, as a plain link up — and asks which space whenever the project has two", async () => {
		withSpaces();
		const navigate = vi.fn();
		renderHeader(splitInSpace, [project1, project2], navigate, [makeBreadcrumbTask()]);
		const user = userEvent.setup();
		const crumb = await screen.findByTestId("breadcrumb-space");
		expect(crumb).toHaveTextContent("AI Space");
		expect(screen.getByText("Project Alpha")).toBeInTheDocument();
		expect(screen.getByText("My Task Title")).toBeInTheDocument();
		// dev-3.0 / AI Space / Project Alpha / #42 — the space sits before the chip.
		expect(crumb.compareDocumentPosition(screen.getByText("Project Alpha")) & Node.DOCUMENT_POSITION_FOLLOWING)
			.toBeTruthy();

		// A plain link to that space's board — never a second switcher.
		await user.click(crumb);
		// Up a level: the space's own board, the task dropped.
		expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "p1", spaceId: "sp_ai" });
		// One dropdown in the trail, and it belongs to the tail.
		expect(screen.getAllByLabelText("Switch project")).toHaveLength(1);

		// The unified-board button asks on exactly one condition: is there anything to
		// ask about. Keying it on the route instead made the menu appear and vanish for
		// no visible reason, which is what the user reported.
		await user.click(await screen.findByTestId("space-zoom-out"));
		const menu = await screen.findByRole("menu");
		expect(within(menu).getByText("Which space?")).toBeInTheDocument();
		// The board you are already on is marked, not hidden — the menu's length
		// must not depend on where you stand.
		const rows = within(menu).getAllByRole("button");
		const current = rows.find((b) => b.textContent?.includes("AI Space"));
		expect(current).toHaveAttribute("aria-current", "true");
		expect(rows.find((b) => b.textContent?.includes("Other Space"))).not.toHaveAttribute("aria-current");
	});

	it("carries the space into a full-page task too", async () => {
		withSpaces();
		renderHeader(
			{ screen: "task", projectId: "p1", spaceId: "sp_ai", taskId: "t1" },
			[project1],
			vi.fn(),
			[makeBreadcrumbTask()],
		);
		expect(await screen.findByTestId("breadcrumb-space")).toHaveTextContent("AI Space");
	});

	// On the space board the space IS the tail, so it is the chip — putting a link
	// there too would read as `AI / AI`.
	// A project in two spaces rendered under both, and both copies lit up — the
	// user was told they were in two places at once. And `AI` in a chip is otherwise
	// indistinguishable from a project called AI, so it wears the space glyph.
	it("on the space board: no duplicate crumb, the chip wears the space glyph, and only the route's copy is current", async () => {
		withSpaces();
		renderHeader({ screen: "project", projectId: "p1", spaceId: "sp_ai" }, [project1, project2]);
		const chip = await screen.findByText("AI Space");
		expect(screen.queryByTestId("breadcrumb-space")).toBeNull();
		expect(chip.parentElement?.querySelector("svg")).not.toBeNull();

		const user = userEvent.setup();
		await user.click(getChevronButton());
		const menu = await screen.findByRole("menu");
		const rows = within(menu).getAllByRole("button").filter((b) => b.textContent?.includes("Project Alpha"));
		// Once under AI Space, once under Other Space, plus the Home group never
		// holds it — exactly one of them reads as current.
		expect(rows.length).toBeGreaterThan(1);
		expect(rows.filter((b) => b.className.includes("text-accent"))).toHaveLength(1);
	});

	it("stays absent when the route names no space", async () => {
		withSpaces();
		renderHeader({ screen: "project", projectId: "p1", activeTaskId: "t1" }, [project1], vi.fn(), [
			makeBreadcrumbTask(),
		]);
		await screen.findByText("Project Alpha");
		expect(screen.queryByTestId("breadcrumb-space")).toBeNull();
	});

	// A space name can be a client's name, so it blurs with everything else the
	// camera must not see.
	it("blurs a sensitive space's name", async () => {
		withSpaces(true);
		renderHeader(splitInSpace, [project1, project2], vi.fn(), [makeBreadcrumbTask()]);
		const crumb = await screen.findByTestId("breadcrumb-space");
		expect(crumb.querySelector(".streamer-private")).not.toBeNull();
	});

	// p2 belongs to sp_ai alone: one destination, so there is nothing to ask.
	it("goes straight there when the project has exactly one space", async () => {
		withSpaces();
		const navigate = vi.fn();
		renderHeader({ screen: "project", projectId: "p2" }, [project1, project2], navigate);
		const user = userEvent.setup();
		await user.click(await screen.findByTestId("space-zoom-out"));
		expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "p2", spaceId: "sp_ai" });
		expect(screen.queryByText("Which space?")).toBeNull();
	});

	it("still asks when the route names no space", async () => {
		withSpaces();
		renderHeader({ screen: "project", projectId: "p1" }, [project1, project2]);
		const user = userEvent.setup();
		await user.click(await screen.findByTestId("space-zoom-out"));
		expect(await screen.findByText("Which space?")).toBeInTheDocument();
	});

	it("marks every copy when the route names no space, having no basis to choose", async () => {
		withSpaces();
		renderHeader({ screen: "project", projectId: "p1" }, [project1, project2]);
		const user = userEvent.setup();
		await user.click(getChevronButton());
		const menu = await screen.findByRole("menu");
		const rows = within(menu).getAllByRole("button").filter((b) => b.textContent?.includes("Project Alpha"));
		expect(rows.filter((b) => b.className.includes("text-accent")).length).toBe(rows.length);
	});

});
