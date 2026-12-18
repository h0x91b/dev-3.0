import { existsSync, mkdirSync, mkdtempSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { harnessDataRoot, projectTasksFile } from "../../shared/project-storage";
import { requireTestSandbox } from "../../../test-isolation";
import { collectWorktreeReport, prune, realWorktreeScanDeps } from "../commands/doctor-worktrees";

/**
 * H9 keeps a dev3 task's subagent sessions in `<conversation folder>/subagents/`. Doctor's orphan check runs on
 * the real filesystem here, inside the Vitest sandbox HOME only: it must never list, age out or remove them apart
 * from their task's folder, and a fresh child session must keep an orphan folder as recently changed.
 */
requireTestSandbox();

const LIVE = "aaaaaaaa-0000-0000-0000-000000000000";
const FRESH_ORPHAN = "77777777-0000-0000-0000-000000000000";
const OLD_ORPHAN = "88888888-0000-0000-0000-000000000000";
const MONTH_AGO = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
// Doctor ages a file by the newer of its mtime and birth time, and Linux keeps a new file's birth time: the
// scan runs a month ahead instead, and a "fresh" child is one whose mtime is an hour before that.
const SCAN_AT = Date.now() + 30 * 24 * 60 * 60 * 1000;
const FRESH = new Date(SCAN_AT - 60 * 60 * 1000);
const scanDeps = () => ({ ...realWorktreeScanDeps(dev3Home), now: SCAN_AT });

let dev3Home = "";
let harnessRoot = "";
const project = { id: "p1", name: "repoA", path: "/src/repoA", defaultBaseBranch: "main" };

function conversation(taskId: string, freshChild: boolean): { childFile: string } {
	const folder = join(harnessRoot, taskId);
	const children = join(folder, "subagents");
	mkdirSync(children, { recursive: true });
	const parentFile = join(folder, `2026-12-01T00-00-00-000Z_dev3-${taskId}.jsonl`);
	const childFile = join(children, `2026-12-01T00-00-01-000Z_dev3-${taskId}-sub-0123456789abcdef.jsonl`);
	writeFileSync(parentFile, '{"type":"session","version":3,"id":"p"}\n');
	writeFileSync(childFile, '{"type":"session","version":3,"id":"c","parentSession":"../p.jsonl"}\n');
	for (const path of [parentFile, children, folder]) utimesSync(path, MONTH_AGO, MONTH_AGO);
	utimesSync(childFile, freshChild ? FRESH : MONTH_AGO, freshChild ? FRESH : MONTH_AGO);
	return { childFile };
}

beforeAll(() => {
	dev3Home = mkdtempSync(join(process.env.HOME as string, "doctor-h9-"));
	harnessRoot = harnessDataRoot(dev3Home, project);
	mkdirSync(harnessRoot, { recursive: true });
	writeFileSync(join(dev3Home, "projects.json"), JSON.stringify([project]));
	const tasksFile = projectTasksFile(dev3Home, project);
	mkdirSync(join(tasksFile, ".."), { recursive: true });
	writeFileSync(tasksFile, JSON.stringify([{ id: LIVE, seq: 1, status: "in-progress", createdAt: MONTH_AGO.toISOString() }]));
});

describe("doctor and subagent sessions (H9)", () => {
	it("lists one entry per task folder, never the subagents/ folder or its files", () => {
		conversation(LIVE, false);
		conversation(FRESH_ORPHAN, true);
		conversation(OLD_ORPHAN, false);
		const report = collectWorktreeReport(scanDeps(), { conversations: true });
		expect(report.conversations.map((c) => c.taskId).sort()).toEqual([LIVE, FRESH_ORPHAN, OLD_ORPHAN].sort());
		for (const c of report.conversations) expect(c.dir).toBe(join(harnessRoot, c.taskId));
	});

	it("keeps an owned task's subagent sessions under every prune flag", () => {
		const deps = scanDeps();
		const report = collectWorktreeReport(deps, { conversations: true });
		prune(report, { orphans: true, olderThanDays: 1, forceUnmerged: true }, deps);
		expect(readdirSync(join(harnessRoot, LIVE, "subagents"))).toHaveLength(1);
	});

	it("treats a fresh subagent session as a recent change: that orphan folder is kept whole", () => {
		const deps = scanDeps();
		const report = collectWorktreeReport(deps, { conversations: true });
		expect(report.conversations.find((c) => c.taskId === FRESH_ORPHAN)).toMatchObject({ orphaned: true, recentlyChanged: true });
		const outcomes = prune(report, { orphans: true, olderThanDays: null, forceUnmerged: false }, deps);
		expect(outcomes.find((o) => o.dir.endsWith(FRESH_ORPHAN))).toMatchObject({ action: "skipped" });
		expect(readdirSync(join(harnessRoot, FRESH_ORPHAN, "subagents"))).toHaveLength(1);
	});

	it("removes an old orphan only as a whole folder, with --prune-orphans", () => {
		const deps = scanDeps();
		const folder = join(harnessRoot, OLD_ORPHAN);
		if (!existsSync(folder)) conversation(OLD_ORPHAN, false);
		prune(collectWorktreeReport(deps, { conversations: true }), { orphans: false, olderThanDays: 1, forceUnmerged: true }, deps);
		expect(readdirSync(join(folder, "subagents"))).toHaveLength(1);
		prune(collectWorktreeReport(deps, { conversations: true }), { orphans: true, olderThanDays: null, forceUnmerged: false }, deps);
		expect(existsSync(folder)).toBe(false);
	});
});
