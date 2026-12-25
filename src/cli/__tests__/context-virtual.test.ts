import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";

import { detectContext } from "../context";
import { requireTestSandbox } from "../../../test-isolation";

// The hooks below rewrite and delete virtual-projects.json under HOME, so HOME must be a sandbox.
requireTestSandbox();

const HOME = process.env.HOME || "/tmp";
const DEV3_HOME = `${HOME}/.dev3.0`;
const OPS_DIR = `${DEV3_HOME}/ops`;
const DATA_DIR = `${DEV3_HOME}/data`;
const VIRTUAL_FILE = `${DEV3_HOME}/virtual-projects.json`;

const READABLE_SLUG = "test-ops-board";
const SHORT_ID = "deadbeef";
const PROJECT_ID = "vproj-test-123";
const TASK_ID = "deadbeef-1111-2222-3333-444444444444";

const SYNTH_PATH = `${OPS_DIR}/${READABLE_SLUG}`;
const MUNGED_SLUG = SYNTH_PATH.replace(/^\//, "").replaceAll("/", "-");
const TASK_DATA_DIR = `${DATA_DIR}/${MUNGED_SLUG}`;
const WORK_DIR = `${OPS_DIR}/${READABLE_SLUG}/${SHORT_ID}/work`;

let originalVirtualContent: string | null = null;

beforeEach(() => {
	// These tests may run inside a real dev3 agent pane where DEV3_TASK_ID is set;
	// clear it so path-based detection is deterministic (the env fallback has its
	// own describe block that sets it explicitly).
	delete process.env.DEV3_TASK_ID;
	originalVirtualContent = existsSync(VIRTUAL_FILE) ? readFileSync(VIRTUAL_FILE, "utf-8") : null;

	mkdirSync(WORK_DIR, { recursive: true });
	mkdirSync(TASK_DATA_DIR, { recursive: true });
	writeFileSync(`${TASK_DATA_DIR}/tasks.json`, JSON.stringify([{ id: TASK_ID }]));

	const existing = originalVirtualContent ? JSON.parse(originalVirtualContent) : [];
	if (!existing.find((p: { id: string }) => p.id === PROJECT_ID)) {
		existing.push({ id: PROJECT_ID, name: "Test Ops", path: SYNTH_PATH, kind: "virtual" });
	}
	writeFileSync(VIRTUAL_FILE, JSON.stringify(existing));
});

afterEach(() => {
	const opsParent = `${OPS_DIR}/${READABLE_SLUG}`;
	if (existsSync(opsParent)) rmSync(opsParent, { recursive: true });
	if (existsSync(TASK_DATA_DIR)) rmSync(TASK_DATA_DIR, { recursive: true });
	if (originalVirtualContent !== null) writeFileSync(VIRTUAL_FILE, originalVirtualContent);
	else if (existsSync(VIRTUAL_FILE)) rmSync(VIRTUAL_FILE);
});

describe("detectContext — virtual (Operations) tasks", () => {
	it("resolves projectId + taskId from a virtual work dir and its nested subdirs", () => {
		const ctx = detectContext(WORK_DIR);
		expect(ctx?.projectId).toBe(PROJECT_ID);
		expect(ctx?.taskId).toBe(TASK_ID);
		expect(ctx?.worktreePath).toBe(WORK_DIR);
		const nested = detectContext(`${WORK_DIR}/src/components`);
		expect(nested?.projectId).toBe(PROJECT_ID);
		expect(nested?.taskId).toBe(TASK_ID);
	});
});

describe("detectContext — DEV3_TASK_ID env fallback (fixed-folder ops / Quick shell)", () => {
	// Fixed-folder operations (user-picked opsWorkDir) and the Quick shell (runs in
	// $HOME) work OUTSIDE ~/.dev3.0/ops/, so path detection can't see them. The app
	// injects DEV3_TASK_ID into every task pane; the CLI must fall back to it, or
	// the agent status hooks silently no-op.
	afterEach(() => {
		delete process.env.DEV3_TASK_ID;
	});

	it("resolves projectId + taskId from DEV3_TASK_ID when cwd is outside the ops tree", () => {
		process.env.DEV3_TASK_ID = TASK_ID;
		const ctx = detectContext("/tmp/some-fixed-folder-outside-dev3");
		expect(ctx).not.toBeNull();
		expect(ctx?.projectId).toBe(PROJECT_ID);
		expect(ctx?.taskId).toBe(TASK_ID);
	});
});

