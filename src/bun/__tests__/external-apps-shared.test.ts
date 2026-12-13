import { describe, expect, it } from "vitest";
import { MAX_EXTERNAL_APPS, externalAppProblem, launchableExternalApps } from "../../shared/external-apps";

describe("externalAppProblem", () => {
	it("accepts a plain app name", () => {
		expect(externalAppProblem({ id: "fork", name: "Fork", macAppName: "Sublime Merge" })).toBeNull();
	});

	it.each([
		["a path", { id: "x", name: "X", macAppName: "/Applications/X.app" }],
		["an option", { id: "x", name: "X", macAppName: " -a" }],
		["a built-in id", { id: "vscode", name: "X", macAppName: "X" }],
		["an empty id", { id: "", name: "X", macAppName: "X" }],
		["a blank name", { id: "x", name: " ", macAppName: "X" }],
		["an overlong app name", { id: "x", name: "X", macAppName: "X".repeat(129) }],
		["a newline", { id: "x", name: "X", macAppName: "X\nY" }],
		["a newline in the id", { id: "x\ny", name: "X", macAppName: "X" }],
		["an overlong id", { id: "x".repeat(129), name: "X", macAppName: "X" }],
		["a newline in the name", { id: "x", name: "X\nY", macAppName: "X" }],
		["not an object", "X"],
		["null", null],
	])("refuses %s", (_what, app) => {
		expect(externalAppProblem(app)).not.toBeNull();
	});
});

describe("launchableExternalApps", () => {
	it("keeps the first of each id, strips extra fields and caps the list", () => {
		const many = Array.from({ length: MAX_EXTERNAL_APPS + 5 }, (_, i) => ({ id: `a${i}`, name: "A", macAppName: "A", extra: 1 }));
		const kept = launchableExternalApps([{ id: "a0", name: "First", macAppName: "First" }, ...many]);
		expect(kept).toHaveLength(MAX_EXTERNAL_APPS);
		expect(kept[0]).toEqual({ id: "a0", name: "First", macAppName: "First" });
		expect(new Set(kept.map((app) => app.id)).size).toBe(kept.length);
	});

	it("yields nothing for a value that is not a list", () => {
		expect(launchableExternalApps({ id: "x" })).toEqual([]);
		expect(launchableExternalApps(undefined)).toEqual([]);
	});
});
