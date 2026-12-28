import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Project, ScheduledMessageAuthor, Task } from "../../shared/types";
import { requireTestSandbox } from "../../../test-isolation";

/**
 * `dev3 message --remind-me-in` and `--resolve`, from the real CLI through the real handlers and scheduler to
 * tasks.json on an isolated home, on a fake clock. Only the agents are synthetic: who runs in
 * which pane, and a pane hold the test releases by hand.
 */

const sandboxHome = process.env.HOME;
const tempHome = mkdtempSync(join(tmpdir(), "dev3-reply-reminders-"));
const dev3Home = join(tempHome, ".dev3.0");
const dataDir = join(dev3Home, "data", "tmp-reply-reminders");
const tasksFile = join(dataDir, "tasks.json");

type Agent = { task: string; pane: string; proc: string; session: string; role: "main" | "agent"; unprovable?: boolean };
type Held = { task: string; pane: string; text: string; verify?: () => Promise<string | null>; landed?: () => void };
const world = vi.hoisted(() => ({ agents: [] as Agent[], held: [] as Held[], inbox: [] as Array<{ task: string; text: string; origin?: unknown }>, native: false, toasts: [] as string[] }));

const authorOf = (a: Agent): ScheduledMessageAuthor => ({ paneId: a.pane, sessionId: a.session, paneToken: "srv", agentProcess: a.proc });

vi.mock("../agent-prompt", () => ({
	holdMessageForPane: vi.fn(async (task: Task, pane: string, text: string, _e: unknown, verify?: Held["verify"], _hook?: unknown, fate?: { landed?: () => void }) => {
		world.held.push({ task: task.id, pane, text, verify, landed: fate?.landed });
		return { status: "held", paneId: pane };
	}),
	resolveHandoffPane: vi.fn(async () => null), sendPromptToAgentPane: vi.fn(), sendPromptToPane: vi.fn(),
}));
vi.mock("../agent-hooks-refresh", () => ({ refreshClaudeHooksForTask: vi.fn() }));
vi.mock("../agent-message-target", () => ({
	resolveMainAgentTarget: vi.fn(async (task: Task) => {
		const main = world.agents.find((a) => a.task === task.id && a.role === "main");
		return main ? { ok: true, paneId: main.pane, author: authorOf(main) } : { ok: false, detail: "the task's main agent is not running" };
	}),
	addressedAgentRefusal: vi.fn(async (task: Task, author: ScheduledMessageAuthor, pane: string) => (world.agents.some((a) => a.task === task.id && a.pane === pane && (a.proc === author.agentProcess || a.session === author.sessionId)) ? null : "gone")),
	agentPaneRoles: vi.fn(async (task: Task) => new Map(world.agents.filter((a) => a.task === task.id).map((a) => [a.pane, a.role]))),
	isSoleMainAgent: vi.fn(async () => false),
}));
vi.mock("../scheduled-message-author", () => {
	const inPane = (task: Task, pane: string | null) => world.agents.find((a) => a.task === task.id && a.pane === pane);
	const identity = async (task: Task, pane: string | null) => {
		const found = inPane(task, pane);
		return found && !found.unprovable ? { ok: true, author: authorOf(found) } : { ok: false, reason: "no-agent", detail: "unproven" };
	};
	return {
		AGENT_IDENTITY_UNSUPPORTED_DETAIL: "unsupported",
		paneAgentProcess: vi.fn(async () => null),
		captureSenderAgent: vi.fn(identity),
		readPaneAgentIdentity: vi.fn(identity),
		captureScheduledMessageAuthor: vi.fn(async (task: Task, pane: string | null) => { const found = inPane(task, pane); return found ? authorOf(found) : null; }),
		resolveScheduledMessageAuthorPane: vi.fn(async (task: Task, author: ScheduledMessageAuthor) => {
			const live = world.agents.find((a) => a.task === task.id && (a.proc === author.agentProcess || a.session === author.sessionId));
			return live ? { ok: true, paneId: live.pane } : { ok: false, detail: "gone" };
		}),
	};
});
vi.mock("../rpc-handlers", () => ({
	getPushMessage: vi.fn(() => null), pushAgentMessage: vi.fn(), pushCliAttention: vi.fn(),
	pushCliToast: vi.fn((t: { message: string }) => { world.toasts.push(t.message); }),
}));
vi.mock("../rpc-handlers/shared", () => ({ pushCliToast: vi.fn() }));
vi.mock("../rpc-handlers/harness-conversation", () => ({
	enqueueHarnessPrompt: vi.fn(async (task: Task, text: string, options?: { origin?: unknown }) => { world.inbox.push({ task: task.id, text, origin: options?.origin }); return { id: "i" }; }),
}));
vi.mock("../coordinator-obligations", () => ({ coordinatorTrailer: vi.fn(async () => "") }));
vi.mock("../path-refs-agent", () => ({ absolutizeSenderPaths: vi.fn(async (text: string) => text) }));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
const socket = vi.hoisted(() => ({ request: null as null | ((method: string, params: Record<string, unknown>) => Promise<unknown>) }));
vi.mock("../../cli/socket-client", () => ({
	sendRequest: vi.fn(async (_s: string, method: string, params: Record<string, unknown>) => {
		try {
			return { id: "x", ok: true, data: await socket.request!(method, params) };
		} catch (err) {
			return { id: "x", ok: false, error: (err as Error).message };
		}
	}),
}));

