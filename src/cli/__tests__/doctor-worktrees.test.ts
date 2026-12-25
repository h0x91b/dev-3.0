import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runWorktreeCleanup } from "../../bun/worktree-cleanup-job";
import {
	collectWorktreeReport,
	formatBytes,
	parseDurationDays,
	prune,
	renderPruneOutcomes,
	renderWorktreeReport,
	type WorktreeEntry,
	type WorktreeScanDeps,
} from "../commands/doctor-worktrees";
import { handleDoctor, type DoctorDeps } from "../commands/doctor";
import { projectStorageKey } from "../../shared/project-storage-key";
import { harnessDataRoot, projectHarnessTasksFile, projectTasksFile } from "../../shared/project-storage";
import {
	CLI_EXIT_CODE_PRUNE_INCOMPLETE,
	CLI_EXIT_CODE_SUCCESS,
	CLI_EXIT_CODE_USAGE_ERROR,
} from "../../shared/cli-exit-codes";

const HOME = "/home/tester/.dev3.0";
const REPO = "/src/repoA";
const SLUG = projectStorageKey(REPO);
const GONE_SLUG = projectStorageKey("/src/deletedRepo");
const NOW = Date.parse("2026-08-06T12:00:00.000Z");
const GB = 1024 ** 3;
const MB = 1024 ** 2;

function daysAgo(days: number): string {
	return new Date(NOW - days * 24 * 60 * 60 * 1000).toISOString();
}

const TASKS = [
	{ id: "aaaaaaaa-0000-0000-0000-000000000000", seq: 10, status: "in-progress", createdAt: daysAgo(1), statusEnteredAt: daysAgo(1) },
	{ id: "bbbbbbbb-0000-0000-0000-000000000000", seq: 11, status: "completed", createdAt: daysAgo(40), movedAt: daysAgo(38) },
	{ id: "dddddddd-0000-0000-0000-000000000000", seq: 12, status: "completed", createdAt: daysAgo(120), movedAt: daysAgo(90) },
	{ id: "eeeeeeee-0000-0000-0000-000000000000", seq: 13, status: "completed", createdAt: daysAgo(4), movedAt: daysAgo(3) },
	{ id: "99999999-0000-0000-0000-000000000000", seq: 14, status: "todo", createdAt: daysAgo(200) },
];

/**
 * Fixture disk: one live project with an open task, a finished task whose
 * teardown never ran, an orphan on an unmerged branch, two metadata-only dirs of
 * different ages, a metadata-only dir of a still-open task, plus a whole slug
 * whose project no longer exists.
 */
function fixtureDeps(overrides: Partial<WorktreeScanDeps> = {}): WorktreeScanDeps {
	const dirsWithWorktree = new Set([
		`${HOME}/worktrees/${SLUG}/aaaaaaaa`,
		`${HOME}/worktrees/${SLUG}/bbbbbbbb`,
		`${HOME}/worktrees/${SLUG}/cccccccc`,
		`${HOME}/worktrees/${GONE_SLUG}/ffffffff`,
	]);
	const taskDirs = [
		...dirsWithWorktree,
		`${HOME}/worktrees/${SLUG}/dddddddd`,
		`${HOME}/worktrees/${SLUG}/eeeeeeee`,
		`${HOME}/worktrees/${SLUG}/99999999`,
	];
	const sizes = new Map<string, number>([
		[`${HOME}/worktrees/${SLUG}/aaaaaaaa`, 2 * GB],
		[`${HOME}/worktrees/${SLUG}/aaaaaaaa/worktree`, 2 * GB - 10 * MB],
		[`${HOME}/worktrees/${SLUG}/bbbbbbbb`, 1 * GB],
		[`${HOME}/worktrees/${SLUG}/bbbbbbbb/worktree`, 900 * MB],
		[`${HOME}/worktrees/${SLUG}/cccccccc`, 3 * GB],
		[`${HOME}/worktrees/${SLUG}/cccccccc/worktree`, 3 * GB - 5 * MB],
		[`${HOME}/worktrees/${GONE_SLUG}/ffffffff`, 500 * MB],
		[`${HOME}/worktrees/${GONE_SLUG}/ffffffff/worktree`, 490 * MB],
		[`${HOME}/worktrees/${SLUG}/dddddddd`, 40 * MB],
		[`${HOME}/worktrees/${SLUG}/eeeeeeee`, 20 * MB],
		[`${HOME}/worktrees/${SLUG}/99999999`, 5 * MB],
	]);

	return {
		dev3Home: HOME,
		now: NOW,
		platform: "linux",
		listDirs: (dir) => {
			if (dir === `${HOME}/worktrees`) return [SLUG, GONE_SLUG];
			if (dir === `${HOME}/worktrees/${SLUG}`) return ["aaaaaaaa", "bbbbbbbb", "cccccccc", "dddddddd", "eeeeeeee", "99999999", "not-a-task-dir"];
			if (dir === `${HOME}/worktrees/${GONE_SLUG}`) return ["ffffffff"];
			throw new Error(`ENOENT: ${dir}`);
		},
		exists: (path) =>
			new Set([
				`${HOME}/worktrees`,
				REPO,
				...taskDirs,
				...[...dirsWithWorktree].map((d) => `${d}/worktree`),
			]).has(path),
		readFile: (path) => {
			if (path === `${HOME}/projects.json`) {
				return JSON.stringify([{ id: "p1", name: "repoA", path: REPO, defaultBaseBranch: "main" }]);
			}
			if (path === `${HOME}/data/${SLUG}/tasks.json`) return JSON.stringify(TASKS);
			throw new Error(`ENOENT: ${path}`);
		},
		mtimeMs: () => NOW - 200 * 24 * 60 * 60 * 1000,
		dirSizes: (dirs) => new Map(dirs.map((d) => [d, sizes.get(d) ?? 0])),
		git: (repo, args) => {
			if (repo !== REPO) return { status: 1, stdout: "" };
			if (args[0] === "worktree" && args[1] === "list") {
				return {
					status: 0,
					stdout: [...dirsWithWorktree]
						.filter((d) => d.includes(SLUG))
						.map((d) => `worktree ${d}/worktree`)
						.join("\n\n"),
				};
			}
			if (args[0] === "for-each-ref") {
				return { status: 0, stdout: "dev3/task-bbbbbbbb\ndev3/task-cccccccc\n" };
			}
			if (args[0] === "rev-parse") return { status: 1, stdout: "" };
			if (args[0] === "branch" && args[1] === "--merged") return { status: 0, stdout: "dev3/task-bbbbbbbb\n" };
			return { status: 0, stdout: "" };
		},
		remove: () => {},
		walkFiles: () => [],
		...overrides,
	};
}

