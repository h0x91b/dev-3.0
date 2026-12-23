import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Project, ScheduledMessageAuthor, Task } from "../../shared/types";
import { requireTestSandbox } from "../../../test-isolation";

/**
 * The `<reply-with>` command a receiver is handed, copied out of the envelope and run through the real
 * CLI, handlers and scheduler over two boards on an isolated home. It has to land in the conversation
 * that wrote the message and nowhere else. Only the terminal agents and the chat inbox are synthetic.
 */

const sandboxHome = process.env.HOME;
const tempHome = mkdtempSync(join(tmpdir(), "dev3-reply-route-"));
const dev3Home = join(tempHome, ".dev3.0");

type Agent = { task: string; pane: string; proc: string; role: "main" | "agent" };
type Landed = { task: string; at: string; text: string };
const world = vi.hoisted(() => ({ agents: [] as Agent[], landed: [] as Landed[] }));
const authorOf = (a: Agent): ScheduledMessageAuthor => ({ paneId: a.pane, sessionId: `s-${a.proc}`, paneToken: "srv", agentProcess: a.proc });

vi.mock("../agent-prompt", () => ({
	holdMessageForPane: vi.fn(async (task: Task, pane: string, text: string) => {
		world.landed.push({ task: task.id, at: pane, text });
		return { status: "held", paneId: pane };
	}),
	resolveHandoffPane: vi.fn(async () => null), sendPromptToAgentPane: vi.fn(), sendPromptToPane: vi.fn(),
}));
vi.mock("../agent-hooks-refresh", () => ({ refreshClaudeHooksForTask: vi.fn() }));
vi.mock("../agent-message-target", () => ({
	resolveMainAgentTarget: vi.fn(async (task: Task) => {
		const main = world.agents.find((a) => a.task === task.id && a.role === "main");
		return main ? { ok: true, paneId: main.pane, author: authorOf(main) } : { ok: false, detail: "no main agent" };
	}),
	addressedAgentRefusal: vi.fn(async () => null),
	agentPaneRoles: vi.fn(async (task: Task) => new Map(world.agents.filter((a) => a.task === task.id).map((a) => [a.pane, a.role]))),
	isSoleMainAgent: vi.fn(async () => false),
}));
vi.mock("../scheduled-message-author", () => {
	const identity = async (task: Task, pane: string | null) => {
		const found = world.agents.find((a) => a.task === task.id && a.pane === pane);
		return found ? { ok: true, author: authorOf(found) } : { ok: false, reason: "no-agent", detail: "unproven" };
	};
	return {
		AGENT_IDENTITY_UNSUPPORTED_DETAIL: "unsupported",
		// Unmocked, delivery would look for a live Claude in the pane.
		paneAgentProcess: vi.fn(async () => null),
		captureSenderAgent: vi.fn(identity),
		readPaneAgentIdentity: vi.fn(identity),
		captureScheduledMessageAuthor: vi.fn(async (task: Task, pane: string | null) => {
			const found = await identity(task, pane);
			return found.ok ? found.author : null;
		}),
		resolveScheduledMessageAuthorPane: vi.fn(async (task: Task, author: ScheduledMessageAuthor) => {
			const live = world.agents.find((a) => a.task === task.id && a.proc === author.agentProcess);
			return live ? { ok: true, paneId: live.pane } : { ok: false, detail: "gone" };
		}),
	};
});
vi.mock("../rpc-handlers", () => ({ getPushMessage: vi.fn(() => null), pushAgentMessage: vi.fn(), pushCliAttention: vi.fn(), pushCliToast: vi.fn() }));
vi.mock("../rpc-handlers/shared", () => ({ pushCliToast: vi.fn() }));
vi.mock("../rpc-handlers/harness-conversation", () => ({
	enqueueHarnessPrompt: vi.fn(async (task: Task, text: string, options: { chatId?: string } = {}) => {
		world.landed.push({ task: task.id, at: options.chatId ?? "own conversation", text });
		return { id: "i" };
	}),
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

const board = (id: string, name: string) => ({
	id, name, path: `/tmp/reply-route-${name}`, setupScript: "", devScript: "", cleanupScript: "",
	defaultBaseBranch: "main", createdAt: "2026-12-22T00:00:00.000Z", labels: [],
}) as unknown as Project;
const A = board("aaaaaaaa-0000-4000-8000-000000000001", "a");
const B = board("bbbbbbbb-0000-4000-8000-000000000002", "b");
const fileOf = (project: Project) => join(dev3Home, "data", project.path.slice(1).replaceAll("/", "-"), "tasks.json");

/** Both native coordinators answer to seq 116 on their own board. */
const COORD_A = "a0000000-0000-4000-8000-0000000000a1";
const COORD_B = "b0000000-0000-4000-8000-0000000000b1";
const PEER_A = "a0000000-0000-4000-8000-0000000000a2";
const MIXED_A = "a0000000-0000-4000-8000-0000000000a3";
const CHAT_1 = "c0000000-0000-4000-8000-0000000000c1";
const CHAT_2 = "c0000000-0000-4000-8000-0000000000c2";
const projectOf = (id: string) => (id === COORD_B ? B : A);

function task(id: string, seq: number, extra: Partial<Task> = {}): Task {
	return {
		id, seq, projectId: projectOf(id).id, title: `Task ${seq}`, description: "", status: "in-progress", baseBranch: "main",
		worktreePath: `/tmp/wt-${id.slice(-2)}`, branchName: null, groupId: null, variantIndex: null, agentId: null, configId: null,
		createdAt: "2026-12-22T00:00:00.000Z", updatedAt: "2026-12-22T00:00:00.000Z", notes: [], ...extra,
	} as Task;
}
const stored = (project: Project): Task[] => JSON.parse(readFileSync(fileOf(project), "utf8"));
const patch = (id: string, change: Partial<Task>) => {
	const project = projectOf(id);
	writeFileSync(fileOf(project), JSON.stringify(stored(project).map((t) => (t.id === id ? { ...t, ...change } : t))));
};

/** A fresh app process: new modules, and with them a new proof key. */
async function boot(): Promise<void> {
	vi.resetModules();
	(await import("../harness-visibility")).setOwnHarnessEnabled(true);
	const { messageHandlers } = await import("../cli-socket/message-commands");
	socket.request = (method, params) => messageHandlers[method]!(params, {} as never) as Promise<unknown>;
}

type Speaker = { task: string; own?: true; chat?: string; pane?: string };
/** Run the real CLI with the env a turn of that agent gets. */
async function dev3(from: Speaker, argv: string[]): Promise<{ code: number; err: string }> {
	const { dev3AgentProofEnv, harnessSenderEnv } = await import("../harness-sender");
	const { handleMessage } = await import("../../cli/commands/message");
	const { parseArgs } = await import("../../cli/args");
	const env = { DEV3_CHAT_ID: "", DEV3_CHAT_PROOF: "", DEV3_AGENT_PROOF: "", ...harnessSenderEnv(from.task, from.chat), ...(from.own ? dev3AgentProofEnv(from.task) : {}) };
	for (const [name, value] of Object.entries({ ...env, DEV3_TASK_ID: from.task, DEV3_PANE_ID: "", TMUX_PANE: from.pane ?? "" })) vi.stubEnv(name, value);
	let err = "";
	vi.mocked(process.stderr.write).mockImplementation((c) => { err += String(c); return true; });
	try {
		await handleMessage(parseArgs(argv), "/tmp/x.sock", { projectId: projectOf(from.task).id, taskId: from.task, socketPath: "/tmp/x.sock" });
	} catch (e) {
		const exit = /^EXIT_(\d+)$/.exec((e as Error).message);
		if (!exit) throw e;
		return { code: Number(exit[1]), err };
	}
	return { code: 0, err };
}
const taken = (): Landed => {
	expect(world.landed).toHaveLength(1);
	return world.landed.pop()!;
};
const commandIn = (text: string) => /<reply-with>(.*)<\/reply-with>/.exec(text)?.[1];
/** The command as a shell splits it, with the reminder slot filled in. */
const shellArgs = (command: string) => [...command.replace("<duration|never>", "never").matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]!).slice(2);

async function answer(from: Speaker, received: Landed): Promise<Landed> {
	const command = commandIn(received.text);
	expect(command).toBeDefined();
	expect(await dev3(from, shellArgs(command!))).toEqual({ code: 0, err: "" });
	return taken();
}
const COORD_FLAGS = ["--subject", "ping", "--remind-me-in", "15m"];

beforeEach(async () => {
	requireTestSandbox();
	process.env.HOME = tempHome;
	const native = { agentId: "builtin-dev3", taskType: "coordinator" } as Partial<Task>;
	mkdirSync(dev3Home, { recursive: true });
	writeFileSync(join(dev3Home, "projects.json"), JSON.stringify([A, B]));
	for (const [project, tasks] of [
		[A, [task(COORD_A, 116, native), task(PEER_A, 2), task(MIXED_A, 3, {
			harnessChats: [CHAT_1, CHAT_2].map((id) => ({ id, accountId: "a", accountLabel: "A", configId: "c" })), primaryChatId: CHAT_1,
		} as unknown as Partial<Task>)]],
		[B, [task(COORD_B, 116, native)]],
	] as const) {
		mkdirSync(join(fileOf(project), ".."), { recursive: true });
		writeFileSync(fileOf(project), JSON.stringify(tasks));
	}
	world.agents = [{ task: PEER_A, pane: "%2", proc: "202@t", role: "main" }, { task: MIXED_A, pane: "%3", proc: "303@t", role: "main" }];
	world.landed = [];
	vi.spyOn(process.stdout, "write").mockImplementation(() => true);
	vi.spyOn(process.stderr, "write").mockImplementation(() => true);
	vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`EXIT_${code ?? 0}`); });
	await boot();
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	rmSync(dev3Home, { recursive: true, force: true });
	process.env.HOME = sandboxHome;
});
afterAll(() => rmSync(tempHome, { recursive: true, force: true }));