const PROJECT = {
	id: "proj-rem", name: "R", path: "/tmp/reply-reminders", setupScript: "", devScript: "", cleanupScript: "",
	defaultBaseBranch: "main", createdAt: "2026-12-22T00:00:00.000Z", labels: [],
} as unknown as Project;
const COORD = "a0000000-0000-4000-8000-0000000000aa";
const WORKER = "b0000000-0000-4000-8000-0000000000b1";
const OTHER = "c0000000-0000-4000-8000-0000000000c1";
const V1 = "d0000000-0000-4000-8000-0000000000d1";
const V2 = "e0000000-0000-4000-8000-0000000000e2";
const T0 = Date.parse("2026-12-22T10:00:00.000Z");
const HOUR = 3_600_000;
const NOTE = "HUSH: then merge it";

function task(id: string, seq: number, extra: Partial<Task> = {}): Task {
	return {
		id, seq, projectId: PROJECT.id, title: `Task ${seq}`, description: "", status: "in-progress", baseBranch: "main",
		worktreePath: `/tmp/wt-${id.slice(0, 4)}`, branchName: null, groupId: null, variantIndex: null, agentId: null, configId: null,
		createdAt: "2026-12-22T00:00:00.000Z", updatedAt: "2026-12-22T00:00:00.000Z", notes: [], ...extra,
	} as Task;
}
const stored = (): Task[] => JSON.parse(readFileSync(tasksFile, "utf8"));
const queueOf = (id: string) => stored().find((t) => t.id === id)?.scheduledMessages ?? [];
const reminders = () => stored().flatMap((t) => (t.scheduledMessages ?? []).filter((m) => m.replyReminder));
const patch = (id: string, change: Partial<Task>) => writeFileSync(tasksFile, JSON.stringify(stored().map((t) => (t.id === id ? { ...t, ...change } : t))));

async function boot(): Promise<void> {
	vi.resetModules();
	const { messageHandlers } = await import("../cli-socket/message-commands");
	socket.request = (method, params) => messageHandlers[method]!(params, {} as never) as Promise<unknown>;
}

let out = "";
let err = "";
/** Run the real CLI as the agent in `pane` of `taskId`. */
async function dev3(taskId: string, pane: string, flags: Record<string, string>, text?: string): Promise<{ code: number; out: string; err: string }> {
	const { handleMessage } = await import("../../cli/commands/message");
	vi.stubEnv("TMUX_PANE", pane);
	vi.stubEnv("DEV3_TASK_ID", taskId);
	out = "";
	err = "";
	let code = 0;
	try {
		await handleMessage({ positional: text === undefined ? [] : [text], flags }, "/tmp/x.sock", { projectId: PROJECT.id, taskId, socketPath: "/tmp/x.sock" });
	} catch (e) {
		const exit = /^EXIT_(\d+)$/.exec((e as Error).message);
		if (!exit) throw e;
		code = Number(exit[1]);
	}
	return { code, out, err };
}
const ask = (flags: Record<string, string> = {}, to = "seq:2") => dev3(COORD, "%1", { task: to, subject: "fix the flake", "remind-me-in": "1h", ...flags }, "please fix it");
const resolve = (id: string, from = WORKER, pane = "%2", flags: Record<string, string> = {}) => reply(from, pane, { resolve: id, subject: "done", ...flags });
const reply = (from = WORKER, pane = "%2", flags: Record<string, string> = {}) => dev3(from, pane, { task: "seq:1", subject: "working on it", ...flags }, "working on it");

