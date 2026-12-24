import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
	holdMessageForPane: vi.fn(async (task: Task, pane: string, text: string, _e: unknown, verify?: Held["verify"], _hook?: unknown, landed?: () => void) => {
		world.held.push({ task: task.id, pane, text, verify, landed });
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

	it("omits the note line when none was given", async () => {
		await ask();
		await quiet();
		await tickAt(HOUR);
		expect((await quiet())[0]!.text).not.toContain("private note");
	});

	it("sets nothing when the message could not be sent", async () => {
		world.agents = world.agents.filter((a) => a.task !== WORKER);
		expect((await ask()).code).toBe(1);
		expect(reminders()).toHaveLength(0);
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

	it("nothing else does: progress, the recipient finishing, more messages to it, never, or its message to somebody else", async () => {
		await ask();
		const before = reminders()[0]!.at;
		for (let i = 0; i < 3; i++) await reply();
		vi.setSystemTime(T0 + 600_000);
		await ask({ "remind-me-in": "never" });
		await reply(WORKER, "%2", { task: "seq:3" });
		patch(WORKER, { status: "completed" });
		await quiet();
		expect(reminders().map((m) => m.at)).toEqual([before]);
		await tickAt(HOUR);
		expect(remindersIn(await quiet())).toHaveLength(1);
	});
});

describe("exact agents", () => {
	it("tells variants apart", async () => {
		await ask({ variant: "1" }, "seq:4");
		const [received] = await quiet();
		const stolen = await run(V2, "%5", finalCommand(received!.text)!);
		expect(stolen).toMatchObject({ code: 0, err: expect.stringContaining("NOT resolved: it waits for another task's agent") });
		expect(await quiet()).toHaveLength(1);
		expect(reminders()).toHaveLength(1);
		await tickAt(HOUR);
		expect(remindersIn(await quiet())[0]!.text).toContain("<seq:4> v1 (d0000000)");
	});

	it("a second agent of the recipient cannot resolve for the one that was asked, a resumed one can", async () => {
		world.agents.push({ task: WORKER, pane: "%9", proc: "9@t", session: "s%9", role: "agent" });
		await ask();
		const { id } = reminders()[0]!;
		expect((await resolve(id, WORKER, "%9")).err).toContain("NOT resolved: it waits for another agent of your task");
		await quiet();
		expect(reminders()).toHaveLength(1);
		Object.assign(world.agents.find((a) => a.pane === "%2")!, { pane: "%20", proc: "20@t" });
		expect((await resolve(id, WORKER, "%20")).err).toBe("");
		await quiet();
		expect(reminders()).toHaveLength(0);
	});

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

	it("a sender dev3 cannot prove, as every terminal agent on Windows, gets its report through and ends nothing", async () => {
		await ask();
		const { id } = reminders()[0]!;
		// Its pane and task are claimed, and the claim is even right.
		world.agents.find((a) => a.pane === "%2")!.unprovable = true;
		const sent = await resolve(id);
		expect(sent).toMatchObject({ code: 0, err: expect.stringContaining("NOT resolved: dev3 cannot prove which agent you are (terminal agents on Windows") });
		expect(await quiet()).toHaveLength(2);
		await tickAt(HOUR);
		expect(remindersIn(await quiet())).toHaveLength(1);
	});

	it("a message to a sibling of the sender leaves the sender's reminder alone, and the reminder returns to its own agent", async () => {
		world.agents.push({ task: COORD, pane: "%8", proc: "8@t", session: "s%8", role: "agent" });
		await dev3(COORD, "%8", { task: "seq:2", subject: "from the helper", "remind-me-in": "1h" }, "x");
		expect((await resolve(reminders()[0]!.id)).err).toContain("NOT resolved: your message went to another agent than the one that set it");
		expect(reminders()).toHaveLength(1);
		await quiet();
		await tickAt(HOUR);
		expect(await quiet()).toMatchObject([{ task: COORD, pane: "%8" }]);
	});

	it("works between two agents of one task, and refuses waiting for yourself", async () => {
		const { encodeAgentHandle } = await import("../../shared/agent-handle");
		const helper: Agent = { task: WORKER, pane: "%9", proc: "9@t", session: "00000000-0000-4000-8000-000000000009", role: "agent" };
		world.agents.push(helper);
		const agent = encodeAgentHandle(authorOf(helper));
		const flags = { subject: "s", "remind-me-in": "1h" };
		expect((await dev3(WORKER, "%2", flags, "x")).code).toBe(1);
		expect((await dev3(WORKER, "%9", { ...flags, agent }, "x")).err).toContain("names you");
		expect((await dev3(WORKER, "%2", { ...flags, agent }, "x")).code).toBe(0);
		expect(reminders()).toHaveLength(1);
		await dev3(WORKER, "%2", { subject: "note to self" }, "x");
		expect(reminders()).toHaveLength(1);
		const [received] = await quiet();
		expect(received!.pane).toBe("%9");
		expect(received!.text).not.toContain("from-role");
		await run(WORKER, "%9", replyCommand(received!.text)!);
		await quiet();
		expect(reminders()).toHaveLength(1);
		expect((await run(WORKER, "%9", finalCommand(received!.text)!)).err).toBe("");
		expect(await quiet()).toMatchObject([{ pane: "%2" }]);
		expect(reminders()).toHaveLength(0);
	});

	it("a dev3 conversation gets the reminder in its inbox, once", async () => {
		const { setOwnHarnessEnabled } = await import("../harness-visibility");
		const { dev3AgentProofEnv } = await import("../harness-sender");
		setOwnHarnessEnabled(true);
		patch(COORD, { agentId: "builtin-dev3" });
		vi.stubEnv("DEV3_AGENT_PROOF", dev3AgentProofEnv(COORD).DEV3_AGENT_PROOF);
		expect((await ask({ "remind-me-text": NOTE })).code).toBe(0);
		expect((await dev3(COORD, "%1", { list: "true" })).out).toContain(NOTE);
		vi.stubEnv("DEV3_AGENT_PROOF", "");
		// A terminal agent that joined the task is not the conversation that wrote the note.
		expect((await dev3(COORD, "%1", { list: "true", json: "true" })).out).not.toContain("HUSH");
		await tickAt(HOUR);
		await tickAt(HOUR + 60_000);
		expect(world.inbox).toHaveLength(1);
		expect(world.inbox[0]).toMatchObject({
			task: COORD,
			text: expect.stringContaining(NOTE),
			// Recorded as the agent's own reminder: a busy conversation takes it at its next step.
			origin: { kind: "agent-message", from: { kind: "reminder" }, subject: expect.stringContaining("No final reply from"), body: expect.stringContaining("[dev3 reply reminder]") },
		});
		setOwnHarnessEnabled(false);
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

	it("is not even held when the pane changed hands before the deadline, and follows its agent to a new pane", async () => {
		await ask({ "remind-me-text": NOTE });
		await ask({ "remind-me-text": NOTE, "remind-me-in": "2h" }, "seq:3");
		await quiet();
		replaceAgent();
		await tickAt(HOUR);
		expect(world.held).toHaveLength(0);
		world.agents.push({ task: COORD, pane: "%21", proc: "21@t", session: "s%1", role: "agent" });
		await tickAt(2 * HOUR);
		const typed = await quiet();
		expect(typed).toMatchObject([{ pane: "%21", text: expect.stringContaining(NOTE) }]);
	});

	it("is left out where dev3 cannot re-check who is in the pane", async () => {
		const { holdMessageForPane } = await import("../agent-prompt");
		await ask({ "remind-me-text": NOTE });
		await quiet();
		vi.mocked(holdMessageForPane).mockResolvedValueOnce({ status: "not-delivered", reason: "read-only", paneId: "%1" } as never);
		await tickAt(HOUR);
		expect(world.held).toHaveLength(1);
		expect(world.held[0]!.text).toContain(WITHHELD);
		expect(world.held[0]!.text).not.toContain("HUSH");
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

	it("is hidden from a second agent of the same task", async () => {
		world.agents.push({ task: COORD, pane: "%8", proc: "8@t", session: "s%8", role: "agent" });
		await ask({ "remind-me-text": NOTE });
		const sibling = await dev3(COORD, "%8", { list: "true" });
		expect(sibling.out).toContain("(hidden: another agent's)");
		expect(sibling.out).not.toContain("HUSH");
		expect((await dev3(COORD, "%1", { list: "true" })).out).toContain(NOTE);
	});

	it("stays with its terminal agent when a conversation starts speaking for the task", async () => {
		const { setOwnHarnessEnabled } = await import("../harness-visibility");
		await ask({ "remind-me-text": NOTE });
		await quiet();
		setOwnHarnessEnabled(true);
		patch(COORD, { harnessChats: [{ id: "chat-1" }] as never, primaryChatId: "chat-1" });
		await tickAt(HOUR);
		expect(world.inbox).toHaveLength(0);
		expect(world.held).toMatchObject([{ pane: "%1" }]);
		expect(reminders()).toHaveLength(1);
		expect(await quiet()).toHaveLength(1);
		expect(reminders()).toHaveLength(0);
		setOwnHarnessEnabled(false);
	});
});

describe("deadline races and restarts", () => {
	it("a final reply that lands while the reminder waits for a quiet pane withdraws it", async () => {
		await ask();
		await quiet();
		await resolve(reminders()[0]!.id);
		const [report] = world.held.splice(0);
		await tickAt(HOUR);
		expect(world.held).toHaveLength(1);
		report!.landed!();
		await settled();
		expect(await quiet()).toHaveLength(0);
		expect(reminders()).toHaveLength(0);
		expect(world.toasts).toEqual([]);
	});

	it("a final reply stuck on its way does not mute the deadline: one reminder, and the late report still arrives", async () => {
		await ask();
		await quiet();
		expect((await resolve(reminders()[0]!.id)).out).toContain("is resolved when this message lands");
		const [stuck] = world.held.splice(0);
		await tickAt(HOUR);
		expect(remindersIn(await quiet())).toHaveLength(1);
		world.held.push(stuck!);
		expect(await quiet()).toHaveLength(1);
		await tickAt(5 * HOUR);
		expect(world.held).toHaveLength(0);
	});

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

	it("a restart that loses a held final reply leaves the reminder on its deadline, and the resent report ends it", async () => {
		await ask();
		await quiet();
		const { id, at } = reminders()[0]!;
		await resolve(id);
		world.held = [];
		await boot();
		expect(reminders()).toMatchObject([{ id, at }]);
		await resolve(id);
		await quiet();
		expect(reminders()).toHaveLength(0);
		await tickAt(2 * HOUR);
		expect(world.held).toHaveLength(0);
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

	it("is claimed up front when another dev3 process owns the pane and cannot re-check at release", async () => {
		const { holdMessageForPane } = await import("../agent-prompt");
		await ask();
		await quiet();
		vi.mocked(holdMessageForPane).mockResolvedValueOnce({ status: "not-delivered", reason: "read-only", paneId: "%1" } as never);
		await tickAt(HOUR);
		expect(reminders()).toHaveLength(0);
		expect(await quiet()).toMatchObject([{ task: COORD, verify: expect.any(Function) }]);
		expect(world.toasts).toEqual([]);
	});

	it("says so when the agent that set it is gone, and does not hand it to a sibling", async () => {
		await ask();
		await quiet();
		world.agents = world.agents.filter((a) => a.task !== COORD);
		world.agents.push({ task: COORD, pane: "%7", proc: "7@t", session: "new", role: "main" });
		await tickAt(HOUR);
		expect(world.held).toHaveLength(0);
		expect(reminders()).toHaveLength(0);
		expect(world.toasts).toEqual([expect.stringContaining("Reply reminder not delivered")]);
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

	it("a deadline exactly on a mark goes out then, one a millisecond later waits for the next mark", async () => {
		await askDueAt([0, 1, MARK, MARK + 1]);
		await tickAt(HOUR);
		expect((await quiet()).map((h) => subjectsIn(h.text))).toEqual([["request 0"]]);
		await tickAt(HOUR + MARK - 1);
		expect(world.held).toHaveLength(0);
		await tickAt(HOUR + MARK);
		expect((await quiet()).map((h) => subjectsIn(h.text))).toEqual([["request 1", "request 2"]]);
		await tickAt(HOUR + 2 * MARK);
		expect((await quiet()).map((h) => subjectsIn(h.text))).toEqual([["request 3"]]);
	});

	it("rounds :55 to :55 and anything after it to the next hour, and tells the sender both times", async () => {
		await askDueAt([55 * MINUTE, 55 * MINUTE + 1]);
		const exact = reminders().map((m) => m.at);
		vi.setSystemTime(T0 + 1);
		const sent = await ask({ subject: "never mind", json: "true" });
		expect(JSON.parse(sent.out)).toMatchObject({ reminderAt: "2026-12-22T11:00:00.001Z", reminderDeliveredAt: "2026-12-22T11:05:00.000Z" });
		expect((await ask({ subject: "never mind" })).out).toMatch(/deadline .*11:00 UTC \(in 1h\), delivered at the next five-minute mark, .*11:05 UTC/);
		for (const m of reminders().filter((r) => r.replyReminder!.subject === "never mind")) await dev3(COORD, "%1", { cancel: m.id });
		await quiet();
		expect(exact).toEqual(["2026-12-22T11:55:00.000Z", "2026-12-22T11:55:00.001Z"]);
		const listed = JSON.parse((await dev3(COORD, "%1", { list: "true", json: "true" })).out) as { reminders: Array<{ at: string; deliveredAt: string }> };
		expect(listed.reminders.map((m) => [m.at, m.deliveredAt])).toEqual([[exact[0], exact[0]], [exact[1], "2026-12-22T12:00:00.000Z"]]);
		expect((await dev3(COORD, "%1", { list: "true" })).out).toMatch(/DEADLINE\s+DELIVERED AT[\s\S]*11:55 UTC[\s\S]*12:00 UTC/);
		await tickAt(HOUR + 55 * MINUTE);
		expect((await quiet()).map((h) => subjectsIn(h.text))).toEqual([["request 0"]]);
		await tickAt(2 * HOUR - 1);
		expect(world.held).toHaveLength(0);
		await tickAt(2 * HOUR);
		expect((await quiet()).map((h) => subjectsIn(h.text))).toEqual([["request 1"]]);
	});

	it("a final reply that lands while the digest waits for a quiet pane takes only its own line out, also after a restart", async () => {
		await askDueAt([1_000, 2_000, 3_000]);
		const ids = reminders().map((m) => m.id);
		await tickAt(HOUR + MARK);
		await boot();
		world.held = [];
		await tickAt(HOUR + MARK + 30_000);
		const digest = world.held.splice(0);
		expect((await resolve(ids[1]!)).code).toBe(0);
		expect(await quiet()).toHaveLength(1);
		expect(reminders().map((m) => m.id)).toEqual([ids[0], ids[2]]);
		world.held.push(...digest);
		expect(await quiet()).toHaveLength(0);
		expect((await quiet()).map((h) => subjectsIn(h.text))).toEqual([["request 0", "request 2"]]);
		expect(reminders()).toHaveLength(0);
	});

	it("leaves out what was resolved or cancelled inside the window, and wakes nobody when nothing is left", async () => {
		await askDueAt([1_000, 2_000, 3_000]);
		const ids = reminders().map((m) => m.id);
		vi.setSystemTime(T0 + HOUR + 10_000);
		await dev3(COORD, "%1", { cancel: ids[0]! });
		await resolve(ids[1]!);
		await quiet();
		await tickAt(HOUR + MARK);
		expect((await quiet()).map((h) => subjectsIn(h.text))).toEqual([["request 2"]]);

		await askDueAt([2 * HOUR + 1_000]);
		await dev3(COORD, "%1", { cancel: reminders()[0]!.id });
		await tickAt(3 * HOUR + MARK);
		expect(world.held).toHaveLength(0);
		expect(world.toasts).toEqual([]);
	});

	it("rewrites the text when part of it is taken back while the pane is busy, and drops it when all is", async () => {
		await askDueAt([1_000, 2_000]);
		const ids = reminders().map((m) => m.id);
		await tickAt(HOUR + MARK);
		await dev3(COORD, "%1", { cancel: ids[0]! });
		expect(await quiet()).toHaveLength(0);
		expect(reminders().map((m) => m.id)).toEqual([ids[1]]);
		expect((await quiet()).map((h) => subjectsIn(h.text))).toEqual([["request 1"]]);

		await askDueAt([2 * HOUR + 1_000, 2 * HOUR + 2_000]);
		await tickAt(3 * HOUR + MARK);
		for (const { id } of reminders()) await dev3(COORD, "%1", { cancel: id });
		expect(await quiet()).toHaveLength(0);
		expect(await quiet()).toHaveLength(0);
	});

	it("a pane busy across several marks still gets one message with everything that expired", async () => {
		await askDueAt([1_000, MARK + 1_000, 2 * MARK + 1_000]);
		for (const mark of [1, 1.5, 2, 3, 4]) await tickAt(HOUR + mark * MARK);
		expect((await quiet()).map((h) => subjectsIn(h.text))).toEqual([["request 0", "request 1", "request 2"]]);
		expect(await quiet()).toHaveLength(0);
		await tickAt(9 * HOUR);
		expect(world.held).toHaveLength(0);
	});

	it("keeps two agents of one task and two tasks apart, notes included", async () => {
		world.agents.push({ task: COORD, pane: "%8", proc: "8@t", session: "s%8", role: "agent" });
		vi.setSystemTime(T0 + 1_000);
		await ask({ subject: "request 1", "remind-me-text": "for the main agent" });
		await dev3(COORD, "%8", { task: "seq:2", subject: "request 2", "remind-me-in": "1h", "remind-me-text": "for the second agent" }, "x");
		await dev3(OTHER, "%3", { task: "seq:2", subject: "request 3", "remind-me-in": "1h", "remind-me-text": "for the other task" }, "x");
		await quiet();
		await tickAt(HOUR + MARK);
		const typed = await quiet();
		expect(typed.map((h) => [h.pane, subjectsIn(h.text), /private note: (.*)/.exec(h.text)?.[1]])).toEqual([
			["%1", ["request 1"], "for the main agent"], ["%8", ["request 2"], "for the second agent"], ["%3", ["request 3"], "for the other task"],
		]);
	});

	it("after hours asleep or a restart everything overdue is one message, also when the old hold comes back", async () => {
		await askDueAt([1_000, 10 * MINUTE, 90 * MINUTE]);
		await boot();
		await tickAt(6 * HOUR + 17_000);
		const orphan = world.held.splice(0);
		expect(orphan).toHaveLength(1);
		await boot();
		await tickAt(6 * HOUR + 47_000);
		world.held.push(...orphan);
		expect((await quiet()).map((h) => subjectsIn(h.text))).toEqual([["request 0", "request 1", "request 2"]]);
		await tickAt(7 * HOUR);
		expect(world.held).toHaveLength(0);
	});

	it("does not hold back ordinary or scheduled messages inside the window", async () => {
		await askDueAt([1_000]);
		vi.setSystemTime(T0 + HOUR);
		await dev3(WORKER, "%2", { task: "seq:1", subject: "later", in: "5s" }, "scheduled report");
		await tickAt(HOUR + 30_000);
		await reply();
		expect((await quiet()).map((h) => /scheduled report|working on it/.exec(h.text)?.[0])).toEqual(["scheduled report", "working on it"]);
		expect(reminders()).toHaveLength(1);
	});

	it("a dev3 conversation gets one inbox entry for all of them", async () => {
		const { setOwnHarnessEnabled } = await import("../harness-visibility");
		const { dev3AgentProofEnv } = await import("../harness-sender");
		setOwnHarnessEnabled(true);
		patch(COORD, { agentId: "builtin-dev3" });
		vi.stubEnv("DEV3_AGENT_PROOF", dev3AgentProofEnv(COORD).DEV3_AGENT_PROOF);
		await askDueAt([1_000, 2_000], () => ({ "remind-me-text": NOTE }));
		await tickAt(HOUR + MARK);
		await tickAt(HOUR + 2 * MARK);
		expect(world.inbox).toHaveLength(1);
		expect(subjectsIn(world.inbox[0]!.text)).toEqual(["request 0", "request 1"]);
		expect(world.inbox[0]!.text.split(NOTE)).toHaveLength(3);
		setOwnHarnessEnabled(false);
	});
});

describe("with a scheduled message", () => {
	it("counts from the delivery, not from the scheduling, and an earlier message does not end it", async () => {
		const sent = await ask({ in: "30m", "remind-me-text": NOTE });
		expect(sent.out).toContain("1h after the message is delivered");
		expect(JSON.stringify(queueOf(WORKER))).not.toContain("HUSH");
		expect((await dev3(COORD, "%1", { list: "true" })).out).toMatch(/1h after message [0-9a-f]{8} is sent/);
		expect((await resolve(reminders()[0]!.id)).err).toContain("NOT resolved: the message it belongs to was not delivered yet");
		await quiet();
		expect(reminders()).toHaveLength(1);
		// Delivered 15 minutes late.
		await tickAt(45 * 60_000);
		const typed = await quiet();
		expect(typed).toHaveLength(1);
		expect(resolveId(finalCommand(typed[0]!.text)!)).toBe(reminders()[0]!.id);
		await tickAt(100 * 60_000);
		expect(world.held).toHaveLength(0);
		await tickAt(105 * 60_000);
		expect((await quiet())[0]!.text).toContain("in 1h");
	});

	it("goes with a message that is cancelled or can no longer be delivered; cancelling the reminder keeps the message", async () => {
		await ask({ in: "30m" });
		await dev3(COORD, "%1", { cancel: queueOf(WORKER)[0]!.id, task: "seq:2" });
		expect(reminders()).toHaveLength(0);

		await ask({ in: "30m" });
		patch(WORKER, { scheduledMessages: null, status: "completed" });
		await tickAt(60_000);
		expect(reminders()).toHaveLength(0);

		patch(WORKER, { status: "in-progress" });
		await ask({ in: "30m" });
		await dev3(COORD, "%1", { cancel: reminders()[0]!.id });
		await tickAt(40 * 60_000);
		const typed = await quiet();
		expect(typed).toHaveLength(1);
		expect(typed[0]!.text).toContain("<reply-with>");
		expect(finalCommand(typed[0]!.text)).toBeUndefined();
		expect(reminders()).toHaveLength(0);
	});
});

describe("what --resolve reports", () => {
	const FOREIGN = "12345678-0000-4000-8000-000000000000";

	it("refuses anything but a whole id before sending", async () => {
		await ask();
		await quiet();
		const { id } = reminders()[0]!;
		for (const bad of ["true", "", id.slice(0, 8), `${id}x`, "last"]) {
			expect(await resolve(bad), bad).toMatchObject({ code: 3, err: expect.stringContaining("Nothing was sent") });
		}
		expect(world.held).toHaveLength(0);
		expect(reminders()).toHaveLength(1);
	});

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

	it("ends nothing for a doubled id", async () => {
		await ask();
		await quiet();
		patch(COORD, { scheduledMessages: [...queueOf(COORD), ...queueOf(COORD)] });
		expect((await resolve(reminders()[0]!.id)).err).toContain("more than one reminder there has that id");
		await quiet();
		expect(reminders()).toHaveLength(2);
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

	it("does not free a coordinator from choosing its own reminder, and its printed final command chooses never", async () => {
		expect((await dev3(WORKER, "%2", { task: "seq:1", subject: "need a ruling", "remind-me-in": "1h" }, "A or B?")).code).toBe(0);
		const [received] = await quiet();
		const { id } = reminders()[0]!;
		const refused = await resolve(id, COORD, "%1", { task: "seq:2" });
		expect(refused).toMatchObject({ code: 3, err: expect.stringContaining("--remind-me-in <duration|never>") });
		expect(world.held).toHaveLength(0);
		const final = finalCommand(received!.text)!;
		expect(final).toContain(`--resolve ${id} --remind-me-in never`);
		expect((await run(COORD, "%1", final)).err).toBe("");
		const [answer] = await quiet();
		expect(answer).toMatchObject({ task: WORKER });
		expect(finalCommand(answer!.text)).toBeUndefined();
		expect(reminders()).toHaveLength(0);
	});

	it("schedules a final reply that ends the reminder when it is delivered, also after a restart", async () => {
		await ask();
		await quiet();
		const { id } = reminders()[0]!;
		expect((await resolve(id, WORKER, "%2", { in: "30m" })).out).toContain("is resolved when this message lands");
		await boot();
		expect(reminders()).toHaveLength(1);
		await tickAt(30 * 60_000);
		expect(await quiet()).toHaveLength(1);
		expect(reminders()).toHaveLength(0);
	});

	it("leaves a reminder an older dev3 stored alone on ordinary replies, its stale mark included, and fires it once", async () => {
		await ask();
		await quiet();
		patch(COORD, { scheduledMessages: queueOf(COORD).map((m) => ({ ...m, replyReminder: { ...m.replyReminder!, answeredBy: "gone" } as never })) });
		await boot();
		await reply();
		await quiet();
		expect(reminders()).toHaveLength(1);
		await tickAt(HOUR);
		expect(remindersIn(await quiet())).toHaveLength(1);
		expect(reminders()).toHaveLength(0);
	});

	it("never shows the private note to the recipient, in the envelope or in the answer to --resolve", async () => {
		await ask({ "remind-me-text": NOTE });
		expect((await quiet())[0]!.text).not.toContain("HUSH");
		const done = await resolve(reminders()[0]!.id);
		expect(done.out + done.err).not.toContain("HUSH");
	});
});

it("does not eat into the scheduled-message cap, and stays on disk only in the sender's queue", async () => {
	for (let i = 0; i < 22; i++) expect((await ask()).code).toBe(0);
	expect(queueOf(COORD)).toHaveLength(22);
	expect((await dev3(COORD, "%1", { subject: "wake", in: "10m" }, "t")).code).toBe(0);
	expect(queueOf(WORKER)).toHaveLength(0);
	expect(existsSync(tasksFile)).toBe(true);
});
