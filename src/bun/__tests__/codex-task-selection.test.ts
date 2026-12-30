/**
 * The task-level door to the Codex selection engine: which folder may be
 * scanned, which panes count as Codex, and how choices are claimed. Runs the
 * REAL engine against fixture stores under a temp $HOME.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PaneSessionEntry, Project, Task } from "../../shared/types";
import { guardFsPromises, type FsRootGuard } from "./helpers/fs-root-guard";

// Real store discovery runs here: any path outside the fixture fails the test.
const fsGuard = vi.hoisted((): FsRootGuard => ({ roots: null, violations: [] }));
vi.mock("node:fs/promises", async (actual) => guardFsPromises(await actual<Record<string, unknown>>(), fsGuard));

const store = new Map<string, Task>();
vi.mock("../data", () => ({
	updateTaskWith: vi.fn(async (_project: Project, id: string, mutator: (task: Task) => { updates: Partial<Task>; result: unknown }) => {
		const current = store.get(id)!;
		const { updates, result } = await mutator(current);
		const next = { ...current, ...updates };
		store.set(id, next);
		return { task: next, result };
	}),
}));
vi.mock("../agents", () => ({
	getAllAgents: vi.fn(async () => [
		{ id: "builtin-codex", baseCommand: "codex", agentFamily: "codex", configurations: [] },
		{ id: "wrapped-codex", baseCommand: "~/bin/my-agent", agentFamily: "codex", configurations: [] },
		{ id: "builtin-claude", baseCommand: "claude", configurations: [] },
	]),
	findConfig: vi.fn((_agent: unknown, configId: string | null) => (configId === "custom-home" ? { id: configId, envVars: { CODEX_HOME: "custom-codex" } } : undefined)),
}));
vi.mock("../repo-config", () => ({ resolveProjectEnv: vi.fn(async () => ({})) }));
vi.mock("../git", () => ({ taskDir: vi.fn(() => `${process.env.HOME}/tasks/5a354452`) }));
vi.mock("../agent-accounts", () => ({ codexAccountIdForHome: vi.fn((home: string) => (home.includes("agent-accounts") ? home.split("/").pop() : undefined)) }));

import { chooseTaskCodexConversations } from "../codex-task-selection";

let WT: string;
const ID = "00000000-0000-4000-8000-0000c0de1083";
const OTHER = "00000000-0000-4000-8000-0000c0de2704";
let home: string;
let savedHome: string | undefined;
let savedCodexHome: string | undefined;
let clock = Date.parse("2026-09-12T08:00:00Z") / 1000;

function conversation(root: string, id: string, cwd = WT): void {
	const path = join(root, "sessions", "2026", "09", "12", `rollout-x-${id}.jsonl`);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify({ type: "session_meta", payload: { id, cwd, source: "cli", timestamp: "2026-09-12T07:30:00.000Z" } })}\n`);
	clock += 60;
	utimesSync(path, clock, clock);
}
const project = { id: "p", kind: "git", path: "/repo" } as unknown as Project;
const codexPane = (overrides: Partial<PaneSessionEntry> = {}): PaneSessionEntry => ({ agentCmd: "codex", agentId: "builtin-codex", configId: "codex-default", sessionId: null, ...overrides });
function task(panes: PaneSessionEntry[], overrides: Partial<Task> = {}): Task {
	const t = { id: "t1", worktreePath: WT, lifecycleStartedAt: "2026-09-12T07:00:00.000Z", sessionState: { panes }, ...overrides } as unknown as Task;
	store.set(t.id, t);
	return t;
}

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "codex-task-selection-"));
	savedHome = process.env.HOME;
	process.env.HOME = home;
	// A developer shell may point CODEX_HOME at a real account store; never scan it.
	savedCodexHome = process.env.CODEX_HOME;
	delete process.env.CODEX_HOME;
	store.clear();
	WT = `${home}/tasks/5a354452/worktree`;
	mkdirSync(WT, { recursive: true });
	fsGuard.violations = [];
	fsGuard.roots = [home, realpathSync(home)];
});
afterEach(() => {
	process.env.HOME = savedHome;
	if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
	fsGuard.roots = null;
	rmSync(home, { recursive: true, force: true });
	expect(fsGuard.violations).toEqual([]);
});

describe("chooseTaskCodexConversations", () => {
	it("fails the claim when the panes changed after the snapshot, writing nothing", async () => {
		conversation(join(home, ".codex"), ID);
		const t = task([codexPane()]);
		const snapshot = t.sessionState!.panes;
		store.set("t1", { ...t, sessionState: { panes: [codexPane({ sessionId: OTHER })] } });
		await expect(chooseTaskCodexConversations(project, t, snapshot, "explicit-resume", { persist: true })).rejects.toThrow(/changed while/);
		expect(store.get("t1")!.sessionState!.panes[0].sessionId).toBe(OTHER);
	});

	it("finds the conversation of an extra without a saved id, and refuses nobody when it cannot tell whose it is", async () => {
		const choose = async (panes: PaneSessionEntry[]) => {
			const undecidedExtras = new Set<number>();
			const choices = await chooseTaskCodexConversations(project, task(panes), panes, "explicit-resume", { persist: false, undecidedExtras });
			return { chosen: [...choices].map(([index, choice]) => [index, choice.sessionId]), undecided: [...undecidedExtras] };
		};
		const main = codexPane({ sessionId: ID });
		conversation(join(home, ".codex"), OTHER);
		conversation(join(home, ".codex"), ID);
		expect(await choose([main, codexPane()])).toEqual({ chosen: [[0, ID], [1, OTHER]], undecided: [] });
		// Newer than the main's own: the main may have moved on to it, so nobody takes it.
		conversation(join(home, ".codex"), OTHER);
		expect(await choose([main, codexPane()])).toEqual({ chosen: [[0, ID]], undecided: [1] });

		const unbound = [codexPane(), codexPane()];
		await expect(chooseTaskCodexConversations(project, task(unbound), unbound, "explicit-resume", { persist: false })).rejects.toThrow(/more than one pane/);
	});
});

