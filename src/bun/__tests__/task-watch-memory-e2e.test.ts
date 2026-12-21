import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CliRequest, Project, Task } from "../../shared/types";
import { requireTestSandbox } from "../../../test-isolation";

/**
 * The real path end to end on an isolated home: the CLI subcommand builds the
 * request, the socket dispatcher runs the handler, the store writes the file and
 * the real snapshot derives the events from the task fixtures (a child in Has
 * Questions is `needs-input`, versioned by when it entered the column).
 */

const sandboxHome = process.env.HOME;
const tempHome = mkdtempSync(join(tmpdir(), "dev3-watch-memory-e2e-"));
const dev3Home = join(tempHome, ".dev3.0");

vi.mock("../rpc-handlers", () => ({
	isActive: vi.fn(() => true), activateTask: vi.fn(), getPushMessage: vi.fn(() => null), getPushMessageLocal: vi.fn(() => null),
	moveTask: vi.fn(), triggerColumnAgentIfNeeded: vi.fn(), notifyWatchedTaskStatusChange: vi.fn(),
}));
vi.mock("../rpc-handlers/tmux-pty", () => ({ getDevServerStatus: vi.fn(), runDevServer: vi.fn(), stopDevServer: vi.fn(), restartDevServer: vi.fn() }));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

const handle = vi.hoisted(() => ({ request: null as null | ((req: CliRequest) => Promise<{ ok: boolean; data?: unknown; error?: string }>) }));
vi.mock("../../cli/socket-client", () => ({
	sendRequest: vi.fn(async (_socket: string, method: string, params: Record<string, unknown>) => handle.request!({ id: "e2e", method, params })),
}));

const PROJECT: Project = {
	id: "proj-e2e", name: "E2E", path: "/tmp/watch-memory-e2e", setupScript: "", devScript: "", cleanupScript: "",
	defaultBaseBranch: "main", createdAt: "2026-12-21T00:00:00.000Z", labels: [],
} as Project;
const SLUG = "tmp-watch-memory-e2e";
const COORD_A = "a0000000-0000-4000-8000-00000000000a";
const COORD_B = "b0000000-0000-4000-8000-00000000000b";
const CHILD = "c0000000-0000-4000-8000-00000000000c";
const CHILD_OF_B = "d0000000-0000-4000-8000-00000000000d";

function task(id: string, seq: number, parent?: string, extra: Partial<Task> = {}): Task {
	return {
		id, seq, projectId: PROJECT.id, title: `Task ${seq}`, description: "", status: "in-progress", baseBranch: "main",
		worktreePath: null, branchName: null, groupId: null, variantIndex: null, agentId: null, configId: null,
		createdAt: "2026-12-21T00:00:00.000Z", updatedAt: "2026-12-21T00:00:00.000Z", notes: [],
		...(parent ? { origin: { kind: "task", taskId: parent, projectId: PROJECT.id } } : {}),
		...extra,
	} as Task;
}

const ctxA = { projectId: PROJECT.id, taskId: COORD_A, socketPath: "/tmp/e2e.sock" };
const ctxB = { projectId: PROJECT.id, taskId: COORD_B, socketPath: "/tmp/e2e.sock" };
let out = "";
let err = "";

/** `dev3 task watch <sub> ...` through the real router. */
async function cli(context: typeof ctxA | null, sub: string, positional: string[], flags: Record<string, string> = {}) {
	const { handleTaskWatch } = await import("../../cli/commands/task-watch");
	out = "";
	err = "";
	await handleTaskWatch({ positional: [sub, ...positional], flags }, "/tmp/e2e.sock", context);
	return out;
}

const T1 = "2026-12-21T10:00:00.000Z";
const T2 = "2026-12-21T11:00:00.000Z";

/** Move the child into Has Questions again: a new `needs-input` version, as the board writes it. */
function childEntersQuestions(at: string): void {
	const file = join(dev3Home, "data", SLUG, "tasks.json");
	const tasks = JSON.parse(readFileSync(file, "utf8")) as Task[];
	writeFileSync(file, JSON.stringify(tasks.map((t) => (t.id === CHILD ? { ...t, status: "user-questions", statusEnteredAt: at } : t))));
}

async function showJson(context: typeof ctxA, target: string) {
	return JSON.parse(await cli(context, "show", [target], { json: "true" })) as { overlay: Record<string, unknown>; record: Record<string, unknown> | null };
}

beforeAll(() => {
	requireTestSandbox();
	process.env.HOME = tempHome;
});

afterAll(() => {
	process.env.HOME = sandboxHome;
	rmSync(tempHome, { recursive: true, force: true });
});

beforeEach(async () => {
	vi.resetModules();
	rmSync(dev3Home, { recursive: true, force: true });
	mkdirSync(join(dev3Home, "data", SLUG), { recursive: true });
	writeFileSync(join(dev3Home, "projects.json"), JSON.stringify([PROJECT]));
	writeFileSync(join(dev3Home, "data", SLUG, "tasks.json"), JSON.stringify([task(COORD_A, 1), task(COORD_B, 2), task(CHILD, 3, COORD_A, { status: "user-questions", statusEnteredAt: T1 } as Partial<Task>), task(CHILD_OF_B, 4, COORD_B)]));
	handle.request = (await import("../cli-socket-server")).handleRequest;
	vi.spyOn(process.stdout, "write").mockImplementation((chunk) => ((out += String(chunk)), true));
	vi.spyOn(process.stderr, "write").mockImplementation((chunk) => ((err += String(chunk)), true));
	vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
		throw new Error(`exit ${code}: ${err.trim()}`);
	}) as never);
});

