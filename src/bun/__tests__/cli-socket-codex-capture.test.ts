import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { CliRequest, Project, Task } from "../../shared/types";
import { guardFsPromises, type FsRootGuard } from "./helpers/fs-root-guard";

// Real store discovery runs here: any path outside the fixture fails the test.
const fsGuard = vi.hoisted((): FsRootGuard => ({ roots: null, violations: [] }));
vi.mock("node:fs/promises", async (actual) => guardFsPromises(await actual<Record<string, unknown>>(), fsGuard));

// End-to-end for Codex per-pane session capture (decision 125): a real
// `task.agentHook` request (as sent by `dev3 hook codex`) flows through the real
// socket dispatch → capturePaneSession → real data.updateTaskWith → on-disk
// tasks.json. We then feed the persisted id to the real resume-command builder to
// confirm it produces a targeted `codex resume <id>`. Only electrobun-coupled deps
// are mocked; `data` and `agents` are real.

const tempHome = mkdtempSync(join(tmpdir(), "dev3-codex-capture-"));
const dev3Home = join(tempHome, ".dev3.0");
const originalHome = process.env.HOME;
const originalCodexHome = process.env.CODEX_HOME;

const PROJECT_PATH = "/tmp/codex-capture-project";
const PROJECT_SLUG = "tmp-codex-capture-project";

vi.mock("../task-workspace-guard", async (importOriginal) => ({
	...(await importOriginal<typeof import("../task-workspace-guard")>()),
	// Fixture worktree paths do not exist on disk; the guard has its own tests.
	assertTaskWorkspacePresent: (_project: unknown, path: string | null | undefined) => path ?? "",
	worktreeAccessState: () => "present",
}));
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

type Pane = NonNullable<Task["sessionState"]>["panes"][number];
const codexPane = (paneId: string | null, sessionId: string | null): Pane =>
	({ paneId, agentCmd: "codex", sessionId, agentId: null, configId: null });

function makeTask(overrides?: Partial<Task>): Task {
	return {
		id: "task-1",
		seq: 1,
		projectId: "proj-1",
		title: "Codex capture task",
		description: "Codex capture task",
		status: "in-progress",
		baseBranch: "main",
		worktreePath: "/tmp/wt",
		branchName: null,
		groupId: null,
		variantIndex: null,
		agentId: null,
		configId: null,
		createdAt: "2026-07-11T00:00:00.000Z",
		updatedAt: "2026-07-11T00:00:00.000Z",
		notes: [],
		...overrides,
	};
}

function seed(tasks: Task[]): Project {
	const project: Project = {
		id: "proj-1",
		name: "Codex Capture Project",
		path: PROJECT_PATH,
		setupScript: "",
		devScript: "",
		cleanupScript: "",
		defaultBaseBranch: "main",
		createdAt: "2026-07-11T00:00:00.000Z",
		labels: [],
	};
	writeFileSync(join(dev3Home, "projects.json"), JSON.stringify([project], null, 2));
	// Past the one-time agents layout resync, as on any installed machine.
	writeFileSync(join(dev3Home, "settings.json"), JSON.stringify({ agentsLayoutRevision: 1_000 }));
	mkdirSync(join(dev3Home, "data", PROJECT_SLUG), { recursive: true });
	writeFileSync(join(dev3Home, "data", PROJECT_SLUG, "tasks.json"), JSON.stringify(tasks, null, 2));
	return project;
}

function readPanes(): Pane[] {
	const tasks = JSON.parse(readFileSync(join(dev3Home, "data", PROJECT_SLUG, "tasks.json"), "utf8")) as Task[];
	return tasks[0]?.sessionState?.panes ?? [];
}

/** The rollout Codex writes for a session; the capture guard reads its header. */
function rollout(sessionId: string, payload: Record<string, unknown> = {}): void {
	const dir = join(tempHome, ".codex", "sessions", "2026", "09", "28");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, `rollout-2026-09-28T08-00-00-${sessionId}.jsonl`), `${JSON.stringify({ type: "session_meta", payload: { id: sessionId, cwd: "/tmp/wt", source: "cli", ...payload } })}\n`);
}

