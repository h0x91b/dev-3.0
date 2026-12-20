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

	it("names the failing test over a runner's bare verdict (go test)", () => {
		const go = "--- FAIL: TestParse (0.00s)\n    parse_test.go:12: got 1, want 2\nFAIL\nFAIL\texample.com/x\t0.002s\n";
		expect(failureExcerpt(go, 1)).toEqual(line("--- FAIL: TestParse (0.00s)"));
		const verbose = "=== RUN   TestParse\n    parse_test.go:12: got 1, want 2\n--- FAIL: TestParse (0.00s)\nFAIL\n";
		expect(failureExcerpt(verbose, 1)).toEqual(line("--- FAIL: TestParse (0.00s)"));
		const packages = "FAIL\texample.com/a\t0.010s\n--- FAIL: TestB (0.00s)\nFAIL\nFAIL\texample.com/b\t0.020s\n";
		expect(failureExcerpt(packages, 1)).toEqual(line("--- FAIL: TestB (0.00s)"));
		expect(failureExcerpt("building\nFAIL\texample.com/x [build failed]\n", 2)).toEqual(line("FAIL\texample.com/x [build failed]"));
	});

	it("takes the raised error, not a traceback header or the source line that threw", () => {
		const python = 'Traceback (most recent call last):\n  File "m.py", line 3, in <module>\n    raise ValueError("column \'owner_id\' already exists")\nValueError: column \'owner_id\' already exists\n';
		expect(failureExcerpt(python, 1)).toEqual(line("ValueError: column 'owner_id' already exists"));
		const node = '/w/a.js:1\nthrow new Error("boom")\n^\n\nError: boom\n    at Object.<anonymous> (/w/a.js:1:7)\n';
		expect(failureExcerpt(node, 1)).toEqual(line("Error: boom"));
	});

	it("never picks a line that only mentions failing or errors in passing", () => {
		expect(failureExcerpt("Checking types... no errors\nBuilding bundle...\nSegmentation fault\n", 139)).toEqual({ kind: "exit", code: 139 });
		expect(failureExcerpt("src/a.ts:4:  if (failed) retry();\n", 1)).toEqual({ kind: "exit", code: 1 });
		expect(failureExcerpt("Tests: 0 failed, 3 passed\n", 2)).toEqual({ kind: "exit", code: 2 });
		expect(failureExcerpt("EVENT: started worker\nEMAIL: queued\n", 1)).toEqual({ kind: "exit", code: 1 });
	});

	it("never takes a passing line, even one that names an error class", () => {
		expect(failureExcerpt("  ✓ throws TypeError: bad\n  × other\n", 1)).toEqual(line("  × other"));
	});

	it("leads a compiler error with its message, so a narrow row does not show only the path", () => {
		const tsc = "src/bun/worktree-cleanup-implementation.ts(118,23): error TS2345: Argument of type 'string' is not assignable.";
		expect(failureExcerpt(tsc, 2)).toEqual(line("error TS2345: Argument of type 'string' is not assignable. · worktree-cleanup-implementation.ts(118,23)"));
		expect(failureExcerpt("cc a.c\nsrc/a.c:1:1: error: unknown type name 'x'\n", 2)).toEqual(line("error: unknown type name 'x' · a.c:1:1"));
	});

	it("takes the message under a Rust panic header, and drops a Windows line ending", () => {
		expect(failureExcerpt("thread 'main' panicked at src/main.rs:2:5:\nboom\nnote: run with `RUST_BACKTRACE=1`\n", 101)).toEqual(line("boom"));
		expect(failureExcerpt("x\r\nTypeError: bad\r\n", 1)).toEqual(line("TypeError: bad"));
	});

	it("falls back to a summary that mentions failing, then to the exit code, never to pi's own exit tail", () => {
		expect(failureExcerpt("collected 4 items\n3 passed, 1 failed in 0.2s\n", 1)).toEqual(line("3 passed, 1 failed in 0.2s"));
		expect(failureExcerpt("Command exited with code 2", 2)).toEqual({ kind: "exit", code: 2 });
		expect(failureExcerpt("✓ built\n", 3)).toEqual({ kind: "exit", code: 3 });
		expect(failureExcerpt("Command exited with code 2")).toBeNull();
	});

	it("keeps the first line when nothing looks like an error and no code is known", () => {
		expect(failureExcerpt("boom")).toEqual(line("boom"));
		expect(failureExcerpt("\n  \n")).toBeNull();
		// Exit code 0 is a result that did not fail: it is never the reason (note afc3f3b2).
		expect(failureExcerpt("✓ ok\n", 0)).toBeNull();
	});
});