async function tickAt(offset: number): Promise<void> {
	vi.setSystemTime(T0 + offset);
	await (await import("../scheduled-message-scheduler")).runScheduledMessageTick();
}
/** A landing ends its reminder in the background, under the same lock. */
const settled = async () => (await import("../reply-reminders")).withReminderLock([COORD, WORKER], async () => undefined);
/** The panes go quiet: every held message is checked and typed, or dropped. */
async function quiet(): Promise<Held[]> {
	const typed: Held[] = [];
	for (const held of world.held.splice(0)) if (!held.verify || (await held.verify()) === null) typed.push(held);
	for (const held of typed) held.landed?.();
	await settled();
	return typed;
}
const commandIn = (tag: string, text: string) => new RegExp(`<${tag}>(.*)</${tag}>`).exec(text)?.[1];
const replyCommand = (text: string) => commandIn("reply-with", text);
const finalCommand = (text: string) => commandIn("final-reply-with", text);
const resolveId = (command: string) => /--resolve (\S+)/.exec(command)![1]!;
/** Run a printed command exactly as the receiving agent would paste it. */
async function run(taskId: string, pane: string, command: string) {
	const argv = [...command.replace("<duration|never>", "never").matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]!).slice(2);
	const { positional, flags } = (await import("../../cli/args")).parseArgs(argv);
	return dev3(taskId, pane, flags as Record<string, string>, positional[0]);
}
const remindersIn = (held: Held[]) => held.filter((h) => h.text.startsWith("[dev3 reply reminder]"));

beforeEach(async () => {
	requireTestSandbox();
	process.env.HOME = tempHome;
	vi.useFakeTimers({ toFake: ["Date"], now: T0 });
	mkdirSync(dataDir, { recursive: true });
	writeFileSync(join(dev3Home, "projects.json"), JSON.stringify([PROJECT]));
	writeFileSync(tasksFile, JSON.stringify([
		task(COORD, 1, { taskType: "coordinator" }), task(WORKER, 2), task(OTHER, 3),
		task(V1, 4, { groupId: "g", variantIndex: 1 }), task(V2, 4, { groupId: "g", variantIndex: 2 }),
	]));
	world.agents = [[COORD, "%1"], [WORKER, "%2"], [OTHER, "%3"], [V1, "%4"], [V2, "%5"]].map(([id, pane]) => ({ task: id!, pane: pane!, proc: `${pane!.slice(1)}@t`, session: `s${pane}`, role: "main" as const }));
	world.held = [];
	world.inbox = [];
	world.toasts = [];
	vi.spyOn(process.stdout, "write").mockImplementation((c) => { out += String(c); return true; });
	vi.spyOn(process.stderr, "write").mockImplementation((c) => { err += String(c); return true; });
	vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`EXIT_${code ?? 0}`); });
	await boot();
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.useRealTimers();
	rmSync(dev3Home, { recursive: true, force: true });
	process.env.HOME = sandboxHome;
});
afterAll(() => rmSync(tempHome, { recursive: true, force: true }));

