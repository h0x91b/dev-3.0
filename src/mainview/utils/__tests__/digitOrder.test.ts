import { digitTargets, resolveDigitPins, type DigitSlot, mixedEntryId, resolveMixedOrder } from "../digitOrder";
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

const fileOf = (spaces: Space[], mixedOrder?: string[]): SpacesFile => ({
	version: 1,
	spaces,
	order: spaces.map((s) => s.id),
	...(mixedOrder ? { mixedOrder } : {}),
});

const ids = (entries: DigitSlot[]) => entries.map((entry) => (entry ? mixedEntryId(entry) : null));

// The real board: one space "hands.ru" holding five of the nine projects.
const names = ["chisim", "polymarket", "bus", "pollex", "Nerd-Dictum", "voxscript", "ds_api", "dev-3.0", "aux"];
const board = names.map((n) => proj(n));
const hands = sp("hands.ru", ["bus", "pollex", "voxscript", "ds_api", "aux"]);

describe("resolveMixedOrder", () => {
	it("derives the order: a space takes the slot of its first member", () => {
		expect(ids(resolveMixedOrder(board, fileOf([hands])))).toEqual([
			"chisim",
			"polymarket",
			"hands.ru",
			"Nerd-Dictum",
			"dev-3.0",
		]);
	});

	it("puts a project added after the reorder at the end, shifting no other digit", () => {
		const file = fileOf([hands], ["dev-3.0", "chisim", "polymarket", "hands.ru", "Nerd-Dictum"]);
		const withFresh = [...board, proj("fresh")];
		expect(ids(resolveMixedOrder(withFresh, file))).toEqual(["dev-3.0", "chisim", "polymarket", "hands.ru", "Nerd-Dictum", "fresh"]);
	});

	it("skips stale ids: a deleted project, a deleted space, an unknown id", () => {
		const gone = sp("sp_gone", ["chisim"], { deleted: true });
		const projects = board.map((p) => (p.id === "polymarket" ? { ...p, deleted: true } : p));
		const file = fileOf([hands, gone], ["sp_gone", "polymarket", "ghost", "dev-3.0"]);
		// chisim was freed by the deleted space, so it takes that space's slot.
		expect(ids(resolveMixedOrder(projects, file))).toEqual(["chisim", "dev-3.0", "hands.ru", "Nerd-Dictum"]);
	});
});

describe("digitTargets", () => {
	it("off, no spaces: ordinary projects in board order, Operations and deleted ones excluded, capped at nine", () => {
		const ops = proj("ops", { kind: "virtual", builtin: true });
		const projects = [ops, proj("x", { deleted: true }), ...board, proj("extra")];
		const targets = digitTargets(projects, fileOf([]), false);
		expect(targets).toHaveLength(9);
		expect(targets.every((t) => t?.kind === "project")).toBe(true);
		expect(ids(targets)).toEqual(names);
	});
});

describe("digit pins", () => {
	const pinned = (slots: (string | null)[], extra: Space[] = [hands]): SpacesFile => ({ ...fileOf(extra), digitSlots: slots });

	it("a pinned slot opens its pin and the others fill from the default order, skipping it", () => {
		// Off with a space: the default is the dashboard's grouped order, the space's members first.
		expect(ids(digitTargets(board, pinned([null, "aux"]), false))).toEqual(["bus", "aux", "pollex", "voxscript", "ds_api", "chisim", "polymarket", "Nerd-Dictum", "dev-3.0"]);
	});

	it("a pin that no longer resolves (deleted project, Operations, unknown id) falls back to the default", () => {
		const projects = [proj("ops", { kind: "virtual", builtin: true }), proj("gone", { deleted: true }), proj("a"), proj("b")];
		expect(ids(digitTargets(projects, pinned(["gone", "ops", "zzz"], []), false))).toEqual(["a", "b"]);
		expect(resolveDigitPins(projects, pinned(["gone", "a"], []))).toEqual([null, { kind: "project", project: projects[2] }, null, null, null, null, null, null, null]);
	});
});

