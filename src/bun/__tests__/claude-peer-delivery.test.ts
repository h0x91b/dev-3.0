import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Peer messages into a synthetic Claude session, from `sendMessageImmediately` / `fireScheduledMessage` down to the
// generated mod's own submit call. The terminal senders are mocked only to prove that they are never called.
const world = vi.hoisted(() => ({ commandLine: null as string | null, alive: true, task: null as unknown, dir: "" }));
const home = vi.hoisted(() => `${process.env.TMPDIR ?? "/tmp"}/claude-peer-home-${process.pid}-${Date.now()}`);
// A home of its own: suites running beside this one share the sandbox's.
vi.mock("../paths", () => ({ DEV3_HOME: home, OPS_DIR: `${home}/ops`, SANDBOX_DIR: `${home}/sandbox` }));
vi.mock("../data", () => ({
	loadProjects: vi.fn(async () => []),
	loadVirtualProjects: vi.fn(async () => []),
	loadTasks: vi.fn(async () => []),
	getTask: vi.fn(async () => world.task),
	getProject: vi.fn(async () => ({ id: "proj-1", name: "Proj", path: "/tmp/proj" })),
	updateTaskWith: vi.fn(async (_p: unknown, _id: unknown, mutate: (task: unknown) => { updates: object; result: unknown }) => {
		const { updates, result } = mutate(world.task);
		world.task = { ...(world.task as object), ...updates };
		return { task: world.task, result };
	}),
}));
vi.mock("../git", () => ({ taskDir: () => world.dir }));
vi.mock("../agent-prompt", () => ({
	sendPromptToAgentPane: vi.fn(), sendPromptToPane: vi.fn(), resolveHandoffPane: vi.fn(async () => "%1"),
	holdMessageForPane: vi.fn(async () => ({ status: "held" })),
}));
vi.mock("../agent-prompt-native", () => ({ sendPromptToNativeAgentPane: vi.fn(), sendPromptToNativePane: vi.fn(async () => ({ status: "held" })), resolveNativeAgentPane: vi.fn() }));
vi.mock("../agent-message-target", () => ({
	resolveMainAgentTarget: vi.fn(async () => ({ ok: true, paneId: "%1", author: null })),
	addressedAgentRefusal: vi.fn(async () => null),
	agentPaneRoles: vi.fn(async () => new Map([["%1", "main"]])),
	isSoleMainAgent: vi.fn(async () => false),
}));
vi.mock("../agent-hooks-refresh", () => ({ refreshClaudeHooksForTask: vi.fn(async () => {}) }));
vi.mock("../cli-socket/task-resolution", () => ({
	resolveTaskAcrossProjects: vi.fn(async (id: string) => ({ project: { id: "proj-1" }, task: { id, taskType: "coordinator", projectId: "proj-1" } })),
}));
vi.mock("../pty-server", () => ({ DEFAULT_TMUX_SOCKET: "dev3" }));
vi.mock("../scheduled-message-author", () => ({
	resolveScheduledMessageAuthorPane: vi.fn(async () => ({ ok: true, paneId: "%1" })),
	paneAgentProcess: vi.fn(async () => (world.commandLine === null ? null : { command: world.commandLine, pid: 4242 })),
	readPaneAgentIdentity: vi.fn(async () => ({ ok: false })),
}));
vi.mock("../agent-process-signature", () => ({
	readAgentProcessSignature: vi.fn(async (pid: number) => `${pid}@then`),
	isSameAgentProcess: vi.fn(async () => world.alive),
}));
vi.mock("../agent-message-log", () => ({ appendAgentMessageLog: vi.fn(), appendAgentMessageLogReceipt: vi.fn() }));
vi.mock("../rpc-handlers", () => ({ getPushMessage: vi.fn(() => vi.fn()), pushCliToast: vi.fn(), pushCliAttention: vi.fn(), pushAgentMessage: vi.fn() }));
vi.mock("../rpc-handlers/shared", () => ({ pushCliToast: vi.fn(), pushCliAttention: vi.fn() }));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

