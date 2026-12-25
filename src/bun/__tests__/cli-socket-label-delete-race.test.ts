import { afterAll, describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { CliRequest, Label, Project, Task } from "../../shared/types";

const tempHome = mkdtempSync(join(tmpdir(), "dev3-label-race-"));
const dev3Home = join(tempHome, ".dev3.0");
const originalHome = process.env.HOME;

const LABEL_DELETED = "label-deleted-1111";
const LABEL_KEPT = "label-kept-2222";
const LABEL_CONCURRENT = "label-concurrent-3333";

/**
 * One frozen identity per test, handed to the body instead of read from module
 * scope.
 *
 * These tests suspend a `label.delete` handler on purpose, and a suspended test
 * that blows its time budget does NOT stop running: vitest fails it and starts
 * the next one while the abandoned body carries on. Per-test projects alone did
 * not separate them, because the body read the project id/path/slug from mutable
 * module scope LAZILY — so a corpse reaching `seed()` after the next test began
 * picked up THAT test's identity and wrote its fixture, and its injected
 * concurrent write, into that test's tasks.json. A context created synchronously
 * before the body's first await can only ever address its own project.
 *
 * `$HOME` cannot be varied per test instead: `vi.mock("../data")` keeps one
 * module instance alive for the whole file, so `vi.resetModules()` never
 * re-resolves `paths.ts` and `DEV3_HOME` is fixed at first import.
 */
interface TestCtx {
	readonly projectId: string;
	readonly projectPath: string;
	/** `projectSlug()` in git.ts: `/tmp/label-race-project-3` → `tmp-label-race-project-3`. */
	readonly projectSlug: string;
}

let testIndex = 0;
/** Every project seeded so far — projects.json is one shared file at the home root. */
const seededProjects: Project[] = [];

/**
 * Concurrent writes to inject once, keyed by the project whose `loadTasks` fires
 * them. Keying matters as much as the context does: a single shared slot let a
 * corpse arm an injection that the next test's handler then triggered.
 */
const injectAfterLoad = new Map<string, () => Promise<void>>();

vi.mock("../data", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../data")>();
	return {
		...actual,
		loadTasks: vi.fn(async (project: Project) => {
			const snapshot = await actual.loadTasks(project);
			const inject = injectAfterLoad.get(project.id);
			if (inject) {
				injectAfterLoad.delete(project.id);
				await inject();
			}
			return snapshot;
		}),
	};
});

// Break the electrobun import chain (../rpc-handlers → rpc-handlers/shared →
// ../electrobun-platform) so cli-socket-server can be imported under vitest.
// The label.delete handler only consumes getPushMessage from this barrel.
vi.mock("../rpc-handlers", () => ({
	isActive: vi.fn(() => true),
	activateTask: vi.fn(),
	getPushMessage: vi.fn(() => null),
	getPushMessageLocal: vi.fn(() => null),
	moveTask: vi.fn(),
	triggerColumnAgentIfNeeded: vi.fn(),
	notifyWatchedTaskStatusChange: vi.fn(),
}));

vi.mock("../rpc-handlers/tmux-pty", () => ({
	getDevServerStatus: vi.fn(),
	runDevServer: vi.fn(),
	stopDevServer: vi.fn(),
	restartDevServer: vi.fn(),
}));

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

function makeProject(ctx: TestCtx, overrides?: Partial<Project>): Project {
	return {
		id: ctx.projectId,
		name: "Label Race Project",
		path: ctx.projectPath,
		setupScript: "",
		devScript: "",
		cleanupScript: "",
		defaultBaseBranch: "main",
		createdAt: "2026-04-15T00:00:00.000Z",
		labels: [],
		...overrides,
	};
}

