/**
 * One dev3 app process for reply-reminders-restart.test.ts: the real CLI, handlers, scheduler, message hold and
 * tasks.json, driven by one JSON command per line on stdin. A dev3 conversation has its real inbox, ledger, run lock
 * and turn start. Only the terminal and the agents are synthetic: what a pane or a chat's agent got is a line in a
 * file that outlives this process, as a real pane outlives the app.
 *
 * SOURCE_REV loads the app's code from that commit instead of the working tree, for a manual update check.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import type { HeldDeliveryResult } from "../../agent-message-hold";

const SRC = resolve(import.meta.dir, "../../..");
const { WORLD, PANES, SOURCE_REV, HOME } = process.env as Record<string, string>;
if (!WORLD || !PANES || !HOME?.includes("reminder-restart")) throw new Error("only runs inside its own test's sandbox");

let offset = 0;
const RealDate = Date;
globalThis.Date = class extends RealDate {
	constructor(...args: unknown[]) {
		super(...((args.length ? args : [RealDate.now() + offset]) as [number]));
	}
	static override now() { return RealDate.now() + offset; }
} as DateConstructor;
const setClock = (at: string) => { offset = new RealDate(at).getTime() - RealDate.now(); };

type Agent = { task: string; pane: string; proc: string; session: string; role: "main" | "agent" };
const agents = (): Agent[] => JSON.parse(readFileSync(WORLD, "utf8"));
const authorOf = (a: Agent) => ({ paneId: a.pane, sessionId: a.session, paneToken: "srv", agentProcess: a.proc });
const identity = async (task: { id: string }, pane: string | null) => {
	const found = agents().find((a) => a.task === task.id && a.pane === pane);
	return found ? { ok: true, author: authorOf(found) } : { ok: false, reason: "no-agent", detail: "unproven" };
};
const same = (a: Agent, author: { agentProcess: string; sessionId: string | null }) => a.proc === author.agentProcess || a.session === author.sessionId;
const toasts: string[] = [];
type Step = "before-text" | "after-text" | "after-enter" | "before-file" | "after-file";
/** When text containing this reaches the named step: a power cut, a planned restart asked for then, or a pane that stops answering. */
let cut: { at: Step; text: string; how: "crash" | "restart" | "stall" } | null = null;
let stalled: { text: string; over: Promise<void>; end: () => void } | null = null;
const cutIf = (at: Step, text: string) => {
	if (cut?.at !== at || !text.includes(cut.text)) return;
	if (cut.how === "crash") process.kill(process.pid, "SIGKILL");
	if (cut.how === "stall") {
		const { promise: over, resolve: end } = Promise.withResolvers<void>();
		stalled = { text: cut.text, over, end };
		cut = null;
		return;
	}
	cut = null;
	plannedRestart();
};
const pane = (row: object) => appendFileSync(PANES, `${JSON.stringify(row)}\n`);

