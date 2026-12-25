import { filterDashboardGroups, groupProjectsForDashboard, groupProjectsForSwitcher } from "../spaceGroups";
import type { Project, Space, SpacesFile } from "../../../shared/types";

const proj = (id: string, over?: Partial<Project>): Project => ({
	id,
	name: id,
	path: `/tmp/${id}`,
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "2025-01-01T00:00:00Z",
	...over,
});

const sp = (id: string, projectIds: string[], over?: Partial<Space>): Space => ({
	id,
	name: id,
	parentId: null,
	projectIds,
	createdAt: 1,
	...over,
});

const fileOf = (spaces: Space[], order?: string[]): SpacesFile => ({
	version: 1,
	spaces,
	order: order ?? spaces.map((s) => s.id),
});

describe("groupProjectsForDashboard", () => {
	it("orders groups by the order array and projects by each space's projectIds", () => {
		const projects = [proj("a"), proj("b"), proj("c")];
		const file = fileOf([sp("sp_1", ["b", "a"]), sp("sp_2", ["c"])], ["sp_2", "sp_1"]);
		const groups = groupProjectsForDashboard(projects, file)!;
		expect(groups.map((g) => g.space?.id ?? "rest")).toEqual(["sp_2", "sp_1", "rest"]);
		expect(groups[1].projects.map((p) => p.id)).toEqual(["b", "a"]);
	});

	it("keeps the builtin Ops project out of every group including the bottom block", () => {
		const ops = proj("ops", { kind: "virtual", builtin: true });
		const projects = [ops, proj("a"), proj("b")];
		const file = fileOf([sp("sp_1", ["a"])]);
		const groups = groupProjectsForDashboard(projects, file)!;
		for (const g of groups) {
			expect(g.projects.some((p) => p.id === "ops")).toBe(false);
		}
	});
});

describe("filterDashboardGroups", () => {
	const projects = [proj("a"), proj("b"), proj("loose")];
	const spaces = [sp("sp_1", ["a"]), sp("sp_2", ["a", "b"])];
	const groups = () => groupProjectsForDashboard(projects, fileOf(spaces));

	it("filters rows by project name and drops groups left empty", () => {
		const out = filterDashboardGroups(groups(), { selectedSpaceId: null, query: "loose", spaces })!;
		expect(out).toHaveLength(1);
		expect(out[0].space).toBeNull();
	});
});

describe("groupProjectsForSwitcher", () => {
	const projects = [proj("a"), proj("b"), proj("c"), proj("loose")];

	it("hoists every space holding the current project, keeping their relative order", () => {
		const file = fileOf([sp("sp_1", ["a"]), sp("sp_2", ["b", "c"]), sp("sp_3", ["c", "b"])]);
		const out = groupProjectsForSwitcher(projects, file, "b")!;
		expect(out.map((g) => g.space?.id ?? "home")).toEqual(["sp_2", "sp_3", "sp_1", "home"]);
	});
});