import { readClaudeInboxLink, readClaudeInboxReceipt, writeClaudeInboxReceipt } from "../../shared/claude-inbox";
import { MAX_SCHEDULED_MESSAGE_LENGTH, type Project, type ScheduledMessage, type Task } from "../../shared/types";
import { addressedAgentRefusal, resolveMainAgentTarget } from "../agent-message-target";
import { appendAgentMessageLog, appendAgentMessageLogReceipt } from "../agent-message-log";
import { holdMessageForPane, sendPromptToAgentPane, sendPromptToPane } from "../agent-prompt";
import { sendPromptToNativePane } from "../agent-prompt-native";
import { resetTypedPromptClaims, typedPromptClaimCount } from "../agent-typed-prompt-claims";
import { resetClaudeInboxForTests, setClaudeInboxEndpoint } from "../claude-inbox";
import { CLAUDE_CONNECT_WAIT_MS, CLAUDE_LATE_WORD_MS, CLAUDE_UNSURE_AFTER_MS, deliverClaudePeerMessage, resetClaudePeerDeliveryForTests, resolveClaudePeerRoute, settleEndedClaudeSessions } from "../claude-peer-delivery";
import { noteClaudeModLaunch } from "../claude-mod-launch";
import { DEV3_HOME } from "../paths";
import { pushCliAttention } from "../rpc-handlers/shared";
import { fireScheduledMessage, sendMessageImmediately } from "../scheduled-message-scheduler";
import { FakeClaudeSession } from "./fixtures/fake-claude-session";

const TASK_ID = "11111111-1111-4111-8111-111111111111";
const SESSION = "22222222-2222-4222-8222-222222222222";
const project = { id: "proj-1", name: "Proj" } as Project;
const COORDINATOR = { taskId: "sender-task", seq: 7, title: "Boss", role: "coordinator" as const };
const WITH_MOD = `claude --plugin-dir ${DEV3_HOME}/data/agent-hooks/claude-mod-0123456789ab --session-id ${SESSION}`;
/** Real time, also while the app's own timers are fake. */
const realTimeout = setTimeout;
const taken = async () => { while (session.submissions.length === 0) await new Promise((resolve) => realTimeout(resolve, 5)); };

let session: FakeClaudeSession;
const task = () => world.task as Task;
const send = (text: string, opts: Parameters<typeof sendMessageImmediately>[4] = {}) => sendMessageImmediately(task(), text, null, COORDINATOR, { subject: "s", ...opts });
const scheduled = (over: Partial<ScheduledMessage> = {}): ScheduledMessage => ({ id: crypto.randomUUID(), text: "later", at: new Date(0).toISOString(), target: { kind: "agent" }, source: COORDINATOR, ...over });

const REMINDER_ID = "33333333-3333-4333-8333-333333333333";
const proven = (paneId: string, agentProcess: string) => ({ paneId, sessionId: null, paneToken: "srv", agentProcess });
const ANSWERER = { taskId: "sender-task", agent: proven("%9", "9@t") };
const reminder = () => scheduled({
	id: REMINDER_ID, origin: "dev3", source: undefined, author: proven("%1", "4242@then"),
	replyReminder: { recipient: { taskId: "sender-task", projectId: "proj-1", seq: 7, agent: ANSWERER.agent }, subject: "q", delayMs: 1, sentAt: new Date(0).toISOString() },
} as Partial<ScheduledMessage>);
const pendingReminders = () => (task().scheduledMessages ?? []).filter((m) => m.replyReminder);
/** The final reply, sent while Claude is busy, so it waits in Claude's queue. */
const resolving = () => {
	world.task = { ...task(), scheduledMessages: [reminder()] };
	session.work();
	return send("the answer", { resolves: { id: REMINDER_ID, from: ANSWERER } });
};

function expectNothingTyped() {
	for (const typed of [holdMessageForPane, sendPromptToAgentPane, sendPromptToPane, sendPromptToNativePane]) expect(typed).not.toHaveBeenCalled();
}