function makeTask(ctx: TestCtx, overrides?: Partial<Task>): Task {
	return {
		id: "task-1",
		seq: 1,
		projectId: ctx.projectId,
		title: "Label race task",
		description: "Label race task",
		status: "in-progress",
		baseBranch: "main",
		worktreePath: null,
		branchName: null,
		groupId: null,
		variantIndex: null,
		agentId: null,
		configId: null,
		createdAt: "2026-04-15T00:00:00.000Z",
		updatedAt: "2026-04-15T00:00:00.000Z",
		notes: [],
		...overrides,
	};
}

const LABELS: Label[] = [
	{ id: LABEL_DELETED, name: "Deleted", color: "#ef4444" },
	{ id: LABEL_KEPT, name: "Kept", color: "#3b82f6" },
	{ id: LABEL_CONCURRENT, name: "Concurrent", color: "#22c55e" },
];

function seed(ctx: TestCtx, tasks: Task[], labels: Label[] = LABELS): Project {
	const project = makeProject(ctx, { labels });
	const existing = seededProjects.findIndex((p) => p.id === project.id);
	if (existing === -1) seededProjects.push(project);
	else seededProjects[existing] = project;
	writeFileSync(join(dev3Home, "projects.json"), JSON.stringify(seededProjects, null, 2));
	mkdirSync(join(dev3Home, "data", ctx.projectSlug), { recursive: true });
	writeFileSync(join(dev3Home, "data", ctx.projectSlug, "tasks.json"), JSON.stringify(tasks, null, 2));
	return project;
}

function readTasksRaw(ctx: TestCtx): Task[] {
	return JSON.parse(readFileSync(join(dev3Home, "data", ctx.projectSlug, "tasks.json"), "utf8")) as Task[];
}

function makeRequest(method: string, params: Record<string, unknown>): CliRequest {
	return { id: "req-1", method, params };
}

/** Begin a test on state nothing already in flight can reach. */
function freshCtx(): TestCtx {
	vi.resetModules();
	process.env.HOME = tempHome;
	testIndex += 1;
	mkdirSync(dev3Home, { recursive: true });
	return {
		projectId: `proj-${testIndex}`,
		projectPath: `/tmp/label-race-project-${testIndex}`,
		projectSlug: `tmp-label-race-project-${testIndex}`,
	};
}

/**
 * Two dynamic imports, several file locks and a JSON round-trip per test. The
 * default 5s budget is not a correctness signal on a box that routinely runs
 * many agents at once, and blowing it is what produces the abandoned bodies the
 * context above defends against.
 */
const RACE_TEST_TIMEOUT = 30_000;

function raceIt(name: string, fn: (ctx: TestCtx) => Promise<void>): void {
	it(name, () => fn(freshCtx()), RACE_TEST_TIMEOUT);
}

describe("cli-socket label.delete — lost-update race", () => {
	afterAll(() => {
		process.env.HOME = originalHome;
		rmSync(tempHome, { recursive: true, force: true });
	});

	raceIt("does not clobber a concurrent labelIds change made after the snapshot is read", async (ctx) => {
		const data = await import("../data");
		const { handleRequest } = await import("../cli-socket-server");

		const project = seed(ctx, [makeTask(ctx, { id: "task-1", labelIds: [LABEL_DELETED, LABEL_KEPT] })]);

		// Concurrent UI write: user adds LABEL_CONCURRENT to the task in the window
		// between the handler's loadTasks() and its per-task update.
		injectAfterLoad.set(ctx.projectId, async () => {
			await data.updateTask(project, "task-1", {
				labelIds: [LABEL_DELETED, LABEL_KEPT, LABEL_CONCURRENT],
			});
		});

		const resp = await handleRequest(makeRequest("label.delete", { projectId: ctx.projectId, labelId: LABEL_DELETED }));
		expect(resp.ok).toBe(true);

		const [task] = readTasksRaw(ctx);
		// The deleted label must be gone...
		expect(task.labelIds).not.toContain(LABEL_DELETED);
		// ...and the kept label must survive...
		expect(task.labelIds).toContain(LABEL_KEPT);
		// ...and crucially the concurrently-added label must NOT be lost.
		expect(task.labelIds).toContain(LABEL_CONCURRENT);
	});
});
