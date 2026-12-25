import type { MockInstance } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import type { Context } from "cordis";
import type { Project, Task } from "../../../shared/types";
import TaskDetailModal from "../../components/TaskDetailModal";
import { I18nProvider } from "../../i18n";
import { getAppRoot } from "../../plugins/root";
import { resetPluginsForTests } from "../../plugins/runtime";
import { type TaskDetailSectionItem } from "../registry";
import { resetTaskDetailFailuresForTests } from "../TaskDetailSections";
import { installTaskDetailSectionBuiltins } from "./install-builtins";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			getTaskLineage: vi.fn(() => new Promise(() => {})),
			getEpics: vi.fn(() => new Promise(() => {})),
			getTaskTerminalBackend: vi.fn(() => new Promise(() => {})),
			getNativeTerminalAvailability: vi.fn(() => new Promise(() => {})),
		},
	},
}));
vi.mock("../../analytics", () => ({ trackEvent: vi.fn(), agentNameFromId: vi.fn(() => "unknown") }));

const project = { id: "p1", name: "P", path: "/p", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "2025-01-01T00:00:00Z" } as Project;
const task = {
	id: "t1", seq: 7, projectId: "p1", title: "Finished", description: "Finished", status: "completed", baseBranch: "main",
	worktreePath: null, branchName: "feat/x", groupId: null, variantIndex: null, agentId: null, configId: null,
	createdAt: "2025-01-01T00:00:00Z", updatedAt: "2025-01-02T00:00:00Z",
} as Task;

async function settle(): Promise<void> {
	for (let tick = 0; tick < 50; tick++) await act(async () => {});
}

function contribute(...items: TaskDetailSectionItem[]) {
	return getAppRoot().plugin({ name: "detail-probe", inject: ["taskDetailSections"], apply: (ctx: Context) => { for (const item of items) ctx.taskDetailSections.register(item); } });
}

const section = (id: string, order = 0): TaskDetailSectionItem => ({ id, region: "main", order, title: () => `Title ${id}`, component: () => <p>Body {id}</p> });
const row = (id: string): TaskDetailSectionItem => ({ id, region: "meta", label: () => `Label ${id}`, value: () => <>Value {id}</> });

function renderModal() {
	render(<I18nProvider><TaskDetailModal task={task} project={project} dispatch={vi.fn()} onClose={vi.fn()} /></I18nProvider>);
}

let errors: MockInstance<typeof console.error>;

beforeEach(async () => {
	resetPluginsForTests();
	resetTaskDetailFailuresForTests();
	errors = vi.spyOn(console, "error").mockImplementation(() => {});
	await installTaskDetailSectionBuiltins();
});

afterEach(() => vi.restoreAllMocks());

describe("taskDetailSections slot", () => {
	it("[dispose] unloading the plugin that added a section takes it out of the open view", async () => {
		const probe = contribute(section("probe:a"), row("probe:r"));
		await settle();
		renderModal();
		await settle();
		expect(screen.getByRole("region", { name: "Title probe:a" })).toHaveTextContent("Body probe:a");
		expect(screen.getByText("Label probe:r")).toBeInTheDocument();

		await act(() => probe.dispose());

		expect(screen.queryByText("Body probe:a")).toBeNull();
		expect(screen.queryByText("Label probe:r")).toBeNull();
		expect(screen.getByText("Notes")).toBeInTheDocument();
	});

	it("draws three extension rows and drops the fourth, logging it once", async () => {
		contribute(row("probe:1"), row("probe:2"), row("probe:3"), row("probe:4"));
		await settle();
		renderModal();
		await settle();
		expect(["probe:1", "probe:2", "probe:3"].map((id) => screen.getByText(`Label ${id}`))).toHaveLength(3);
		expect(screen.queryByText("Label probe:4")).toBeNull();
		expect(errors.mock.calls.filter((call) => String(call[0]).includes("probe:4"))).toHaveLength(1);
	});

	it("leaves a notice where a built-in section crashed, and the rest of the view working", async () => {
		contribute({ id: "builtin:probe.crash", region: "main", component: () => { throw new Error("boom"); } });
		await settle();
		renderModal();
		await settle();
		expect(within(screen.getByTestId("archived-task-modal")).getByRole("alert")).toHaveTextContent("This section could not be shown");
		expect(screen.getByText("Notes")).toBeInTheDocument();
	});
});