describe("one reminder, to the sender only", () => {
	it("fires once at the deadline with the task, subject, elapsed time and private note, and never contacts the recipient", async () => {
		const sent = await ask({ "remind-me-text": NOTE });
		expect(sent.code).toBe(0);
		expect(sent.out).toMatch(/Reminder [0-9a-f]{8}: .*dev3 message --cancel [0-9a-f]{8}/);
		const outbound = await quiet();
		expect(outbound).toHaveLength(1);
		expect(outbound[0]!.text).toContain("please fix it");

		await tickAt(HOUR - 1_000);
		expect(world.held).toHaveLength(0);
		await tickAt(HOUR + 20_000);
		await tickAt(HOUR + 50_000);
		const typed = await quiet();
		expect(typed).toHaveLength(1);
		expect(typed[0]).toMatchObject({ task: COORD, pane: "%1" });
		expect(typed[0]!.text).toContain("<seq:2> in 1h");
		expect(typed[0]!.text).toContain('"fix the flake"');
		expect(typed[0]!.text).toContain(NOTE);

		await tickAt(5 * HOUR);
		expect(world.held).toHaveLength(0);
		expect(reminders()).toHaveLength(0);
	});

	it("keeps the note out of the message, the recipient's record, the log and another task's listing", async () => {
		await ask({ "remind-me-text": NOTE });
		expect((await quiet())[0]!.text).not.toContain("HUSH");
		expect(JSON.stringify(stored().filter((t) => t.id !== COORD))).not.toContain("HUSH");
		expect(queueOf(COORD)[0]!.text).not.toContain("HUSH");
		const mine = await dev3(COORD, "%1", { list: "true" });
		expect(mine.out).toContain(NOTE);
		expect(mine.out).toContain("Reply reminders set by");
		for (const json of [{}, { json: "true" }] as Array<Record<string, string>>) {
			const theirs = await dev3(WORKER, "%2", { list: "true", task: "seq:1", ...json });
			expect(theirs.out).toContain("fix the flake");
			expect(theirs.out).not.toContain("HUSH");
		}
		await tickAt(HOUR);
		expect((await quiet())[0]!.text).toContain("HUSH");
		const logs = readdirSync(dataDir, { recursive: true }).map((f) => join(dataDir, String(f))).filter((f) => f.endsWith(".jsonl"));
		expect(logs.length).toBeGreaterThan(0);
		const rows = logs.map((f) => readFileSync(f, "utf8")).join("");
		expect(rows).toContain("No final reply from <seq:2>");
		expect(rows).not.toContain("HUSH");
	});

	it("refuses bad flags, and a coordinator that did not choose, before anything is sent", async () => {
		const bad: Array<Record<string, string>> = [
			{ "remind-me-in": "soon" }, { "remind-me-in": "true" }, { "remind-me-in": "0" }, { "remind-me-in": "9999999d" },
			{ "remind-me-in": "never", "remind-me-text": "x" }, { "remind-me-text": "true" }, { "remind-me-text": "x".repeat(2_001) },
		];
		for (const flags of bad) expect(await ask(flags), JSON.stringify(flags)).toMatchObject({ code: 3 });
		const base = { task: "seq:2", subject: "s" };
		expect((await dev3(COORD, "%1", { ...base, "remind-me-text": "x" }, "t")).code).toBe(3);
		for (const when of [{}, { in: "10m" }] as Array<Record<string, string>>) {
			const refused = await dev3(COORD, "%1", { ...base, ...when }, "t");
			expect(refused.code).toBe(3);
			expect(refused.err).toContain("--remind-me-in never");
		}
		expect(world.held).toHaveLength(0);
		expect(stored().flatMap((t) => t.scheduledMessages ?? [])).toHaveLength(0);
		expect((await dev3(WORKER, "%2", { task: "seq:3", subject: "s" }, "t")).code).toBe(0);
		expect((await dev3(COORD, "%1", { subject: "wake", in: "10m" }, "t")).code).toBe(0);
	});
});