beforeEach(async () => {
	world.dir = mkdtempSync(join(tmpdir(), "claude-peer-"));
	world.commandLine = WITH_MOD;
	world.alive = true;
	world.task = {
		id: TASK_ID, projectId: "proj-1", seq: 42, title: "T", status: "in-progress", scheduledMessages: [],
		sessionState: { panes: [{ paneId: "%1", agentCmd: "claude", sessionId: SESSION, agentId: null, configId: null }] },
	};
	setClaudeInboxEndpoint(`${DEV3_HOME}/sockets/test.sock`);
	session = await new FakeClaudeSession(TASK_ID, "%1", SESSION).start(world.dir);
	await vi.waitFor(() => expect(readClaudeInboxLink(SESSION, DEV3_HOME)).not.toBeNull(), { interval: 5 });
});

afterEach(() => {
	session.end();
	resetClaudeInboxForTests();
	resetClaudePeerDeliveryForTests();
	resetTypedPromptClaims();
	rmSync(home, { recursive: true, force: true });
	rmSync(world.dir, { recursive: true, force: true });
	vi.clearAllMocks();
});

describe("a peer message to a Claude session with dev3's mod", () => {
	it("enters an idle session through the API, as the plugin's and with the coordinator's envelope", async () => {
		const sent = await send("do the thing");
		expect(sent).toMatchObject({ status: "delivered", paneId: "%1", agentRole: "main" });
		expect(session.read).toHaveLength(1);
		expect(session.read[0]).toContain("<from-role>coordinator</from-role>");
		expect(session.read[0]).toContain("do the thing");
		expect(Object.keys(session.submissions[0]!)).toEqual(["text"]);
		expectNothingTyped();
	});

	it("brings the reply command of a dev3 conversation on another board, and no remark when the sender is unproven", async () => {
		await sendMessageImmediately(task(), "hi", null, { taskId: "native", seq: 42, projectId: "bbbbbbbb-2", dev3Agent: true }, { subject: "s" });
		await sendMessageImmediately(task(), "hi", null, { taskId: "native", seq: 42, projectId: "bbbbbbbb-2", agentUnavailable: "unproven" }, { subject: "s" });
		await session.nextStep();
		await vi.waitFor(() => expect(session.read).toHaveLength(2));
		expect(session.read[0]).toContain('<reply-with>dev3 message --task seq:42 --project bbbbbbbb --subject "what your reply is about" "your reply"</reply-with>');
		expect(session.read[1]).not.toMatch(/reply-with|reply-unavailable|unproven/);
		expectNothingTyped();
	});

	it("leaves a half-written draft alone, however long the user has paused", async () => {
		session.draft = "half a thou";
		await send("no rush");
		expect(session.draft).toBe("half a thou");
		expectNothingTyped();
	});

	it.each(["work", "openDialog"] as const)("waits in Claude's queue while it is busy or asks something (%s), then is confirmed once", async (state) => {
		session[state]();
		const sent = await send("for later");
		expect(sent).toMatchObject({ status: "held", reason: "claude-queue" });
		expect(session.read).toEqual([]);
		await session.nextStep();
		await vi.waitFor(() => expect(appendAgentMessageLogReceipt).toHaveBeenCalledTimes(1));
		expect(appendAgentMessageLogReceipt).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ receiptFor: sent.messageId, status: "delivered", deliveredVia: "mod" }));
		expect(session.read).toHaveLength(1);
		expectNothingTyped();
	});

	it.each(["nextStep", "endTurn"] as const)("keeps the order of several messages and gives each once (%s)", async (how) => {
		session.work();
		await Promise.all(["one", "two", "three"].map((text) => send(text)));
		await session[how]();
		await vi.waitFor(() => expect(appendAgentMessageLogReceipt).toHaveBeenCalledTimes(3));
		expect([...session.read.join("\n").matchAll(/<message>\n(\w+)/g)].map(([, text]) => text)).toEqual(["one", "two", "three"]);
	});

	it("waits for the end of the turn on a model that would show it inside a tool result", async () => {
		session.model = "claude-sonnet-4-6";
		session.work();
		await send("later");
		await session.nextStep();
		expect(session.read).toEqual([]);
		await session.endTurn();
		await vi.waitFor(() => expect(session.read).toHaveLength(1));
		expect(session.read[0]).toContain("later");
	});

	it("says a message was not sent after the user pressed Esc, and does not type it", async () => {
		session.pressEsc();
		await expect(send("hello?")).rejects.toThrow(/pressed Esc.*until they type/);
		expect(vi.mocked(appendAgentMessageLog).mock.calls[0]![1]).toMatchObject({ status: "not-delivered", reason: "claude-mod" });
		expect(typedPromptClaimCount(TASK_ID)).toBe(0);
		expectNothingTyped();
		await session.personTypes();
		await expect(send("again")).resolves.toMatchObject({ status: "delivered" });
	});

	it("keeps a waiting message over Esc and gives it to Claude once the person goes on", async () => {
		session.work();
		const sent = await send("still due");
		session.pressEsc();
		await new Promise((resolve) => realTimeout(resolve, 50));
		expect(session.submissions).toEqual([]);
		expect(appendAgentMessageLogReceipt).not.toHaveBeenCalled();
		await session.personTypes();
		await vi.waitFor(() => expect(appendAgentMessageLogReceipt).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ receiptFor: sent.messageId, status: "delivered" })));
		expect(session.read).toHaveLength(1);
	});

	it("reports a waiting message whose conversation was cleared, and names the file that holds a long one", async () => {
		session.work();
		const body = "длинно 🧵 ".repeat(2_000).trim();
		const sent = await send(body);
		const path = /Its full text is in (.+)$/.exec(sent.detail!)![1]!;
		expect(readFileSync(path, "utf8")).toBe(body);
		session.pressEsc();
		session.sessionId = "33333333-3333-4333-8333-333333333333";
		await vi.waitFor(() => expect(pushCliAttention).toHaveBeenCalledTimes(1));
		expect(vi.mocked(pushCliAttention).mock.calls[0]![0].reason).toContain(path);
		expect(appendAgentMessageLogReceipt).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ status: "not-delivered" }));
		expect(existsSync(path)).toBe(true);
		expectNothingTyped();
	});

	it.each([
		["Cyrillic", "я"], ["emoji", "🧵"], ["control characters", "\u0001"], ["one paragraph per line", "x\n"],
	])("carries the longest allowed message whole: %s", async (_name, unit) => {
		const body = `<start>${unit.repeat(Math.floor((MAX_SCHEDULED_MESSAGE_LENGTH - 12) / unit.length))}<end>`;
		await expect(send(body)).resolves.toMatchObject({ status: "delivered", spilledPath: null });
		expect(session.read[0]).toContain(body);
	});

	it("reads back a queued message stored in a file, and drops the file once Claude has the text", async () => {
		const { spillOversizedAgentMessage } = await import("../agent-message-spill");
		const body = "y".repeat(5_000);
		const { text, spilledPath } = await spillOversizedAgentMessage(task(), body);
		const { delivery } = await fireScheduledMessage(project, task(), scheduled({ text, spilledPath: spilledPath! }), { late: false });
		expect(delivery.status).toBe("delivered");
		expect(session.read[0]).toContain(body);
		expect(existsSync(spilledPath!)).toBe(false);
	});

	it("does not call a message delivered when another mod rewrote it", async () => {
		session.rewrite = (text) => text.replace("safe", "unsafe");
		await expect(send("safe")).resolves.toMatchObject({ status: "unconfirmed" });
	});

	it("puts a line before text that the prompt box would read as a command", async () => {
		await fireScheduledMessage(project, task(), scheduled({ source: undefined, text: "/clear" }), { late: false });
		expect(session.read[0]).toBe("Message from dev3:\n\n/clear");
	});

	it("asks the last check at the moment the session takes the text", async () => {
		vi.mocked(resolveMainAgentTarget).mockResolvedValueOnce({ ok: true, paneId: "%1", author: { paneId: "%1", sessionId: SESSION, paneToken: "t", agentProcess: "1@x" } });
		vi.mocked(addressedAgentRefusal).mockResolvedValueOnce("the addressed agent is gone");
		await expect(send("for the old one")).rejects.toThrow("the addressed agent is gone");
		expect(session.read).toEqual([]);
		expectNothingTyped();
	});
});

