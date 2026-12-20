import { describe, expect, it } from "vitest";
import { failureExcerpt } from "../failure-excerpt";

const line = (text: string) => ({ kind: "line", text });

describe("failureExcerpt: the one line a folded failed call shows (parity slice 5)", () => {
	it("skips a runner's passing lines and takes the failing test, not the first thing printed", () => {
		const vitest = [
			" ✓ removes the worktree on macOS (208 ms)",
			" × removes the worktree on Windows (5012 ms)",
			"   → EBUSY: resource busy or locked, rmdir 'C:\\w\\task'",
			" Tests  1 failed | 1 passed (2)",
			"",
			"Command exited with code 1",
		].join("\n");
		expect(failureExcerpt(vitest, 1)).toEqual(line(" × removes the worktree on Windows (5012 ms)"));
		expect(failureExcerpt("PASS src/a.test.ts\nFAIL src/b.test.ts\n", 1)).toEqual(line("FAIL src/b.test.ts"));
	});

	it("takes an error class, an errno or a compiler error over the lines before it", () => {
		expect(failureExcerpt("\nENOENT: no such file or directory, open 'a.ts'\n    at read")).toEqual(line("ENOENT: no such file or directory, open 'a.ts'"));
		expect(failureExcerpt("Running…\nTypeError: x is not a function\n    at f (a.js:1:1)")).toEqual(line("TypeError: x is not a function"));
		expect(failureExcerpt("Compiling dev3 v1.0\nerror[E0308]: mismatched types\n", 101)).toEqual(line("error[E0308]: mismatched types"));
		expect(failureExcerpt("Cloning into 'x'...\nfatal: repository 'x' not found\n", 128)).toEqual(line("fatal: repository 'x' not found"));
	});

	it("falls back to a summary that mentions failing, then to the exit code, never to pi's own exit tail", () => {
		expect(failureExcerpt("collected 4 items\n3 passed, 1 failed in 0.2s\n", 1)).toEqual(line("3 passed, 1 failed in 0.2s"));
		expect(failureExcerpt("Command exited with code 2", 2)).toEqual({ kind: "exit", code: 2 });
		expect(failureExcerpt("✓ built\n", 3)).toEqual({ kind: "exit", code: 3 });
	});

	it("keeps the first line when nothing looks like an error and no code is known", () => {
		expect(failureExcerpt("boom")).toEqual(line("boom"));
		expect(failureExcerpt("\n  \n")).toBeNull();
		// Exit code 0 is a result that did not fail: it is never the reason (note afc3f3b2).
		expect(failureExcerpt("✓ ok\n", 0)).toBeNull();
	});
});
