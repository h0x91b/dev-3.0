import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// vents.ts derives its storage dir from process.env.HOME (via paths.ts) at
// import time, so we point HOME at a tmp dir BEFORE the dynamic import.
let addVent: typeof import("../vents").addVent;
let VENTS_DIR: string;
let tmpHome: string;
let originalHome: string | undefined;

const FIXED = new Date(2026, 5, 15, 14, 30); // 2026-06-15 14:30 local

beforeAll(async () => {
	originalHome = process.env.HOME;
	tmpHome = mkdtempSync(join(tmpdir(), "dev3-vents-"));
	process.env.HOME = tmpHome;
	const mod = await import("../vents");
	addVent = mod.addVent;
	VENTS_DIR = mod.VENTS_DIR;
});

afterAll(() => {
	if (originalHome === undefined) delete process.env.HOME;
	else process.env.HOME = originalHome;
	rmSync(tmpHome, { recursive: true, force: true });
});

describe("addVent", () => {
	it("writes one markdown file named by date + time + slug", () => {
		const res = addVent("CLI is confusing", "The `dev3 vents` flags are unclear.", {}, FIXED);
		expect(res.fileName).toBe("2026-06-15_14-30_cli-is-confusing.md");
		expect(res.path).toBe(`${VENTS_DIR}/2026-06-15_14-30_cli-is-confusing.md`);

		const body = readFileSync(res.path, "utf-8");
		expect(body).toContain("# CLI is confusing");
		expect(body).toContain("_2026-06-15 14:30_");
		expect(body).toContain("The `dev3 vents` flags are unclear.");
	});

	it("adds the app version and the agent family, nothing else", () => {
		const res = addVent("anon check", "just platform feedback", { version: "1.70.0", agent: "dev3 Agent" }, FIXED);
		const body = readFileSync(res.path, "utf-8");
		// Nothing about a project, path, task, or cwd should ever appear.
		expect(body).not.toMatch(/projectId|taskId|worktree|\/Users\/|cwd/i);
		expect(body.trim()).toBe("# anon check\n\n_2026-06-15 14:30 · dev3 1.70.0 · dev3 Agent_\n\njust platform feedback".trim());
	});

	it("names the failure it reports where the reminder and the stats look for it", async () => {
		const { readVentHeads } = await import("../vent-reminder");
		addVent("fold refused", "x", { version: "1.70.0", agent: "terminal", kind: "context_fold:refused" }, FIXED);
		expect(readVentHeads("2026-06-15")).toContainEqual({ day: "2026-06-15", title: "fold refused", kind: "context_fold:refused" });
	});

	it("takes paths, home folders and web addresses out of the title, the body and the file name", () => {
		const res = addVent(
			"open /Users/jane/acme-nda/a.ts fails",
			"cwd /Users/jane or C:\\Users\\jane, log ~/src/acme-nda/run.log, see https://git.test/acme-nda/pull/1",
			{},
			FIXED,
		);
		const all = readFileSync(res.path, "utf-8") + res.fileName;
		expect(all).not.toMatch(/jane|acme-nda|git\.test/);
		expect(all).toContain("# open …/a.ts fails");
		expect(all).toContain("log …/run.log");
	});
});
