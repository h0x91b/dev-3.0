import { basename, dirname } from "node:path/posix";
import { SUITE_ROOTS, ciOnlyEntry } from "../test-tiers";
import type { TestSuite } from "../test-workers";

export interface QuickSelection {
	run: Record<TestSuite, string[]>;
	/** Selected by name, but `test-tiers.ts` leaves them to CI. */
	ciOnly: string[];
	/** Changed code with no test named after it nearby. */
	untested: string[];
}

const TEST_FILE = /\.test\.tsx?$/;
const CODE_FILE = /\.tsx?$/;
const suiteOf = (file: string) => (Object.keys(SUITE_ROOTS) as TestSuite[]).find((suite) => file.startsWith(`${SUITE_ROOTS[suite]}/`));

/** `TaskCard` owns `TaskCard.test.tsx` and `TaskCardSeq.test.tsx`, not `TaskCards.test.tsx`. */
function namedAfter(test: string, stem: string): boolean {
	const name = basename(test);
	return name.startsWith(stem) && !/^[a-z0-9]/.test(name.slice(stem.length));
}

/** Tests of the closest folder that has any, from the file's own up to its suite root. */
function testsOf(file: string, tests: readonly string[]): string[] {
	const stem = basename(file).replace(/(\.d)?\.tsx?$/, "");
	const named = tests.filter((test) => namedAfter(test, stem));
	const suite = suiteOf(file);
	// Shared and root files have no test folder of their own.
	if (!suite) return named;
	for (let dir = dirname(file); dir.startsWith(SUITE_ROOTS[suite]); dir = dirname(dir)) {
		const near = named.filter((test) => dirname(test) === `${dir}/__tests__`);
		if (near.length > 0) return near;
	}
	return [];
}

/** Which tests a set of changed files runs locally. Paths are repo-relative with `/`. */
export function selectQuickTests(changed: readonly string[], tests: readonly string[]): QuickSelection {
	const known = new Set(tests);
	const picked = new Set(changed.filter((file) => known.has(file)));
	const untested: string[] = [];
	for (const file of changed) {
		if (TEST_FILE.test(file) || !CODE_FILE.test(file)) continue;
		const own = testsOf(file, tests);
		for (const test of own) picked.add(test);
		if (own.length === 0) untested.push(file);
	}
	const selection: QuickSelection = { run: { mainview: [], bun: [], cli: [] }, ciOnly: [], untested };
	for (const test of [...picked].sort()) {
		const suite = suiteOf(test);
		if (ciOnlyEntry(test)) selection.ciOnly.push(test);
		else if (suite) selection.run[suite].push(test);
	}
	return selection;
}
