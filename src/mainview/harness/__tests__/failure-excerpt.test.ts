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
		expect(failureExcerpt("Checking types... no errors\nBuilding bundle...\nSegmentation fault\n", 139)).toEqual(line("Segmentation fault"));
		expect(failureExcerpt("Tests: 0 failed, 3 passed\nwrote coverage/index.html\n", 2)).toEqual(line("wrote coverage/index.html"));
		expect(failureExcerpt("EVENT: started worker\nconnection reset by peer\n", 1)).toEqual(line("connection reset by peer"));
		expect(failureExcerpt("status: ok\nerror: null\nlevel=info error: x\nworker exited\n", 1)).toEqual(line("worker exited"));
	});

	it("shows a one-line reason, the last thing a dying program printed, before ever falling back to exit N (review 2714 D1)", () => {
		const cases: [string, number, string][] = [
			["cat: x.txt: No such file or directory", 1, "cat: x.txt: No such file or directory"],
			["bash: foo: command not found", 127, "bash: foo: command not found"],
			["mkdir: /x: Permission denied", 1, "mkdir: /x: Permission denied"],
			["  % Total    % Received\ncurl: (7) Failed to connect to localhost port 9 after 0 ms", 7, "curl: (7) Failed to connect to localhost port 9 after 0 ms"],
			["npm error code E404\nnpm error 404 Not Found - GET https://registry/x\nnpm error A complete log of this run can be found in: /l.log", 1, "npm error code E404"],
			["docker: Error response from daemon: conflict.\nSee 'docker run --help'.", 125, "docker: Error response from daemon: conflict."],
			["cc -o all all.c\nmake: *** [Makefile:3: all] Error 1", 2, "make: *** [Makefile:3: all] Error 1"],
			["[INFO] Building x 1.0\n[ERROR] Compilation failure\n[INFO] BUILD FAILURE", 1, "[ERROR] Compilation failure"],
			["(pass) suite > a\n(fail) suite > x [0.12ms]\n 1 pass", 1, "(fail) suite > x [0.12ms]"],
			["running 2 tests\ntest parse ... ok\ntest foo ... FAILED\nfailures:", 101, "test foo ... FAILED"],
			["Building bundle...\nSegmentation fault (core dumped)", 139, "Segmentation fault (core dumped)"],
			["src/a.ts:4:  if (failed) retry();", 1, "src/a.ts:4:  if (failed) retry();"],
		];
		for (const [output, code, shown] of cases) expect(failureExcerpt(output, code), output).toEqual(line(shown));
		// A reason in words wins over whatever was printed after it; with none, the last line does.
		expect(failureExcerpt("open config.json\nboom: no such file\nmore\n", 1)).toEqual(line("boom: no such file"));
		expect(failureExcerpt("starting\nworker 3 exited\n", 1)).toEqual(line("worker 3 exited"));
	});

	it("takes the last reason, past early progress, log-level and retry chatter (review 2714 round 3 W1)", () => {
		const cases: [string, number, string][] = [
			["info: cache not found, downloading toolchain\ncompiling 212 crates\nKilled", 137, "Killed"],
			["loading plugin foo... not found, skipping\nrendering\nSegmentation fault (core dumped)", 139, "Segmentation fault (core dumped)"],
			["Retrying, could not connect to db (1/3)\nconnected\nmigration 004 aborted: duplicate column", 1, "migration 004 aborted: duplicate column"],
			["npm warn config cannot read ~/.npmrc\nbuilding\nbuild exited with status 3", 3, "build exited with status 3"],
			["(pass) returns 404 when file not found\ncoverage 71% is under the 80% threshold", 1, "coverage 71% is under the 80% threshold"],
			["--- PASS: TestMissing (0.00s) file not found handled\nok\nbuild tag mismatch", 1, "build tag mismatch"],
			["Checking connectivity... FAILED (will retry)\nChecking connectivity... OK\nupload rejected: 413", 1, "upload rejected: 413"],
			["could not resolve mirror 1, using mirror 2\ndownload complete\nunpack failed to write /x: permission denied", 1, "unpack failed to write /x: permission denied"],
			["$ node build.js\nerror Command failed with exit code 1.\ninfo Visit https://yarnpkg.com/en/docs/cli/run for documentation about this command.", 1, "error Command failed with exit code 1."],
		];
		for (const [output, code, shown] of cases) expect(failureExcerpt(output, code), output).toEqual(line(shown));
	});

	it("names a unittest failure and the Python exception that escaped, not the one it was raised from", () => {
		const unittest = (verdict: string, raised: string) =>
			`F\n======================================================================\n${verdict}: test_add (t.TestMath.test_add)\n----------------------------------------------------------------------\nTraceback (most recent call last):\n  File "/w/t.py", line 5, in test_add\n    self.assertEqual(1, 2)\n${raised}\n\n----------------------------------------------------------------------\nRan 1 test in 0.000s\n\nFAILED (failures=1)\n`;
		expect(failureExcerpt(unittest("FAIL", "AssertionError: 1 != 2"), 1)).toEqual(line("FAIL: test_add (t.TestMath.test_add)"));
		expect(failureExcerpt(unittest("ERROR", "KeyError: 'a'"), 1)).toEqual(line("ERROR: test_add (t.TestMath.test_add)"));
		const chainedInTest = unittest("ERROR", "KeyError: 'a'\n\nDuring handling of the above exception, another exception occurred:\n\nTraceback (most recent call last):\nValueError: bad config");
		expect(failureExcerpt(chainedInTest, 1)).toEqual(line("ERROR: test_add (t.TestMath.test_add)"));
		// pytest --tb=native: each test's traceback, then the summary. The first failure is the one shown.
		const pytest = "____ test_a ____\nTraceback (most recent call last):\n  File \"t.py\", line 2\nKeyError: 'a'\n____ test_b ____\nTraceback (most recent call last):\n  File \"t.py\", line 5\nValueError: b\n=== short test summary info ===\nFAILED t.py::test_a - KeyError: 'a'\nFAILED t.py::test_b - ValueError: b\n";
		expect(failureExcerpt(pytest, 1)).toEqual(line("KeyError: 'a'"));
		const chained = "Traceback (most recent call last):\n  File \"c.py\", line 2\nKeyError: 'x'\n\nDuring handling of the above exception, another exception occurred:\n\nTraceback (most recent call last):\n  File \"c.py\", line 4\nValueError: bad config\n";
		expect(failureExcerpt(chained, 1)).toEqual(line("ValueError: bad config"));
	});

	it("never takes a passing line, even one that names an error class", () => {
		expect(failureExcerpt("  ✓ throws TypeError: bad\n  × other\n", 1)).toEqual(line("  × other"));
	});

	it("leads a compiler error with its message, so a narrow row does not show only the path", () => {
		const tsc = "src/bun/worktree-cleanup-implementation.ts(118,23): error TS2345: Argument of type 'string' is not assignable.";
		expect(failureExcerpt(tsc, 2)).toEqual(line("error TS2345: Argument of type 'string' is not assignable. · worktree-cleanup-implementation.ts(118,23)"));
		expect(failureExcerpt("cc a.c\nsrc/a.c:1:1: error: unknown type name 'x'\n", 2)).toEqual(line("error: unknown type name 'x' · a.c:1:1"));
		expect(failureExcerpt("src/a.ts:1:7 - error TS2322: Type 'x' is not assignable.", 2)).toEqual(line("error TS2322: Type 'x' is not assignable. · a.ts:1:7"));
		expect(failureExcerpt("C:\\w\\a.ts(1,7): error TS2322: Nope.", 2)).toEqual(line("error TS2322: Nope. · a.ts(1,7)"));
		expect(failureExcerpt("src/app/(auth)/page.tsx(3,4): error TS1005: ';' expected.", 2)).toEqual(line("error TS1005: ';' expected. · page.tsx(3,4)"));
		expect(failureExcerpt("a.c:1:10: fatal error: x.h: No such file or directory", 1)).toEqual(line("fatal error: x.h: No such file or directory · a.c:1:10"));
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
