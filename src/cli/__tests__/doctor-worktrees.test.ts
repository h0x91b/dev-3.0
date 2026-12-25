import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { collectWorktreeReport, prune, renderWorktreeReport, type WorktreeEntry, type WorktreeScanDeps } from "../commands/doctor-worktrees";
import { handleDoctor, type DoctorDeps } from "../commands/doctor";
import { projectStorageKey } from "../../shared/project-storage-key";
import { harnessDataRoot, projectHarnessTasksFile, projectTasksFile } from "../../shared/project-storage";
import { CLI_EXIT_CODE_PRUNE_INCOMPLETE, CLI_EXIT_CODE_SUCCESS } from "../../shared/cli-exit-codes";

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

		it("removes a merged renamed branch's worktree but never deletes the renamed ref", () => {
			const { removed, gitCalls } = run("branch refs/heads/fix/dev3-renamed", ["fix/dev3-renamed"]);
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
});