function entry(entries: WorktreeEntry[], shortId: string): WorktreeEntry {
	const found = entries.find((e) => e.shortId === shortId);
	if (!found) throw new Error(`no entry for ${shortId}`);
	return found;
}

describe("collectWorktreeReport — classification", () => {
	const report = collectWorktreeReport(fixtureDeps());

	it("keeps a worktree whose task is still open", () => {
		const e = entry(report.entries, "aaaaaaaa");
		expect(e.category).toBe("live-open");
		expect(e.reclaimableBytes).toBe(0);
		expect(e.seq).toBe("10");
	});

	it("flags a worktree whose task already completed as an unfinished teardown", () => {
		const e = entry(report.entries, "bbbbbbbb");
		expect(e.category).toBe("abandoned-teardown");
		// Only the worktree is reclaimable — the task still exists and its diffs stay.
		expect(e.reclaimableBytes).toBe(900 * MB);
		expect(e.needsForce).toBe(false);
	});

	it("flags a worktree with no task record as orphaned, locks an unmerged branch, and dates it by directory mtime", () => {
		const e = entry(report.entries, "cccccccc");
		expect(e.category).toBe("orphaned");
		expect(e.reclaimableBytes).toBe(3 * GB);
		expect(e.branch).toBe("dev3/task-cccccccc");
		expect(e.branchMerged).toBe(false);
		expect(e.needsForce).toBe(true);
		expect(e.recommendation).toContain("--force-unmerged");
		// No task record, so the age falls back to the directory mtime.
		expect(e.ageDays).toBe(200);
		expect(e.lastActivity).not.toBeNull();
	});

	it("reports a slug whose project no longer exists, with git facts unknown", () => {
		const e = entry(report.entries, "ffffffff");
		expect(e.category).toBe("orphaned");
		expect(e.projectName).toBeNull();
		expect(e.registeredInGit).toBeNull();
		expect(e.branch).toBeNull();
		expect(e.needsForce).toBe(false);
	});

	it("reclaims metadata of a task finished over a month ago, but never a recent one or one still open", () => {
		const stale = entry(report.entries, "dddddddd");
		expect(stale.category).toBe("metadata-only");
		expect(stale.ageBucket).toBe("stale");
		expect(stale.reclaimableBytes).toBe(40 * MB);

		const recent = entry(report.entries, "eeeeeeee");
		expect(recent.ageBucket).toBe("recent");
		expect(recent.reclaimableBytes).toBe(0);

		const open = entry(report.entries, "99999999");
		expect(open.category).toBe("metadata-only");
		expect(open.ageBucket).toBe("stale");
		expect(open.reclaimableBytes).toBe(0);
		expect(open.recommendation).toContain("keep");
	});

	it("ignores non-task dirs, totals disk and reclaimable bytes (and what needs force), and sorts projects by reclaimable size", () => {
		expect(report.entries.some((e) => e.shortId === "not-a-task-dir")).toBe(false);
		expect(report.totalBytes).toBe(2 * GB + 1 * GB + 3 * GB + 500 * MB + 40 * MB + 20 * MB + 5 * MB);
		expect(report.totalReclaimableBytes).toBe(900 * MB + 3 * GB + 500 * MB + 40 * MB);
		expect(report.unmergedBytes).toBe(3 * GB);
		expect(report.projects[0]!.slug).toBe(SLUG);
		expect(report.projects.map((p) => p.projectName)).toEqual(["repoA", null]);
	});

	it("returns an empty report when the worktree root does not exist", () => {
		const empty = collectWorktreeReport(fixtureDeps({ exists: () => false }));
		expect(empty.rootMissing).toBe(true);
		expect(empty.entries).toEqual([]);
	});

	describe("in-project storage root", () => {
		const REPO_B = "/src/repoB";
		const ROOT_B = `${REPO_B}/.dev3/worktrees`;
		const base = fixtureDeps();
		const inProject = fixtureDeps({
			listDirs: (dir) => (dir === ROOT_B ? ["11111111", "22222222"] : base.listDirs(dir)),
			exists: (path) =>
				[ROOT_B, `${ROOT_B}/11111111`, `${ROOT_B}/11111111/worktree`, `${ROOT_B}/22222222`, `${ROOT_B}/22222222/worktree`].includes(path) ||
				base.exists(path),
			readFile: (path) => {
				if (path === `${HOME}/projects.json`) {
					return JSON.stringify([
						{ id: "p1", name: "repoA", path: REPO, defaultBaseBranch: "main" },
						{ id: "p2", name: "repoB", path: REPO_B, storageRoot: "project" },
					]);
				}
				if (path === `${REPO_B}/.dev3/data/tasks.json`) {
					return JSON.stringify([{ id: "11111111-0000-0000-0000-000000000000", seq: 1, status: "in-progress", createdAt: daysAgo(1) }]);
				}
				return base.readFile(path);
			},
		});

		it("enumerates task dirs under both roots and reads tasks from the project", () => {
			const r = collectWorktreeReport(inProject);
			expect(r.roots).toEqual([`${HOME}/worktrees`, ROOT_B]);
			expect(entry(r.entries, "11111111")).toMatchObject({ dir: `${ROOT_B}/11111111`, category: "live-open", projectName: "repoB" });
			expect(entry(r.entries, "22222222")).toMatchObject({ dir: `${ROOT_B}/22222222`, category: "orphaned" });
			expect(entry(r.entries, "aaaaaaaa").category).toBe("live-open");
		});

		it("trusts the live in-project record over the stale home copy a switch left", () => {
			const legacyFile = `${HOME}/data/${projectStorageKey(REPO_B)}/tasks.json`;
			const r = collectWorktreeReport({
				...inProject,
				readFile: (path) =>
					path === legacyFile
						? JSON.stringify([{ id: "11111111-0000-0000-0000-000000000000", seq: 1, status: "cancelled", createdAt: daysAgo(30) }])
						: inProject.readFile(path),
			});
			expect(entry(r.entries, "11111111")).toMatchObject({ category: "live-open", taskStatus: "in-progress" });
		});

		it("is not missing when only an in-project root exists", () => {
			const r = collectWorktreeReport({ ...inProject, exists: (path) => path === ROOT_B || path === `${ROOT_B}/11111111` });
			expect(r.rootMissing).toBe(false);
			expect(r.roots).toEqual([ROOT_B]);
		});
	});

});

