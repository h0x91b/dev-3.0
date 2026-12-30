import { render, screen, act, fireEvent, within } from "@testing-library/react";
import { setHeartbeatClientId } from "../../heartbeat-client";
import userEvent from "@testing-library/user-event";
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
			getRestartCommands: vi.fn().mockResolvedValue({ commands: [], services: [] }),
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
import { _resetUnsavedInput, countAttachingTo, noteDraftProject } from "../../harness/unsent-drafts";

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

	describe("project switcher search", () => {
		const project4: Project = { ...project2, id: "p4", name: "Project Delta" };

		async function openSwitcher() {
			const user = userEvent.setup();
			const navigate = vi.fn();
			renderHeader({ screen: "project", projectId: "p1" }, [project1, project2, project4], navigate);
			await user.click(getChevronButton());
			const menu = await screen.findByRole("menu");
			return { user, menu, navigate };
		}


		it("opens the highlighted match on Enter", async () => {
			const { user, navigate } = await openSwitcher();
			const input = screen.getByTestId("project-switcher-search");
			await user.type(input, "beta");
			await user.type(input, "{Enter}");
			expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "p2" });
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
	});
});

describe("GlobalHeader — breadcrumb inline rename", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getTasks.mockResolvedValue([]);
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
		const waitState = (working: number): RestartWaitState => ({ phase: "waiting", working, chats: [], other: 0, starting: 0, paused: [], turnsWait: false, automatic: false, forCommands: false, commands: 0, gaveWay: null, typing: false, drafts: 0, source: "update", since: 1, failure: null });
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
			expect(chip()).toBeEnabled();
			expect(chip()).toHaveAttribute("aria-busy", "true");
			expect(chip()).toHaveTextContent("Waiting for 2 chats");
			expect(screen.queryByTestId("update-prompt-pinned")).not.toBeInTheDocument();

			pushWait(waitState(1));
			expect(chip()).toHaveTextContent("Waiting for 1 chat");

			act(() => { fireEvent.click(chip()); });
			expect(screen.queryByText("Restart to Update")).not.toBeInTheDocument();
			await act(async () => { fireEvent.click(screen.getByTestId("update-cancel-restart")); await vi.advanceTimersByTimeAsync(0); });
			expect(mockedApi.request.cancelPendingRestart).toHaveBeenCalledTimes(1);
			expect(toast.info).toHaveBeenCalledWith("Restart cancelled. The update stays ready.", { source: "update" });

			pushWait({ phase: "idle", working: 1, chats: [], other: 0, starting: 0, paused: [], turnsWait: false, automatic: false, forCommands: false, commands: 0, gaveWay: null, typing: false, drafts: 0, source: null, since: null, failure: null });
			expect(chip()).toHaveTextContent("Update");
			expect(mockedApi.request.applyUpdate).toHaveBeenCalledTimes(1);
		});

		it("names the commands a restart would cut off before it does anything, and cuts off only those", async () => {
			const build = { id: "c1", name: "Build the image", projectId: "p1", taskId: "t1", chatId: null, elapsedMs: 40 * 60_000 };
			mockedApi.request.getRestartCommands.mockResolvedValue({ commands: [build], services: [{ ...build, id: "s1", name: "Dev server" }] });
			mockedApi.request.applyUpdate.mockResolvedValue({ restarting: false, waiting: 1, commands: 1 });
			renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" });
			await act(async () => { await vi.advanceTimersByTimeAsync(0); });
			const ask = async () => {
				await act(async () => { fireEvent.click(screen.getByText(/^Restart to Update/)); await vi.advanceTimersByTimeAsync(0); });
			};
			await ask();
			expect(screen.getByTestId("cut-commands")).toHaveTextContent("Build the image");
			// The countdown is off while the question stands.
			await act(async () => { await vi.advanceTimersByTimeAsync(400_000); });
			expect(mockedApi.request.applyUpdate).not.toHaveBeenCalled();
			await act(async () => { fireEvent.click(screen.getByTestId("restart-when-done")); await vi.advanceTimersByTimeAsync(0); });
			act(() => { fireEvent.click(chip()); });
			await ask();
			await act(async () => { fireEvent.click(screen.getByTestId("restart-now")); await vi.advanceTimersByTimeAsync(0); });
			expect(mockedApi.request.applyUpdate.mock.calls).toEqual([[{ automatic: false }], [{ cutCommands: ["c1"] }]]);
			mockedApi.request.getRestartCommands.mockResolvedValue({ commands: [], services: [] });
		});

		it("lets a person take over an automatic restart that waits", async () => {
			renderHeader({ screen: "dashboard" }, [project1], vi.fn(), [], { updateVersion: "1.2.3" });
			mockedApi.request.applyUpdate.mockResolvedValue({ restarting: false, waiting: 2 });
			await act(async () => { await vi.advanceTimersByTimeAsync(0); });
			pushWait({ ...waitState(2), automatic: true, source: "update-auto" });
			act(() => { fireEvent.click(chip()); });
			await act(async () => { fireEvent.click(screen.getByTestId("update-restart-now")); await vi.advanceTimersByTimeAsync(0); });
			expect(mockedApi.request.applyUpdate.mock.calls).toEqual([[{ automatic: false }]]);
			pushWait(waitState(2));
			act(() => { fireEvent.click(chip()); });
			expect(screen.queryByTestId("update-restart-now")).not.toBeInTheDocument();
			expect(screen.getByTestId("update-cancel-restart")).toBeEnabled();
		});

		describe("unsent chat drafts", () => {
			const draftWait = (drafts: number): RestartWaitState => ({ phase: "waiting", working: 0, chats: [], other: 0, starting: 0, paused: [], turnsWait: false, automatic: false, forCommands: false, commands: 0, gaveWay: null, typing: false, drafts, source: "update", since: 1, failure: null });
			beforeEach(() => {
				countAttachingTo("t1", 1);
				noteDraftProject("t1", "p1");
				vi.mocked(confirm).mockReset();
			});
			afterEach(() => _resetUnsavedInput());

			it("says unsent text holds it, lists where in this window, opens the chat, and restarts anyway only after the user agrees", async () => {
				const navigate = vi.fn();
				renderHeader({ screen: "dashboard" }, [project1], navigate, [{ id: "t1", seq: 1, projectId: "p1", title: "Fix login", status: "in-progress" } as Task], { updateVersion: "1.2.3" });
				await act(async () => { await vi.advanceTimersByTimeAsync(0); });
				pushWait(draftWait(2));
				expect(chip()).toHaveTextContent("Waiting for unsaved text");

				act(() => { fireEvent.click(chip()); });
				act(() => { fireEvent.click(screen.getByTestId("update-blockers-toggle")); });
				const rows = within(screen.getByTestId("update-blockers"));
				expect(rows.getByRole("button", { name: /Fix login.*Attachment not saved/ })).toBeInTheDocument();
				expect(screen.getByTestId("update-cancel-restart")).toBeEnabled();

				vi.mocked(confirm).mockResolvedValueOnce(false);
				await act(async () => { fireEvent.click(screen.getByTestId("update-restart-anyway")); await vi.advanceTimersByTimeAsync(0); });
				expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "Restart and lose unsaved text?", danger: true, focusCancel: true, cancelLabel: "Keep Waiting" }));
				expect(mockedApi.request.discardDraftsAndRestart).not.toHaveBeenCalled();

				vi.mocked(confirm).mockResolvedValueOnce(true);
				setHeartbeatClientId("win-a");
				await act(async () => { fireEvent.click(screen.getByTestId("update-restart-anyway")); await vi.advanceTimersByTimeAsync(0); });
				expect(mockedApi.request.discardDraftsAndRestart).toHaveBeenCalledOnce();
				expect(mockedApi.request.discardDraftsAndRestart).toHaveBeenCalledWith({ clientId: "win-a" });
				setHeartbeatClientId(null);

				act(() => { fireEvent.click(rows.getByRole("button", { name: /Attachment not saved/ })); });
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
		});
	});

	describe("install state on the Update chip", () => {
		const chip = () => screen.getByTestId("update-chip");

		/** Restart from the chip's popover, so the pinned toast stays open underneath. */
		async function restartFromPopover() {
			mockedApi.request.applyUpdate.mockReturnValue(new Promise(() => {}));
			await act(async () => { await vi.advanceTimersByTimeAsync(0); });
			act(() => { fireEvent.click(chip()); });
			act(() => { fireEvent.click(screen.getByText("Restart to Update")); });
			await act(async () => { await vi.advanceTimersByTimeAsync(0); });
		}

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

		it("restarts 30 s after the last input, not before", async () => {
			countdownAt12();
			type();
			await act(async () => { await vi.advanceTimersByTimeAsync(28_000); });
			expect(mockedApi.request.applyUpdate).not.toHaveBeenCalled();
			await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
			expect(mockedApi.request.applyUpdate).toHaveBeenCalledTimes(1);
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
});

describe("GlobalHeader — back/forward navigation", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getTasks.mockResolvedValue([]);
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

