/**
 * A dev3 conversation takes a message through its inbox, so it gets the whole text however long it is. The spill to
 * a file plus "read it" pointer is a terminal workaround (one pty read at a time) and must reach terminals only.
 * Real spill, real message log, real router; the disk is redirected, and the inbox and the panes are stand-ins.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";

const home = vi.hoisted(() => require("node:fs").mkdtempSync(`${require("node:os").tmpdir()}/dev3-native-msg-`) as string);
vi.mock("../paths", () => ({ DEV3_HOME: home, OPS_DIR: `${home}/ops`, SANDBOX_DIR: `${home}/sandbox` }));
vi.mock("../git", () => ({
	projectSlug: (p: string) => p.replace(/^\//, "").replaceAll("/", "-"),
	taskDir: (_p: unknown, t: { id: string }) => `${home}/worktrees/proj/${t.id.slice(0, 8)}`,
}));
const boardTask = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("../data", () => ({
	loadProjects: vi.fn(async () => []),
	loadVirtualProjects: vi.fn(async () => []),
	loadTasks: vi.fn(async () => []),
	getProject: vi.fn(async () => project),
	getTask: vi.fn(async () => boardTask.current),
	updateTaskWith: vi.fn(async (_p: unknown, _id: unknown, mutator: (t: unknown) => unknown) => {
		const { updates } = (await mutator(boardTask.current)) as { updates: object };
		boardTask.current = { ...(boardTask.current as object), ...updates };
		return { task: boardTask.current, result: undefined };
	}),
}));
// The real one asks tmux which process runs in the pane.
vi.mock("../scheduled-message-author", async (original) => ({ ...(await original<object>()), paneAgentProcess: vi.fn(async () => null) }));
vi.mock("../agent-message-target", () => ({
	resolveMainAgentTarget: vi.fn(async () => ({ ok: true, paneId: "%1", author: null })),
	addressedAgentRefusal: vi.fn(async () => null),
	agentPaneRoles: vi.fn(async () => new Map([["%1", "main"]])),
	isSoleMainAgent: vi.fn(async () => false),
}));
vi.mock("../agent-prompt", () => ({
	sendPromptToAgentPane: vi.fn(async () => ({ deliveryId: "d1", backend: "tmux", paneId: "%1", status: "delivered", acceptedThrough: 1 })),
	sendPromptToPane: vi.fn(async () => ({ deliveryId: "d1", backend: "tmux", paneId: "%1", status: "delivered", acceptedThrough: 1 })),
	holdMessageForPane: vi.fn(async () => ({ status: "held", paneId: "%1" })),
	resolveHandoffPane: vi.fn(async () => "%1"),
}));
vi.mock("../agent-prompt-native", () => ({
	resolveNativeAgentPane: vi.fn(async () => null),
	sendPromptToNativeAgentPane: vi.fn(async () => ({ status: "unconfirmed" })),
	sendPromptToNativePane: vi.fn(async () => ({ status: "unconfirmed" })),
}));
vi.mock("../agent-hooks-refresh", () => ({ refreshClaudeHooksForTask: vi.fn(async () => {}) }));
vi.mock("../coordinator-board", () => ({ coordinatorBoardEpilogue: vi.fn(async () => "") }));
vi.mock("../cli-socket/task-resolution", () => ({
	resolveTaskAcrossProjects: vi.fn(async (taskId: string) => ({ project, task: { id: taskId, taskType: "coordinator" } })),
}));
vi.mock("../pty-server", () => ({ DEFAULT_TMUX_SOCKET: "dev3" }));
vi.mock("../rpc-handlers", () => ({
	getPushMessage: vi.fn(() => vi.fn()),
	pushCliToast: vi.fn(),
	pushCliAttention: vi.fn(),
	pushAgentMessage: vi.fn(),
}));
vi.mock("../rpc-handlers/shared", () => ({ pushCliToast: vi.fn() }));
vi.mock("../rpc-handlers/harness-conversation", () => ({ enqueueHarnessPrompt: vi.fn(async () => ({ id: "inbox-1" })) }));
vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import type { AgentMessageSource, Project, Task } from "../../shared/types";
import { AGENT_MESSAGE_SPILL_THRESHOLD_BYTES } from "../../shared/types";
import { buildReviewPrompt, type ReviewPromptEntry } from "../../shared/review";
import { chatAgentHandle } from "../../shared/agent-handle";
import { AGENT_PROMPT_QUEUED_FOR_HARNESS } from "../../shared/agent-prompt-delivery";
import { utf8Length } from "../../shared/pane-input";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { holdMessageForPane } from "../agent-prompt";
import { enqueueHarnessPrompt } from "../rpc-handlers/harness-conversation";
import { messageLogDir, readAgentMessageLog, resetAgentMessageLogPruneState } from "../agent-message-log";
import { fireScheduledMessage, scheduleMessage, sendMessageImmediately } from "../scheduled-message-scheduler";

const project = { id: "proj-1", name: "Proj", path: "/Users/x/repo" } as unknown as Project;
const CHAT = "6f0c2a1e-6c39-4c51-9d0e-0f3c7b1d2a44";
const messagesDir = (task: Task) => `${home}/worktrees/proj/${task.id.slice(0, 8)}/messages`;
const spilledFiles = (task: Task) => (existsSync(messagesDir(task)) ? readdirSync(messagesDir(task)) : []);

/** A task running on dev3's own harness: no panes, a conversation. */
function dev3Task(overrides: Record<string, unknown> = {}): Task {
	return { id: "dev3task-0001", projectId: "proj-1", seq: 2916, title: "Coordinator", status: "in-progress", agentId: "builtin-dev3", scheduledMessages: [], ...overrides } as unknown as Task;
}

