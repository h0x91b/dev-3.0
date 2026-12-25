import { describe, expect, it } from "vitest";
import { fixedCalls } from "../tool-outcome";

describe("fixedCalls: a failed call a later call of the same turn redid", () => {
	const bash = (id: string, command: string, isError: boolean) => ({ id, name: "bash", args: { command }, result: { text: "", isError } });
	it("pairs a failure with a later success of the same command or file, within the turn only", () => {
		const fixed = fixedCalls([
			bash("a", "bun test", true),
			{ id: "b", name: "edit", args: { path: "x.ts" }, result: { text: "", isError: true } },
			{ id: "c", name: "write", args: { path: "x.ts" }, result: { text: "", isError: false } },
			bash("d", "bun test", false),
			bash("e", "bun lint", true),
			null,
			bash("f", "bun lint", false),
		]);
		expect([...fixed].sort()).toEqual(["a", "b"]);
	});
});
