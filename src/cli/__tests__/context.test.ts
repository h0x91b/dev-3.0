import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { stampTaskIndex, taskIndexOf, taskIndexPath } from "../../shared/task-context-index";
import { renameSync, existsSync, mkdirSync, writeFileSync, rmSync, statSync } from "node:fs";
import { requireTestSandbox } from "../../../test-isolation";

// The hooks below delete settings.json and projects.json under HOME, so HOME must be a sandbox.
requireTestSandbox();

const HOME = process.env.HOME || "/tmp";
const WORKTREES_DIR = `${HOME}/.dev3.0/worktrees`;
const DATA_DIR = `${HOME}/.dev3.0/data`;
const PROJECTS_FILE = `${HOME}/.dev3.0/projects.json`;

// We need a unique slug to avoid interfering with real data
const TEST_SLUG = "test-cli-context-project";
const TEST_SHORT_ID = "aabbccdd";
const TEST_PROJECT_ID = "proj-test-123";
const TEST_TASK_ID = "aabbccdd-1111-2222-3333-444444444444";

const TEST_WORKTREE = `${WORKTREES_DIR}/${TEST_SLUG}/${TEST_SHORT_ID}/worktree`;
const TEST_TASK_DATA_DIR = `${DATA_DIR}/${TEST_SLUG}`;

let originalProjectsContent: string | null = null;

beforeEach(() => {
	// These tests may run inside a real dev3 agent pane where DEV3_TASK_ID is set;
	// clear it so detectContext's env fallback doesn't resolve the real task when a
	// test passes a non-worktree path expecting null.
	delete process.env.DEV3_TASK_ID;
	// Save original projects.json if it exists
	if (existsSync(PROJECTS_FILE)) {
		const { readFileSync } = require("node:fs");
		originalProjectsContent = readFileSync(PROJECTS_FILE, "utf-8");
	}

	// Create test worktree directory
	mkdirSync(TEST_WORKTREE, { recursive: true });

	// Create test task data
	mkdirSync(TEST_TASK_DATA_DIR, { recursive: true });
	writeFileSync(
		`${TEST_TASK_DATA_DIR}/tasks.json`,
		JSON.stringify([{ id: TEST_TASK_ID }]),
	);

	// Write projects.json with our test project appended
	const existingProjects = originalProjectsContent ? JSON.parse(originalProjectsContent) : [];
	const testProject = {
		id: TEST_PROJECT_ID,
		name: "Test Project",
		path: `/${TEST_SLUG.replaceAll("-", "/")}`,
	};
	// Only add if not already present
	if (!existingProjects.find((p: { id: string }) => p.id === TEST_PROJECT_ID)) {
		existingProjects.push(testProject);
	}
	writeFileSync(PROJECTS_FILE, JSON.stringify(existingProjects));
});

afterEach(() => {
	// Clean up test worktree dir
	const testWorktreeParent = `${WORKTREES_DIR}/${TEST_SLUG}`;
	if (existsSync(testWorktreeParent)) {
		rmSync(testWorktreeParent, { recursive: true });
	}

	// Clean up test task data
	if (existsSync(TEST_TASK_DATA_DIR)) {
		rmSync(TEST_TASK_DATA_DIR, { recursive: true });
	}

	// Restore original projects.json
	if (originalProjectsContent !== null) {
		writeFileSync(PROJECTS_FILE, originalProjectsContent);
	} else if (existsSync(PROJECTS_FILE)) {
		rmSync(PROJECTS_FILE);
	}
});

describe("CLI task index", () => {
	const file = `${TEST_TASK_DATA_DIR}/tasks.json`;
	const rows = [
		{ id: TEST_TASK_ID, title: "first", seq: 1 },
		{ id: TEST_TASK_ID.replace("1111", "2222"), title: "second", seq: 2 },
	];
	const board = JSON.stringify(rows);

	beforeEach(() => {
		writeFileSync(file, board);
	});

	it("rejects both cached and on-disk identities after a same-size older-app save", async () => {
		const { detectContext } = await import("../context");
		writeFileSync(taskIndexPath(file), stampTaskIndex(taskIndexOf(rows), statSync(file, { bigint: true })));
		expect(detectContext(TEST_WORKTREE)?.taskId).toBe(TEST_TASK_ID);
		writeFileSync(file + ".tmp", JSON.stringify([...rows].reverse()));
		renameSync(file + ".tmp", file);
		expect(detectContext(TEST_WORKTREE)?.taskId).toBe(rows[1].id);
	});
});