type Stub = Record<string, unknown>;
const stubs: Record<string, Stub> = {
	"bun/agent-prompt.ts": {
		holdMessageForPane: async (task: { id: string }, paneId: string, text: string, _epilogue: unknown, verify?: () => Promise<string | null>, _hook?: unknown, fate?: { landed?: () => void }) => {
			const { agentMessageHoldKey, holdAgentMessage } = await import("../../agent-message-hold");
			holdAgentMessage(agentMessageHoldKey("tmux", task.id, paneId), {
				text, bytes: 1, verify,
				deliver: async (): Promise<HeldDeliveryResult> => {
					cutIf("before-text", text);
					if (stalled && text.includes(stalled.text)) await stalled.over;
					pane({ pane: paneId, text });
					cutIf("after-text", text);
					return "landed";
				},
				submit: () => {
					pane({ pane: paneId, enter: true });
					cutIf("after-enter", text);
					return "landed";
				},
				// `quiet` stands in for the quiet window with the user's Enter, which a notice would not go with.
				...(fate ? { fate: { ...fate, afterTurn: undefined } } : {}),
			}, { taskId: task.id, paneId });
			return { status: "held", paneId };
		},
		resolveHandoffPane: async () => null,
	},
	"bun/agent-message-target.ts": {
		resolveMainAgentTarget: async (task: { id: string }) => {
			const main = agents().find((a) => a.task === task.id && a.role === "main");
			return main ? { ok: true, paneId: main.pane, author: authorOf(main) } : { ok: false, detail: "not running" };
		},
		addressedAgentRefusal: async (task: { id: string }, author: { agentProcess: string; sessionId: string | null }, paneId: string) =>
			(agents().some((a) => a.task === task.id && a.pane === paneId && same(a, author)) ? null : "gone"),
		agentPaneRoles: async (task: { id: string }) => new Map(agents().filter((a) => a.task === task.id).map((a) => [a.pane, a.role])),
		isSoleMainAgent: async () => false,
	},
	"bun/scheduled-message-author.ts": {
		AGENT_IDENTITY_UNSUPPORTED_DETAIL: "unsupported",
		paneAgentProcess: async () => null,
		captureSenderAgent: identity,
		readPaneAgentIdentity: identity,
		captureScheduledMessageAuthor: async (task: { id: string }, paneId: string | null) => {
			const found = await identity(task, paneId);
			return found.ok ? found.author : null;
		},
		resolveScheduledMessageAuthorPane: async (task: { id: string }, author: { agentProcess: string; sessionId: string | null }) => {
			const live = agents().find((a) => a.task === task.id && same(a, author));
			return live ? { ok: true, paneId: live.pane } : { ok: false, detail: "gone" };
		},
	},
	// Its import opens the terminal server.
	"bun/pty-server.ts": { DEFAULT_TMUX_SOCKET: "none" },
	"bun/agent-hooks-refresh.ts": {},
	"bun/coordinator-obligations.ts": { coordinatorTrailer: async () => "" },
	"bun/path-refs-agent.ts": { absolutizeSenderPaths: async (text: string) => text },
	"bun/rpc-handlers.ts": { getPushMessage: () => null, pushCliToast: (t: { message: string }) => { toasts.push(t.message); } },
	"bun/rpc-handlers/shared.ts": {},
	"cli/socket-client.ts": {
		sendRequest: async (_socket: string, method: string, params: Record<string, unknown>) => {
			const { messageHandlers } = await import("../../cli-socket/message-commands");
			try {
				return { id: "x", ok: true, data: await messageHandlers[method]!(params, {} as never) };
			} catch (err) {
				return { id: "x", ok: false, error: (err as Error).message };
			}
		},
	},
};
Object.assign(globalThis, { __stubs: stubs, __cutIf: cutIf });

function sourceOf(path: string): string {
	// Generated files are not in git.
	if (!SOURCE_REV || path.includes(".generated.")) return readFileSync(path, "utf8");
	const shown = Bun.spawnSync(["git", "show", `${SOURCE_REV}:src/${path.slice(SRC.length + 1)}`], { cwd: SRC });
	if (shown.exitCode !== 0) throw new Error(`${path} is not in ${SOURCE_REV}`);
	return shown.stdout.toString();
}
/** Every name the module exports, so that any importer still links; a name without a stub does nothing. */
function exportedNames(source: string): string[] {
	const declared = [...source.matchAll(/^export (?:async )?(?:function|const|let|class)\*? (\w+)/gm)].map((m) => m[1]!);
	const listed = [...source.matchAll(/^export \{([^}]*)\}/gm)].flatMap((m) => m[1]!.replace(/\/\/.*$/gm, "").split(",")).map((n) => n.trim()).filter((n) => n && !n.startsWith("type ")).map((n) => n.split(" as ").pop()!.trim());
	return [...new Set([...declared, ...listed])];
}
const ENQUEUE_WITH_CUTS = `export function enqueueInbox(...args: Parameters<typeof fileMessage>) {
	(globalThis as any).__cutIf("before-file", args[1]);
	const filed = fileMessage(...args);
	(globalThis as any).__cutIf("after-file", args[1]);
	return filed;
}
function fileMessage(`;
Bun.plugin({
	name: "reminder-process",
	setup(build) {
		build.onLoad({ filter: /\/src\/(bun|cli|shared)\/.*\.tsx?$/ }, ({ path }) => {
			const source = sourceOf(path);
			const name = path.slice(SRC.length + 1);
			if (name === "bun/harness/inbox.ts") return { contents: source.replace("export function enqueueInbox(", ENQUEUE_WITH_CUTS), loader: "ts" };
			if (!stubs[name]) return { contents: source, loader: "ts" };
			return { contents: exportedNames(source).map((n) => `export const ${n} = globalThis.__stubs[${JSON.stringify(name)}].${n} ?? (() => undefined);`).join("\n"), loader: "ts" };
		});
	},
});