const E2E_TIMEOUT = 30_000;

describe("task watch memory: CLI → socket → store", () => {
	it("an ack of the exact older version does not hide a newer one", async () => {
		expect(await cli(ctxA, "list", [])).toMatch(/^! <seq:3>/m);
		await cli(ctxA, "ack", ["seq:3", `needs-input@${T1}`]);
		expect((await showJson(ctxA, "seq:3")).overlay.unacked).toEqual([]);
		expect(await cli(ctxA, "list", [])).toMatch(/^ {2}<seq:3>/m);

		childEntersQuestions(T2);
		expect((await showJson(ctxA, "seq:3")).overlay.unacked).toEqual([{ id: "needs-input", version: T2 }]);
		expect(await cli(ctxA, "list", [])).toMatch(/^! <seq:3>/m);
	}, E2E_TIMEOUT);

	it("a snooze ends when an event gets a new version", async () => {
		await cli(ctxA, "snooze", ["seq:3"], { for: "2h" });
		expect((await showJson(ctxA, "seq:3")).overlay.snoozed).toBe(true);
		const quiet = await cli(ctxA, "list", []);
		expect(quiet).toMatch(/^ {2}<seq:3>.*snoozed/m);
		expect(quiet).toContain("0 need");

		childEntersQuestions(T2);
		expect((await showJson(ctxA, "seq:3")).overlay).toMatchObject({ snoozed: false, snoozeBrokenBy: ["needs-input"] });
		expect(await cli(ctxA, "list", [])).toMatch(/^! <seq:3>.*snooze broken/m);
	}, E2E_TIMEOUT);

	it("ack --all takes the versions the snapshot observes now", async () => {
		await cli(ctxA, "ack", ["seq:3"], { all: "true" });
		expect((await showJson(ctxA, "seq:3")).record).toMatchObject({ acked: { "needs-input": { version: T1 } } });
	}, E2E_TIMEOUT);

	it("follow adds a non-child to the list and unfollow of a child mutes it", async () => {
		await cli(ctxA, "follow", ["seq:4"], { expect: "API by Friday" });
		await cli(ctxA, "unfollow", ["seq:3"]);
		const listed = await cli(ctxA, "list", []);
		expect(listed).toMatch(/<seq:4>.*followed · expect "API by Friday"/);
		expect(listed).not.toContain("<seq:3>");
		expect(await cli(ctxA, "list", [], { all: "true" })).toMatch(/<seq:3>.*muted/);
	}, E2E_TIMEOUT);

	it("hold and next check survive a restart and a full list", async () => {
		await cli(ctxA, "set", ["seq:3"], { hold: "user", reason: "design sign-off", "next-check": "2026-12-22T09:00Z" });

		// Fill the parent to the cap with dispensable (ack-only) records straight on disk.
		const file = join(dev3Home, "task-watch", `${COORD_A}.json`);
		const memory = JSON.parse(readFileSync(file, "utf8"));
		for (let i = 0; i < 199; i++) {
			memory.targets[`proj-x:filler-${i}`] = { projectId: "proj-x", taskId: `filler-${i}`, updatedAt: "2026-12-20T00:00:00.000Z", acked: { e: { version: "1", at: "2026-12-20T00:00:00.000Z" } } };
		}
		writeFileSync(file, JSON.stringify(memory));
		await cli(ctxA, "follow", ["seq:4"], { expect: "API by Friday" });

		vi.resetModules();
		handle.request = (await import("../cli-socket-server")).handleRequest;
		const after = await showJson(ctxA, "seq:3");
		expect(after.overlay).toMatchObject({ hold: { on: "user", reason: "design sign-off" }, nextCheck: "2026-12-22T09:00:00.000Z" });
		expect((await showJson(ctxA, "seq:4")).overlay).toMatchObject({ follow: "explicit", expectation: "API by Friday" });
		expect(Object.keys(JSON.parse(readFileSync(file, "utf8")).targets)).toHaveLength(200);
	}, E2E_TIMEOUT);

	it("parent A cannot write parent B's memory, and B's memory stays its own", async () => {
		await cli(ctxB, "set", ["seq:4"], { expect: "B's own memo" });
		await expect(cli(ctxA, "set", ["seq:4"], { parent: "seq:2", expect: "spoofed" })).rejects.toThrow(/only its own watch memory/);
		await expect(cli(ctxA, "forget", ["seq:4"], { parent: COORD_B })).rejects.toThrow(/only its own watch memory/);
		expect((await showJson(ctxB, "seq:4")).overlay.expectation).toBe("B's own memo");
		expect(existsSync(join(dev3Home, "task-watch", `${COORD_A}.json`))).toBe(false);
	}, E2E_TIMEOUT);

	it("writes nothing outside the isolated home", async () => {
		await cli(ctxA, "follow", ["seq:4"]);
		expect(existsSync(join(dev3Home, "task-watch", `${COORD_A}.json`))).toBe(true);
		expect(sandboxHome && existsSync(join(sandboxHome, ".dev3.0", "task-watch", `${COORD_A}.json`))).toBeFalsy();
		expect(dev3Home.startsWith(tmpdir())).toBe(true);
	}, E2E_TIMEOUT);
});
