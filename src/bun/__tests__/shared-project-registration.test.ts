import { describe, expect, it } from "vitest";
import type { Space, SpacesFile } from "../../shared/types";
import { cloneDirNameProblem, resolveSpaceRef } from "../../shared/project-registration";

function space(id: string, name: string, projectIds: string[], extra: Partial<Space> = {}): Space {
	return { id, name, parentId: null, projectIds, createdAt: 1, ...extra };
}

const WORK = space("sp_11111111-aaaa-bbbb-cccc-000000000001", "Work / Side", ["p1", "p2"]);
const PERSONAL = space("sp_22222222-aaaa-bbbb-cccc-000000000002", "Personal", ["p2"]);
const GONE = space("sp_33333333-aaaa-bbbb-cccc-000000000003", "Archive", ["p1"], { deleted: true });
const FILE: SpacesFile = { version: 1, spaces: [WORK, PERSONAL, GONE], order: [PERSONAL.id, WORK.id] };

describe("cloneDirNameProblem", () => {
	it("accepts a plain folder name and refuses URLs and unsafe names", () => {
		expect(cloneDirNameProblem("notes-app")).toBeNull();
		expect(cloneDirNameProblem("my repo")).toBeNull();
		// The shape that produced a project at `<base>/https://host/group/repo`.
		expect(cloneDirNameProblem("https://example.com/group/notes-app")).toMatch(/is a URL/);
		for (const name of ["", "  ", ".", "..", "group/repo", "group\\repo", "bad\u0000name"]) {
			expect(cloneDirNameProblem(name), JSON.stringify(name)).not.toBeNull();
		}
	});
});

describe("resolveSpaceRef", () => {
	it("never matches a deleted space, a substring, or an id prefix too short to be safe", () => {
		expect(resolveSpaceRef(FILE.spaces, "Archive")).toEqual({ ok: false, reason: "not-found", candidates: [] });
		expect(resolveSpaceRef(FILE.spaces, GONE.id).ok).toBe(false);
		expect(resolveSpaceRef(FILE.spaces, "WORK").ok).toBe(false);
		expect(resolveSpaceRef(FILE.spaces, "sp_1111").ok).toBe(false);
	});

	it("reports a name two spaces share as ambiguous", () => {
		const twin = space("sp_44444444-aaaa-bbbb-cccc-000000000004", "personal", ["p3"]);
		const result = resolveSpaceRef([...FILE.spaces, twin], "Personal");
		expect(result).toEqual({ ok: false, reason: "ambiguous", candidates: [PERSONAL, twin] });
	});
});