let out = "";
let err = "";
const answer = process.stdout.write.bind(process.stdout);
process.stdout.write = ((chunk: unknown) => { out += String(chunk); return true; }) as typeof process.stdout.write;
process.stderr.write = ((chunk: unknown) => { err += String(chunk); return true; }) as typeof process.stderr.write;
const leave = process.exit.bind(process);

const { restartGate, restartWhenIdle } = await import("../../restart-gate");
const { setOwnHarnessEnabled } = await import("../../harness-visibility");
const { harnessSenderEnv, dev3AgentProofEnv } = await import("../../harness-sender");
const { harnessConversationKey } = await import("../../../shared/harness-chats");
const conversations = await import("../../rpc-handlers/harness-conversation");
(await import("../../harness/lock")).markDev3HostThread();
setOwnHarnessEnabled(true);
/** The chat's agent: it notes what it was given and ends its turn. */
const chatAgent = {
	piVersion: "1.7.0",
	models: async () => [{ provider: "fake", id: "fake-text", name: "Fake text" }],
	answerConfirm: () => {}, steer: () => false, cancelSteer: async () => "not-running", abort: () => true,
	runTurn: async (request: { runId: string; taskId: string; prompt: string }, onEvent?: (event: object) => void) => {
		pane({ chat: request.taskId, text: request.prompt });
		onEvent?.({ type: "agent_start" });
		onEvent?.({ type: "message_end", message: { role: "assistant" } });
		return { runId: request.runId, outcome: "settled", piVersion: "1.7.0", extensionErrors: [], contextMessages: 0, lastText: "ok", durationMs: 1, activeTools: [] };
	},
};
conversations._setHarnessConversationDeps({
	harnessAccounts: async () => ({ accounts: [{ id: "acc", label: "Test", signedIn: true }], activeId: "acc" }),
	defaultModel: () => ({ provider: "fake", id: "fake-text" }),
	account: async (id: string) => ({ id, agentDir: "/none" }),
	worker: () => chatAgent,
	push: () => {}, bundledPiVersion: () => "1.7.0", turnStatus: async () => {}, reconcile: async () => {}, saveAccount: async () => {},
	contextLimits: undefined, contextBudget: undefined, effortDefaults: undefined, signIns: undefined, agentExtensions: undefined, mcpServers: undefined, turnContext: undefined, headSha: undefined, userIdleSeconds: undefined,
} as unknown as Parameters<typeof conversations._setHarnessConversationDeps>[0]);

/** An update restart through the app's own gate; the process is replaced as soon as the gate lets it. */
function plannedRestart() {
	void restartWhenIdle("update", async () => leave(0));
}
let failInstall = () => {};

