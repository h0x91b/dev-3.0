import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { harnessTaskDataDir } from "../../../shared/project-storage";
import type { HarnessAccountWorker } from "../account-worker";
import type { HarnessAskCall, HarnessAskReply } from "../ask-user";
import type { HarnessTurnChange } from "../board";
import { type ConversationDeps, HarnessConversations, turnQuestions } from "../conversation";
import { setOwnHarnessEnabled } from "../../harness-visibility";
import { receivedQuestion } from "../coordinated-questions";
import { appendLedger, readLedger } from "../ledger";
import { markDev3HostThread } from "../lock";
import type { HarnessTurnRequest } from "../protocol";
import type { TaskAnswer } from "../task-question-tool";
import type { HarnessTopicCall, HarnessTopicReply } from "../topic-tool";
import { handClock } from "./fixtures/hand-clock";

markDev3HostThread();

const project = { id: "p1", path: "/projects/app" };
const child = { id: "child", worktreePath: "/wt/child", accountId: "acc-1" };
const boss = { id: "boss", worktreePath: "/wt/boss", accountId: "acc-1" };
const MINUTE = 60_000;

interface Turn {
	request: HarnessTurnRequest;
	ask: (call: HarnessAskCall) => Promise<HarnessAskReply>;
	topic: (call: HarnessTopicCall) => Promise<HarnessTopicReply>;
	end: () => void;
}

let dev3Home: string;
let turns: Record<string, Turn[]>;
let told: Record<string, string[]>;
let cards: { taskId: string; change: HarnessTurnChange }[];
let bossState: "live" | "parked" | "gone";
let childFound: "yes" | "unreadable" | "deleted";
let clock: ReturnType<typeof handClock>;

const taskOf = (request: HarnessTurnRequest) => (request.cwd === boss.worktreePath ? "boss" : "child");
const worker = {
	piVersion: "1.7.0",
	models: async () => [{ provider: "fake", id: "fake-text", name: "Fake" }],
	abort: () => true,
	steer: (runId: string, steer: { text: string }) => {
		told[turns.boss.some(({ request }) => request.runId === runId) ? "boss" : "child"].push(steer.text);
		return true;
	},
	runTurn: async (request: HarnessTurnRequest, onEvent?: (event: unknown) => void, ...rest: unknown[]) => {
		const taskId = taskOf(request);
		told[taskId].push(request.prompt);
		let end = () => {};
		const released = new Promise<void>((resolve) => (end = resolve));
		turns[taskId].push({ request, ask: rest[4] as Turn["ask"], topic: rest[11] as Turn["topic"], end });
		await Promise.resolve();
		onEvent?.({ type: "agent_start" });
		await released;
		return { runId: request.runId, outcome: "settled", piVersion: "1.7.0" };
	},
};

const service = (over: Partial<ConversationDeps> = {}) => new HarnessConversations({
	dev3Home,
	harnessAccounts: async () => ({ accounts: [{ id: "acc-1", label: "Work", signedIn: true }], activeId: null }),
	defaultModel: () => ({ provider: "fake", id: "fake-text" }),
	saveAccount: async () => {},
	account: async (id) => ({ id, agentDir: `/accounts/${id}` }),
	worker: () => worker as unknown as HarnessAccountWorker,
	push: () => {},
	bundledPiVersion: () => "1.7.0",
	turnStatus: async (ids, change) => void cards.push({ taskId: ids.taskId, change }),
	reconcile: async () => {},
	liveTask: async ({ taskId }) => (taskId === boss.id ? boss : child),
	turnContext: async ({ taskId }) => (taskId === boss.id ? { topics: true, taskWatch: { call: async () => ({}) } } : {}) as never,
	hasTopics: (task) => task.id === boss.id,
	autonomy: () => ({ kinds: ["details", "course"], board: false }),
	coordinatorFor: async () => (bossState === "live" ? { coordinator: { projectId: project.id, taskId: boss.id, seq: 12, title: "Sale" }, task: { seq: 24, title: "Banner" } } : null),
	chatNow: async ({ taskId }) => (taskId === boss.id ? { project, task: boss, state: bossState } : childFound === "yes" ? { project, task: child, state: "live" } : null),
	chatDeleted: async () => childFound === "deleted",
	questionClock: clock.clock,
	...over,
});

const records = (task: typeof child, type: string) => readLedger(harnessTaskDataDir(dev3Home, project, task.id)).filter((record) => record.type === type);
const now = <T,>(items: readonly T[]): T => items[items.length - 1];
const open = async (conversations: HarnessConversations, task: typeof child) => (await conversations.conversation(project, task)).questions.open;
const askedCards = () => cards.filter(({ taskId, change }) => taskId === child.id && change.kind === "asked");

