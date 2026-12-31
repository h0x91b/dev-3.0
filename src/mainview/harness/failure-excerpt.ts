/** The one line a folded failed call shows: what failed, not the first thing it printed. */
export type FailureExcerpt = { kind: "line"; text: string } | { kind: "exit"; code: number } | { kind: "missingBash" };

const ERRNO = "E(?:NOENT|ACCES|PERM|BUSY|EXIST|NOTDIR|ISDIR|NOTEMPTY|MFILE|PIPE|CONNREFUSED|CONNRESET|TIMEDOUT|ADDRINUSE|AGAIN|NOSPC|ROFS|INVAL)";
/** An error class as Python, Node and the JVM print it: `ValueError: …`, `Error: boom`, `json.JSONDecodeError: …`. */
const ERROR_CLASS = String.raw`\b(?:[A-Z]\w*)?(?:Error|Exception):`;
/** A lower-case `error:` that reports one (`error: pathspec`, `a.c:1:1: error:`), not a log or YAML key (`error: null`). */
const ERROR_WORD = String.raw`(?:^\s*|[:)\]]\s+|\s-\s|fatal\s)error(?:\[\w+\]| TS\d+)?:(?!\s*(?:null|none|false|0)?\s*$)`;
/** A line that names the failure itself: a failing test, an error class, an errno, a compiler error, a fatal/panic. */
const STRONG = new RegExp(
	String.raw`^\s*(?:[✗✕✖×❌]|-{3}\s*FAIL:|FAIL(?:ED)?\b|ERROR\b|\[ERROR\]|\(fail\)|npm ERR!|npm error\b|[\w.-]+:\s+(?:Error|ERROR)\b|fatal:|panic:)` +
		String.raw`|^test\s.*\s\.\.\.\s*FAILED\s*$|${ERROR_CLASS}|\b${ERRNO}:|${ERROR_WORD}|\bpanicked at\b`,
);
/** Go's verdict lines (`FAIL`, `FAIL\t<pkg>\t0.01s`): a failure, but never above the test it names. */
const BARE_FAIL = /^\s*FAIL(?:ED)?\s*$|^FAIL\t/;
/** A summary with a non-zero count ("Tests 1 failed | 3 passed"); "no errors" and "0 failed" never count. */
const COUNTED = /\b[1-9]\d*\s+(?:failed|failures?|failing|errors?)\b/i;
/** A line that gives a reason in words (`No such file`, `command not found`, `Failed to connect`), wherever it was printed. */
const REASON = /\b(?:no such file|not found|permission denied|access denied|failed to|unable to|could not|cannot|can't|refused|timed out|segmentation fault|core dumped|killed|aborted)\b/i;
/** Progress, log-level and retry chatter: it may mention a reason (`cache not found, downloading`), but it is not why a call died. */
const NOISE = /^\s*(?:npm |yarn |pnpm )?(?:info|warn(?:ing)?|debug|note|hint|notice)\b|\bretry(?:ing)?\b|\bskipping\b/i;
/** A line a runner prints for something that went fine: never the reason a call failed. */
const PASSED = /^\s*(?:\(pass\)|-{3}\s*PASS:|[✓✔√]|PASS(?:ED)?\b|ok\b)/;
/** pi's own tail on a failed bash call; the exit code carries it. */
const BASH_EXIT_TAIL = /^Command exited with code \d+$/;
/** `path(118,23): error TS2345: …`, `path:1:7 - error …`, `a.c:1:1: fatal error: …`: the message first, so a narrow row does not show only the path. */
const LOCATED = /^\s*(\S.*?)(\(\d+,\d+\)|:\d+:\d+)(?::|\s-)\s*((?:fatal )?error\b.*)$/;
/** Rust's `thread 'main' panicked at src/main.rs:2:5:` puts the message on the next line. */
const PANIC_HEADER = /\bpanicked at .*:$/;
const ERROR_CLASS_LINE = new RegExp(ERROR_CLASS);
/** Python's chain marker: the exception that escaped is printed last, after the ones it was raised while handling. */
const PYTHON_CHAINED = /^(?:During handling of the above exception|The above exception was the direct cause)/;

/** A line that names a failure by the excerpt's own strongest rules: the inspector paints these red in a failed call's output. */
export function namesFailure(line: string): boolean {
	return (STRONG.test(line) || BARE_FAIL.test(line)) && !PASSED.test(line);
}

function leadWithMessage(line: string): string {
	const located = LOCATED.exec(line);
	if (!located) return line;
	const [, path, at, message] = located;
	return `${message} · ${path.split(/[\\/]/).pop()}${at}`;
}

export function failureExcerpt(output: string, exitCode: number | undefined, toolName: string): FailureExcerpt | null {
	// A shell lookup fails before a process starts. A command can print the same diagnostic and then exit.
	if (toolName === "bash" && exitCode === undefined && /^No bash shell found(?:\.|$)/.test(output)) {
		return { kind: "missingBash" };
	}
	const candidates = output.split(/\r?\n/).filter((line) => line.trim() && !BASH_EXIT_TAIL.test(line.trim()));
	const failing = (test: (line: string) => boolean) => candidates.flatMap((line, index) => (test(line) && !PASSED.test(line) ? [index] : []));
	const lineAt = (index: number): FailureExcerpt => {
		const next = candidates[index + 1];
		const text = PANIC_HEADER.test(candidates[index]) && next ? next.trim() : leadWithMessage(candidates[index]);
		return { kind: "line", text };
	};

	const strong = failing((line) => STRONG.test(line) && !BARE_FAIL.test(line));
	if (strong.length) {
		// Never above a named test: unittest and pytest print a traceback under each failing one.
		const chained = ERROR_CLASS_LINE.test(candidates[strong[0]]) && candidates.some((line) => PYTHON_CHAINED.test(line));
		const raised = chained ? strong.filter((i) => ERROR_CLASS_LINE.test(candidates[i])).pop() : undefined;
		return lineAt(raised ?? strong[0]);
	}
	// The last match of each tier: a dying program states its reason last, after any early chatter.
	for (const tier of [(line: string) => BARE_FAIL.test(line), (line: string) => COUNTED.test(line), (line: string) => REASON.test(line) && !NOISE.test(line)]) {
		const index = failing(tier).pop();
		if (index !== undefined) return lineAt(index);
	}
	const last = failing((line) => !NOISE.test(line)).pop() ?? failing(() => true).pop();
	if (last !== undefined) return { kind: "line", text: candidates[last] };
	return exitCode !== undefined && exitCode !== 0 ? { kind: "exit", code: exitCode } : null;
}