describe("detectContext", () => {
	it("detects context from a worktree path or a nested dir, and null outside a worktree", async () => {
		const { detectContext } = await import("../context");
		expect(detectContext("/tmp/random-dir")).toBeNull();
		expect(detectContext(TEST_WORKTREE)).toMatchObject({ projectId: TEST_PROJECT_ID, taskId: TEST_TASK_ID });
		const nestedDir = `${TEST_WORKTREE}/src/components`;
		mkdirSync(nestedDir, { recursive: true });

		const ctx = detectContext(nestedDir);
		expect(ctx).not.toBeNull();
		expect(ctx!.projectId).toBe(TEST_PROJECT_ID);
		expect(ctx!.taskId).toBe(TEST_TASK_ID);
	});
});

describe("in-project storage root", () => {
	const REPO = `${HOME}/.dev3.0/cli-context-inproject-repo`;
	const SHORT = "ccddeeff";
	const TASK_ID = `${SHORT}-1111-2222-3333-444444444444`;
	const TASK_DIR = `${REPO}/.dev3/worktrees/${SHORT}`;
	const IN_PROJECT_ID = "proj-inproject-1";

	beforeEach(() => {
		mkdirSync(`${TASK_DIR}/worktree`, { recursive: true });
		mkdirSync(`${REPO}/.dev3/data`, { recursive: true });
		writeFileSync(`${REPO}/.dev3/data/tasks.json`, JSON.stringify([{ id: TASK_ID, taskDirLocation: "project" }]));
		const { readFileSync } = require("node:fs");
		const projects = JSON.parse(readFileSync(PROJECTS_FILE, "utf-8"));
		projects.push({ id: IN_PROJECT_ID, name: "In Project", path: REPO, storageRoot: "project" });
		writeFileSync(PROJECTS_FILE, JSON.stringify(projects));
	});

	afterEach(() => {
		rmSync(REPO, { recursive: true, force: true });
	});

	it("detects the task from an in-project worktree path and reads the project's tasks.json", async () => {
		const { detectContext } = await import("../context");
		const nested = `${TASK_DIR}/worktree/src`;
		mkdirSync(nested, { recursive: true });
		const ctx = detectContext(nested);
		expect(ctx).toMatchObject({ projectId: IN_PROJECT_ID, taskId: TASK_ID, worktreePath: `${TASK_DIR}/worktree` });
	});
});

describe("detectContext with sandbox HOME mismatch", () => {
	const REAL_HOME = process.env.HOME || "/tmp";
	const SANDBOX_HOME = "/tmp";

	afterEach(() => {
		// Restore real HOME
		process.env.HOME = REAL_HOME;
		vi.resetModules();
	});

	it("detects context when HOME=/tmp but cwd is under real user home", async () => {
		// Simulate Codex sandbox: HOME=/tmp, but cwd is the real worktree path
		process.env.HOME = SANDBOX_HOME;
		vi.resetModules();

		const { detectContext } = await import("../context");
		const ctx = detectContext(TEST_WORKTREE);

		// Should still detect via the /.dev3.0/worktrees/ marker fallback
		expect(ctx).not.toBeNull();
		expect(ctx!.projectId).toBe(TEST_PROJECT_ID);
		expect(ctx!.taskId).toBe(TEST_TASK_ID);
	});
});