describe("two requests to one agent", () => {
	it("survive its progress; a final reply ends exactly the named one, and the other wakes the sender once, on its original deadline", async () => {
		await ask({ subject: "first request", "remind-me-in": "1h" });
		await ask({ subject: "second request", "remind-me-in": "2h" });
		const received = await quiet();
		const [first, second] = received.map((held) => finalCommand(held.text));
		const deadlines = reminders().map((m) => m.at);

		vi.setSystemTime(T0 + 30 * 60_000);
		expect((await run(WORKER, "%2", replyCommand(received[0]!.text)!)).code).toBe(0);
		expect(reminders().map((m) => m.at)).toEqual(deadlines);

		const resolved = await run(WORKER, "%2", first!);
		expect(resolved.code).toBe(0);
		expect((await quiet()).map((held) => held.task)).toEqual([COORD, COORD]);
		expect(reminders().map((m) => m.replyReminder!.subject)).toEqual(["second request"]);
		expect(reminders()[0]!.id).toBe(resolveId(second!));

		await tickAt(HOUR + 60_000);
		expect(await quiet()).toHaveLength(0);
		await tickAt(2 * HOUR - 1_000);
		expect(world.held).toHaveLength(0);
		await tickAt(2 * HOUR);
		expect(remindersIn(await quiet())).toMatchObject([{ task: COORD, pane: "%1", text: expect.stringContaining('"second request"') }]);
		await tickAt(9 * HOUR);
		expect(world.held).toHaveLength(0);
	});
});

describe("the two ways to end it", () => {
	it("a manual cancel by the sender ends it, another task's agent cannot", async () => {
		const id = /Reminder ([0-9a-f]{8})/.exec((await ask()).out)![1]!;
		expect((await dev3(WORKER, "%2", { cancel: id, task: "seq:1" })).code).toBe(1);
		expect(reminders()).toHaveLength(1);
		expect((await dev3(COORD, "%1", { cancel: id })).out).toContain("Cancelled reply reminder");
		await quiet();
		await tickAt(2 * HOUR);
		expect(world.held).toHaveLength(0);
	});
});

describe("exact agents", () => {
	it("nobody inherits a request: not the main agent for a vanished secondary, not a new main agent for a vanished one", async () => {
		const { encodeAgentHandle } = await import("../../shared/agent-handle");
		const helper: Agent = { task: WORKER, pane: "%9", proc: "9@t", session: "00000000-0000-4000-8000-000000000009", role: "agent" };
		world.agents.push(helper);
		await ask({ agent: encodeAgentHandle(authorOf(helper)), subject: "to the helper" });
		await ask({ subject: "to the main agent" });
		await quiet();
		const [helperId, mainId] = reminders().map((m) => m.id);
		world.agents = world.agents.filter((a) => a.task !== WORKER);
		world.agents.push({ task: WORKER, pane: "%30", proc: "30@t", session: "s%30", role: "main" });
		for (const id of [helperId!, mainId!]) expect((await resolve(id, WORKER, "%30")).err).toContain("NOT resolved: it waits for another agent");
		expect(await quiet()).toHaveLength(2);
		expect(reminders()).toHaveLength(2);
	});
});

describe("the private note reaches only the agent that wrote it", () => {
	const WITHHELD = "Your private note was left out";
	const replaceAgent = () => Object.assign(world.agents.find((a) => a.pane === "%1")!, { proc: "stranger@t", session: "stranger" });

	it("is dropped, not typed, when another agent takes over the pane during the hold", async () => {
		await ask({ "remind-me-text": NOTE });
		await quiet();
		await tickAt(HOUR);
		expect(world.held).toHaveLength(1);
		replaceAgent();
		expect(await quiet()).toHaveLength(0);
		await tickAt(3 * HOUR);
		expect(world.held).toHaveLength(0);
		expect(reminders()).toHaveLength(0);
	});

	it("is refused before sending when the sender cannot be identified; the reminder alone still works", async () => {
		const flags = { task: "seq:2", subject: "s", "remind-me-in": "1h" };
		for (const when of [{}, { in: "10m" }] as Array<Record<string, string>>) {
			const refused = await dev3(COORD, "%77", { ...flags, ...when, "remind-me-text": NOTE }, "x");
			expect(refused).toMatchObject({ code: 1, err: expect.stringContaining("Nothing was sent") });
		}
		expect(world.held).toHaveLength(0);
		expect(stored().flatMap((t) => t.scheduledMessages ?? [])).toHaveLength(0);
		expect((await dev3(COORD, "%77", flags, "x")).code).toBe(0);
		// A record without a provable owner, however it got there, never gives its note away.
		patch(COORD, { scheduledMessages: queueOf(COORD).map((m) => ({ ...m, replyReminder: { ...m.replyReminder!, note: NOTE } })) });
		await quiet();
		expect((await dev3(COORD, "%1", { list: "true" })).out).not.toContain("HUSH");
		await tickAt(HOUR);
		const [typed] = await quiet();
		expect(typed!.text).toContain(WITHHELD);
		expect(typed!.text).not.toContain("HUSH");
	});
});