describe("replies between native coordinators", () => {
	it("cross project boundaries both ways although both answer to the same seq", async () => {
		expect((await dev3({ task: COORD_A, own: true }, ["--project", "bbbbbbbb", "--task", "seq:116", ...COORD_FLAGS, "hello"])).code).toBe(0);
		const atB = taken();
		expect(atB).toMatchObject({ task: COORD_B, at: "own conversation" });
		expect(atB.text).toContain("<from-role>coordinator</from-role>");
		expect(commandIn(atB.text)).toBe('dev3 message --task seq:116 --project aaaaaaaa --remind-me-in "<duration|never>" --subject "what your reply is about" "your reply"');

		const atA = await answer({ task: COORD_B, own: true }, atB);
		expect(atA).toMatchObject({ task: COORD_A, at: "own conversation" });
		expect(commandIn(atA.text)).toContain("--task seq:116 --project bbbbbbbb --remind-me-in");
		expect(await answer({ task: COORD_A, own: true }, atA)).toMatchObject({ task: COORD_B, at: "own conversation" });
	});

	it("need no --project on one board, and reach the conversation, not a terminal agent that joined it", async () => {
		await dev3({ task: COORD_A, own: true }, ["--task", "seq:2", ...COORD_FLAGS, "hello"]);
		const atPeer = taken();
		expect(commandIn(atPeer.text)).toBe('dev3 message --task seq:116 --subject "what your reply is about" "your reply"');
		patch(COORD_A, { sessionState: { panes: [{ paneId: "%9", main: false, agentCmd: "codex" }] } } as unknown as Partial<Task>);
		world.agents.push({ task: COORD_A, pane: "%9", proc: "909@t", role: "agent" });
		expect(await answer({ task: PEER_A, pane: "%2" }, atPeer)).toMatchObject({ task: COORD_A, at: "own conversation" });
	});

	it("reach the joined terminal agent when it was the one that wrote", async () => {
		patch(COORD_A, { sessionState: { panes: [{ paneId: "%9", main: false, agentCmd: "codex" }] } } as unknown as Partial<Task>);
		world.agents.push({ task: COORD_A, pane: "%9", proc: "909@t", role: "agent" });
		await dev3({ task: COORD_A, pane: "%9" }, ["--task", "seq:2", "--subject", "ping", "hello"]);
		const atPeer = taken();
		expect(atPeer.text).not.toContain("from-role");
		expect(await answer({ task: PEER_A, pane: "%2" }, atPeer)).toMatchObject({ task: COORD_A, at: "%9" });
	});

	it("survive an app restart between the send, the delivery and the answer", async () => {
		await dev3({ task: COORD_A, own: true }, ["--project", "bbbbbbbb", "--task", "seq:116", "--subject", "later", "--remind-me-in", "never", "--in", "5m", "hello"]);
		await boot();
		const queued = stored(B)[0]!.scheduledMessages![0]!;
		const { fireScheduledMessage } = await import("../scheduled-message-scheduler");
		await fireScheduledMessage(B, stored(B)[0]!, queued, { late: false });
		const atB = taken();
		expect(atB.text).toContain("<from-role>coordinator</from-role>");
		await boot();
		expect(await answer({ task: COORD_B, own: true }, atB)).toMatchObject({ task: COORD_A, at: "own conversation" });
	});
});