/** A tmux task that also has a dev3 chat; `primaryChatId` decides which one speaks for it. */
function mixedTask(overrides: Record<string, unknown> = {}): Task {
	return {
		id: "mixedtsk-0002",
		projectId: "proj-1",
		seq: 3087,
		title: "Worker",
		status: "in-progress",
		scheduledMessages: [],
		harnessChats: [{ id: CHAT }],
		sessionState: { panes: [{ paneId: "%1", agentCmd: "claude", sessionId: null, agentId: null, configId: null }] },
		...overrides,
	} as unknown as Task;
}

/** The repro: a Russian image-annotation review with numbered markers, review ids and the picture's paths. */
function russianImageReview(repeat: number): string {
	const entries: ReviewPromptEntry[] = Array.from({ length: repeat }, (_, i) => ({
		id: `rv-${String(i + 1).padStart(4, "0")}-c0ffee`,
		anchor: {
			kind: "image-region",
			imageId: `img-${i + 1}`,
			name: `экран-${i + 1}.png`,
			path: `/Users/x/.dev3.0/data/proj/images/экран-${i + 1}.png`,
			caption: "Главный экран после правки",
			x: 0.1, y: 0.2, w: 0.3, h: 0.25,
			points: [{ n: 1, x: 0.15, y: 0.25 }, { n: 2, x: 0.3, y: 0.4, kind: "box", w: 0.1, h: 0.05 }],
			still: `/Users/x/.dev3.0/data/proj/images/экран-${i + 1}-markers.png`,
		},
		comment: `Маркер 1: кнопка «Отправить» уехала вправо на 4px. Маркер 2: заголовок обрезан, нужен перенос строки. Проверь оба состояния — светлую и тёмную тему. Комментарий №${i + 1}.`,
		origin: "local",
		author: null,
	}));
	return buildReviewPrompt(entries);
}

const coordinator: AgentMessageSource = { taskId: "coord-task-id", seq: 2916, title: "Координатор", role: "coordinator", projectId: "proj-1", chatId: CHAT };

beforeEach(() => {
	vi.clearAllMocks();
	setOwnHarnessEnabled(true);
	resetAgentMessageLogPruneState();
	rmSync(messageLogDir(project), { recursive: true, force: true });
	rmSync(`${home}/worktrees`, { recursive: true, force: true });
});