const childAsks = async (over: Partial<Extract<HarnessAskCall, { action: "ask" }>> = {}) => {
	const reply = await now(turns.child).ask({ action: "ask", toolCallId: "c1", question: "One file or two?", options: ["One", "Two"], recommended: 1, wait: false, ...over });
	if (!reply.ok) throw new Error(reply.error);
	return reply.questionId;
};
const answer = (value: TaskAnswer) => now(turns.boss).topic({ action: "answer-task", toolCallId: "t1", answer: value });
const own = (questionId: string, kinds: ("details" | "look")[] = ["details"]) => answer({ questionId, by: "own_decision", answers: ["Two"], lines: ["Two files"], why: "Smaller review", kinds });

/** Both chats work, the child started by its coordinator. */
async function working(over: Partial<ConversationDeps> = {}) {
	const conversations = service(over);
	conversations.enqueue(project, child, "Do the banner", { first: true });
	await conversations.send(project, boss, "Lead the sale: keep every pull request small");
	await vi.waitFor(() => expect([turns.child.length, turns.boss.length]).toEqual([1, 1]));
	return conversations;
}
const held = async (conversations: HarnessConversations, over = {}) => {
	const id = await childAsks(over);
	await vi.waitFor(() => expect(records(boss, "question-received")).toHaveLength(1));
	expect((await open(conversations, child))[0].coordinator).toMatchObject({ seq: 12 });
	return id;
};

beforeEach(() => {
	dev3Home = mkdtempSync(join(tmpdir(), "coordinated-questions-"));
	turns = { child: [], boss: [] };
	told = { child: [], boss: [] };
	cards = [];
	bossState = "live";
	childFound = "yes";
	// Behind the chat's own times: what the user wrote before a question stays before it.
	clock = handClock(new Date(Date.now() + MINUTE).toISOString());
	setOwnHarnessEnabled(true);
});

afterEach(() => {
	for (const turn of [...turns.child, ...turns.boss]) turn.end();
	setOwnHarnessEnabled(false);
});