describe("renderWorktreeReport", () => {
	it("leads with the per-project table and ends with the reclaim headline", () => {
		const out = renderWorktreeReport(collectWorktreeReport(fixtureDeps()));
		expect(out).toContain("PROJECT");
		expect(out).toContain("RECLAIMABLE");
		expect(out).toContain("repoA");
		expect(out).toMatch(/Reclaim [\d.]+ GB: dev3 doctor --worktrees --prune-orphans/);
		expect(out).toContain("--force-unmerged");
	});

	it("says nothing is reclaimable instead of printing an empty headline", () => {
		const deps = fixtureDeps({
			readFile: (path) => {
				if (path === `${HOME}/projects.json`) {
					return JSON.stringify([{ id: "p1", name: "repoA", path: REPO, defaultBaseBranch: "main" }]);
				}
				if (path === `${HOME}/data/${projectStorageKey(REPO)}/tasks.json`) {
					// Everything on disk belongs to an open task.
					return JSON.stringify([
						...["aaaaaaaa", "bbbbbbbb", "cccccccc", "dddddddd", "eeeeeeee", "99999999", "ffffffff"].map((id, i) => ({
							id: `${id}-0000-0000-0000-000000000000`,
							seq: 100 + i,
							status: "in-progress",
							createdAt: daysAgo(1),
						})),
					]);
				}
				throw new Error(`ENOENT: ${path}`);
			},
		});
		const out = renderWorktreeReport(collectWorktreeReport(deps));
		expect(out).toContain("Nothing reclaimable");
	});

	it("says how many reclaimable rows it did not print instead of truncating silently", () => {
		const many: WorktreeEntry[] = Array.from({ length: 20 }, (_, i) => ({
			projectName: "repoA",
			projectPath: REPO,
			slug: SLUG,
			shortId: String(i).padStart(8, "0"),
			dir: `${HOME}/worktrees/${SLUG}/${String(i).padStart(8, "0")}`,
			category: "orphaned",
			seq: null,
			taskStatus: null,
			branch: null,
			detachedHead: false,
			branchMerged: null,
			registeredInGit: true,
			bytes: MB,
			worktreeBytes: MB,
			lastActivity: daysAgo(90),
			ageDays: 90,
			ageBucket: "stale",
			reclaimableBytes: MB,
			needsForce: false,
			recommendation: "orphan",
		}));
		const out = renderWorktreeReport({
			projects: [],
			entries: many,
			totalBytes: 20 * MB,
			totalReclaimableBytes: 20 * MB,
			unmergedBytes: 0,
			conversations: [],
			conversationRecordsUnreadable: [],
			roots: [`${HOME}/worktrees`],
			rootMissing: false,
		});
		expect(out).toContain("5 more not shown");
	});
});

describe("parseDurationDays", () => {
	it("parses every unit and a bare day count", () => {
		for (const [raw, days] of [["30d", 30], ["2w", 14], ["6m", 180], ["1y", 365], ["45", 45]] as const) {
			expect(parseDurationDays(raw), raw).toBe(days);
		}
	});

	it("rejects empty, words, negative, zero, spaced and fractional values", () => {
		for (const raw of ["", "soon", "-5d", "0d", "3 months", "1.5w"]) {
			expect(parseDurationDays(raw), raw).toBeNull();
		}
	});
});