afterAll(() => {
	setOwnHarnessEnabled(false);
	rmSync(home, { recursive: true, force: true });
});

describe("a long message to a dev3 conversation arrives whole, as text", () => {
	it("hands the 2.9 KB Russian image review to the inbox verbatim, writes no file and logs the body", async () => {
		const review = russianImageReview(3);
		expect(utf8Length(review)).toBeGreaterThan(2_800);
		expect(utf8Length(review)).toBeLessThan(3_200);
		const task = dev3Task();
		boardTask.current = task;

		const result = await sendMessageImmediately(task, review, null, null, { hold: false, origin: "user" });

		const [, text, options] = vi.mocked(enqueueHarnessPrompt).mock.lastCall ?? [];
		expect(text).toBe(review);
		expect(text).not.toContain("longer than one terminal read");
		expect(text).toContain('id="rv-0003-c0ffee"');
		expect(text).toContain("/Users/x/.dev3.0/data/proj/images/экран-3-markers.png");
		expect(text).toContain("Маркер 2: заголовок обрезан");
		expect(options).toEqual({ origin: "user", id: expect.any(String) });
		expect(result).toMatchObject({ status: "held", reason: AGENT_PROMPT_QUEUED_FOR_HARNESS, spilledPath: null });
		expect(spilledFiles(task)).toEqual([]);
		const [row] = readAgentMessageLog(project).rows;
		expect(row).toMatchObject({ bodyKind: "text", status: "held" });
		expect(row).not.toHaveProperty("spillPath");
		expect(holdMessageForPane).not.toHaveBeenCalled();
	});

	it("keeps an 8k+ review whole inside a coordinator's envelope, and records the whole body as its sender's", async () => {
		const review = russianImageReview(30);
		expect(review.length).toBeGreaterThan(8_000);
		const task = mixedTask({ primaryChatId: CHAT });
		boardTask.current = task;

		await sendMessageImmediately(task, review, null, coordinator, { subject: "Ревью скриншотов" });

		const [, text, options] = vi.mocked(enqueueHarnessPrompt).mock.lastCall ?? [];
		expect(text).toContain(`<message>\n${review}\n</message>`);
		expect(text).toContain("<subject>Ревью скриншотов</subject>");
		expect(options).toMatchObject({ chatId: CHAT, origin: { kind: "agent-message", from: { kind: "task", ref: "<seq:2916>" }, body: review } });
		expect(spilledFiles(task)).toEqual([]);
		expect(holdMessageForPane).not.toHaveBeenCalled();
	});

	it("goes by the address on a task where a chat and a terminal agent live side by side", async () => {
		const review = russianImageReview(5);
		const task = mixedTask();
		boardTask.current = task;

		await sendMessageImmediately(task, review, { kind: "pane", paneId: chatAgentHandle(CHAT) }, coordinator, { subject: "В чат" });
		expect(vi.mocked(enqueueHarnessPrompt).mock.lastCall?.[1]).toContain(review);
		expect(spilledFiles(task)).toEqual([]);

		// The task-level address reaches the terminal primary, which still needs the pointer.
		const terminal = await sendMessageImmediately(task, review, null, coordinator, { subject: "В терминал" });
		const typed = vi.mocked(holdMessageForPane).mock.lastCall?.[2] as string;
		expect(typed).toContain("longer than one terminal read");
		expect(typed).not.toContain("Маркер 2");
		expect(utf8Length(typed)).toBeLessThanOrEqual(AGENT_MESSAGE_SPILL_THRESHOLD_BYTES);
		expect(terminal.spilledPath).toBeTruthy();
		expect(readFileSync(terminal.spilledPath!, "utf8")).toBe(review);
		expect(vi.mocked(enqueueHarnessPrompt)).toHaveBeenCalledTimes(1);
	});
});

