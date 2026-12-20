/** The one line a folded failed call shows: what failed, not the first thing it printed. */
export type FailureExcerpt = { kind: "line"; text: string } | { kind: "exit"; code: number };

/** A line that names the failure itself: a runner's fail marker, an error class, an errno, a fatal/panic. */
const STRONG = /^\s*(?:[✗✕✖×❌]|FAIL(?:ED)?\b|ERROR\b|npm ERR!|fatal:|panic:|Traceback\b)|\b(?:[A-Z]\w*Error|[A-Z]\w*Exception|E[A-Z]{3,}):|\berror(?:\[\w+\])?:/;
/** A line that only mentions failing, such as a summary ("Tests 1 failed | 3 passed"). */
const WEAK = /\b(?:fail(?:ed|ure|s|ing)?|errors?)\b/i;
/** A line a runner prints for something that went fine: never the reason a call failed. */
const PASSED = /^\s*(?:[✓✔√]|PASS(?:ED)?\b|ok\b)/;
/** pi's own tail on a failed bash call; the exit code carries it. */
const BASH_EXIT_TAIL = /^Command exited with code \d+$/;

export function failureExcerpt(output: string, exitCode?: number): FailureExcerpt | null {
	const candidates = output.split("\n").filter((line) => line.trim() && !BASH_EXIT_TAIL.test(line.trim()));
	const strong = candidates.find((line) => STRONG.test(line) && !PASSED.test(line));
	if (strong) return { kind: "line", text: strong };
	const weak = candidates.find((line) => WEAK.test(line) && !PASSED.test(line));
	if (weak) return { kind: "line", text: weak };
	if (exitCode !== undefined && exitCode !== 0) return { kind: "exit", code: exitCode };
	const other = candidates.find((line) => !PASSED.test(line));
	return other ? { kind: "line", text: other } : null;
}
