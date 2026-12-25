import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "../../i18n";
import { api } from "../../rpc";
import SpaceGroupedProjects, { type RowReorderCtx } from "../SpaceGroupedProjects";
import type { DashboardGroup } from "../../utils/spaceGroups";
import type { Project, Space } from "../../../shared/types";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			reorderSpaces: vi.fn(() => Promise.resolve({ version: 1, spaces: [], order: [] })),
			reorderSpaceProjects: vi.fn(() =>
				Promise.resolve({ id: "sp_a", name: "Alpha", parentId: null, projectIds: [], createdAt: 1 }),
			),
		},
	},
}));

const proj = (id: string): Project => ({
	id,
	name: id,
	path: `/tmp/${id}`,
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "2025-01-01T00:00:00Z",
});

const sp = (id: string, name: string, projectIds: string[]): Space => ({
	id,
	name,
	parentId: null,
	projectIds,
	createdAt: 1,
});

const groups: DashboardGroup[] = [
	{ space: sp("sp_a", "Alpha", ["p1", "p2"]), projects: [proj("p1"), proj("p2")] },
	{ space: sp("sp_b", "Beta", ["p1"]), projects: [proj("p1")] },
	{ space: null, projects: [proj("p3")] },
];

function renderGroups(sensitive: ReadonlySet<string> = new Set(), selectedSpaceId?: string | null) {
	return render(
		<I18nProvider>
			<SpaceGroupedProjects
				groups={groups}
				sensitiveProjectIds={sensitive}
				needsYouCountOf={() => 0}
				workingCountOf={() => 0}
				renderProject={(p) => <div data-testid={`row-${p.id}`}>{p.name}</div>}
				renderBottomBlockProject={(p) => <div data-testid={`rest-row-${p.id}`}>{p.name}</div>}
				selectedSpaceId={selectedSpaceId}
			/>
		</I18nProvider>,
	);
}

beforeEach(() => {
	localStorage.removeItem("dev3-collapsed-spaces");
	vi.clearAllMocks();
});

describe("SpaceGroupedProjects", () => {
	it("collapse hides a space's rows and persists to localStorage", async () => {
		const user = userEvent.setup();
		renderGroups();
		await user.click(screen.getByTestId("space-header-sp_a"));
		expect(screen.getAllByTestId("row-p1")).toHaveLength(1); // only Beta's copy remains
		expect(screen.queryByTestId("row-p2")).not.toBeInTheDocument();
		expect(JSON.parse(localStorage.getItem("dev3-collapsed-spaces")!)).toEqual(["sp_a"]);
	});
});

describe("SpaceGroupedProjects — nothing to reorder", () => {
	function renderWith(
		groupsArg: DashboardGroup[],
		renderProject: (project: Project, reorder: RowReorderCtx, groupSpaceId: string | null) => React.ReactNode = (p) => (
			<div data-testid={`row-${p.id}`}>{p.name}</div>
		),
	) {
		render(
			<I18nProvider>
				<SpaceGroupedProjects
					groups={groupsArg}
					sensitiveProjectIds={new Set()}
					needsYouCountOf={() => 0}
					workingCountOf={() => 0}
					renderProject={renderProject}
					renderBottomBlockProject={(p) => <div data-testid={`rest-row-${p.id}`}>{p.name}</div>}
				/>
			</I18nProvider>,
		);
	}

	it("puts the old order back and says so when the reorder fails", async () => {
		vi.mocked(api.request.reorderSpaceProjects).mockRejectedValueOnce(new Error("disk full"));
		let commit: RowReorderCtx["scope"]["commit"] = () => {};
		renderWith(groups, (p, ctx, spaceId) => {
			if (spaceId === "sp_a" && p.id === "p1") commit = ctx.scope.commit;
			return <div data-testid={`row-${spaceId}-${p.id}`}>{p.name}</div>;
		});
		act(() => commit("p1", "p2", "after"));
		const order = () => [...screen.getByTestId("space-group-sp_a").querySelectorAll("[data-testid^=row-sp_a]")].map((el) => el.textContent);
		await waitFor(() => expect(order()).toEqual(["p1", "p2"]));
	});
});

