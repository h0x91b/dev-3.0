/**
 * A reply in a review thread hands the agent the current exchange and the thread's history file, never the root
 * comment. Real handler, scheduler, spill and disk under a temp home; only the terminal and the inbox are stand-ins.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const home = vi.hoisted(() => require("node:fs").mkdtempSync(`${require("node:os").tmpdir()}/dev3-review-reply-`) as string);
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
}));
vi.mock("../scheduled-message-author", async (original) => ({ ...(await original<object>()), paneAgentProcess: vi.fn(async () => null) }));
vi.mock("../agent-message-target", () => ({
	resolveMainAgentTarget: vi.fn(async () => ({ ok: true, paneId: "%1", author: null })),
	addressedAgentRefusal: vi.fn(async () => null),
	agentPaneRoles: vi.fn(async () => new Map([["%1", "main"]])),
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
vi.mock("../github-reader", () => ({ runGitHubRead: vi.fn() }));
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

import type { Project, Task } from "../../shared/types";
import { REVIEW_FOOTER, type ReviewComment, type ReviewReply, type ReviewReplyAuthor } from "../../shared/review";
import { sendPromptToAgentPane } from "../agent-prompt";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { prCommentsHandlers } from "../rpc-handlers/pr-comments";
import { enqueueHarnessPrompt } from "../rpc-handlers/harness-conversation";

const project = { id: "proj-1", name: "Proj", path: "/Users/x/repo" } as unknown as Project;
const AT = "2026-12-31T10:00:00.000Z";
const ROOT = "ROOT-SENTENCE the login button drifts";

const turn = (index: number, author: ReviewReplyAuthor, filler = ""): ReviewReply => ({ id: `r${index}`, author, body: `turn-${String(index).padStart(3, "0")}.${filler}`, createdAt: AT });

const thread = (id: string, replies: ReviewReply[] = [], body = ROOT): ReviewComment => ({
	id,
	body,
	createdAt: AT,
	sentAt: AT,
	anchor: { kind: "diff-line", fileId: "src/app.ts", filePath: "src/app.ts", side: "newFile", startLine: 1, endLine: 1 },
	replies,
});

function onBoard(overrides: Record<string, unknown>): Task {
	const task = { projectId: "proj-1", seq: 1, title: "Worker", status: "in-progress", scheduledMessages: [], ...overrides } as unknown as Task;
	boardTask.current = task;
	return task;
}
const terminalTask = (review: ReviewComment[]) => onBoard({ id: "termtask-0001", agentId: "claude", review, sessionState: { panes: [{ paneId: "%1", agentCmd: "claude", sessionId: null, agentId: null, configId: null }] } });
const dev3Task = (review: ReviewComment[]) => onBoard({ id: "dev3task-0001", agentId: "builtin-dev3", review });

const messagesDir = (task: Task) => `${home}/worktrees/proj/${task.id.slice(0, 8)}/messages`;
const historyPath = (task: Task, commentId: string) => `${messagesDir(task)}/review-${commentId}.md`;
const historyOf = (task: Task, commentId: string) => readFileSync(historyPath(task, commentId), "utf8");

const reply = (task: Task, commentId: string, body: string, seenReplies = task.review?.find((each) => each.id === commentId)?.replies?.length ?? 0) =>
	prCommentsHandlers.sendReviewReply({ taskId: task.id, projectId: project.id, commentId, body, seenReplies });

const inboxText = () => vi.mocked(enqueueHarnessPrompt).mock.lastCall?.[1] as string;

beforeEach(() => {
	vi.clearAllMocks();
	setOwnHarnessEnabled(true);
	rmSync(`${home}/worktrees`, { recursive: true, force: true });
});

afterAll(() => {
	setOwnHarnessEnabled(false);
	rmSync(home, { recursive: true, force: true });
});

describe("a reply in a review thread", () => {
	it("review reply keeps one appended history file for a terminal thread", async () => {
		const replies = Array.from({ length: 100 }, (_, i) => turn(i, i % 2 ? "agent" : "user"));
		const task = terminalTask([thread("t-long", replies)]);

		const sent = await reply(task, "t-long", "new-words one");

		// Short messages are typed whole: no file besides the history.
		expect(sent.spilledPath).toBeNull();
		const given = vi.mocked(sendPromptToAgentPane).mock.lastCall?.[1] as string;
		expect(given).toContain('<reply n="101" author="agent">turn-099.</reply>');
		expect(given).toContain('<reply author="user">new-words one</reply>');
		expect(given.match(/<reply /g)).toHaveLength(2);
		expect(given).not.toContain("ROOT-SENTENCE");
		expect(given).not.toContain(REVIEW_FOOTER.rootUnsent);
		expect(given).toContain(`<history src="${historyPath(task, "t-long")}" messages="101"/>`);
		const before = historyOf(task, "t-long");
		const positions = [ROOT, ...replies.map((each) => each.body)].map((body) => before.indexOf(body));
		expect(positions.every((at, i) => at > (positions[i - 1] ?? -1))).toBe(true);

		// The agent's last reply landed after the user's view: it is filed, not presented as answered.
		const longer = terminalTask([thread("t-long", [...replies, turn(100, "user"), turn(101, "agent")])]);
		await reply(longer, "t-long", "new-words two", 101);

		const after = historyOf(longer, "t-long");
		expect(after.startsWith(before)).toBe(true);
		expect(after).toContain("turn-101.");
		expect(readdirSync(messagesDir(longer)).sort()).toEqual(["review-t-long.md"]);
		const later = vi.mocked(sendPromptToAgentPane).mock.lastCall?.[1] as string;
		expect(later).not.toContain("turn-101.");

		// A send that read an older record leaves the longer file alone; an edited root replaces the old text.
		terminalTask([thread("t-long", replies)]);
		await reply(task, "t-long", "new-words three");
		expect(historyOf(task, "t-long")).toBe(after);
		const edited = terminalTask([{ ...thread("t-long", replies, "EDITED-ROOT"), sentAt: undefined }]);
		await reply(edited, "t-long", "new-words four");
		expect(vi.mocked(sendPromptToAgentPane).mock.lastCall?.[1]).toContain(REVIEW_FOOTER.rootUnsent);
		expect(historyOf(edited, "t-long")).toContain("EDITED-ROOT");
		expect(historyOf(edited, "t-long")).not.toContain(ROOT);
	});

	it("review reply stays small for a dev3 chat under a huge thread", async () => {
		const filler = "x".repeat(1_000);
		const replies = [...Array.from({ length: 99 }, (_, i) => turn(i, i % 2 ? "user" : "agent", filler)), turn(99, "user", filler)];
		const task = dev3Task([thread("t-huge", replies)]);

		const sent = await reply(task, "t-huge", "short answer");

		expect(sent.status).toBe("held");
		const given = inboxText();
		expect(given.length).toBeLessThan(5_000);
		expect(given.match(/<reply (?:n="\d+" )?author="\w+">(?:turn-\d{3}|short answer)/g)).toEqual([
			'<reply n="100" author="agent">turn-098',
			'<reply n="101" author="user">turn-099',
			'<reply author="user">short answer',
		]);
		expect(given).not.toContain("ROOT-SENTENCE");
		expect(historyOf(task, "t-huge")).toContain(ROOT);
	});

	it("review reply still goes out when its history cannot be written", async () => {
		const task = dev3Task([thread("t-blocked", [turn(0, "agent"), turn(1, "user")])]);
		mkdirSync(dirname(messagesDir(task)), { recursive: true });
		writeFileSync(messagesDir(task), "a file where the folder should be");

		const sent = await reply(task, "t-blocked", "still there?");

		expect(sent.status).toBe("held");
		const given = inboxText();
		expect(given).toContain("still there?");
		expect(given).toContain('<history messages="3"/>');
		expect(given).toContain(REVIEW_FOOTER.historyMissing);
		expect(given).not.toContain(REVIEW_FOOTER.history);
		expect(given).not.toContain("ROOT-SENTENCE");
	});

	it("review reply of each thread points at its own history", async () => {
		const task = dev3Task([thread("t-alpha", [], "ROOT-SENTENCE alpha"), thread("t-beta", [], "ROOT-SENTENCE beta")]);

		for (const id of ["t-alpha", "t-beta"]) {
			await reply(task, id, "first answer");
			const given = inboxText();
			expect(given).toContain(`<history src="${historyPath(task, id)}" messages="1"/>`);
			expect(given).toContain('<reply author="user">first answer</reply>');
			expect(given).not.toContain("ROOT-SENTENCE");
			expect(given.match(/review-t-\w+\.md/g)).toEqual([`review-${id}.md`]);
		}
		expect(historyOf(task, "t-alpha")).toContain(`<comment n="1" at="${AT}">ROOT-SENTENCE alpha</comment>\n`);
		expect(historyOf(task, "t-alpha")).not.toContain("beta");
	});

	it("review reply costs the same under any history and never reads another task's", async () => {
		const last: ReviewReply = { ...turn(0, "agent"), body: "Done, please look." };
		const sizes: number[] = [];
		for (const [id, earlier] of [["aaaaaaaa-1", 0], ["bbbbbbbb-1", 100]] as const) {
			const replies = [...Array.from({ length: earlier }, (_, i) => turn(i, i % 2 ? "agent" : "user", `${id} ${"x".repeat(500)}`)), last];
			const task = onBoard({ id, agentId: "builtin-dev3", review: [thread("t-same", replies, `ROOT-SENTENCE ${id}`)] });
			await reply(task, "t-same", "Thanks, ship it");
			const given = inboxText();
			expect(given).toContain(`src="${historyPath(task, "t-same")}"`);
			expect(given).not.toContain("turn-");
			expect(historyOf(task, "t-same").match(/[ab]{8}-1/g)).toEqual(Array(earlier + 1).fill(id));
			sizes.push(Buffer.byteLength(given));
		}
		// Only the message numbers got longer: two single digits became three.
		expect(sizes[1] - sizes[0]).toBe(4);
	});

	it("review reply over the message limit is refused", async () => {
		const task = dev3Task([thread("t-big", [turn(0, "agent")])]);

		await expect(reply(task, "t-big", "y".repeat(80_001))).rejects.toThrow("Message too long");

		expect(enqueueHarnessPrompt).not.toHaveBeenCalled();
		expect(sendPromptToAgentPane).not.toHaveBeenCalled();
	});
});