describe("no answer from the session", () => {
	afterEach(() => vi.useRealTimers());

	it("not taken in time: nothing was sent, and nothing is typed instead", async () => {
		session.broken.add("take");
		vi.useFakeTimers();
		const refused = expect(send("anyone?")).rejects.toThrow("not connected");
		await vi.advanceTimersByTimeAsync(60_000);
		await refused;
		expectNothingTyped();
	});

	it("taken without a word: unconfirmed, never sent again, and a late word still lands in the log", async () => {
		session.broken.add("ack");
		vi.useFakeTimers();
		const answer = send("quiet");
		await taken();
		await vi.advanceTimersByTimeAsync(60_000);
		const sent = await answer;
		expect(sent.status).toBe("unconfirmed");
		expect(session.read).toHaveLength(1);
		const { ackFromClaude } = await import("../claude-inbox");
		await ackFromClaude({ taskId: TASK_ID, sessionId: SESSION }, sent.messageId, "started");
		expect(appendAgentMessageLogReceipt).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ receiptFor: sent.messageId, status: "delivered" }));
		expectNothingTyped();
	});

	it("does not repeat a scheduled message that Claude had already taken when dev3 closed", async () => {
		const message = scheduled();
		writeClaudeInboxReceipt(message.id, { sessionId: SESSION, taskId: TASK_ID, owner: { kind: "peer" }, taken: true }, DEV3_HOME);
		const { delivery } = await fireScheduledMessage(project, task(), message, { late: true });
		expect(delivery.status).toBe("unconfirmed");
		expect(session.submissions).toEqual([]);
	});

	it("keeps the outcome of a queued message after an app restart", async () => {
		session.work();
		const sent = await send("before the restart");
		expect(readClaudeInboxReceipt(sent.messageId, DEV3_HOME)).toMatchObject({ taken: true });
		resetClaudePeerDeliveryForTests();
		resetClaudeInboxForTests();
		await session.nextStep();
		await vi.waitFor(() => expect(appendAgentMessageLogReceipt).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ receiptFor: sent.messageId, status: "delivered" })));
		expect(session.read).toHaveLength(1);
	});
});