describe("prune", () => {
	function pruneWith(options: Parameters<typeof prune>[1], overrides: Partial<WorktreeScanDeps> = {}) {
		const removed: string[] = [];
		const gitCalls: string[][] = [];
		const deps = fixtureDeps({
			remove: (path) => {
				removed.push(path);
			},
			git: (repo, args) => {
				gitCalls.push(args);
				return fixtureDeps().git(repo, args);
			},
			...overrides,
		});
		// The report must come from deps that do NOT record calls, so the
		// assertions below only see what pruning itself did.
		const report = collectWorktreeReport(fixtureDeps(overrides.mtimeMs ? { mtimeMs: overrides.mtimeMs } : {}));
		return { outcomes: prune(report, options, deps), removed, gitCalls };
	}

	it("with --prune-orphans: removes an orphan's whole dir, only a teardown's worktree, refuses an unmerged orphan, and never touches an open task", () => {
		const { outcomes, removed, gitCalls } = pruneWith({ orphans: true, olderThanDays: null, forceUnmerged: false });
		expect(removed).toContain(`${HOME}/worktrees/${GONE_SLUG}/ffffffff`);
		expect(removed).toContain(`${HOME}/worktrees/${SLUG}/bbbbbbbb/worktree`);
		expect(removed).not.toContain(`${HOME}/worktrees/${SLUG}/bbbbbbbb`);
		expect(outcomes.find((o) => o.shortId === "bbbbbbbb")!.action).toBe("removed-worktree");
		expect(outcomes.find((o) => o.shortId === "ffffffff")!.action).toBe("removed-dir");

		const skipped = outcomes.find((o) => o.shortId === "cccccccc")!;
		expect(skipped.action).toBe("skipped");
		expect(skipped.freedBytes).toBe(0);
		expect(skipped.reason).toContain("--force-unmerged");
		expect(removed).not.toContain(`${HOME}/worktrees/${SLUG}/cccccccc`);

		// A merged branch goes with -d; an open task is never even an outcome.
		expect(gitCalls).toContainEqual(["branch", "-d", "dev3/task-bbbbbbbb"]);
		expect(outcomes.some((o) => o.shortId === "aaaaaaaa")).toBe(false);
	});

	it("deletes the unmerged orphan once the force flag is given, and prunes git's worktree registry once per repo", () => {
		const { outcomes, removed, gitCalls } = pruneWith({ orphans: true, olderThanDays: null, forceUnmerged: true });
		expect(removed).toContain(`${HOME}/worktrees/${SLUG}/cccccccc`);
		expect(outcomes.find((o) => o.shortId === "cccccccc")!.action).toBe("removed-dir");
		expect(gitCalls).toContainEqual(["branch", "-D", "dev3/task-cccccccc"]);
		expect(gitCalls.filter((c) => c[0] === "worktree" && c[1] === "prune")).toHaveLength(1);
	});

	it("leaves metadata directories alone unless --prune-older-than selects them", () => {
		const orphansOnly = pruneWith({ orphans: true, olderThanDays: null, forceUnmerged: false });
		expect(orphansOnly.removed).not.toContain(`${HOME}/worktrees/${SLUG}/dddddddd`);

		const byAge = pruneWith({ orphans: false, olderThanDays: 100, forceUnmerged: false });
		expect(byAge.removed.sort()).toEqual([`${HOME}/worktrees/${GONE_SLUG}/ffffffff`, `${HOME}/worktrees/${SLUG}/cccccccc`]);
	});

	it("lets --prune-older-than take old orphans and unfinished teardowns too, but never a still-open task's metadata", () => {
		const { removed, gitCalls } = pruneWith({ orphans: false, olderThanDays: 30, forceUnmerged: false });
		expect(removed.sort()).toEqual([
			`${HOME}/worktrees/${GONE_SLUG}/ffffffff`,
			`${HOME}/worktrees/${SLUG}/bbbbbbbb/worktree`,
			`${HOME}/worktrees/${SLUG}/cccccccc`,
			`${HOME}/worktrees/${SLUG}/dddddddd`,
		]);
		// The 200-day-old orphan on an unmerged branch goes, but its branch ref stays.
		expect(gitCalls.some((c) => c[0] === "branch" && c[1] === "-D")).toBe(false);
		expect(removed.some((p) => p.includes("aaaaaaaa"))).toBe(false);
		expect(removed).not.toContain(`${HOME}/worktrees/${SLUG}/99999999`);
	});

	it("keeps an unmerged branch's directory until 60 days old unless --force-unmerged", () => {
		const youngOrphans = { mtimeMs: () => NOW - 45 * 24 * 60 * 60 * 1000 };
		const plain = pruneWith({ orphans: false, olderThanDays: 14, forceUnmerged: false }, youngOrphans);
		expect(plain.removed).not.toContain(`${HOME}/worktrees/${SLUG}/cccccccc`);
		expect(plain.outcomes.find((o) => o.shortId === "cccccccc")?.action).toBe("skipped");

		const forced = pruneWith({ orphans: false, olderThanDays: 14, forceUnmerged: true }, youngOrphans);
		expect(forced.removed).toContain(`${HOME}/worktrees/${SLUG}/cccccccc`);
		expect(forced.gitCalls).toContainEqual(["branch", "-D", "dev3/task-cccccccc"]);
	});

	it("honours a --prune-older-than shorter than the report's 30-day suggestion", () => {
		const { removed } = pruneWith({ orphans: false, olderThanDays: 2, forceUnmerged: false });
		expect(removed).toContain(`${HOME}/worktrees/${SLUG}/eeeeeeee`);
		expect(removed).not.toContain(`${HOME}/worktrees/${SLUG}/99999999`);
	});

	describe("a worktree whose branch the agent renamed", () => {
		const TEARDOWN = `${HOME}/worktrees/${SLUG}/bbbbbbbb`;
		/** bbbbbbbb (completed 38 days ago, teardown never ran) checks out `head` instead of dev3/task-bbbbbbbb. */
		function renamedGit(head: string, merged: string[]): WorktreeScanDeps["git"] {
			return (repo, args) => {
				if (repo === REPO && args[0] === "worktree" && args[1] === "list") {
					return {
						status: 0,
						stdout: [
							`worktree ${HOME}/worktrees/${SLUG}/aaaaaaaa/worktree\nHEAD 1111\nbranch refs/heads/feat/dev3-open-work`,
							`worktree ${TEARDOWN}/worktree\nHEAD 2222\n${head}`,
							`worktree ${HOME}/worktrees/${SLUG}/cccccccc/worktree\nHEAD 3333\nbranch refs/heads/dev3/task-cccccccc`,
						].join("\n\n"),
					};
				}
				if (repo === REPO && args[0] === "for-each-ref") return { status: 0, stdout: "dev3/task-cccccccc\n" };
				if (repo === REPO && args[0] === "branch" && args[1] === "--merged") return { status: 0, stdout: merged.join("\n") };
				return fixtureDeps().git(repo, args);
			};
		}
		function run(head: string, merged: string[], forceUnmerged = false) {
			const git = renamedGit(head, merged);
			const removed: string[] = [];
			const gitCalls: string[][] = [];
			const report = collectWorktreeReport(fixtureDeps({ git }));
			const outcomes = prune(report, { orphans: false, olderThanDays: 14, forceUnmerged }, fixtureDeps({
				git: (repo, args) => {
					gitCalls.push(args);
					return git(repo, args);
				},
				remove: (path) => {
					removed.push(path);
				},
			}));
			return { report, outcomes, removed, gitCalls };
		}

		it("reports the checked-out branch, not the dev3/task-* name, and keeps it unmerged under the 60-day floor", () => {
			const { report, outcomes, removed } = run("branch refs/heads/fix/dev3-renamed", []);
			const e = entry(report.entries, "bbbbbbbb");
			expect(e.branch).toBe("fix/dev3-renamed");
			expect(e.branchMerged).toBe(false);
			expect(e.needsForce).toBe(true);

			expect(removed).not.toContain(`${TEARDOWN}/worktree`);
			const o = outcomes.find((x) => x.shortId === "bbbbbbbb")!;
			expect(o.action).toBe("skipped");
			expect(o.reason).toContain("fix/dev3-renamed");
		});

		it("removes a merged renamed branch's worktree but never deletes the renamed ref", () => {
			const { removed, gitCalls } = run("branch refs/heads/fix/dev3-renamed", ["fix/dev3-renamed"]);
			expect(removed).toContain(`${TEARDOWN}/worktree`);
			expect(gitCalls.some((c) => c[0] === "branch" && c.includes("fix/dev3-renamed"))).toBe(false);
		});

		it("keeps the renamed ref even when --force-unmerged deletes the worktree", () => {
			const { removed, gitCalls } = run("branch refs/heads/fix/dev3-renamed", [], true);
			expect(removed).toContain(`${TEARDOWN}/worktree`);
			expect(gitCalls.some((c) => c[0] === "branch" && c.includes("fix/dev3-renamed"))).toBe(false);
		});

		it("treats a detached HEAD as unmerged, because nothing proves its commits landed", () => {
			const { report, removed } = run("detached", []);
			const e = entry(report.entries, "bbbbbbbb");
			expect(e.detachedHead).toBe(true);
			expect(e.needsForce).toBe(true);
			expect(removed).not.toContain(`${TEARDOWN}/worktree`);
		});
	});

	it("reports a failed delete instead of claiming the space back", () => {
		const { outcomes } = pruneWith(
			{ orphans: true, olderThanDays: null, forceUnmerged: false },
			{
				remove: () => {
					throw new Error("EPERM");
				},
			},
		);
		const failed = outcomes.filter((o) => o.action === "failed");
		expect(failed.length).toBeGreaterThan(0);
		expect(failed[0]!.freedBytes).toBe(0);
		expect(failed[0]!.reason).toContain("EPERM");
	});
});

