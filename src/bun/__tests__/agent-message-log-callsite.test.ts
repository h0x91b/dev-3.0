/**
 * The log is only worth anything if a real send writes to it. These cases drive
 * the two public entry points — the immediate `dev3 message` send and a queued
 * "Send later" fire — and then read the file back off a real (redirected) disk.
 * Nothing here asserts against the writer directly.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { rmSync } from "node:fs";

const home = vi.hoisted(() => require("node:fs").mkdtempSync(`${require("node:os").tmpdir()}/dev3-msglog-cs-`) as string);
vi.mock("../paths", () => ({ DEV3_HOME: home, OPS_DIR: `${home}/ops`, SANDBOX_DIR: `${home}/sandbox` }));
vi.mock("../git", () => ({
	projectSlug: (p: string) => p.replace(/^\//, "").replaceAll("/", "-"),
	taskDir: (_p: unknown, t: { id: string }) => `${home}/worktrees/proj/${t.id.slice(0, 8)}`,
}));
vi.mock("../data", () => ({
	loadProjects: vi.fn(async () => []),
	loadVirtualProjects: vi.fn(async () => []),
	loadTasks: vi.fn(async () => []),
	getProject: vi.fn(async () => project),
	getTask: vi.fn(),
	updateTaskWith: vi.fn(async (_p: unknown, _id: unknown, mutator: (t: unknown) => unknown) => {
		await mutator(makeTask());
		return { task: makeTask(), result: undefined };
	}),
}));
// The real one asks tmux which process runs in the pane.
vi.mock("../scheduled-message-author", async (original) => ({ ...(await original<object>()), paneAgentProcess: vi.fn(async () => null) }));
vi.mock("../agent-message-target", () => ({
	resolveMainAgentTarget: vi.fn(async () => ({ ok: true, paneId: "%1", author: null })),
	addressedAgentRefusal: vi.fn(async () => null),
	agentPaneRoles: vi.fn(async () => new Map([["%1", "main"]])),
}));
vi.mock("../agent-prompt", () => ({
	sendPromptToAgentPane: vi.fn(async () => true),
	sendPromptToPane: vi.fn(async () => true),
	holdMessageForPane: vi.fn(async () => ({ status: "held" })),
}));
vi.mock("../agent-prompt-native", () => ({
	sendPromptToNativeAgentPane: vi.fn(async () => true),
	sendPromptToNativePane: vi.fn(async () => true),
}));
vi.mock("../pty-server", () => ({ DEFAULT_TMUX_SOCKET: "dev3" }));
vi.mock("../rpc-handlers", () => ({
	getPushMessage: vi.fn(() => vi.fn()),
	pushCliToast: vi.fn(),
	pushCliAttention: vi.fn(),
	pushAgentMessage: vi.fn(),
}));
vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import type { Project, ScheduledMessage, Task } from "../../shared/types";
import * as data from "../data";
import { messageLogDir, readAgentMessageLog, resetAgentMessageLogPruneState } from "../agent-message-log";
import { fireScheduledMessage, scheduleMessage, sendMessageImmediately } from "../scheduled-message-scheduler";

const project = { id: "proj-1", name: "Proj", path: "/Users/x/repo" } as unknown as Project;

function makeTask(overrides: Record<string, unknown> = {}): Task {
	return {
		id: "task-12345678",
		projectId: "proj-1",
		seq: 1650,
		title: "Worker",
		status: "in-progress",
		scheduledMessages: [],
		sessionState: { panes: [{ paneId: "%1", agentCmd: "claude", sessionId: null, agentId: null, configId: null }] },
		...overrides,
	} as unknown as Task;
}

const source = { taskId: "coordinator-task", seq: 1141, title: "Coordinator", projectId: "proj-1" };

beforeEach(() => {
	resetAgentMessageLogPruneState();
	rmSync(messageLogDir(project), { recursive: true, force: true });
});

describe("an immediate send", () => {
	it("writes one row naming both ends and the outcome", async () => {
		await sendMessageImmediately(makeTask(), "check CI and continue", null, source);

		const { rows } = readAgentMessageLog(project);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			fromTaskId: "coordinator-task",
			fromSeq: 1141,
			fromTitle: "Coordinator",
			toTaskId: "task-12345678",
			toSeq: 1650,
			toTitle: "Worker",
			toProjectId: "proj-1",
			kind: "immediate",
			// The body as the sender wrote it, not the pseudo-XML envelope it travels in.
			body: "check CI and continue",
			bodyKind: "text",
		});
		// A message is held on arrival, so that is the outcome the row records — the
		// log carries the real verdict, never the intent.
		expect(["delivered", "held", "unconfirmed"]).toContain(rows[0]?.status);
	});

	it("persists the subject the sender chose", async () => {
		await sendMessageImmediately(makeTask(), "all four contexts are green", null, source, {
			subject: "PR 1577 merged, main green",
		});
		const { rows } = readAgentMessageLog(project);
		expect(rows[0]?.subject).toBe("PR 1577 merged, main green");
	});

	it("records a message with no agent sender as having none", async () => {
		await sendMessageImmediately(makeTask(), "rebase finished", null, null);
		const { rows } = readAgentMessageLog(project);
		expect(rows[0]).toMatchObject({ fromTaskId: null, fromSeq: null, toSeq: 1650 });
	});

	it("marks an oversized body as a pointer and keeps the file path", async () => {
		await sendMessageImmediately(makeTask(), "y".repeat(5_000), null, source);
		const { rows } = readAgentMessageLog(project);
		expect(rows[0]?.bodyKind).toBe("spill-pointer");
		expect(rows[0]?.spillPath).toContain("/messages/message-");
		// The row carries the pointer the pane got, not the 5 KB body.
		expect(rows[0]?.body).toContain("longer than one terminal read");
	});
});

describe("a queued fire", () => {
	it("writes a scheduled row carrying the time it was queued for", async () => {
		const at = new Date(Date.now() - 1000).toISOString();
		const message = { id: "msg-1", text: "wake up", at, target: { kind: "agent" as const }, source };
		await fireScheduledMessage(project, makeTask({ scheduledMessages: [message] }), message, { late: true });

		const { rows } = readAgentMessageLog(project);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ kind: "scheduled", scheduledFor: at, body: "wake up", fromSeq: 1141 });
	});

	it("keeps the subject across the delay, from queueing to the fire", async () => {
		const at = new Date(Date.now() - 1000).toISOString();
		// Queued through the real path, so the subject has to survive the task record.
		// The shared updateTaskWith mock answers with a pristine task; this one has to
		// see what was actually written into the queue.
		vi.mocked(data.updateTaskWith).mockImplementationOnce((async (_p: unknown, _id: unknown, mutator: (t: unknown) => { updates: Partial<Task> }) => {
			const { updates } = mutator(makeTask());
			return { task: { ...makeTask(), ...updates }, result: undefined };
		}) as unknown as typeof data.updateTaskWith);
		const queued = await scheduleMessage(project, makeTask(), {
			text: "shard 3 finished",
			at: new Date(Date.now() + 60_000).toISOString(),
			source,
			subject: "shard 3 done, 0 failures",
		});
		const stored = (queued.scheduledMessages ?? [])[0]! as ScheduledMessage;
		expect(stored.subject).toBe("shard 3 done, 0 failures");

		// …and then fired later, which is the only moment the log row is written.
		await fireScheduledMessage(project, makeTask({ scheduledMessages: [{ ...stored, at }] }), { ...stored, at }, {
			late: true,
		});
		const { rows } = readAgentMessageLog(project);
		expect(rows[0]?.subject).toBe("shard 3 done, 0 failures");
	});

	it("records an attempt that landed nowhere rather than staying silent", async () => {
		const message = { id: "msg-2", text: "too late", at: new Date().toISOString(), target: { kind: "agent" as const }, source };
		// A finished task has no live agent: nothing is delivered, and that is the
		// exact state a user reconstructing a silence needs to find in the log.
		await fireScheduledMessage(project, makeTask({ status: "completed" }), message, { late: false });

		const { rows } = readAgentMessageLog(project);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ status: "not-delivered", body: "too late", toSeq: 1650 });
	});
});

describe("message ids and external senders", () => {
	it("gives every immediate send a fresh id and stores it on the row", async () => {
		const first = await sendMessageImmediately(makeTask(), "one", null, source);
		const second = await sendMessageImmediately(makeTask(), "two", null, source);
		expect(first.messageId).toMatch(/^[0-9a-f-]{36}$/);
		expect(second.messageId).not.toBe(first.messageId);
		const { rows } = readAgentMessageLog(project);
		expect(rows.map((r) => r.messageId).sort()).toEqual([first.messageId, second.messageId].sort());
	});

	it("records an external sender as its own origin, never as a task or the user", async () => {
		const sent = await sendMessageImmediately(makeTask(), "status?", null, source, {
			subject: "status check",
			externalSender: { id: "openclaw:home:main", label: "OpenClaw main" },
		});
		const { rows } = readAgentMessageLog(project);
		expect(rows[0]).toMatchObject({
			messageId: sent.messageId,
			origin: "external-sender",
			fromSender: "openclaw:home:main",
			fromTitle: "OpenClaw main",
			fromTaskId: null,
			fromSeq: null,
		});
	});
});