/** `chat`: the id of an added chat, or "own" for a dev3 task's own conversation. */
type From = { task: string; pane?: string; chat?: string };
function identify(from: From) {
	for (const name of ["TMUX_PANE", "DEV3_CHAT_ID", "DEV3_CHAT_PROOF", "DEV3_AGENT_PROOF"]) delete process.env[name];
	Object.assign(process.env, { DEV3_TASK_ID: from.task }, from.chat === "own" ? dev3AgentProofEnv(from.task) : from.chat ? harnessSenderEnv(from.task, from.chat) : { TMUX_PANE: from.pane });
}
async function cli(from: From, argv: string[]) {
	const { handleMessage } = await import("../../../cli/commands/message");
	const { parseArgs } = await import("../../../cli/args");
	identify(from);
	out = err = "";
	let code = 0;
	process.exit = ((status?: number) => { throw new Error(`EXIT_${status ?? 0}`); }) as typeof process.exit;
	try {
		await handleMessage(parseArgs(argv), "/x.sock", { projectId: "proj-restart", taskId: from.task, socketPath: "/x.sock" });
	} catch (e) {
		const exit = /^EXIT_(\d+)$/.exec((e as Error).message);
		if (!exit) throw e;
		code = Number(exit[1]);
	}
	return { code, out, err };
}

/** The panes go quiet until nothing waits any more: the real hold checks, types and submits. */
async function quiet() {
	const { agentMessageHoldKey, flushHeldAgentMessagesForTask, pendingAgentMessageHoldCount, withPaneToType } = await import("../../agent-message-hold");
	const typing = async () => (await Promise.all(agents().map((a) => withPaneToType(agentMessageHoldKey("tmux", a.task, a.pane), async () => true)))).includes(null);
	for (let still = 0; still < 6; ) {
		for (const task of new Set(agents().map((a) => a.task))) flushHeldAgentMessagesForTask(task);
		await Bun.sleep(15);
		still = pendingAgentMessageHoldCount() === 0 && restartGate.working() === 0 && !(await typing()) ? still + 1 : 0;
	}
	return {};
}

type Command = { op: "cli"; from: From; argv: string[] } | { op: "clock"; at: string } | { op: "tick" | "quiet" | "held" | "quit" | "installing" | "install-fails" | "restart" | "cancel-restart" | "pane-answers" | "flush" } | { op: "boot"; chats: From[] } | { op: "cut"; at: Step; text: string; how: "crash" | "restart" | "stall" };
async function perform(command: Command): Promise<object> {
	switch (command.op) {
		case "clock": setClock(command.at); return {};
		case "cli": return cli(command.from, command.argv);
		case "tick": await (await import("../../scheduled-message-scheduler")).runScheduledMessageTick(); return { toasts };
		case "held": return { held: (await import("../../agent-message-hold")).pendingAgentMessageHoldCount() };
		case "quiet": return quiet();
		// Quiet for a moment: what waits starts to be typed, and nobody waits for it to end.
		case "flush": {
			const { flushHeldAgentMessagesForTask } = await import("../../agent-message-hold");
			for (const task of new Set(agents().map((a) => a.task))) flushHeldAgentMessagesForTask(task);
			return {};
		}
		// The gate is shut and the update is being put in place: the process still runs.
		case "installing":
			restartWhenIdle("update", () => new Promise<never>((_, reject) => { failInstall = () => reject(new Error("no space")); })).catch(() => {});
			return { gate: restartGate.state() };
		case "install-fails":
			failInstall();
			await Bun.sleep(0);
			return { gate: restartGate.state() };
		case "restart": plannedRestart(); return { gate: restartGate.state() };
		case "cancel-restart": return { cancelled: restartGate.cancel(), gate: restartGate.state() };
		case "pane-answers": stalled?.end(); stalled = null; return {};
		case "cut": cut = command; return {};
		// As rehydration does for every conversation at start.
		case "boot":
			for (const { task, chat } of command.chats) await conversations.drainHarnessInbox({ projectId: "proj-restart", taskId: harnessConversationKey(task, chat === "own" ? null : chat) }, true);
			return {};
		case "quit": answer(`${JSON.stringify({ ok: true })}\n`); return leave(0);
	}
}
for await (const line of createInterface({ input: process.stdin })) {
	try {
		answer(`${JSON.stringify({ ok: true, pid: process.pid, ...(await perform(JSON.parse(line))) })}\n`);
	} catch (e) {
		answer(`${JSON.stringify({ ok: false, error: (e as Error).stack })}\n`);
	}
}