describe("renderPruneOutcomes", () => {
	it("says nothing was deleted when nothing matched; otherwise totals freed bytes and counts skipped and failed rows", () => {
		expect(renderPruneOutcomes([])).toContain("nothing was deleted");

		const out = renderPruneOutcomes([
			{ dir: "/d/a", shortId: "aaaaaaaa", projectName: "repoA", category: "orphaned", action: "removed-dir", freedBytes: GB, branchDeleted: "dev3/task-aaaaaaaa", reason: "whole task directory removed" },
			{ dir: "/d/b", shortId: "bbbbbbbb", projectName: "repoA", category: "orphaned", action: "skipped", freedBytes: 0, branchDeleted: null, reason: "not merged" },
			{ dir: "/d/c", shortId: "cccccccc", projectName: "repoA", category: "orphaned", action: "failed", freedBytes: 0, branchDeleted: null, reason: "EPERM" },
		]);
		expect(out).toContain("Freed 1.00 GB. 1 skipped, 1 failed.");
		expect(out).toContain("deleted branch dev3/task-aaaaaaaa");
	});
});

describe("formatBytes", () => {
	it("formats bytes, KB, MB and fractional GB", () => {
		for (const [bytes, expected] of [[0, "0 B"], [2048, "2 KB"], [5 * MB, "5 MB"], [2 * GB + 32 * MB, "2.03 GB"]] as const) {
			expect(formatBytes(bytes), String(bytes)).toBe(expected);
		}
	});
});