describe("detectFromWorktreePath — realDev3Home extraction", () => {
	// These tests verify pure path parsing logic — no filesystem access needed.
	// Each test simulates a different HOME + cwd combination.

	const REAL_HOME = process.env.HOME || "/tmp";

	afterEach(() => {
		process.env.HOME = REAL_HOME;
		vi.resetModules();
	});

	const positives: Array<[label: string, home: string, cwd: string, slug: string, short: string, dev3Home: string]> = [
		["macOS: HOME matches cwd", "/Users/alice", "/Users/alice/.dev3.0/worktrees/my-project/abcd1234/worktree", "my-project", "abcd1234", "/Users/alice/.dev3.0"],
		["macOS: nested cwd, HOME=/tmp sandbox", "/tmp", "/Users/alice/.dev3.0/worktrees/my-project/abcd1234/worktree/src/lib/utils", "my-project", "abcd1234", "/Users/alice/.dev3.0"],
		["Linux: HOME=/tmp, cwd under /home/dev", "/tmp", "/home/dev/.dev3.0/worktrees/Users-dev-projects-myapp/ff001122/worktree", "Users-dev-projects-myapp", "ff001122", "/home/dev/.dev3.0"],
		["NixOS: deep non-standard home", "/home/nixuser/.local/share", "/home/nixuser/.local/share/.dev3.0/worktrees/my-nix-proj/aabb0011/worktree", "my-nix-proj", "aabb0011", "/home/nixuser/.local/share/.dev3.0"],
		["WSL: worktrees on /mnt/c", "/home/wsluser", "/mnt/c/Users/WinUser/.dev3.0/worktrees/cross-os-proj/babe1234/worktree", "cross-os-proj", "babe1234", "/mnt/c/Users/WinUser/.dev3.0"],
		["sandbox HOME=/run/user/1000", "/run/user/1000", "/home/carol/.dev3.0/worktrees/carol-proj/abcdef01/worktree", "carol-proj", "abcdef01", "/home/carol/.dev3.0"],
		["slug with many dashes", "/tmp", "/Users/arsenyp/.dev3.0/worktrees/Users-arsenyp-Desktop-src-shared-dev-3.0/1c173543/worktree", "Users-arsenyp-Desktop-src-shared-dev-3.0", "1c173543", "/Users/arsenyp/.dev3.0"],
		["slug with dots and numbers", "/tmp", "/home/user/.dev3.0/worktrees/home-user-my.project.v2/a1b2c3d4/worktree", "home-user-my.project.v2", "a1b2c3d4", "/home/user/.dev3.0"],
	];

	it("extracts slug, short id and the real dev3 home whether or not HOME matches the cwd", async () => {
		for (const [label, home, cwd, slug, short, dev3Home] of positives) {
			process.env.HOME = home;
			vi.resetModules();
			const { detectFromWorktreePath } = await import("../context");
			expect(detectFromWorktreePath(cwd), label).toMatchObject({ projectSlug: slug, taskShortId: short, realDev3Home: dev3Home });
		}
	});

	it("returns null without the marker, with a truncated structure, or for other .dev3.0 dirs", async () => {
		process.env.HOME = "/Users/alice";
		vi.resetModules();
		const { detectFromWorktreePath } = await import("../context");

		expect(detectFromWorktreePath("/Users/alice/projects/myapp")).toBeNull();
		expect(detectFromWorktreePath("/tmp/random")).toBeNull();
		expect(detectFromWorktreePath("/")).toBeNull();
		expect(detectFromWorktreePath("/Users/alice/.dev3.0/worktrees/my-project")).toBeNull();
		expect(detectFromWorktreePath("/Users/alice/.dev3.0/worktrees/my-project/abcd1234")).toBeNull();
		expect(detectFromWorktreePath("/Users/alice/.dev3.0/sockets/1234.sock")).toBeNull();
		expect(detectFromWorktreePath("/Users/alice/.dev3.0/data/my-project/tasks.json")).toBeNull();
	});
});

