/** The one line a folded failed call shows: what failed, not the first thing it printed. */
export type FailureExcerpt = { kind: "line"; text: string } | { kind: "exit"; code: number };

const ERRNO = "E(?:NOENT|ACCES|PERM|BUSY|EXIST|NOTDIR|ISDIR|NOTEMPTY|MFILE|PIPE|CONNREFUSED|CONNRESET|TIMEDOUT|ADDRINUSE|AGAIN|NOSPC|ROFS|INVAL)";
/** A line that names the failure itself: a failing test, an error class, an errno, a compiler error, a fatal/panic. */
const STRONG = new RegExp(
	String.raw`^\s*(?:[✗✕✖×❌]|-{3}\s*FAIL:|FAIL(?:ED)?\s|ERROR\b|npm ERR!|fatal:|panic:)` +
		String.raw`|\b(?:[A-Z]\w*)?(?:Error|Exception):|\b${ERRNO}:|\berror(?:\[\w+\]| TS\d+)?:|\bpanicked at\b`,
);
/** Go's verdict lines (`FAIL`, `FAIL\t<pkg>\t0.01s`): a failure, but never above the test it names. */
const BARE_FAIL = /^\s*FAIL(?:ED)?\s*$|^FAIL\t/;
/** A summary with a non-zero count ("Tests 1 failed | 3 passed"); "no errors" and "0 failed" never count. */
const COUNTED = /\b[1-9]\d*\s+(?:failed|failures?|failing|errors?)\b/i;
/** A line a runner prints for something that went fine: never the reason a call failed. */
const PASSED = /^\s*(?:[✓✔√]|PASS(?:ED)?\b|ok\b)/;
/** pi's own tail on a failed bash call; the exit code carries it. */
const BASH_EXIT_TAIL = /^Command exited with code \d+$/;
/** `path(118,23): error TS2345: …` or `path:1:1: error: …`: the message first, so a narrow row does not show only the path. */
const LOCATED = /^\s*(\S[^:(]*?)(\(\d+,\d+\)|:\d+:\d+):\s*(error\b.*)$/;
/** Rust's `thread 'main' panicked at src/main.rs:2:5:` puts the message on the next line. */
const PANIC_HEADER = /\bpanicked at .*:$/;

function leadWithMessage(line: string): string {
	const located = LOCATED.exec(line);
	if (!located) return line;
	const [, path, at, message] = located;
	return `${message} · ${path.split(/[\\/]/).pop()}${at}`;
}

export function failureExcerpt(output: string, exitCode?: number): FailureExcerpt | null {
	const candidates = output.split(/\r?\n/).filter((line) => line.trim() && !BASH_EXIT_TAIL.test(line.trim()));
	const pick = (test: (line: string) => boolean) => candidates.findIndex((line) => test(line) && !PASSED.test(line));
	const lineAt = (index: number): FailureExcerpt => {
		const next = candidates[index + 1];
		const text = PANIC_HEADER.test(candidates[index]) && next ? next.trim() : leadWithMessage(candidates[index]);
		return { kind: "line", text };
	};

	for (const tier of [(line: string) => STRONG.test(line) && !BARE_FAIL.test(line), (line: string) => BARE_FAIL.test(line), (line: string) => COUNTED.test(line)]) {
		const index = pick(tier);
		if (index >= 0) return lineAt(index);
	}
	if (exitCode !== undefined && exitCode !== 0) return { kind: "exit", code: exitCode };
	const other = pick(() => true);
	return other >= 0 ? { kind: "line", text: candidates[other] } : null;
}