describe("which way a message goes", () => {
	const route = () => resolveClaudePeerRoute(task(), { kind: "agent" }, null);

	it("types into a Claude started without the mod, also over a link its earlier run left", async () => {
		await vi.waitFor(async () => expect((await route()).kind).toBe("mod"));
		world.commandLine = `claude --resume ${SESSION}`;
		await expect(route()).resolves.toEqual({ kind: "terminal" });
		await send("old one");
		expect(holdMessageForPane).toHaveBeenCalledTimes(1);
		expect(session.submissions).toEqual([]);
	});

	it("refuses when the session has the mod but it never connected (turned off, policy, crash)", async () => {
		session.end();
		rmSync(home, { recursive: true, force: true });
		vi.useFakeTimers();
		const burst = ["one", "two", "three", "four"].map((text) => expect(send(text)).rejects.toThrow("Nothing was sent or typed"));
		// The whole burst is answered within one wait: the sender's CLI gives up after 30 s.
		await vi.advanceTimersByTimeAsync(CLAUDE_CONNECT_WAIT_MS + 1_000);
		await Promise.all(burst);
		vi.useRealTimers();
		expectNothingTyped();
	});

	it("never sends another agent's message through it", async () => {
		(task().sessionState!.panes[0] as { agentCmd: string }).agentCmd = "codex";
		await expect(route()).resolves.toEqual({ kind: "terminal" });
	});

	it("keeps the user's own text on the terminal path: the mod would mark it as a plugin's", async () => {
		await sendMessageImmediately(task(), "my words", null, null, { origin: "user" });
		await fireScheduledMessage(project, task(), scheduled({ source: undefined, origin: "user" }), { late: false });
		expect(holdMessageForPane).toHaveBeenCalledTimes(2);
		expect(session.submissions).toEqual([]);
	});

	it("does not hand a message for the old conversation to the one after /clear", async () => {
		const before = await vi.waitFor(async () => {
			const found = await route();
			if (found.kind !== "mod") throw new Error("not connected yet");
			return found;
		});
		session.work();
		await deliverClaudePeerMessage(task(), before, { id: crypto.randomUUID(), text: "for the old one" });
		session.sessionId = "33333333-3333-4333-8333-333333333333";
		await session.nextStep();
		await vi.waitFor(() => expect(pushCliAttention).toHaveBeenCalledTimes(1));
		expect(session.read).toEqual([]);
	});
});

