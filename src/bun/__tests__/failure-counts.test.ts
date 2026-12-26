import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dayOf, readFailureDay, tidyFailureDays } from "../failure-counts";

let home: string;
beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "dev3-failures-"));
	vi.stubEnv("DEV3_HOME", home);
	mkdirSync(join(home, "failure-counts"));
});
afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(home, { recursive: true, force: true });
});

it("folds finished days without losing a count, leaves the days still written to alone, and drops old ones", () => {
	const now = new Date(2026, 11, 26, 12);
	const file = (back: number) => join(home, "failure-counts", `${dayOf(now, back)}.jsonl`);
	const lines = '{"v":"1.0.0","n":{"tool|context_fold|refused":[2]}}\n{"v":"1.0.0","n":{"tool|context_fold|refused":[1],"text|meter":[4,800,0]}}\n{"v":"1.1.0","n":{"text|meter":[1,200,1]}}\n{"v":"1.1.0","n":{"te';
	for (const back of [0, 1, 2, 90, 91]) writeFileSync(file(back), lines);
	tidyFailureDays(now);
	expect([0, 1].map((back) => readFileSync(file(back), "utf8"))).toEqual([lines, lines]);
	expect(readFileSync(file(2), "utf8").trim().split("\n")).toHaveLength(2);
	expect(readFailureDay(dayOf(now, 2))).toEqual(readFailureDay(dayOf(now, 0)));
	expect([90, 91].map((back) => existsSync(file(back)))).toEqual([true, false]);
});
