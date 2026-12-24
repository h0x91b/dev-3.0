import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimLintSlot, type LintSlot, type SlotOptions } from "../../../scripts/lint-slot";
import { pickLintCompiler } from "../../../scripts/lint-compiler";

let dir: string;
const slots: LintSlot[] = [];
const quiet = { report: () => {}, pollMs: 5, isAlive: () => true };

async function claim(fingerprint: string | undefined, extra: Partial<SlotOptions> = {}) {
	const result = await claimLintSlot({ dir, root: "/tree", fingerprint: () => fingerprint, ...quiet, ...extra });
	if ("slot" in result) slots.push(result.slot);
	return result;
}

async function claimSlot(fingerprint: string | undefined, extra: Partial<SlotOptions> = {}): Promise<LintSlot> {
	const result = await claim(fingerprint, extra);
	if (!("slot" in result)) throw new Error("expected to run, got a shared result");
	return result.slot;
}

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "dev3-lint-slot-"));
});

afterEach(() => {
	for (const slot of slots.splice(0)) slot.release();
	rmSync(dir, { recursive: true, force: true });
});

describe("one lint per worktree", () => {
	it("hands the running lint's result to a second one on the same files", async () => {
		const first = await claimSlot("a");
		const reports: string[] = [];
		const second = claim("a", { report: (line) => reports.push(line) });
		await expect.poll(() => reports.length).toBe(1);
		first.finish({ failed: true, text: "src/x.ts(1,1): error" });
		expect(await second).toEqual({ reused: { failed: true, text: "src/x.ts(1,1): error" } });
		expect(reports[0]).toContain("waiting for its result");
	});

	it.each([["changed files", "b"], ["an unknown tree", undefined]])("replaces the running lint on %s", async (_name, fingerprint) => {
		const first = await claimSlot("a");
		let stopped = 0;
		first.onReplaced(() => {
			stopped++;
			first.release();
		});
		const second = await claimSlot(fingerprint);
		expect(stopped).toBe(1);
		expect(second.token).not.toBe(first.token);
	});

	it("starts a new lint after the last one finished, instead of reusing its result", async () => {
		(await claimSlot("a")).finish({ failed: false, text: "ok" });
		expect(await claim("a")).toHaveProperty("slot");
	});

	it("runs itself when the lint it waited for died without a result", async () => {
		const first = await claimSlot("a");
		let alive = true;
		const second = claim("a", { isAlive: () => alive });
		alive = false;
		expect(await second).toHaveProperty("slot");
		first.release();
		expect(existsSync(join(dir, "active.json")), "a dead run's release must not free the new run's slot").toBe(true);
	});

	it("ignores a slot whose heartbeat stopped, and one copied from another worktree", async () => {
		await claimSlot("a");
		const old = new Date(Date.now() - 120_000);
		utimesSync(join(dir, "active.json"), old, old);
		await claimSlot("b");
		await claimSlot("c", { root: "/clone" });
		expect(JSON.parse(readFileSync(join(dir, "active.json"), "utf8")).root).toBe("/clone");
	});

	it("recovers from an unreadable slot file", async () => {
		writeFileSync(join(dir, "active.json"), "{");
		expect(await claim("a")).toHaveProperty("slot");
	});
});

describe("pickLintCompiler", () => {
	const native = () => {
		const lib = join(dir, "node_modules/@typescript/typescript-linux-x64/lib");
		mkdirSync(lib, { recursive: true });
		writeFileSync(join(lib, "tsc"), "");
		return join(lib, "tsc");
	};

	it("uses the native compiler locally, and the classic one on CI or without the binary", () => {
		expect(pickLintCompiler(dir, {}, "linux", "x64", "node").name).toBe("classic");
		const binary = native();
		expect(pickLintCompiler(dir, {}, "linux", "x64", "node")).toMatchObject({ name: "native", command: [binary, "--checkers", "2"] });
		expect(pickLintCompiler(dir, { CI: "true" }, "linux", "x64", "node").name).toBe("classic");
		expect(pickLintCompiler(dir, {}, "win32", "x64", "node").name).toBe("classic");
	});

	it("pins every native binary to the same exact version", () => {
		const { optionalDependencies } = JSON.parse(readFileSync(join(__dirname, "../../../package.json"), "utf8"));
		const versions = Object.entries(optionalDependencies as Record<string, string>).filter(([name]) => name.startsWith("@typescript/typescript-"));
		expect(versions).toHaveLength(6);
		expect(new Set(versions.map(([, version]) => version)).size).toBe(1);
		expect(versions[0][1]).toMatch(/^\d+\.\d+\.\d+$/);
	});
});