describe("dev3 doctor --worktrees", () => {
	let exitSpy: ReturnType<typeof vi.spyOn>;
	let outSpy: ReturnType<typeof vi.spyOn>;
	let errSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {
			throw new Error("exit");
		}) as never);
		outSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
		errSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
	});

	afterEach(() => {
		exitSpy.mockRestore();
		outSpy.mockRestore();
		errSpy.mockRestore();
	});

	const unusedDoctorDeps = {} as DoctorDeps;
	const stdout = (): string => outSpy.mock.calls.map((c: unknown[]) => String(c[0])).join("");

	it("reports without deleting anything and exits 0", async () => {
		const removed: string[] = [];
		const deps = fixtureDeps({ remove: (p) => void removed.push(p) });
		await expect(handleDoctor({ flags: { worktrees: "true" }, positional: [] }, unusedDoctorDeps, deps)).rejects.toThrow("exit");
		expect(removed).toEqual([]);
		expect(exitSpy).toHaveBeenCalledWith(CLI_EXIT_CODE_SUCCESS);
		expect(stdout()).toContain("RECLAIMABLE");
	});

	it("emits the whole report plus prune outcomes as JSON", async () => {
		await expect(
			handleDoctor({ flags: { worktrees: "true", json: "true" }, positional: [] }, unusedDoctorDeps, fixtureDeps()),
		).rejects.toThrow("exit");
		const parsed = JSON.parse(stdout()) as { worktrees: { entries: WorktreeEntry[] }; pruned: unknown[] };
		expect(parsed.worktrees.entries.length).toBe(7);
		expect(parsed.pruned).toEqual([]);
	});

	it("exits with the prune-incomplete code when an unmerged orphan was skipped, and 0 when the prune reclaimed everything", async () => {
		await expect(
			handleDoctor({ flags: { worktrees: "true", "prune-orphans": "true" }, positional: [] }, unusedDoctorDeps, fixtureDeps()),
		).rejects.toThrow("exit");
		expect(exitSpy).toHaveBeenLastCalledWith(CLI_EXIT_CODE_PRUNE_INCOMPLETE);

		await expect(
			handleDoctor(
				{ flags: { worktrees: "true", "prune-orphans": "true", "force-unmerged": "true" }, positional: [] },
				unusedDoctorDeps,
				fixtureDeps(),
			),
		).rejects.toThrow("exit");
		expect(exitSpy).toHaveBeenLastCalledWith(CLI_EXIT_CODE_SUCCESS);
	});

	it("reports large shared media and deletes the old ones only with --prune-media-older-than", async () => {
		const images = `${HOME}/worktrees/${SLUG}/shared-images`;
		const removed: string[] = [];
		const base = fixtureDeps();
		const media = fixtureDeps({
			exists: (path) => path === images || base.exists(path),
			walkFiles: (dir) => (dir === images ? [{ path: `${images}/clip.mp4`, bytes: 30 * MB, changedMs: NOW - 90 * 24 * 60 * 60 * 1000 }] : []),
			remove: (path) => {
				removed.push(path);
			},
		});
		await expect(handleDoctor({ flags: { worktrees: "true" }, positional: [] }, unusedDoctorDeps, media)).rejects.toThrow("exit");
		expect(stdout()).toContain("Images/videos older than 60d and not held: 1 files");
		expect(removed).not.toContain(`${images}/clip.mp4`);

		await expect(
			handleDoctor({ flags: { worktrees: "true", "prune-media-older-than": "60d" }, positional: [] }, unusedDoctorDeps, media),
		).rejects.toThrow("exit");
		expect(removed).toContain(`${images}/clip.mp4`);
	});

	it("rejects an unparsable or missing --prune-older-than / --prune-media-older-than value", async () => {
		const cases: Array<Record<string, string>> = [
			{ "prune-media-older-than": "later" },
			{ "prune-older-than": "soon" },
			{ "prune-older-than": "true" },
		];
		for (const flags of cases) {
			exitSpy.mockClear();
			await expect(
				handleDoctor({ flags: { worktrees: "true", ...flags }, positional: [] }, unusedDoctorDeps, fixtureDeps()),
				JSON.stringify(flags),
			).rejects.toThrow("exit");
			expect(exitSpy, JSON.stringify(flags)).toHaveBeenCalledWith(CLI_EXIT_CODE_USAGE_ERROR);
		}
		expect(errSpy.mock.calls.map((c: unknown[]) => String(c[0])).join("")).toContain("30d");
	});

	describe("diff snapshots", () => {
		const realDisk = (dev3Home: string): Partial<WorktreeScanDeps> => ({
			dev3Home,
			exists: existsSync,
			listDirs: (dir) => readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name),
		});
		let home: string;
		let diffsDir: string;

		beforeEach(() => {
			home = mkdtempSync(join(tmpdir(), "dev3-doctor-diffs-"));
			diffsDir = join(home, "worktrees", SLUG, "aaaaaaaa", "diffs");
			mkdirSync(diffsDir, { recursive: true });
			writeFileSync(join(diffsDir, "2026-03-10T19-23-18.patch"), "diff --git a/x b/x\n".repeat(500));
			utimesSync(join(diffsDir, "2026-03-10T19-23-18.patch"), new Date(NOW - 86_400_000), new Date(NOW - 86_400_000));
		});

		afterEach(() => {
			rmSync(home, { recursive: true, force: true });
		});

		it("only counts plain snapshots without --gzip-diffs", async () => {
			await expect(
				handleDoctor({ flags: { worktrees: "true" }, positional: [] }, unusedDoctorDeps, fixtureDeps(realDisk(home))),
			).rejects.toThrow("exit");
			expect(stdout()).toContain("Uncompressed diff snapshots: 1 file in 1 task dirs");
			expect(stdout()).toContain("--gzip-diffs");
			expect(readdirSync(diffsDir)).toEqual(["2026-03-10T19-23-18.patch"]);
		});

		it("gzips them with --gzip-diffs", async () => {
			await expect(
				handleDoctor(
					{ flags: { worktrees: "true", "gzip-diffs": "true", json: "true" }, positional: [] },
					unusedDoctorDeps,
					fixtureDeps(realDisk(home)),
				),
			).rejects.toThrow("exit");
			const parsed = JSON.parse(stdout()) as { diffs: { gzipped: { compressed: number; bytesBefore: number; bytesAfter: number } } };
			expect(parsed.diffs.gzipped.compressed).toBe(1);
			expect(parsed.diffs.gzipped.bytesAfter).toBeLessThan(parsed.diffs.gzipped.bytesBefore);
			expect(readdirSync(diffsDir)).toEqual(["2026-03-10T19-23-18.patch.gz"]);
			expect(exitSpy).toHaveBeenCalledWith(CLI_EXIT_CODE_SUCCESS);
		});
	});
});

describe("collectWorktreeReport — harness task dirs", () => {
	const ROOT = `${HOME}/harness-worktrees`;
	const base = fixtureDeps();
	const deps = fixtureDeps({
		listDirs: (dir) => {
			if (dir === ROOT) return [SLUG];
			if (dir === `${ROOT}/${SLUG}`) return ["12345678", "87654321"];
			return base.listDirs(dir);
		},
		exists: (path) =>
			[ROOT, `${ROOT}/${SLUG}/12345678`, `${ROOT}/${SLUG}/12345678/worktree`, `${ROOT}/${SLUG}/87654321`].includes(path) || base.exists(path),
		// The setting is off, yet doctor still reads the harness file: a hidden task is not an orphan.
		readFile: (path) =>
			path === `${HOME}/data/${SLUG}/harness-tasks.json`
				? JSON.stringify([{ id: "12345678-0000-0000-0000-000000000000", seq: 20, status: "in-progress", createdAt: daysAgo(1) }])
				: base.readFile(path),
	});

	it("scans the harness root and matches its dirs against harness-tasks.json", () => {
		const r = collectWorktreeReport(deps);
		expect(r.roots).toEqual([`${HOME}/worktrees`, ROOT]);
		expect(entry(r.entries, "12345678")).toMatchObject({ dir: `${ROOT}/${SLUG}/12345678`, category: "live-open" });
		expect(entry(r.entries, "87654321").category).not.toBe("live-open");
		expect(entry(r.entries, "aaaaaaaa").category).toBe("live-open");
	});

	it("reads an imported harness file, which is an envelope rather than an array", () => {
		const enveloped = fixtureDeps({
			...deps,
			readFile: (path) =>
				path === `${HOME}/data/${SLUG}/harness-tasks.json`
					? JSON.stringify({ importedInto: "tasks.json", records: [{ id: "12345678-0000-0000-0000-000000000000", seq: 20, status: "in-progress", createdAt: daysAgo(1) }] })
					: base.readFile(path),
		});
		expect(entry(collectWorktreeReport(enveloped).entries, "12345678").category).toBe("live-open");
	});
});

