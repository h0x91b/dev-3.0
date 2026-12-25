import { mkdtempSync, rmSync } from "node:fs";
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

import { readClaudeInboxLink, readClaudeInboxReceipt } from "../../shared/claude-inbox";
import { type Task } from "../../shared/types";
import { appendAgentMessageLog, appendAgentMessageLogReceipt } from "../agent-message-log";
import { holdMessageForPane, sendPromptToAgentPane, sendPromptToPane } from "../agent-prompt";
import { sendPromptToNativePane } from "../agent-prompt-native";
import { resetTypedPromptClaims, typedPromptClaimCount } from "../agent-typed-prompt-claims";
import { resetClaudeInboxForTests, setClaudeInboxEndpoint } from "../claude-inbox";
import { deliverClaudePeerMessage, resetClaudePeerDeliveryForTests, resolveClaudePeerRoute, settleEndedClaudeSessions } from "../claude-peer-delivery";
import { DEV3_HOME } from "../paths";
import { pushCliAttention } from "../rpc-handlers/shared";
import { sendMessageImmediately } from "../scheduled-message-scheduler";
import { FakeClaudeSession } from "./fixtures/fake-claude-session";

const TASK_ID = "11111111-1111-4111-8111-111111111111";
const SESSION = "22222222-2222-4222-8222-222222222222";
const COORDINATOR = { taskId: "sender-task", seq: 7, title: "Boss", role: "coordinator" as const };
const WITH_MOD = `claude --plugin-dir ${DEV3_HOME}/data/agent-hooks/claude-mod-0123456789ab --session-id ${SESSION}`;
/** Real time, also while the app's own timers are fake. */
const realTimeout = setTimeout;
const taken = async () => { while (session.submissions.length === 0) await new Promise((resolve) => realTimeout(resolve, 5)); };

let session: FakeClaudeSession;
const task = () => world.task as Task;
const send = (text: string, opts: Parameters<typeof sendMessageImmediately>[4] = {}) => sendMessageImmediately(task(), text, null, COORDINATOR, { subject: "s", ...opts });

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

	it("leaves a half-written draft alone, however long the user has paused", async () => {
		session.draft = "half a thou";
		await send("no rush");
		expect(session.draft).toBe("half a thou");
		expectNothingTyped();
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
});

describe("no answer from the session", () => {
	afterEach(() => vi.useRealTimers());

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
});

describe("which way a message goes", () => {
	const route = () => resolveClaudePeerRoute(task(), { kind: "agent" }, null);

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
});