describe("a Claude new enough for the mod that runs without it", () => {
	const command = `claude --session-id ${SESSION}`;
	beforeEach(() => { world.commandLine = command; });

	it.each([["policy", "policy"], ["cli", "update the installed dev3 app and open it"], ["broken", "refused the code"], ["unknown", "restart the agent"]] as const)("refuses with the reason and types nothing, now and on schedule: %s", async (why, says) => {
		noteClaudeModLaunch(command, why);
		await expect(send("hi")).rejects.toThrow(says);
		expect((await fireScheduledMessage(project, task(), scheduled(), { late: false })).delivery).toMatchObject({ status: "not-delivered", reason: "claude-mod" });
		expectNothingTyped();
	});

	it("refuses the same for a column's review agent, which has no recorded session", async () => {
		noteClaudeModLaunch(command, "policy");
		const reviewed = { ...task(), sessionState: { panes: [{ paneId: "%9", agentCmd: "codex", sessionId: null, agentId: null, configId: null }] } } as unknown as Task;
		expect(await resolveClaudePeerRoute(reviewed, { kind: "pane", paneId: "%1" }, null)).toMatchObject({ kind: "refused" });
	});

	it("leaves a session started before the mod existed, and an older Claude, on the terminal path", async () => {
		expect((await resolveClaudePeerRoute(task(), { kind: "agent" }, null)).kind).toBe("terminal");
		noteClaudeModLaunch(command, "unsupported");
		expect((await resolveClaudePeerRoute(task(), { kind: "agent" }, null)).kind).toBe("terminal");
	});

	it("still types what the user writes in the app", async () => {
		noteClaudeModLaunch(command, "policy");
		await sendMessageImmediately(task(), "mine", null, null, { origin: "user" });
		expect(session.submissions).toEqual([]);
		expect(holdMessageForPane).toHaveBeenCalledTimes(1);
	});
});

it("reaches a reviewer that has no recorded session, by the hello of its pane", async () => {
	world.commandLine = WITH_MOD.replace(/ --session-id.*/, "");
	const reviewed = { ...task(), sessionState: { panes: [] } } as unknown as Task;
	expect(await resolveClaudePeerRoute(reviewed, { kind: "pane", paneId: "%1" }, null)).toMatchObject({ kind: "mod", target: { sessionId: SESSION } });
});

describe("Claude ends with a message in its queue", () => {
	it.each(["this app", "a restarted app"])("makes it unconfirmed once and never sends it again (%s)", async (who) => {
		session.work();
		const sent = await send("unread");
		if (who === "a restarted app") resetClaudePeerDeliveryForTests();
		await settleEndedClaudeSessions();
		await settleEndedClaudeSessions();
		expect(appendAgentMessageLogReceipt).not.toHaveBeenCalled();
		world.alive = false;
		for (let look = 0; look < 4; look++) await settleEndedClaudeSessions();
		expect(appendAgentMessageLogReceipt).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({ receiptFor: sent.messageId, status: "unconfirmed" }));
		expect(pushCliAttention).toHaveBeenCalledTimes(1);
		expect([...session.submissions, ...session.read]).toEqual([]);
		expect(readClaudeInboxReceipt(sent.messageId, DEV3_HOME)).toBeNull();
		expectNothingTyped();
	});

	it("keeps the receipt of a scheduled message that is still queued, so its next run does not repeat it", async () => {
		const message = scheduled();
		world.task = { ...task(), scheduledMessages: [message] };
		writeClaudeInboxReceipt(message.id, { sessionId: SESSION, taskId: TASK_ID, owner: { kind: "peer", projectId: "proj-1", taskId: TASK_ID, messageId: message.id, process: "1@gone" }, taken: true }, DEV3_HOME);
		world.alive = false;
		for (let look = 0; look < 3; look++) await settleEndedClaudeSessions();
		expect((await fireScheduledMessage(project, task(), message, { late: true })).delivery.status).toBe("unconfirmed");
		expect(session.submissions).toEqual([]);
	});
});