describe("a queued message follows the primary to wherever it is at delivery", () => {
	it("is stored at rest when queued for a terminal, then handed whole to the chat that became primary, leaving no file", async () => {
		const review = russianImageReview(30);
		const queuedFor = mixedTask();
		boardTask.current = queuedFor;
		const at = new Date(Date.now() + 60_000).toISOString();
		const queued = await scheduleMessage(project, queuedFor, { text: review, at, source: coordinator, subject: "Позже" });
		const [stored] = queued.scheduledMessages ?? [];
		expect(stored.spilledPath).toBeTruthy();
		expect(spilledFiles(queuedFor)).toHaveLength(1);

		const nowChat = mixedTask({ primaryChatId: CHAT, scheduledMessages: [stored] });
		boardTask.current = nowChat;
		const { delivery } = await fireScheduledMessage(project, nowChat, stored, { late: false });

		expect(delivery.status).toBe("held");
		const [, text, options] = vi.mocked(enqueueHarnessPrompt).mock.lastCall ?? [];
		expect(text).toContain(`<message>\n${review}\n</message>`);
		expect(text).not.toContain("longer than one terminal read");
		expect(options).toMatchObject({ chatId: CHAT, origin: { body: review } });
		expect(spilledFiles(nowChat), "no orphan once the inbox holds it").toEqual([]);
		const [row] = readAgentMessageLog(project).rows;
		expect(row).toMatchObject({ bodyKind: "text", kind: "scheduled" });
		expect(row).not.toHaveProperty("spillPath");
	});

	it("still types the pointer when the primary went back to the terminal, and keeps the file the pointer names", async () => {
		const review = russianImageReview(5);
		const queuedFor = mixedTask({ primaryChatId: CHAT });
		boardTask.current = queuedFor;
		const queued = await scheduleMessage(project, queuedFor, { text: review, at: new Date(Date.now() + 60_000).toISOString(), source: coordinator, subject: "Позже" });
		const [stored] = queued.scheduledMessages ?? [];

		const nowTerminal = mixedTask({ scheduledMessages: [stored] });
		boardTask.current = nowTerminal;
		await fireScheduledMessage(project, nowTerminal, stored, { late: false });

		const typed = vi.mocked(holdMessageForPane).mock.lastCall?.[2] as string;
		expect(typed).toContain(stored.spilledPath!);
		expect(readFileSync(stored.spilledPath!, "utf8")).toBe(review);
		expect(enqueueHarnessPrompt).not.toHaveBeenCalled();
		expect(readAgentMessageLog(project).rows[0]).toMatchObject({ bodyKind: "spill-pointer", spillPath: stored.spilledPath });
	});

	it("keeps the stored body, and says nothing was delivered, when the conversation refuses it", async () => {
		const review = russianImageReview(5);
		const task = dev3Task();
		boardTask.current = task;
		const queued = await scheduleMessage(project, task, { text: review, at: new Date(Date.now() + 60_000).toISOString(), source: coordinator, subject: "Позже" });
		const [stored] = queued.scheduledMessages ?? [];
		vi.mocked(enqueueHarnessPrompt).mockRejectedValueOnce(new Error("A message is limited to 100000 characters"));

		const { delivery } = await fireScheduledMessage(project, boardTask.current as Task, stored, { late: false });

		expect(delivery).toMatchObject({ status: "not-delivered", reason: "harness-refused", detail: expect.stringContaining("limited to 100000") });
		expect(readFileSync(stored.spilledPath!, "utf8")).toBe(review);
		expect(readAgentMessageLog(project).rows[0]).toMatchObject({ status: "not-delivered", bodyKind: "spill-pointer", spillPath: stored.spilledPath });
	});

	it("refuses honestly, rather than sending a pointer, when the stored body is gone", async () => {
		const task = dev3Task();
		boardTask.current = task;
		const queued = await scheduleMessage(project, task, { text: russianImageReview(5), at: new Date(Date.now() + 60_000).toISOString(), source: coordinator, subject: "Позже" });
		const [stored] = queued.scheduledMessages ?? [];
		rmSync(stored.spilledPath!);

		const { delivery } = await fireScheduledMessage(project, boardTask.current as Task, stored, { late: false });

		expect(delivery).toMatchObject({ status: "not-delivered", reason: "backend-failure" });
		expect(enqueueHarnessPrompt).not.toHaveBeenCalled();
	});
});