const MAIN = "00000000-0000-4000-8000-0000c0de1001";
const CONV_X = "00000000-0000-4000-8000-0000c0de1003";

function agentHook(params: Record<string, unknown>): CliRequest {
	return { id: "req-1", method: "task.agentHook", params };
}

describe("cli-socket — Codex per-pane session capture (e2e, real data)", () => {
	beforeEach(() => {
		vi.resetModules();
		process.env.HOME = tempHome;
		// A developer shell may point CODEX_HOME at a real account store; never scan it.
		delete process.env.CODEX_HOME;
		rmSync(tempHome, { recursive: true, force: true });
		mkdirSync(dev3Home, { recursive: true });
		fsGuard.violations = [];
		fsGuard.roots = [tempHome, realpathSync(tempHome), PROJECT_PATH, "/tmp/wt"];
	});

	afterEach(() => {
		fsGuard.roots = null;
		expect(fsGuard.violations).toEqual([]);
	});

	afterAll(() => {
		process.env.HOME = originalHome;
		if (originalCodexHome !== undefined) process.env.CODEX_HOME = originalCodexHome;
		rmSync(tempHome, { recursive: true, force: true });
	});

	it("persists the hook's session_id onto the pane matching $TMUX_PANE, and resume targets it", async () => {
		await import("../data");
		const { handleRequest } = await import("../cli-socket-server");
		const { buildResumeCommand } = await import("../agents");

		seed([makeTask({
			sessionState: { panes: [codexPane("%1", null), { ...codexPane("%2", null), accountId: "account-b" }] },
		})]);
		rollout("00000000-0000-4000-8000-0000c0de2704");

		const resp = await handleRequest(agentHook({
			projectId: "proj-1",
			taskId: "task-1",
			event: "SessionStart",
			sessionId: "00000000-0000-4000-8000-0000c0de2704",
			paneId: "%2",
		}));
		expect(resp.ok).toBe(true);

		const panes = readPanes();
		expect(panes[0]?.sessionId).toBeNull();
		expect(panes[1]?.sessionId).toBe("00000000-0000-4000-8000-0000c0de2704");
		expect(panes[1]?.accountId).toBe("account-b");

		// The persisted id drives a targeted resume, exactly as resumeTask does.
		expect(buildResumeCommand("codex", panes[1]!.sessionId ?? undefined))
			.toBe("codex resume 00000000-0000-4000-8000-0000c0de2704 -c check_for_update_on_startup=false");
	});

	it("a Codex started by hand in the shell left behind never takes over a parked conversation", async () => {
		await import("../data");
		const { handleRequest } = await import("../cli-socket-server");

		const parked = { ...codexPane(null, MAIN), parked: true };
		seed([makeTask({ sessionState: { panes: [parked] } })]);
		rollout(CONV_X);

		for (const paneId of ["%7", undefined]) {
			await handleRequest(agentHook({ projectId: "proj-1", taskId: "task-1", event: "UserPromptSubmit", sessionId: CONV_X, paneId }));
		}

		expect(readPanes()).toEqual([parked]);
	});

	it("captures through the validated harness and refuses a conversation id that is not a plain token", async () => {
		await import("../data");
		const { handleRequest } = await import("../cli-socket-server");
		seed([makeTask({ sessionState: { panes: [{ ...codexPane("%3", null), agentCmd: "agy" }] } })]);

		for (const sessionId of ["a b;c", "$(touch x)", "x/../y"]) {
			await handleRequest(agentHook({ projectId: "proj-1", taskId: "task-1", harness: "agy", event: "SessionStart", captureOnly: true, sessionId, paneId: "%3" }));
			await handleRequest(agentHook({ projectId: "proj-1", taskId: "task-1", harness: "agy", event: "SessionStart", sessionId, paneId: "%3" }));
		}
		expect(readPanes()[0]?.sessionId).toBeNull();
	});
});