describe("a child's question goes to its coordinator", () => {
	it("is settled by the coordinator inside its switches: the child hears whose word it is, the user is not asked", async () => {
		const conversations = await working();
		const id = await held(conversations);
		expect(now(told.boss)).toContain(`Question ${id}, P3`);
		expect(await own(id, ["look"])).toMatchObject({ ok: false, error: expect.stringContaining("the user decides look") });
		expect(await own(id)).toMatchObject({ ok: true });
		await vi.waitFor(() => expect(now(told.child)).toContain("It is not the user's word"));
		expect(now(told.child)).toMatch(/^\[dev3\] Your coordinator answered your question/);
		expect(askedCards()).toEqual([]);
		expect((await conversations.awayList(project, boss)).entries).toMatchObject([{ kind: "decided", decision: { question: "One file or two?", options: ["One", "Two"], chosen: 1, recommended: 1, task: { seq: 24, title: "Banner" } } }]);
		expect(await own(id)).toMatchObject({ ok: false });
		await expect(conversations.answer(project, child, id, { option: 0 })).resolves.toEqual({ answered: false });
	});

	it("answers from words the user wrote, and never from an old short yes", async () => {
		const conversations = await working();
		const id = await held(conversations);
		expect(await answer({ questionId: id, by: "user_words", answers: ["Two"], quote: "the sale" })).toMatchObject({ ok: false });
		expect(await answer({ questionId: id, by: "user_words", answers: ["Two"], quote: "split everything in halves" })).toMatchObject({ ok: false });
		expect(await answer({ questionId: id, by: "user_words", answers: ["Two"], quote: "keep every pull request small" })).toMatchObject({ ok: true });
		await vi.waitFor(() => expect(now(told.child)).toContain('from what the user already said: "keep every pull request small"'));
		expect((await conversations.awayList(project, boss)).entries).toEqual([]);
	});

	it.each(["late", "gone"] as const)("asks the user when the coordinator is %s, once, and it cannot decide after that", async (why) => {
		const conversations = await working();
		const id = await held(conversations);
		clock.advance(MINUTE);
		await vi.waitFor(async () => expect((await open(conversations, child))[0].coordinator).toBeDefined());
		if (why === "gone") bossState = "parked";
		for (let minute = 0; minute < 15; minute++) {
			await new Promise((resolve) => setTimeout(resolve, 5));
			clock.advance(MINUTE);
		}
		await vi.waitFor(() => expect(askedCards()).toHaveLength(1));
		expect(await open(conversations, child)).toMatchObject([{ id, passed: { why, seq: 12 } }]);
		expect(await own(id)).toMatchObject({ ok: false, error: expect.stringContaining("theirs now") });
		await expect(conversations.answer(project, child, id, { option: 0 })).resolves.toEqual({ answered: true });
		await vi.waitFor(() => expect(now(told.child)).toContain("The user answered your question"));
	});

	it("asks the user after a restart that outlived the coordinator's time", async () => {
		const id = await held(await working());
		const later = handClock(new Date(clock.clock.now() + 20 * MINUTE).toISOString());
		const next = service({ questionClock: later.clock });
		next.resumeHeldQuestions(project, child);
		await vi.waitFor(() => expect(records(child, "question-passed")).toMatchObject([{ id, why: "late" }]));
	});

	it("goes to the user through the coordinator's chat, and an answer on either card closes both", async () => {
		const conversations = await working();
		const put = async (id: string, question: string) => {
			const reply = await now(turns.boss).ask({ action: "ask", toolCallId: `b-${id}`, question, options: ["One", "Two"], wait: false, context: "The banner task asks.", task: 24, taskQuestionId: id });
			if (!reply.ok) throw new Error(reply.error);
			return reply.questionId;
		};
		const first = await held(conversations);
		const copy = await put(first, "Banner: one file or two?");
		expect(await own(first)).toMatchObject({ ok: false });
		await conversations.answer(project, boss, copy, { option: 1, text: "Only on staging, or why not?" });
		await vi.waitFor(() => expect(now(told.child)).toContain("The user answered this in the chat of your coordinator"));
		expect(now(told.child)).toContain("Two · “Only on staging, or why not?”");

		const second = await childAsks({ question: "Keep the old one?" });
		await vi.waitFor(() => expect(records(boss, "question-received")).toHaveLength(2));
		await put(second, "Keep the old banner?");
		await conversations.answer(project, child, second, { option: 0 });
		await vi.waitFor(async () => expect(await open(conversations, boss)).toEqual([]));
		expect(now(told.boss)).toContain("Keep the old banner?");
		expect(askedCards()).toEqual([]);
		expect(records(child, "question-answered")).toHaveLength(2);
	});

	it("joins a passed-on question to its task's one open topic, never under another task's number or board", async () => {
		const conversations = await working();
		const id = await held(conversations);
		const opened = await now(turns.boss).topic({ action: "manage", toolCallId: "m1", title: "Banner", task: 24, text: "Started.", next: "agent" });
		const banner = /d-[0-9a-f]{8}/.exec(opened.ok ? opened.text : "")?.[0] as string;
		const put = (toolCallId: string, question: string, over: { taskQuestionId?: string; task?: number } = {}) => now(turns.boss).ask({ action: "ask", toolCallId, question, options: ["One", "Two"], wait: false, context: "The banner task asks.", task: 24, ...over });
		const topicOf = async (reply: HarnessAskReply) => (await open(conversations, boss)).find((question) => reply.ok && question.id === reply.questionId)?.topicId;
		expect(await put("b1", "Banner: one file or two?", { taskQuestionId: id })).toMatchObject({ joined: banner });
		const [{ id: copy }] = await open(conversations, boss);
		expect(await put("b2", "Which day?")).toMatchObject({ joined: banner });
		// Passed on under another task's number: not into that task's one open topic.
		const second = await now(turns.boss).topic({ action: "manage", toolCallId: "m2", title: "Prices", task: 25, text: "Looking.", next: "agent" });
		const prices = /d-[0-9a-f]{8}/.exec(second.ok ? second.text : "")?.[0];
		expect(prices).toBeDefined();
		const font = await childAsks({ question: "Which font?" });
		await vi.waitFor(() => expect(records(boss, "question-received")).toHaveLength(2));
		const misnumbered = await put("b6", "Which font?", { taskQuestionId: font, task: 25 });
		expect(misnumbered).toMatchObject({ status: "pending" });
		expect([undefined, prices, banner]).not.toContain(await topicOf(misnumbered));
		// The same task number on another board: the question as if it came from there.
		const other = await childAsks({ question: "Keep the old one?" });
		await vi.waitFor(() => expect(records(boss, "question-received")).toHaveLength(3));
		const bossDir = harnessTaskDataDir(dev3Home, project, boss.id);
		const received = receivedQuestion(readLedger(bossDir), other)!;
		appendLedger(bossDir, { ...received, type: "question-received", at: new Date().toISOString(), from: { ...received.from, projectId: "p2" } });
		// The words of b1, still open, but another task's question: asked, not repeated.
		const passed = await put("b3", "Banner: one file or two?", { taskQuestionId: other });
		expect(passed).toMatchObject({ status: "pending" });
		expect(passed).not.toHaveProperty("repeated");
		expect([undefined, banner]).not.toContain(await topicOf(passed));
		expect(await put("b4", "Which color?")).toMatchObject({ joined: banner });
		await conversations.answer(project, boss, copy, { option: 1 });
		await vi.waitFor(() => expect(now(told.child)).toContain("The user answered this in the chat of your coordinator"));
		// Only the other board's question still waits with these words: asked, not repeated.
		expect(await put("b5", "Banner: one file or two?")).toMatchObject({ status: "pending", joined: banner });
	});

	it.each(["clear", "another task's question waits there", "the coordinator replied to them", "the coordinator is lost", "the task is deleted", "the topic had older talk"])("carries what the user typed beside the answer in the coordinator's topic to the task, or holds the answer while they are unclear: %s", async (how) => {
		const conversations = await working({ questionClock: { ...clock.clock, now: Date.now } });
		const id = await held(conversations);
		const items = [{ question: "Merge?", options: ["Yes", "No"] }, { question: "Tag?", options: ["Yes", "No"] }];
		const blocking = how === "another task's question waits there";
		// An action counts as older talk too.
		if (how === "the topic had older talk") await now(turns.boss).topic({ action: "manage", toolCallId: "m1", title: "Banner", task: 24, next: "user", userAction: { reason: "Stuck", where: "seq:24", todo: "Answer it" } });
		const asking = now(turns.boss).ask({ action: "ask", toolCallId: "b1", question: "Banner?", options: [], items, wait: blocking, context: "The banner task asks.", task: 24, taskQuestionId: id });
		await vi.waitFor(async () => expect(await open(conversations, boss)).toHaveLength(1));
		const [{ topicId, id: copy }] = await open(conversations, boss);
		if (!["clear", "the coordinator replied to them", "the topic had older talk"].includes(how)) appendLedger(harnessTaskDataDir(dev3Home, project, boss.id), { type: "question-asked", at: new Date().toISOString(), id: "q-other", toolCallId: "b2", question: "Tag it?", options: ["Yes"], topicId, from: { projectId: project.id, taskId: "another-task", questionId: "q-theirs", seq: 25, title: "Prices" } });
		// Typed in the very millisecond of the asking, it would count as older talk.
		await new Promise((resolve) => setTimeout(resolve, 5));
		await conversations.discussionMessage(project, boss, { discussionId: topicId!, text: "Only on staging", messageId: crypto.randomUUID() });
		if (how === "the coordinator replied to them") appendLedger(harnessTaskDataDir(dev3Home, project, boss.id), { type: "topic-post", at: new Date().toISOString(), id: topicId!, runId: "r", toolCallId: "b3", text: "Staging is ready" });
		await conversations.answer(project, boss, copy, { picks: [{ options: [0] }, { options: [1] }] });
		const picks = "1. Merge?\n   → Yes\n2. Tag?\n   → No";
		if (how !== "clear") {
			// Said wherever the coordinator reads the answer: in the call that waits for it, or in the message that brings it.
			if (blocking) expect(await asking).toMatchObject({ status: "answered", heldFor: id });
			else await vi.waitFor(() => expect(told.boss.join("\n")).toContain(`has NOT got this answer to its question ${id}`));
			// Held while the coordinator has its time; after that the user is asked again, below.
			clock.advance(10 * MINUTE);
			// Nor does another dev3 that looks at it anew.
			service().resumeHeldQuestions(project, child);
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(told.child.join("\n")).not.toContain("Merge?");
			expect(await open(conversations, child)).toMatchObject([{ id }]);
			if (how === "the coordinator is lost") {
				bossState = "gone";
				service().resumeHeldQuestions(project, child);
				await vi.waitFor(() => expect(records(child, "question-passed")).toMatchObject([{ id, why: "gone" }]));
				return expect(told.child.join("\n")).not.toContain("Merge?");
			}
			// A later run is told while the answer is owed. The waiting call's result counts as told only once pi stored it.
			const noted = () => turnQuestions(readLedger(harnessTaskDataDir(dev3Home, project, boss.id)), {}).note?.held;
			if (!blocking) expect(noted()).toEqual([{ id, question: "Banner?", topicId }]);
			if (how === "the task is deleted") {
				childFound = "unreadable";
				service().resumeHeldQuestions(project, child);
				await new Promise((resolve) => setTimeout(resolve, 20));
				for (childFound of ["unreadable", "deleted"] as const) {
					expect(noted()).toHaveLength(1);
					expect(await answer({ questionId: id, by: "user_answer", conditions: [] })).toMatchObject({ ok: false });
				}
				expect(noted()).toBeUndefined();
				// Open again after all, it is the user's to answer on its own card, never by the bare answer.
				childFound = "yes";
				service().resumeHeldQuestions(project, child);
				await vi.waitFor(() => expect(records(child, "question-passed")).toMatchObject([{ id, why: "returned" }]));
				return expect(told.child.join("\n")).not.toContain("Merge?");
			}
			expect(await answer({ questionId: id, by: "user_answer", conditions: ["Only in production"] })).toMatchObject({ ok: false });
			const later = how === "the coordinator replied to them" ? ["Not before Friday"] : [];
			await new Promise((resolve) => setTimeout(resolve, 5));
			for (const text of later) await conversations.discussionMessage(project, boss, { discussionId: topicId!, text, messageId: crypto.randomUUID() });
			expect(await answer({ questionId: id, by: "user_answer", conditions: ["only on staging", ...later] })).toMatchObject({ ok: true });
			expect(noted()).toBeUndefined();
			await vi.waitFor(() => expect(now(told.child)).toContain(picks));
			// A change of mind is not one more condition of the old answer.
			for (const text of later) expect(now(told.child)).toMatch(new RegExp(`AFTER the answer below[^]*“${text}”[^]*Their earlier answer:\\n1\\. Merge`));
		}
		await vi.waitFor(() => expect(now(told.child)).toContain(picks));
		expect(now(told.child)).toContain("“Only on staging”");
		expect(now(told.child)).toContain('asked as: "Banner?"');
	});

	it("comes back to the user with their earlier answer when the coordinator never hands it over, and one press sends it on", async () => {
		const conversations = await working();
		const id = await held(conversations);
		await now(turns.boss).ask({ action: "ask", toolCallId: "b1", question: "Merge the banner?", options: ["Yes", "No"], wait: false, context: "The banner task asks.", task: 24, taskQuestionId: id });
		const [{ topicId, id: copy }] = await open(conversations, boss);
		const dir = harnessTaskDataDir(dev3Home, project, boss.id);
		const typed = (text: string) => appendLedger(dir, { type: "discussion-message", at: new Date(clock.clock.now()).toISOString(), id: topicId!, text, notice: crypto.randomUUID() });
		typed("Only on staging");
		appendLedger(dir, { type: "topic-post", at: new Date(clock.clock.now()).toISOString(), id: topicId!, runId: "r", toolCallId: "b3", text: "Staging is ready" });
		await conversations.answer(project, boss, copy, { option: 0 });
		now(turns.boss).end();
		clock.advance(MINUTE);
		typed("Not before Friday");
		const checked = async (minutes: number) => {
			for (let minute = 0; minute < minutes; minute++) {
				clock.advance(MINUTE);
				await new Promise((resolve) => setTimeout(resolve, 5));
			}
		};
		await checked(5);
		expect(askedCards()).toEqual([]);
		await checked(15);
		expect(askedCards()).toHaveLength(1);
		expect(await open(conversations, child)).toMatchObject([{ id, passed: { why: "late", earlier: { answer: "Yes", asked: "Merge the banner?", before: ["Only on staging"], after: ["Not before Friday"] } } }]);
		// Nothing reached the task by itself, and the coordinator owes nothing any more.
		expect(told.child.join("\n")).not.toContain("Yes");
		expect(turnQuestions(readLedger(dir), {}).note?.held).toBeUndefined();
		await conversations.answer(project, child, id, { earlier: true, text: "Go" });
		await vi.waitFor(() => expect(now(told.child)).toMatch(/“Not before Friday”[^]*Yes[^]*“Only on staging”[^]*asked as: "Merge the banner\?"[^]*“Go”/));
	});

	it("goes to the user at once when it is reserved, urgent, about pictures, or they lead the task themselves", async () => {
		const conversations = await working();
		for (const over of [{ onlyUser: true as const, toolCallId: "a" }, { toolCallId: "b", priority: "P0" as const, waits: "Orders fail" }]) await childAsks({ question: JSON.stringify(over), ...over });
		await conversations.steer(project, child, "I take this one");
		await childAsks({ question: "After my message" });
		expect(askedCards()).toHaveLength(3);
		conversations.enqueue(project, child, "Back to the plan", { origin: { kind: "agent-message", from: { kind: "task", ref: "<seq:12>", role: "coordinator" }, body: "Back to the plan" } });
		await childAsks({ question: "After the coordinator's" });
		await vi.waitFor(() => expect(records(boss, "question-received")).toHaveLength(1));
		expect(askedCards()).toHaveLength(3);
	});
});