describe("deadline races and restarts", () => {
	it("a final reply and the deadline at the same instant give one report and at most one reminder", async () => {
		await ask();
		await quiet();
		await Promise.all([tickAt(HOUR), resolve(reminders()[0]!.id)]);
		const typed = await quiet();
		expect(typed.length - remindersIn(typed).length).toBe(1);
		expect(remindersIn(typed).length).toBeLessThanOrEqual(1);
		await tickAt(3 * HOUR);
		expect(world.held).toHaveLength(0);
		expect(reminders()).toHaveLength(0);
	});

	it("survives a restart, before the deadline and while held, and is still typed once", async () => {
		await ask({ "remind-me-text": NOTE });
		await quiet();
		await boot();
		await tickAt(HOUR);
		expect(world.held).toHaveLength(1);
		// The app dies with the reminder in memory; the old hold and the new one then race.
		const orphan = world.held.splice(0);
		await boot();
		await tickAt(3 * HOUR);
		world.held.push(...orphan);
		const typed = await quiet();
		expect(typed).toHaveLength(1);
		expect(typed[0]!.text).toContain("in 3h");
		expect(typed[0]!.text).toContain(NOTE);
	});
});

describe("a dev3 conversation whose inbox is full at the deadline", () => {
	it("keeps its reminders on disk and gets them once, as soon as there is room", async () => {
		patch(COORD, { agentId: "builtin-dev3" });
		(await import("../harness-visibility")).setOwnHarnessEnabled(true);
		const { addReplyReminder } = await import("../reply-reminders");
		for (const subject of ["first request", "second request"]) {
			await addReplyReminder({ project: PROJECT, task: stored()[0]!, delayMs: HOUR }, { id: crypto.randomUUID(), recipient: stored()[1]!, subject, to: { target: { kind: "agent" } } });
		}
		const { HarnessInboxFullError } = await import("../harness/inbox");
		const { enqueueHarnessPrompt } = await import("../rpc-handlers/harness-conversation");
		vi.mocked(enqueueHarnessPrompt).mockImplementationOnce(async () => { throw new HarnessInboxFullError(50); });
		await tickAt(HOUR);
		expect(world.inbox).toHaveLength(0);
		expect(reminders()).toHaveLength(2);
		expect(world.toasts).toEqual([]);
		await tickAt(HOUR + 30_000);
		await tickAt(HOUR + 60_000);
		expect(world.inbox).toHaveLength(1);
		expect(world.inbox[0]).toMatchObject({ task: COORD, text: expect.stringMatching(/first request[^]*second request/) });
		expect(reminders()).toHaveLength(0);
	});
});

describe("a finished recipient", () => {
	it.each(["completed", "cancelled"] as const)("leaves no reminder when it is %s, by the deadline or while the message is held; the others still arrive", async (status) => {
		await ask({ subject: "before the deadline" });
		await ask({ subject: "still open" }, "seq:3");
		await ask({ subject: "during the hold" }, "seq:4:1");
		await quiet();
		patch(WORKER, { status });
		await tickAt(HOUR);
		expect(world.held).toHaveLength(1);
		patch(V1, { status });
		const typed = await quiet();
		await tickAt(3 * HOUR);
		const texts = [...typed, ...await quiet()].map(({ text }) => text).join("\n");
		expect(texts).toContain("still open");
		expect(texts).not.toMatch(/before the deadline|during the hold/);
		expect(reminders()).toHaveLength(0);
	});
});

