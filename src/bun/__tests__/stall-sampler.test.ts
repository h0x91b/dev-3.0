import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { CHECK_MS, MAX_FILES, saveStall, StallJudge } from "../stall-sampler";
import { removeTempTree } from "./helpers/remove-temp-tree";

function watch() {
	let beat = 0;
	let now = 1_000_000;
	const judge = new StallJudge(() => beat, now);
	/** Checks every CHECK_MS for `ms`; returns how many stacks were asked for. */
	const run = (ms: number, alive: boolean): number => {
		let asked = 0;
		for (const until = now + ms; now < until;) {
			now += CHECK_MS;
			if (alive) beat++;
			if (judge.check(now)) asked++;
		}
		return asked;
	};
	return { judge, run, at: () => now, jump: (ms: number) => { now += ms; } };
}

describe("StallJudge", () => {
	it("asks once per stall, within a second of its start", () => {
		const { judge, run, at } = watch();
		run(1_000, true);
		expect(run(500, false)).toBe(0);
		expect(run(500, false)).toBe(1);
		expect(judge.resumedAt).toBeNull();
		expect(run(10 * 60_000, false), "a stall longer than the cooldown").toBe(0);
		run(CHECK_MS, true);
		expect(judge.resumedAt).toBe(at());
	});
});

describe("the saved file", () => {
	it("is private, and the oldest go beyond the count cap while other files stay", () => {
		const dir = mkdtempSync(join(tmpdir(), "dev3-stalls-"));
		onTestFinished(() => removeTempTree(dir));
		writeFileSync(join(dir, "notes.txt"), "mine");
		const names = Array.from({ length: MAX_FILES + 2 }, (_, i) => saveStall(dir, `stack ${i}`, 42, new Date(Date.UTC(2026, 11, 25, 0, i))));
		expect(readdirSync(dir).sort()).toEqual(["notes.txt", ...names.slice(2)].sort());
		expect(readFileSync(join(dir, names[names.length - 1]!), "utf8")).toBe(`stack ${MAX_FILES + 1}`);
		if (process.platform !== "win32") expect(statSync(join(dir, names[names.length - 1]!)).mode & 0o777).toBe(0o600);
	});
});
