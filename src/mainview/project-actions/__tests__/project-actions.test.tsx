import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Fiber } from "cordis";
import ActivityOverview from "../../components/ActivityOverview";
import { I18nProvider } from "../../i18n";
import { getAppRoot } from "../../plugins/root";
import type { Project } from "../../../shared/types";
import type { Route } from "../../state";
import { getProjectActionRegistry, type ProjectActionItem } from "../registry";
import { installProjectActionBuiltins } from "./install-builtins";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			getAllProjectTasks: vi.fn(() => Promise.resolve([])),
			openFolder: vi.fn(() => Promise.resolve()),
			getSpaces: vi.fn(() => Promise.resolve({ version: 1, spaces: [], order: [] })),
			reorderSpaces: vi.fn(),
			reorderSpaceProjects: vi.fn(),
			reorderMixedOrder: vi.fn(),
			createSandboxProject: vi.fn(),
			checkHarnessReadiness: vi.fn(() => Promise.resolve({ harnesses: [], usable: ["builtin-claude"], noneInstalled: false })),
		},
	},
}));

const PROJECT = { id: "p1", name: "Real project", path: "/home/user/p1", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "2025-01-01T00:00:00Z" } as Project;
const originalInnerWidth = window.innerWidth;
const originalMatchMedia = window.matchMedia;

function setNarrow(narrow: boolean) {
	Object.defineProperty(window, "innerWidth", { configurable: true, value: narrow ? 390 : originalInnerWidth });
	Object.defineProperty(window, "matchMedia", {
		configurable: true,
		value: narrow
			? (query: string) => ({ matches: true, media: query, onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn() })
			: originalMatchMedia,
	});
}

async function renderDashboard(navigate: (route: Route) => void = vi.fn(), projects: Project[] = [PROJECT]) {
	render(
		<I18nProvider>
			<ActivityOverview projects={projects} navigate={navigate} dispatch={vi.fn()} bellCounts={new Map()} onRemoveProject={vi.fn()} onReorderProjects={vi.fn()} />
		</I18nProvider>,
	);
	await screen.findByText(projects[0].name);
	for (let tick = 0; tick < 5; tick++) await act(async () => {});
}

async function openSheet() {
	await userEvent.setup().click(screen.getByTitle("Project actions"));
	return screen.getByTestId("activity-project-action-sheet");
}

const sheetLabels = (sheet: HTMLElement) => [...sheet.querySelectorAll("button span.flex-1")].map((label) => label.textContent);

const acme = (extra: Partial<ProjectActionItem> = {}): ProjectActionItem => ({
	id: "acme:deploy",
	order: 5,
	region: "actions",
	placements: ["row", "sheet"],
	glyph: "x",
	label: () => "Deploy",
	run: vi.fn(),
	...extra,
});

async function contribute(item: ProjectActionItem, name = "acme"): Promise<Fiber> {
	const fiber = getAppRoot().plugin({ name, inject: ["projectActions"], apply: (ctx) => void ctx.projectActions.register(item) });
	await act(async () => {});
	return fiber;
}

const slotLogs = () => errors.mock.calls.map((call: unknown[]) => String(call[0])).filter((line: string) => line.startsWith("[projectActions]"));

let errors: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
	await installProjectActionBuiltins();
	errors = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	errors.mockRestore();
	setNarrow(false);
});

describe("projectActions slot", () => {
	it("runs an action with the project and closes the sheet first", async () => {
		const run = vi.fn();
		await contribute(acme({ run }));
		setNarrow(true);
		await renderDashboard();
		await userEvent.setup().click(within(await openSheet()).getByText("Deploy"));
		expect(screen.queryByTestId("activity-project-action-sheet")).toBeNull();
		expect(run).toHaveBeenCalledWith(expect.objectContaining({ project: PROJECT, placement: "sheet" }));
	});

	it("drops a throwing or malformed item, keeps dev3's, and logs each once", async () => {
		await contribute(acme({ id: "acme:when", when: () => { throw new Error("when boom"); } }), "when");
		await contribute(acme({ id: "acme:glyph", glyph: { not: "a glyph" } as never }), "glyph");
		await contribute(acme({ id: "acme:placements", placements: "sheet" as never }), "placements");
		setNarrow(true);
		await renderDashboard();
		const user = userEvent.setup();
		for (let i = 0; i < 2; i++) {
			const sheet = await openSheet();
			expect(sheetLabels(sheet)).toContain("Project settings");
			expect(sheetLabels(sheet)).not.toContain("Deploy");
			await user.click(within(sheet).getByText("Open board"));
		}
		expect(slotLogs().sort()).toEqual([
			'[projectActions] "acme:glyph" failed to resolve',
			'[projectActions] "acme:placements" failed to resolve',
			'[projectActions] "acme:when" failed to resolve',
		]);
	});

	it("[dispose] drops a plugin's action from the open sheet when the plugin unloads, keeping dev3's", async () => {
		const fiber = await contribute(acme());
		setNarrow(true);
		await renderDashboard();
		const sheet = await openSheet();
		expect(within(sheet).getByText("Deploy")).toBeInTheDocument();
		await act(async () => {
			await fiber.dispose();
		});
		expect(getProjectActionRegistry().get("acme:deploy")).toBeUndefined();
		expect(within(sheet).queryByText("Deploy")).toBeNull();
		expect(within(sheet).getByText("Remove")).toBeInTheDocument();
	});
});