describe("a task with two chats and a terminal", () => {
	it.each([["primary", CHAT_1], ["secondary", CHAT_2]])("answers the %s chat that wrote, whichever is primary by then", async (_name, chat) => {
		await dev3({ task: MIXED_A, chat }, ["--project", "bbbbbbbb", "--task", "seq:116", "--subject", "ping", "hello"]);
		const atB = taken();
		expect(commandIn(atB.text)).toContain(`--task seq:3 --project aaaaaaaa --agent dev3-${chat}`);
		for (const primaryChatId of [CHAT_1, CHAT_2, null]) {
			patch(MIXED_A, { primaryChatId } as unknown as Partial<Task>);
			expect(await answer({ task: COORD_B, own: true }, atB)).toMatchObject({ task: MIXED_A, at: chat });
		}
	});

	it("answers its terminal agent, not the primary chat, and refuses once the chat that wrote is gone", async () => {
		await dev3({ task: MIXED_A, pane: "%3" }, ["--task", "seq:2", "--subject", "ping", "hello"]);
		expect(await answer({ task: PEER_A, pane: "%2" }, taken())).toMatchObject({ task: MIXED_A, at: "%3" });

		await dev3({ task: MIXED_A, chat: CHAT_2 }, ["--task", "seq:2", "--subject", "ping", "hello"]);
		const command = commandIn(taken().text)!;
		patch(MIXED_A, { harnessChats: [{ id: CHAT_1 }] } as unknown as Partial<Task>);
		const refused = await dev3({ task: PEER_A, pane: "%2" }, shellArgs(command));
		expect(refused.code).not.toBe(0);
		expect(refused.err).toContain("Nothing was sent");
		expect(world.landed).toHaveLength(0);
	});
});

