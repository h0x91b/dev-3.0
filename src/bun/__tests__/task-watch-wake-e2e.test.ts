import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CliRequest, Project, Task } from "../../shared/types";
import { requireTestSandbox } from "../../../test-isolation";

/**
 * Task Watch, all four lanes on an isolated home: real tasks.json fixtures → <seq:3102>'s
 * snapshot → <seq:3103>'s memory (written through the real CLI and socket) → the wake
 * engine on a fake clock → the wake. Only the last hop, `sendMessageImmediately`, is a
 * recorder here; `task-watch-wake-delivery.test.ts` proves that hop on the real router.
 */

const sandboxHome = process.env.HOME;
const tempHome = mkdtempSync(join(tmpdir(), "dev3-watch-wake-e2e-"));
const dev3Home = join(tempHome, ".dev3.0");

vi.mock("../rpc-handlers", () => ({
	isActive: vi.fn(() => true), activateTask: vi.fn(), getPushMessage: vi.fn(() => null), getPushMessageLocal: vi.fn(() => null),
	moveTask: vi.fn(), triggerColumnAgentIfNeeded: vi.fn(), notifyWatchedTaskStatusChange: vi.fn(),
}));
vi.mock("../rpc-handlers/tmux-pty", () => ({ getDevServerStatus: vi.fn(), runDevServer: vi.fn(), stopDevServer: vi.fn(), restartDevServer: vi.fn() }));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
const sent = vi.hoisted(() => [] as Array<{ taskId: string; text: string; opts: Record<string, unknown> }>);
vi.mock("../scheduled-message-scheduler", () => ({
	sendMessageImmediately: vi.fn(async (task: { id: string }, text: string, _t: unknown, _s: unknown, opts: Record<string, unknown>) => {
		sent.push({ taskId: task.id, text, opts });
		return { status: "held", reason: "queued-for-harness", messageId: `m${sent.length}`, spilledPath: null };
	}),
}));
const handle = vi.hoisted(() => ({ request: null as null | ((req: CliRequest) => Promise<{ ok: boolean; data?: unknown; error?: string }>) }));
vi.mock("../../cli/socket-client", () => ({
	sendRequest: vi.fn(async (_socket: string, method: string, params: Record<string, unknown>) => handle.request!({ id: "e2e", method, params })),
}));

const PROJECT = {
	id: "proj-wake-e2e", name: "E2E", path: "/tmp/watch-wake-e2e", setupScript: "", devScript: "", cleanupScript: "",
	defaultBaseBranch: "main", createdAt: "2026-12-21T00:00:00.000Z", labels: [],
} as unknown as Project;
const SLUG = "tmp-watch-wake-e2e";
const COORD = "a0000000-0000-4000-8000-0000000000aa";
const WORKING = "c0000000-0000-4000-8000-0000000000c1";
const REVIEW = "c0000000-0000-4000-8000-0000000000c2";
const QUIET = "c0000000-0000-4000-8000-0000000000c3";
const ctx = { projectId: PROJECT.id, taskId: COORD, socketPath: "/tmp/e2e.sock" };
const tasksFile = () => join(dev3Home, "data", SLUG, "tasks.json");

function task(id: string, seq: number, extra: Partial<Task> = {}): Task {
	return {
		id, seq, projectId: PROJECT.id, title: `Task ${seq}`, description: "", status: "in-progress", baseBranch: "main",
		worktreePath: `/tmp/wt-${seq}`, branchName: null, groupId: null, variantIndex: null, agentId: null, configId: null,
		createdAt: "2026-12-21T00:00:00.000Z", updatedAt: "2026-12-21T00:00:00.000Z", notes: [],
		...(id === COORD ? {} : { origin: { kind: "task", taskId: COORD, projectId: PROJECT.id } }),
		...extra,
	} as Task;
}

function patchTask(id: string, patch: Partial<Task>): void {
	const tasks = JSON.parse(readFileSync(tasksFile(), "utf8")) as Task[];
	writeFileSync(tasksFile(), JSON.stringify(tasks.map((t) => (t.id === id ? { ...t, ...patch } : t))));
}

let out = "";
async function cli(sub: string, positional: string[], flags: Record<string, string> = {}): Promise<string> {
	const { handleTaskWatch } = await import("../../cli/commands/task-watch");
	out = "";
	await handleTaskWatch({ positional: [sub, ...positional], flags }, "/tmp/e2e.sock", ctx);
	return out;
}

beforeAll(async () => {
	requireTestSandbox();
	process.env.HOME = tempHome;
	vi.resetModules();
	(await import("../harness-visibility")).setOwnHarnessEnabled(true);
	const exitedAt = new Date(Date.now() - 10 * 60_000).toISOString();
	const reviewSince = new Date(Date.now() - 30 * 60_000).toISOString();
	mkdirSync(join(dev3Home, "data", SLUG), { recursive: true });
	writeFileSync(join(dev3Home, "projects.json"), JSON.stringify([PROJECT]));
	writeFileSync(tasksFile(), JSON.stringify([
		task(COORD, 1, { taskType: "coordinator", agentId: "builtin-dev3" }),
		task(WORKING, 2, { agentExitedAt: exitedAt, sessionState: { panes: [{ paneId: "%2", agentCmd: "claude" }] } } as Partial<Task>),
		task(REVIEW, 3, { status: "review-by-user", statusEnteredAt: reviewSince, agentExitedAt: exitedAt, sessionState: { panes: [{ paneId: "%3", agentCmd: "claude" }] } } as Partial<Task>),
		task(QUIET, 4, { sessionState: { panes: [{ paneId: "%4", agentCmd: "claude" }] } } as Partial<Task>),
	]));
	handle.request = (await import("../cli-socket-server")).handleRequest;
	vi.spyOn(process.stdout, "write").mockImplementation((chunk) => ((out += String(chunk)), true));
	vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
		throw new Error(`exit ${code}: ${out.trim()}`);
	}) as never);
});