describe("expired reminders of one agent go out together at five-minute marks", () => {
	const MINUTE = 60_000;
	const MARK = 5 * MINUTE;
	/** One request per offset, each due at T0 + HOUR + offset. */
	const askDueAt = async (offsets: number[], flags: (index: number) => Record<string, string> = () => ({}), to = "seq:2") => {
		for (const [index, offset] of offsets.entries()) {
			vi.setSystemTime(T0 + offset);
			expect((await ask({ subject: `request ${index}`, ...flags(index) }, to)).code).toBe(0);
		}
		await quiet();
	};
	const subjectsIn = (text: string) => [...text.matchAll(/"(request \d+)"/g)].map((m) => m[1]);

	it("ten timers of one window give one message with ten lines and their own notes, at the mark and not before", async () => {
		const offsets = Array.from({ length: 10 }, (_, i) => 1 + i * 29_000);
		await askDueAt(offsets, (i) => ({ "remind-me-text": `note ${i}; ${"x".repeat(40)}` }));
		await tickAt(HOUR + 30_000);
		await tickAt(HOUR + MARK - 1);
		expect(world.held).toHaveLength(0);
		await tickAt(HOUR + MARK);
		expect(world.held).toHaveLength(1);
		const [digest] = await quiet();
		// Ten lines outgrow one terminal read, so the text arrives as a file.
		const text = readFileSync(/act on it: (.*)$/m.exec(digest!.text)![1]!, "utf8");
		expect(text).toContain("No final reply yet to 10 of your messages");
		expect(subjectsIn(text)).toEqual(offsets.map((_, i) => `request ${i}`));
		for (const i of offsets.keys()) expect(text).toContain(`Your private note: note ${i};`);
		expect(reminders()).toHaveLength(0);
		await tickAt(HOUR + 2 * MARK);
		await tickAt(5 * HOUR);
		expect(world.held).toHaveLength(0);
	});
});

describe("what --resolve reports", () => {
	const FOREIGN = "12345678-0000-4000-8000-000000000000";

	it("delivers the report but ends nothing for an unknown id, a reminder that fired, a resolved one, and one of another recipient", async () => {
		await ask();
		await ask({ "remind-me-in": "5h" }, "seq:3");
		await quiet();
		const [mine, others] = reminders().map((m) => m.id);
		expect((await resolve(FOREIGN)).err).toContain("NOT resolved: no such reminder is pending");
		expect((await resolve(others!)).err).toContain("NOT resolved: it waits for another task's agent");
		await resolve(mine!);
		expect(await quiet()).toHaveLength(3);
		expect((await resolve(mine!)).err).toContain("it already fired, was cancelled or was resolved");
		await tickAt(5 * HOUR);
		expect(remindersIn(await quiet())).toHaveLength(1);
		const late = await resolve(others!, OTHER, "%3", { json: "true" });
		expect(late.code).toBe(0);
		expect(JSON.parse(late.out)).toMatchObject({ status: "held", resolution: { id: others, state: "kept", why: expect.stringContaining("already fired") } });
		expect(await quiet()).toHaveLength(1);
	});

	it("ends nothing when the report could not be sent or its delivery cannot be confirmed", async () => {
		const { holdMessageForPane } = await import("../agent-prompt");
		await ask();
		await quiet();
		const { id } = reminders()[0]!;
		vi.mocked(holdMessageForPane).mockResolvedValueOnce({ status: "not-delivered", reason: "pane-absent", paneId: "" } as never);
		expect((await resolve(id)).code).toBe(1);
		vi.mocked(holdMessageForPane).mockResolvedValueOnce({ status: "unconfirmed", reason: "owner-unreachable", paneId: "%1" } as never);
		expect(await resolve(id)).toMatchObject({ code: 11, err: expect.stringContaining("could not confirm that your message was delivered") });
		vi.mocked(holdMessageForPane).mockResolvedValueOnce({ status: "held", reason: "peer-process", paneId: "%1" } as never);
		expect((await resolve(id)).err).toContain("could not confirm");
		expect(reminders()).toHaveLength(1);
		await resolve(id);
		await quiet();
		expect(reminders()).toHaveLength(0);
	});

	it("never shows the private note to the recipient, in the envelope or in the answer to --resolve", async () => {
		await ask({ "remind-me-text": NOTE });
		expect((await quiet())[0]!.text).not.toContain("HUSH");
		const done = await resolve(reminders()[0]!.id);
		expect(done.out + done.err).not.toContain("HUSH");
	});
});

