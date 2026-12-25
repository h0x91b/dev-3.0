import { describe, expect, it } from "vitest";
import { externalAppProblem } from "../../shared/external-apps";

describe("externalAppProblem", () => {
	it.each([
		["a path", { id: "x", name: "X", macAppName: "/Applications/X.app" }],
		["an option", { id: "x", name: "X", macAppName: " -a" }],
		["a newline", { id: "x", name: "X", macAppName: "X\nY" }],
	])("refuses %s", (_what, app) => {
		expect(externalAppProblem(app)).not.toBeNull();
	});
});