describe("dev3 conversation folders", () => {
	const REPO_B = "/src/repoB";
	const VIRTUAL = "/virtual/ops";
	const P1 = { id: "p1", name: "repoA", path: REPO, defaultBaseBranch: "main" };
	const P2 = { id: "p2", name: "repoB", path: REPO_B, storageRoot: "project" as const };
	const P3 = { id: "p3", name: "Operations", path: VIRTUAL, kind: "virtual" as const };
	const HARNESS = harnessDataRoot(HOME, P1);
	const HARNESS_B = harnessDataRoot(HOME, P2);
	const LIVE = "aaaaaaaa-0000-0000-0000-000000000000";
	const DONE = "bbbbbbbb-0000-0000-0000-000000000000";
	const GONE = "77777777-0000-0000-0000-000000000000";
	const OLD = NOW - 30 * 24 * 60 * 60 * 1000;
	const base = fixtureDeps();
	const enoent = (path: string) => Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });

	interface World {
		files: Map<string, string>;
		folders: Map<string, string[]>;
		removed: string[];
		changedMs: Map<string, number>;
		/** Files that exist but refuse to be read. */
		denied: Set<string>;
	}

	function world(): World {
		return {
			files: new Map([
				[`${HOME}/projects.json`, JSON.stringify([P1, P2])],
				[projectTasksFile(HOME, P1), JSON.stringify(TASKS)],
			]),
			folders: new Map([[HARNESS, [LIVE, DONE, GONE, "not-a-task"]]]),
			removed: [],
			changedMs: new Map(),
			denied: new Set(),
		};
	}

	function depsOf(w: World, overrides: Partial<WorktreeScanDeps> = {}): WorktreeScanDeps {
		return fixtureDeps({
			readFile: (path) => {
				if (w.denied.has(path)) throw Object.assign(new Error(`EACCES: ${path}`), { code: "EACCES" });
				const text = w.files.get(path);
				if (text === undefined) throw enoent(path);
				return text;
			},
			exists: (path) => w.files.has(path) || w.denied.has(path) || w.folders.has(path) || base.exists(path),
			listDirs: (dir) => w.folders.get(dir) ?? base.listDirs(dir),
			dirSizes: (dirs) => new Map(dirs.map((d) => [d, d.endsWith(GONE) ? 3 * MB : d.includes("/harness") ? 2 * MB : (base.dirSizes([d]).get(d) ?? 0)])),
			mtimeMs: (path) => w.changedMs.get(path) ?? OLD,
			walkFiles: () => [],
			remove: (path) => w.removed.push(path),
			...overrides,
		});
	}

	const harnessRemoved = (w: World) => w.removed.filter((p) => p.includes("/harness"));
	const scan = (d: WorktreeScanDeps) => collectWorktreeReport(d, { conversations: true });

	it("lists each folder with its task, and marks one no task record names as orphaned", () => {
		const r = scan(depsOf(world()));
		expect(r.conversations.map((c) => [c.taskId, c.taskStatus, c.orphaned, c.bytes])).toEqual([
			[GONE, null, true, 3 * MB],
			[LIVE, "in-progress", false, 2 * MB],
			[DONE, "completed", false, 2 * MB],
		].sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
		expect(r.conversationRecordsUnreadable).toEqual([]);
		expect(r.totalReclaimableBytes - collectWorktreeReport(base).totalReclaimableBytes).toBe(3 * MB);
	});

	it("reports their size, finished tasks' share, and the orphans with the flag that removes them", () => {
		const out = renderWorktreeReport(scan(depsOf(world())));
		expect(out).toContain("dev3 conversations: 3 folders, 7 MB (2 MB of finished tasks), text kept until each task is deleted.");
		expect(out).toContain("1 with no task record found (3 MB): dev3 doctor --worktrees --prune-orphans");
	});

	it("removes only the orphan, and only with --prune-orphans", () => {
		const w = world();
		const d = depsOf(w);
		const report = scan(d);
		prune(report, { orphans: false, olderThanDays: 1, forceUnmerged: true }, d);
		expect(harnessRemoved(w)).toEqual([]);
		const outcomes = prune(report, { orphans: true, olderThanDays: null, forceUnmerged: false }, d);
		expect(harnessRemoved(w)).toEqual([`${HARNESS}/${GONE}`]);
		expect(outcomes.find((o) => o.category === "orphaned-conversation")).toMatchObject({ action: "removed-dir", freedBytes: 3 * MB });
	});

	it("is neither scanned nor touched by the daily cleanup", () => {
		const w = world();
		const listed: string[] = [];
		const d = depsOf(w);
		runWorktreeCleanup({ ...d, listDirs: (dir) => (listed.push(dir), d.listDirs(dir)) });
		expect(harnessRemoved(w)).toEqual([]);
		expect(listed.filter((dir) => dir.includes("/harness"))).toEqual([]);
	});

	it("keeps a folder owned through any record file: another project, a virtual one, the legacy harness file, a hidden dev3 task", () => {
		const w = world();
		const ids = {
			movedAway: "10000000-0000-0000-0000-000000000000",
			inVirtual: "20000000-0000-0000-0000-000000000000",
			legacyArray: "30000000-0000-0000-0000-000000000000",
			legacyEnvelope: "40000000-0000-0000-0000-000000000000",
			hidden: "50000000-0000-0000-0000-000000000000",
			inProjectRoot: "60000000-0000-0000-0000-000000000000",
		};
		w.files.set(`${HOME}/virtual-projects.json`, JSON.stringify([P3]));
		// A move copies before it deletes: a crash leaves the folder in the old project, owned by the new one.
		w.files.set(projectTasksFile(HOME, P2), JSON.stringify([{ id: ids.movedAway, seq: 1, status: "in-progress" }]));
		w.files.set(projectTasksFile(HOME, P3), JSON.stringify([{ id: ids.inVirtual, seq: 2, status: "todo" }]));
		w.files.set(projectHarnessTasksFile(HOME, P1), JSON.stringify([{ id: ids.legacyArray, seq: 3, status: "in-progress" }]));
		w.files.set(projectHarnessTasksFile(HOME, P2), JSON.stringify({ importedInto: "tasks.json", records: [{ id: ids.legacyEnvelope, seq: 4, status: "in-progress" }] }));
		w.files.set(projectTasksFile(HOME, P1), JSON.stringify([...TASKS, { id: ids.hidden, seq: 5, status: "in-progress", agentId: "builtin-dev3" }]));
		w.folders.set(HARNESS, [GONE, ids.movedAway, ids.inVirtual, ids.legacyArray, ids.legacyEnvelope, ids.hidden]);
		w.folders.set(HARNESS_B, [ids.inProjectRoot]);
		w.files.set(projectTasksFile(HOME, P2), JSON.stringify([{ id: ids.movedAway, seq: 1, status: "in-progress" }, { id: ids.inProjectRoot, seq: 6, status: "in-progress" }]));
		const d = depsOf(w);
		const report = scan(d);
		expect(report.conversations.filter((c) => c.orphaned).map((c) => c.taskId)).toEqual([GONE]);
		expect(report.conversations.map((c) => c.dir)).toContain(`${HARNESS_B}/${ids.inProjectRoot}`);
		prune(report, { orphans: true, olderThanDays: null, forceUnmerged: false }, d);
		expect(harnessRemoved(w)).toEqual([`${HARNESS}/${GONE}`]);
	});

	describe("fails closed when a record file cannot be read in full (review 2589 B1)", () => {
		const cases: Array<[string, (w: World) => void]> = [
			["a truncated tasks.json in another project", (w) => w.files.set(projectTasksFile(HOME, P2), '[{"id":"22222222-0000-0000-0000-000000000000","seq":2')],
			["a tasks.json it may not read", (w) => w.denied.add(projectTasksFile(HOME, P2))],
			["a record without an id", (w) => w.files.set(projectTasksFile(HOME, P2), JSON.stringify([{ seq: 2 }]))],
			["an object that is no record list", (w) => w.files.set(projectHarnessTasksFile(HOME, P1), JSON.stringify({ tasks: [] }))],
			["an unreadable virtual-projects.json", (w) => w.files.set(`${HOME}/virtual-projects.json`, "{")],
			["an unreadable projects.json", (w) => w.denied.add(`${HOME}/projects.json`)],
		];
		it.each(cases)("%s: no folder anywhere is an orphan, and the prune removes none", (_name, breakIt) => {
			const w = world();
			const d = depsOf(w);
			breakIt(w);
			const report = scan(d);
			expect(report.conversationRecordsUnreadable.length).toBeGreaterThan(0);
			expect(report.conversations.some((c) => c.orphaned)).toBe(false);
			expect(renderWorktreeReport(report)).not.toContain("with no task record found");
			prune(report, { orphans: true, olderThanDays: null, forceUnmerged: false }, d);
			expect(harnessRemoved(w)).toEqual([]);
		});

		it("says which file could not be read and that nothing is pruned", () => {
			const w = world();
			w.files.set(projectTasksFile(HOME, P2), "[");
			const out = renderWorktreeReport(scan(depsOf(w)));
			expect(out).toContain(`Not checked for orphans: ${projectTasksFile(HOME, P2)} could not be read, so --prune-orphans removes none of them.`);
		});
	});

	it("reads ownership again right before the removal: a task recorded since the scan keeps its folder (review 2589 W2)", () => {
		const w = world();
		const d = depsOf(w);
		const report = scan(d);
		w.files.set(projectTasksFile(HOME, P1), JSON.stringify([...TASKS, { id: GONE, seq: 77, status: "todo" }]));
		const outcomes = prune(report, { orphans: true, olderThanDays: null, forceUnmerged: false }, d);
		expect(harnessRemoved(w)).toEqual([]);
		expect(outcomes.find((o) => o.category === "orphaned-conversation")).toMatchObject({ action: "skipped", reason: "kept: task <seq:77> records it now" });
	});

	it("keeps a record file that broke since the scan from letting the removal through", () => {
		const w = world();
		const d = depsOf(w);
		const report = scan(d);
		w.files.set(projectTasksFile(HOME, P1), "[");
		prune(report, { orphans: true, olderThanDays: null, forceUnmerged: false }, d);
		expect(harnessRemoved(w)).toEqual([]);
	});

	it("keeps an orphan that changed within a day, says so, and leaves it out of the reclaimable total (review 2589 W2)", () => {
		const w = world();
		const d = depsOf(w, { walkFiles: (dir) => (dir.endsWith(GONE) ? [{ path: `${dir}/s.jsonl`, bytes: 1, changedMs: NOW - 60 * 60 * 1000 }] : []) });
		const report = scan(d);
		expect(report.conversations.find((c) => c.taskId === GONE)).toMatchObject({ orphaned: true, recentlyChanged: true });
		expect(report.totalReclaimableBytes).toBe(collectWorktreeReport(base).totalReclaimableBytes);
		expect(renderWorktreeReport(report)).toContain("1 with no task record found (3 MB): 1 changed within 24 h, kept until older");
		const outcomes = prune(report, { orphans: true, olderThanDays: null, forceUnmerged: false }, d);
		expect(harnessRemoved(w)).toEqual([]);
		expect(outcomes.find((o) => o.category === "orphaned-conversation")).toMatchObject({ action: "skipped" });
	});

	it("warns and exits incomplete when an unreadable projects.json hides every folder (review 2589 N-D1)", async () => {
		const w = world();
		w.files.set(`${HOME}/projects.json`, "[");
		const report = scan(depsOf(w));
		expect(report.conversations).toEqual([]);
		expect(renderWorktreeReport(report)).toContain(`Not checked for orphans: ${HOME}/projects.json could not be read`);
		const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {
			throw new Error("exit");
		}) as never);
		const outSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
		try {
			await expect(handleDoctor({ flags: { worktrees: "true", "prune-orphans": "true" }, positional: [] }, {} as DoctorDeps, depsOf(w))).rejects.toThrow("exit");
			expect(exitSpy).toHaveBeenLastCalledWith(CLI_EXIT_CODE_PRUNE_INCOMPLETE);
		} finally {
			exitSpy.mockRestore();
			outSpy.mockRestore();
		}
	});

	it("exits with the prune-incomplete code when --prune-orphans could not classify the folders", async () => {
		const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {
			throw new Error("exit");
		}) as never);
		const outSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
		try {
			const w = world();
			w.files.set(projectTasksFile(HOME, P2), "[");
			await expect(handleDoctor({ flags: { worktrees: "true", "prune-orphans": "true" }, positional: [] }, {} as DoctorDeps, depsOf(w))).rejects.toThrow("exit");
			expect(exitSpy).toHaveBeenLastCalledWith(CLI_EXIT_CODE_PRUNE_INCOMPLETE);
			expect(harnessRemoved(w)).toEqual([]);
		} finally {
			exitSpy.mockRestore();
			outSpy.mockRestore();
		}
	});
});
