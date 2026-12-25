import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { CHECK_MS, COOLDOWN_MS, MAX_FILE_BYTES, MAX_FILES, MISSED_COOLDOWN_MS, saveStall, StallJudge, stallFileText, threadSection } from "../stall-sampler";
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
	it("asks for nothing while the host beats", () => {
		expect(watch().run(10 * 60_000, true)).toBe(0);
	});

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

	it("keeps a cooldown between stalls", () => {
		const { run } = watch();
		expect(run(2_000, false)).toBe(1);
		run(1_000, true);
		expect(run(2_000, false)).toBe(0);
		run(COOLDOWN_MS, true);
		expect(run(2_000, false)).toBe(1);
	});

	it("waits less after a stall that ended before its stack was taken", () => {
		const { judge, run, at } = watch();
		run(1_000, false);
		judge.missed(at());
		run(MISSED_COOLDOWN_MS, true);
		expect(run(2_000, false)).toBe(1);
	});

	it("does not take its own absence, such as a sleeping Mac, for a stall", () => {
		const { run, jump } = watch();
		run(1_000, true);
		jump(8 * 60 * 60_000);
		expect(run(500, false)).toBe(0);
		expect(run(1_000, true)).toBe(0);
	});
});

const REPORT = [
	"Call graph:",
	"    881 Thread_11   DispatchQueue_1: com.apple.main-thread  (serial)",
	"    + 881 start  (in dyld)",
	"    881 Thread_222: Worker",
	"    + 881 fsync  (in libsystem_kernel.dylib)",
	"    881 Thread_2",
	"    + 881 mach_msg",
	"",
	"Total number in stack",
].join("\n");

describe("the saved file", () => {
	it("cuts out one thread by its exact number", () => {
		expect(threadSection(REPORT, "222")).toBe("    881 Thread_222: Worker\n    + 881 fsync  (in libsystem_kernel.dylib)");
		expect(threadSection(REPORT, "2")).toBe("    881 Thread_2\n    + 881 mach_msg");
		expect(threadSection(REPORT, "9")).toBeNull();
	});

	it("keeps the app's thread when the size cap cuts the rest", () => {
		const text = stallFileText({ report: `${REPORT}${"x".repeat(2 * MAX_FILE_BYTES)}`, threadId: "222", silentMs: 760, seenMs: 900 });
		expect(Buffer.byteLength(text)).toBe(MAX_FILE_BYTES);
		expect(text.indexOf("fsync")).toBeLessThan(text.indexOf("=== Every thread ==="));
	});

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