afterAll(async () => {
	(await import("../task-watch-wake-live")).stopTaskWatchWake();
	(await import("../harness-visibility")).setOwnHarnessEnabled(false);
	process.env.HOME = sandboxHome;
	rmSync(tempHome, { recursive: true, force: true });
});

describe("Task Watch wake across the snapshot, memory and notify lanes", () => {
	it("is off until asked, wakes once per new event, follows memory writes, and stops when turned off", async () => {
		const clock = { t: Date.now(), timers: [] as Array<{ at: number; fn: () => void; id: number }>, seq: 0 };
		const fakeClock = {
			now: () => clock.t,
			setTimeout: (fn: () => void, ms: number) => {
				const id = ++clock.seq;
				clock.timers.push({ at: clock.t + ms, fn, id });
				return id;
			},
			clearTimeout: (handle: unknown) => {
				clock.timers = clock.timers.filter((timer) => timer.id !== handle);
			},
		};
		const { startTaskWatchWake } = await import("../task-watch-wake-live");
		const { wakeTargetsFromSnapshot, watchMemoryChangeFeed } = await import("../task-watch-wake-sources");
		const data = await import("../data");
		const engine = startTaskWatchWake({ targets: wakeTargetsFromSnapshot, changeFeeds: [watchMemoryChangeFeed], clock: fakeClock });
		const advance = async (ms: number) => {
			const end = clock.t + ms;
			for (;;) {
				await engine.idle();
				const next = clock.timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0];
				if (!next) break;
				clock.timers = clock.timers.filter((timer) => timer !== next);
				clock.t = next.at;
				next.fn();
			}
			clock.t = end;
			await engine.idle();
		};
		const listed = (text: string) => text.split("\n").filter((line) => line.startsWith("- <"));

		await advance(5_000);
		expect(await cli("notify", ["status"])).toContain("Task Watch notices are off for <seq:1>");
		expect(sent).toHaveLength(0);

		const on = await cli("notify", ["on"]);
		expect(on).toContain("uses model tokens");
		expect(on).toContain("can be told now");
		await advance(5_000);
		expect(sent).toHaveLength(1);
		expect(sent[0]).toMatchObject({ taskId: COORD, opts: { origin: "dev3", hold: true } });
		const lines = listed(sent[0].text);
		expect(lines).toEqual([
			expect.stringMatching(/^- <seq:2> its agent exited while the task is still open \[agent-exited@/),
			expect.stringMatching(/^- <seq:3> it is in review and sent you no report since \[review-ready@/),
		]);
		expect(sent[0].text).not.toContain("Task 2");

		// Unchanged state, however many saves: nothing more.
		for (let i = 0; i < 3; i++) {
			patchTask(QUIET, { updatedAt: new Date(clock.t).toISOString() });
			await data.saveTasks(PROJECT, JSON.parse(readFileSync(tasksFile(), "utf8")));
			await advance(5_000);
		}
		expect(sent).toHaveLength(1);

		// A next check set through the memory CLI arms the timer; it fires once, at its time.
		await cli("set", ["seq:4"], { "next-check": "30m" });
		await advance(5_000);
		expect(sent).toHaveLength(1);
		await advance(31 * 60_000);
		expect(sent).toHaveLength(2);
		expect(listed(sent[1].text)).toEqual([expect.stringMatching(/^- <seq:4> the next check you set is due \[next-check@/)]);

		// Acked through memory, the same check stays handled.
		const token = /\[(next-check@[^\]]+)\]/.exec(sent[1].text)?.[1] ?? "";
		await cli("ack", ["seq:4", token]);
		await advance(5_000);
		expect(sent).toHaveLength(2);

		// Everything handled, yet what is still owed reaches the coordinator's context, once, from the files on disk.
		await cli("set", ["seq:3"], { hold: "user", reason: "direct publication", "depends-on": "seq:2" });
		await cli("ack", ["seq:3"], { all: "true" });
		const { coordinatorObligations } = await import("../coordinator-obligations");
		const coord = (JSON.parse(readFileSync(tasksFile(), "utf8")) as Task[]).find((each) => each.id === COORD)!;
		const owed = await coordinatorObligations(coord);
		expect(owed).toMatch(/- <seq:3> in review .* · waits on user <1m: "direct publication" · depends on <seq:2> \(open\)/);
		expect(owed).not.toContain("Task 3");
		expect(await coordinatorObligations(coord)).toBe("");
		(await import("../coordinator-board-baselines")).clearBoardBaselines();
		expect(await coordinatorObligations(coord)).toContain("<seq:3>");

		// Off: a new exit goes nowhere.
		await cli("notify", ["off"]);
		patchTask(QUIET, { agentExitedAt: new Date(clock.t).toISOString() });
		await data.saveTasks(PROJECT, JSON.parse(readFileSync(tasksFile(), "utf8")));
		await advance(2 * 60_000);
		expect(sent).toHaveLength(2);
	}, 60_000);
});