describe("expandShortId — prefix guards", () => {
	it("throws on an ambiguous prefix matching more than one task", async () => {
		// Two tasks in the test project share the same 8-char prefix.
		writeFileSync(
			`${TEST_TASK_DATA_DIR}/tasks.json`,
			JSON.stringify([
				{ id: "dupe1234-1111-2222-3333-444444444444" },
				{ id: "dupe1234-5555-6666-7777-888888888888" },
			]),
		);
		const { expandShortId } = await import("../context");
		expect(() => expandShortId("dupe1234", null)).toThrow(/Ambiguous task prefix/);
	});
});

describe("resolveProjectId", () => {
	it("falls back to the project whose checkout contains the cwd, with no task context at all", async () => {
		// A plain `git clone` is a legitimate place to run a project-scoped command
		// from; before this, every one of them answered "could not detect project".
		const { resolveProjectId } = await import("../context");
		const checkout = `${HOME}/checkouts/scoped-project`;
		mkdirSync(`${checkout}/src/deep`, { recursive: true });
		writeFileSync(PROJECTS_FILE, JSON.stringify([{ id: "proj-checkout-1", name: "Checkout", path: checkout }]));

		expect(resolveProjectId(undefined, null, checkout)).toBe("proj-checkout-1");
		expect(resolveProjectId(undefined, null, `${checkout}/src/deep`)).toBe("proj-checkout-1");
		// A sibling directory that merely shares the prefix is NOT that project.
		expect(resolveProjectId(undefined, null, `${checkout}-scratch`)).toBeUndefined();
	});
});

describe("dev3 tasks (agentId builtin-dev3 in tasks.json)", () => {
	const SHORT = "deadbeef";
	const TASK_ID = `${SHORT}-1111-2222-3333-444444444444`;
	// An imported task keeps its worktree under the legacy harness root.
	const HARNESS_WORKTREE = `${HOME}/.dev3.0/harness-worktrees/${TEST_SLUG}/${SHORT}/worktree`;
	const SETTINGS_FILE = `${HOME}/.dev3.0/settings.json`;
	const TASKS_FILE = `${TEST_TASK_DATA_DIR}/tasks.json`;

	beforeEach(() => {
		mkdirSync(HARNESS_WORKTREE, { recursive: true });
		writeFileSync(TASKS_FILE, JSON.stringify([
			{ id: TEST_TASK_ID },
			{ id: TASK_ID, seq: 7, agentId: "builtin-dev3", worktreePath: HARNESS_WORKTREE },
		]));
	});

	afterEach(() => {
		rmSync(`${HOME}/.dev3.0/harness-worktrees`, { recursive: true, force: true });
		rmSync(SETTINGS_FILE, { force: true });
		writeFileSync(TASKS_FILE, JSON.stringify([{ id: TEST_TASK_ID }]));
	});

	it("resolves a dev3 task unless the user turned dev3 Agent off", async () => {
		writeFileSync(taskIndexPath(TASKS_FILE), stampTaskIndex(taskIndexOf([
			{ id: TEST_TASK_ID }, { id: TASK_ID, seq: 7, agentId: "builtin-dev3" },
		]), statSync(TASKS_FILE, { bigint: true })));
		const { detectContext, readTaskDirect, expandShortId } = await import("../context");
		writeFileSync(SETTINGS_FILE, JSON.stringify({ experimentalOwnHarness: false }));
		expect(detectContext(HARNESS_WORKTREE)).toBeNull();
		expect(readTaskDirect(TEST_PROJECT_ID, TASK_ID)).toBeNull();
		expect(readTaskDirect(TEST_PROJECT_ID, "seq:7")).toBeNull();
		expect(expandShortId(SHORT, null)).toBe(SHORT);

		writeFileSync(SETTINGS_FILE, JSON.stringify({}));
		expect(detectContext(HARNESS_WORKTREE)).toMatchObject({ projectId: TEST_PROJECT_ID, taskId: TASK_ID, worktreePath: HARNESS_WORKTREE });
		expect(readTaskDirect(TEST_PROJECT_ID, "seq:7")).toMatchObject({ id: TASK_ID, agentId: "builtin-dev3" });
		expect(expandShortId(SHORT, null)).toBe(TASK_ID);
	});
});