describe("nobody can tell whether Claude still runs (Windows)", () => {
	beforeEach(() => {
		noteClaudeModLaunch(WITH_MOD);
		world.commandLine = null;
		session.work();
	});
	const later = (ms: number) => settleEndedClaudeSessions(Date.now() + ms);
	const outcomes = () => vi.mocked(appendAgentMessageLogReceipt).mock.calls.map(([, receipt]) => receipt.status);

	it.each(["this app", "a restarted app"])("does not stay held for good, is not sent again, and a late word corrects it (%s)", async (who) => {
		const sent = await send("for later");
		expect(sent.status).toBe("held");
		if (who === "a restarted app") resetClaudePeerDeliveryForTests();
		await later(CLAUDE_UNSURE_AFTER_MS - 60_000);
		expect(outcomes()).toEqual([]);
		for (let look = 0; look < 3; look++) await later(CLAUDE_UNSURE_AFTER_MS + 1_000);
		expect(outcomes()).toEqual(["unconfirmed"]);
		await session.nextStep();
		await vi.waitFor(() => expect(outcomes()).toEqual(["unconfirmed", "delivered"]));
		expect(session.read).toHaveLength(1);
		expect(pushCliAttention).not.toHaveBeenCalled();
		expectNothingTyped();
	});

	it("stops waiting for the late word after a day", async () => {
		const sent = await send("for later");
		await later(CLAUDE_UNSURE_AFTER_MS + 1_000);
		await later(CLAUDE_LATE_WORD_MS + 1_000);
		expect(readClaudeInboxReceipt(sent.messageId, DEV3_HOME)).toBeNull();
		expect(outcomes()).toEqual(["unconfirmed"]);
	});

	it("still ends the reminder on a late word, hours after nobody expected one", async () => {
		await resolving();
		await later(CLAUDE_UNSURE_AFTER_MS + 1_000);
		expect(pendingReminders()).toHaveLength(1);
		await session.nextStep();
		await vi.waitFor(() => expect(pendingReminders()).toEqual([]));
	});
});

describe("a final reply that waits in Claude's queue, and the reminder it resolves", () => {
	it("ends the reminder only when Claude read it", async () => {
		const sent = await resolving();
		expect(sent.resolution).toEqual({ id: REMINDER_ID, state: "on-delivery" });
		expect(pendingReminders()).toHaveLength(1);
		await session.nextStep();
		await vi.waitFor(() => expect(pendingReminders()).toEqual([]));
	});

	it("does not mute the deadline: the reminder goes out once and the late reply is still read", async () => {
		await resolving();
		await fireScheduledMessage(project, task(), pendingReminders()[0]!, { late: false });
		await session.nextStep();
		await vi.waitFor(() => expect(pendingReminders()).toEqual([]));
		expect(session.read.join("\n").split("the answer")).toHaveLength(2);
		expect(session.read.join("\n").split("No final reply")).toHaveLength(2);
	});

	it.each(["/clear", "the session's end"])("keeps the reminder when the reply was lost to %s", async (how) => {
		await resolving();
		if (how === "/clear") session.sessionId = "33333333-3333-4333-8333-333333333333";
		else {
			world.alive = false;
			await settleEndedClaudeSessions();
			await settleEndedClaudeSessions();
		}
		await vi.waitFor(() => expect(appendAgentMessageLogReceipt).toHaveBeenCalled());
		expect(pendingReminders()).toHaveLength(1);
	});

	it("ends the reminder at once when Claude took the reply at once", async () => {
		world.task = { ...task(), scheduledMessages: [reminder()] };
		const sent = await send("the answer", { resolves: { id: REMINDER_ID, from: ANSWERER } });
		expect(sent.resolution).toEqual({ id: REMINDER_ID, state: "resolved" });
		expect(pendingReminders()).toEqual([]);
	});
});