describe("the printed final command", () => {
	const finalIn = (text: string) => /<final-reply-with>(.*)<\/final-reply-with>/.exec(text)?.[1] ?? "";
	const remindersOf = (id: string) => stored(projectOf(id)).find((t) => t.id === id)!.scheduledMessages?.filter((m) => m.replyReminder) ?? [];
	const finish = async (from: Speaker, received: Landed) => {
		const sent = await dev3(from, shellArgs(finalIn(received.text)));
		expect(sent.code).toBe(0);
		return { err: sent.err, landed: taken() };
	};

	it("ends the request across project boundaries, while the printed ordinary reply does not", async () => {
		await dev3({ task: COORD_A, own: true }, ["--project", "bbbbbbbb", "--task", "seq:116", ...COORD_FLAGS, "hello"]);
		const [waiting] = remindersOf(COORD_A);
		const atB = taken();
		expect(finalIn(atB.text)).toBe(`dev3 message --task seq:116 --project aaaaaaaa --resolve ${waiting!.id} --remind-me-in never --subject "what is done" "the result"`);

		await answer({ task: COORD_B, own: true }, atB);
		expect(remindersOf(COORD_A)).toEqual([waiting]);

		await boot();
		const { err, landed } = await finish({ task: COORD_B, own: true }, atB);
		expect(err).toBe("");
		expect(landed).toMatchObject({ task: COORD_A, at: "own conversation" });
		expect(remindersOf(COORD_A)).toEqual([]);
		expect(remindersOf(COORD_B)).toEqual([]);
	});

	it("works only from the chat that was asked, whichever is primary by then", async () => {
		await dev3({ task: COORD_A, own: true }, ["--task", "seq:3", "--agent", `dev3-${CHAT_2}`, ...COORD_FLAGS, "hello"]);
		const atChat = taken();
		expect(atChat.at).toBe(CHAT_2);

		const sibling = await finish({ task: MIXED_A, chat: CHAT_1 }, atChat);
		expect(sibling.landed).toMatchObject({ task: COORD_A });
		expect(sibling.err).toContain("NOT resolved: it waits for another agent of your task");
		patch(MIXED_A, { harnessChats: stored(A).find((t) => t.id === MIXED_A)!.harnessChats!.filter((c) => c.id === CHAT_1) });
		await finish({ task: MIXED_A, chat: CHAT_1 }, atChat);
		expect(remindersOf(COORD_A)).toHaveLength(1);
	});

	it("reaches the secondary chat that asked and ends its request", async () => {
		await dev3({ task: MIXED_A, chat: CHAT_2 }, ["--project", "bbbbbbbb", "--task", "seq:116", ...COORD_FLAGS, "hello"]);
		const atB = taken();
		expect(remindersOf(MIXED_A)).toHaveLength(1);
		const { err, landed } = await finish({ task: COORD_B, own: true }, atB);
		expect(err).toBe("");
		expect(landed).toMatchObject({ task: MIXED_A, at: CHAT_2 });
		expect(remindersOf(MIXED_A)).toEqual([]);
	});
});

describe("a sender nothing proves", () => {
	it("gets no route and no role, and the envelope claims nothing about its identity", async () => {
		const sent = await dev3({ task: COORD_A }, ["--task", "seq:2", "--subject", "ping", "hello"]);
		expect(sent.err).toContain("Replies to you are not available");
		const { text } = taken();
		expect(text).toContain("<from-task><seq:116></from-task>");
		for (const absent of ["reply-with", "reply-unavailable", "not recorded", "from-role", "dev3 message"]) expect(text).not.toContain(absent);
	});

	it("stays without a route when an older version queued its message", async () => {
		const { fireScheduledMessage } = await import("../scheduled-message-scheduler");
		const peer = stored(A)[1]!;
		const message = { id: "m", at: "2026-12-22T00:00:00.000Z", text: "hello", target: { kind: "agent" }, createdAt: "", source: { taskId: COORD_A, seq: 116, projectId: A.id, role: "coordinator" } };
		await fireScheduledMessage(A, peer, message as never, { late: false });
		const { text } = taken();
		for (const absent of ["reply-with", "reply-unavailable", "from-role"]) expect(text).not.toContain(absent);
	});
});
