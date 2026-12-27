/**
 * First run — what a brand-new install actually shows.
 *
 * Every assertion here was written against a real virgin `DEV3_HOME` driven in a
 * browser, so the cases are the ones that happen rather than the ones that read
 * plausibly. The load-bearing surprise: a new install is NEVER at zero projects
 * (the builtin Operations board is created on first boot), so the dashboard's
 * own zero-projects empty state can never render.
 */
import { render, screen, waitFor } from "@testing-library/react";
import ActivityOverview from "../ActivityOverview";
import { I18nProvider } from "../../i18n";
import { api } from "../../rpc";
import type { HarnessReadinessReport, Project } from "../../../shared/types";
import type { Route } from "../../state";

vi.mock("../../rpc", () => ({
	isElectrobun: false,
	getRoundTripProbe: () => null,
	api: {
		request: {
			getAllProjectTasks: vi.fn().mockResolvedValue([]),
			createSandboxProject: vi.fn().mockResolvedValue({ ok: true, project: { id: "sandbox", name: "Sandbox", path: "/tmp/sandbox", sandbox: true } }),
			checkHarnessReadiness: vi.fn().mockResolvedValue({ harnesses: [], usable: ["builtin-claude"], noneInstalled: false }),
			getSpaces: vi.fn().mockResolvedValue({ version: 1, spaces: [], order: [] }),
			reorderSpaces: vi.fn(),
			reorderSpaceProjects: vi.fn(),
			openFolder: vi.fn(),
			moveTask: vi.fn(),
			deleteTask: vi.fn(),
			getSystemMemory: vi.fn().mockResolvedValue(null),
			getSystemLoad: vi.fn().mockResolvedValue(null),
			getTmuxServerNotice: vi.fn().mockResolvedValue({ versionSkew: null }),
			getProjectTerminalState: vi.fn().mockResolvedValue({ running: false, busyCommands: [] }),
			isProjectTerminalRunning: vi.fn().mockResolvedValue(false),
			getTasks: vi.fn().mockResolvedValue([]),
			saveLastRoute: vi.fn(),
			getProjectCurrentBranch: vi.fn().mockResolvedValue({ branch: "main", isBaseBranch: true, isDirty: false, behindOrigin: 0 }),
			getPreventSleepState: vi.fn().mockResolvedValue({ enabled: false, available: false, forcedByRemote: false }),
			getAgentRateLimits: vi.fn().mockResolvedValue({ generatedAt: 0, snapshots: [] }),
			listAgentAccounts: vi.fn().mockResolvedValue({
				claude: { accounts: [], activeId: null, systemConfigDir: "/home/me/.claude", systemIdentity: null },
				codex: { accounts: [], activeId: null, currentIdentity: null },
			}),
		},
	},
}));
vi.mock("../../analytics", () => ({ trackEvent: vi.fn(), agentNameFromId: vi.fn(() => "unknown") }));
vi.mock("../../toast", () => ({
	toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
	// No ToastHost here, so the header's update prompt has no slot to portal into.
	usePinnedToastSlot: () => null,
}));
vi.mock("../../utils/moveTaskToStatus", () => ({ moveTaskToStatus: vi.fn(async () => true) }));
vi.mock("../../utils/confirmTaskCompletion", () => ({ confirmTaskCompletion: vi.fn().mockResolvedValue(true) }));
vi.mock("../../utils/ansi-to-html", () => ({ ansiToHtml: vi.fn((s: string) => s) }));
vi.mock("../TaskDetailModal", () => ({ default: () => null }));
vi.mock("../LabelPicker", () => ({ default: () => null, LabelPickerPanel: () => null }));

// happy-dom defaults to 1024px, which trips both the compact-column mode and the
// header's compact breakpoint and hides the chrome these tests assert on.
beforeEach(() => {
	Object.defineProperty(window, "innerWidth", { writable: true, configurable: true, value: 1920 });
	Object.defineProperty(window, "matchMedia", {
		writable: true,
		configurable: true,
		value: vi.fn((query: string) => {
			const m = query.match(/max-width:\s*(\d+)/);
			return {
				matches: m ? 1920 <= Number(m[1]) : false,
				media: query,
				addEventListener: vi.fn(),
				removeEventListener: vi.fn(),
				addListener: vi.fn(),
				removeListener: vi.fn(),
				dispatchEvent: vi.fn(),
			};
		}),
	});
});

const gitProject: Project = {
	id: "p1",
	name: "hello-world",
	path: "/tmp/hello-world",
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "2025-01-01T00:00:00Z",
};

/** What first boot actually writes into `virtual-projects.json`. */
const operations: Project = {
	...gitProject,
	id: "ops",
	name: "Operations",
	path: "",
	kind: "virtual",
	builtin: true,
};

function renderOverview(projects: Project[], spies: { navigate?: (route: Route) => void; dispatch?: (action: any) => void } = {}) {
	return render(
		<I18nProvider>
			<ActivityOverview
				projects={projects}
				navigate={spies.navigate ?? vi.fn()}
				dispatch={spies.dispatch ?? vi.fn()}
				bellCounts={new Map()}
				onRemoveProject={vi.fn()}
				onOpenAddProject={vi.fn()}
				onNewSpace={vi.fn()}
			/>
		</I18nProvider>,
	);
}

describe("Dashboard on a brand-new install", () => {
	it("lands on the sandbox board once the repo exists", async () => {
		const navigate = vi.fn();
		const dispatch = vi.fn();
		renderOverview([operations], { navigate, dispatch });
		(await screen.findByTestId("dashboard-first-run-sandbox")).click();
		await waitFor(() => expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "sandbox" }));
		// Without this the new board is unreachable until the next full reload.
		expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "addProject" }));
	});
});

/**
 * The nuance that would have made the sandbox worse than nothing: no agent CLI
 * configured. The task would be created, launched, and die on a login prompt, and
 * the newcomer's first minute would end in a dead task they cannot diagnose.
 */
describe("The sandbox is gated on a usable agent", () => {
	function harness(report: HarnessReadinessReport) {
		vi.mocked(api.request.checkHarnessReadiness).mockResolvedValue(report);
	}

	afterEach(() => {
		harness({ harnesses: [], usable: ["builtin-claude"], noneInstalled: false });
	});

	it("sends the user to Settings instead of creating a repo they cannot use", async () => {
		harness({ harnesses: [], usable: [], noneInstalled: true });
		vi.mocked(api.request.createSandboxProject).mockClear();
		const navigate = vi.fn();
		renderOverview([operations], { navigate });
		const button = await screen.findByTestId("dashboard-first-run-sandbox");
		await waitFor(() => expect(button.textContent).toContain("Connect an agent first"));
		button.click();
		expect(navigate).toHaveBeenCalledWith({ screen: "settings", section: "accounts" });
		expect(vi.mocked(api.request.createSandboxProject)).not.toHaveBeenCalled();
	});
});

