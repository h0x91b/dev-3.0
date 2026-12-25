import { describe, expect, it } from "vitest";
import { toolSummary } from "../HarnessBlocks";
import { fixedCalls, formatDuration, toolCount } from "../tool-outcome";

describe("toolSummary for pi's search tools", () => {
	it("names the pattern and the place, not the JSON", () => {
		expect(toolSummary("grep", { pattern: "rmSync", path: "src/bun" })).toBe("rmSync  src/bun");
		expect(toolSummary("find", { pattern: "*.ts" })).toBe("*.ts");
		expect(toolSummary("ls", { path: "src/bun" })).toBe("src/bun");
		expect(toolSummary("ls", {})).toBe(".");
	});

});

const ok = (text: string, extra = {}) => ({ text, isError: false, ...extra });

describe("toolCount: what a finished call came to (parity slice 7)", () => {
	it("counts a read's lines, and says which part pi showed of a longer file", () => {
		expect(toolCount("read", { path: "a.ts" }, ok("a\nb\nc\n"))).toEqual({ kind: "count", unit: "lines", count: 3 });
		expect(toolCount("read", { path: "a.ts" }, ok("x\n… 9000 characters not shown …\ny", { lines: 184 }))).toEqual({ kind: "count", unit: "lines", count: 184 });
		expect(toolCount("read", { path: "a.ts" }, ok("a\nb\n\n[Showing lines 1-2 of 5432. Use offset=3 to continue.]"))).toEqual({ kind: "linesOf", shown: 2, total: 5432 });
		expect(toolCount("read", { path: "a.ts" }, ok("a\nb\n\n[7 more lines in file. Use offset=3 to continue.]"))).toEqual({ kind: "linesOf", shown: 2, total: 9 });
		expect(toolCount("read", { path: "a.png" }, ok("Read image file [image/png]"))).toBeNull();
	});

	it("counts grep matches without context lines, find files and ls entries, and marks a capped list", () => {
		expect(toolCount("grep", { pattern: "x" }, ok("a.ts:1: x\na.ts-2- y\nb.ts:9: x"))).toEqual({ kind: "count", unit: "matches", count: 2 });
		expect(toolCount("grep", { pattern: "x" }, ok("No matches found"))).toEqual({ kind: "none", unit: "matches" });
		expect(toolCount("grep", { pattern: "x" }, ok("a:1: x\n\n[100 matches limit reached. Use limit=200 for more, or refine pattern]"))).toEqual({ kind: "count", unit: "matches", count: 1, capped: true });
		expect(toolCount("find", { pattern: "*.ts" }, ok("a.ts\nb.ts"))).toEqual({ kind: "count", unit: "files", count: 2 });
		expect(toolCount("find", { pattern: "*.ts" }, ok("No files found matching pattern"))).toEqual({ kind: "none", unit: "files" });
		expect(toolCount("ls", { path: "." }, ok("(empty directory)"))).toEqual({ kind: "none", unit: "entries" });
		expect(toolCount("ls", { path: "." }, ok("a/\nb"))).toEqual({ kind: "count", unit: "entries", count: 2 });
	});

	it("counts a plain search command's matches, quoted pipes included, but not a reshaped one", () => {
		expect(toolCount("bash", { command: 'rg -n "rmSync|rm\\(" src/bun/worktree*' }, ok("a:1:x\nb:2:y\nc:3:z\n", { exitCode: 0 }))).toEqual({ kind: "count", unit: "matches", count: 3 });
		expect(toolCount("bash", { command: "rg -c foo" }, ok("a:3"))).toBeNull();
		expect(toolCount("bash", { command: "grep -rn foo . | head" }, ok("a:1:foo"))).toBeNull();
		expect(toolCount("bash", { command: "rg -C2 foo" }, ok("a:1:foo"))).toBeNull();
		expect(toolCount("bash", { command: "grep -v foo a.txt" }, ok("bar"))).toBeNull();
		expect(toolCount("bash", { command: "bun test" }, ok("✓ all"))).toBeNull();
	});

	it("counts a search command's output the same before and after the host clips it", () => {
		const whole = toolCount("bash", { command: "rg -n x" }, ok("a:1:x\nb:2:y\n"));
		expect(whole).toEqual({ kind: "count", unit: "matches", count: 2 });
		expect(toolCount("bash", { command: "rg -n x" }, ok("b:2:y\n", { lines: 2 }))).toEqual(whole);
		expect(toolCount("bash", { command: "rg -n x" }, ok("(no output)"))).toEqual({ kind: "none", unit: "matches" });
	});

	it("names a failed bash call's exit code, and nothing for a call that never ran", () => {
		expect(toolCount("bash", { command: "bun test" }, { text: "×\nCommand exited with code 1", isError: true, exitCode: 1 })).toEqual({ kind: "exit", code: 1 });
		expect(toolCount("read", { path: "a" }, { text: "ENOENT", isError: true })).toBeNull();
		expect(toolCount("bash", { command: "x" }, { text: "held", isError: true, notRun: true })).toBeNull();
		expect(toolCount("bash", { command: "x" }, undefined)).toBeNull();
	});
});

describe("formatDuration", () => {
	it("keeps a tenth under ten seconds, whole seconds under a minute, then minutes and seconds", () => {
		expect(formatDuration(40, "en")).toBe("0.1s");
		expect(formatDuration(6_240, "en")).toBe("6.2s");
		expect(formatDuration(21_400, "en")).toBe("21s");
		expect(formatDuration(72_000, "en")).toBe("1m 12s");
		expect(formatDuration(120_000, "en")).toBe("2m");
		expect(formatDuration(3_900_000, "en")).toBe("1h 5m");
		expect(formatDuration(7_200_000, "en")).toBe("2h");
		expect(formatDuration(3_599_400, "en")).toBe("59m 59s");
		expect(formatDuration(8_400, "en", { whole: true })).toBe("8s");
		expect(formatDuration(200, "en", { whole: true })).toBe("1s");
	});
});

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

	it("never counts a held call as the fix, and a later failure does not undo an earlier fix", () => {
		const held = { id: "h", name: "bash", args: { command: "x" }, result: { text: "", isError: true, notRun: true as const } };
		expect(fixedCalls([bash("a", "x", true), held]).size).toBe(0);
		expect([...fixedCalls([bash("a", "x", true), bash("b", "x", false), bash("c", "x", true)])]).toEqual(["a"]);
	});
});
