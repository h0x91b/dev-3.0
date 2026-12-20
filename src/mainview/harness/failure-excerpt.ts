/** The one line a folded failed call shows: what failed, not the first thing it printed. */
export type FailureExcerpt = { kind: "line"; text: string } | { kind: "exit"; code: number };

const ERRNO = "E(?:NOENT|ACCES|PERM|BUSY|EXIST|NOTDIR|ISDIR|NOTEMPTY|MFILE|PIPE|CONNREFUSED|CONNRESET|TIMEDOUT|ADDRINUSE|AGAIN|NOSPC|ROFS|INVAL)";
/** An error class as Python, Node and the JVM print it: `ValueError: …`, `Error: boom`, `json.JSONDecodeError: …`. */
const ERROR_CLASS = String.raw`\b(?:[A-Z]\w*)?(?:Error|Exception):`;
/** A lower-case `error:` that reports one (`error: pathspec`, `a.c:1:1: error:`), not a log or YAML key (`error: null`). */
const ERROR_WORD = String.raw`(?:^\s*|[:)\]]\s+|\s-\s|fatal\s)error(?:\[\w+\]| TS\d+)?:(?!\s*(?:null|none|false|0)?\s*$)`;
/** A line that names the failure itself: a failing test, an error class, an errno, a compiler error, a fatal/panic. */
const STRONG = new RegExp(
	String.raw`^\s*(?:[✗✕✖×❌]|-{3}\s*FAIL:|FAIL(?:ED)?\b|ERROR\b|\[ERROR\]|\(fail\)|npm ERR!|npm error\b|[\w.-]+:\s+(?:Error|ERROR)\b|fatal:|panic:)` +
		String.raw`|\.\.\.\s*FAILED\b|${ERROR_CLASS}|\b${ERRNO}:|${ERROR_WORD}|\bpanicked at\b`,
);
/** Go's verdict lines (`FAIL`, `FAIL\t<pkg>\t0.01s`): a failure, but never above the test it names. */
const BARE_FAIL = /^\s*FAIL(?:ED)?\s*$|^FAIL\t/;
/** A summary with a non-zero count ("Tests 1 failed | 3 passed"); "no errors" and "0 failed" never count. */
const COUNTED = /\b[1-9]\d*\s+(?:failed|failures?|failing|errors?)\b/i;
/** A line that gives a reason in words (`No such file`, `command not found`, `Failed to connect`), wherever it was printed. */
const REASON = /\b(?:no such file|not found|permission denied|access denied|failed to|unable to|could not|cannot|can't|refused|timed out|segmentation fault|core dumped|killed|aborted)\b/i;
/** A line a runner prints for something that went fine: never the reason a call failed. */
const PASSED = /^\s*(?:[✓✔√]|PASS(?:ED)?\b|ok\b)/;
/** pi's own tail on a failed bash call; the exit code carries it. */
const BASH_EXIT_TAIL = /^Command exited with code \d+$/;
/** `path(118,23): error TS2345: …`, `path:1:7 - error …`, `a.c:1:1: fatal error: …`: the message first, so a narrow row does not show only the path. */
const LOCATED = /^\s*(\S.*?)(\(\d+,\d+\)|:\d+:\d+)(?::|\s-)\s*((?:fatal )?error\b.*)$/;
/** Rust's `thread 'main' panicked at src/main.rs:2:5:` puts the message on the next line. */
const PANIC_HEADER = /\bpanicked at .*:$/;
const ERROR_CLASS_LINE = new RegExp(ERROR_CLASS);
/** Python prints the exception that escaped last, after any it was raised while handling. */
const PYTHON_TRACEBACK = /^Traceback \(most recent call last\):/;

function leadWithMessage(line: string): string {
	const located = LOCATED.exec(line);
	if (!located) return line;
	const [, path, at, message] = located;
	return `${message} · ${path.split(/[\\/]/).pop()}${at}`;
}

export function failureExcerpt(output: string, exitCode?: number): FailureExcerpt | null {
	const candidates = output.split(/\r?\n/).filter((line) => line.trim() && !BASH_EXIT_TAIL.test(line.trim()));
	const failing = (test: (line: string) => boolean) => candidates.flatMap((line, index) => (test(line) && !PASSED.test(line) ? [index] : []));
	const lineAt = (index: number): FailureExcerpt => {
		const next = candidates[index + 1];
		const text = PANIC_HEADER.test(candidates[index]) && next ? next.trim() : leadWithMessage(candidates[index]);
		return { kind: "line", text };
	};

	const strong = failing((line) => STRONG.test(line) && !BARE_FAIL.test(line));
	if (strong.length) {
		const raised = candidates.some((line) => PYTHON_TRACEBACK.test(line)) ? strong.filter((i) => ERROR_CLASS_LINE.test(candidates[i])).pop() : undefined;
		return lineAt(raised ?? strong[0]);
	}
	for (const tier of [(line: string) => BARE_FAIL.test(line), (line: string) => COUNTED.test(line), (line: string) => REASON.test(line)]) {
		const [index] = failing(tier);
		if (index !== undefined) return lineAt(index);
	}
	// Otherwise a dying program most often prints its reason last.
	const last = failing(() => true).pop();
	if (last !== undefined) return { kind: "line", text: candidates[last] };
	return exitCode !== undefined && exitCode !== 0 ? { kind: "exit", code: exitCode } : null;
}
