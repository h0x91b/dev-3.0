import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { QuestionEvent } from "../../shared/attention-report";
import { countOwnDecision, countPassage, countQuestion, countUserMessage, takeAttentionEvents } from "../attention-counts";
import { dayOf } from "../failure-counts";
import { QuestionDesk } from "../harness/question-desk";
import { questionEvent } from "../harness/question-tally";
import { readLedger } from "../harness/ledger";

const project = { id: "p-SECRET", name: "SECRET", path: "/SECRET" };
const boss = { id: "boss-SECRET", title: "SECRET", status: "in-progress", taskType: "coordinator" };
const child = { id: "child-SECRET", title: "SECRET", status: "in-progress", origin: { kind: "task", projectId: project.id, taskId: boss.id } };
vi.mock("../data", () => ({
	getProject: async () => project,
	getTask: async (_: unknown, id: string) => [boss, child].find((task) => task.id === id),
	loadProjects: async () => [project],
	loadVirtualProjects: async () => [],
	loadTasks: async () => [boss, child],
}));

let home: string;
const dir = () => join(home, "attention-counts");
const lines = () => (existsSync(dir()) ? readdirSync(dir()).flatMap((file) => readFileSync(join(dir(), file), "utf8").trim().split("\n")) : []);
const counted = (n: number) => vi.waitFor(() => expect(lines()).toHaveLength(n));

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "dev3-attention-"));
	vi.stubEnv("DEV3_HOME", home);
	vi.stubEnv("DEV3_TELEMETRY", "on");
	vi.stubEnv("DO_NOT_TRACK", "");
});
afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(home, { recursive: true, force: true });
});

/** A sheet and a plain question, asked and answered through the real desk an hour later. */
function answeredSheet(): QuestionEvent[] {
	let now = Date.parse("2026-12-27T10:00:00Z");
	const desk = new QuestionDesk({ clock: { now: () => now, schedule: () => () => {} } });
	const chat = { key: "c", dir: mkdtempSync(join(home, "chat-")), expired: () => {}, changed: () => {} };
	const items = [
		{ question: "SECRET one", options: ["SECRET a", "SECRET b"], recommended: "SECRET a" },
		{ question: "SECRET two", options: ["SECRET a", "SECRET b"], recommended: "SECRET a" },
		{ question: "SECRET three", options: ["SECRET a"], recommended: "SECRET a" },
		{ question: "SECRET four", options: ["SECRET a"] },
	];
	const { id } = desk.ask(chat, "r", { action: "ask", toolCallId: "t", question: "SECRET", options: [], wait: false, items, priority: "P2", waits: "SECRET release" });
	const asked = questionEvent(readLedger(chat.dir), id!)!;
	now += 3_600_000;
	desk.answer(chat, id!, { picks: [{ options: [0] }, { options: [1] }, { options: [], text: "SECRET words" }, { options: [0] }] });
	return [asked, questionEvent(readLedger(chat.dir), id!)!];
}

it("sends a finished day once, as fixed words and buckets, whatever the questions said and the file holds", async () => {
	const ids = { projectId: project.id, taskId: child.id };
	const events = answeredSheet();
	// One by one: vitest lets concurrent imports of a mocked module past the mock.
	for (const [n, event] of events.entries()) {
		countQuestion(ids, event);
		await counted(n + 1);
	}
	countUserMessage(boss as never, "dev3");
	countUserMessage(boss as never, "dev3");
	await counted(4);
	countUserMessage(child as never, "terminal");
	await counted(5);
	countOwnDecision("decided_for_you");
	countOwnDecision("undo_asked");
	countPassage("discussion");
	countPassage("chat", 4);
	await counted(9);
	expect(await takeAttentionEvents()).toEqual([]);

	const yesterday = join(dir(), `${dayOf(new Date(), 1)}.jsonl`);
	renameSync(join(dir(), `${dayOf(new Date())}.jsonl`), yesterday);
	appendFileSync(yesterday, `{"v":"1.2.3","n":{"SECRET|coordinator":3,"dismissed|independent":1234}}\n{"v":"1.2.3","n":{"ans`);
	const [first, second] = await Promise.all([takeAttentionEvents(), takeAttentionEvents()]);
	const sent = [...first, ...second];
	expect(sent.map(({ name, properties }) => [name, properties.source])).toEqual([["attention_day", undefined], ["attention_questions_day", "coordinated"], ["attention_questions_day", "independent"]]);
	expect(sent[0].properties).toEqual({
		coordinator: "active", questions: "1", decisions: "4-6", most_open_at_once: "1", messages: "2-3", discussions_started: "1", chat_comments: "4-6",
		decided_for_you: "1", undo_asked: "1", autonomy_details: true, autonomy_course: true, autonomy_look: false, autonomy_behaviour: false,
		messages_coordinator: "2-3", messages_coordinated: "1", messages_independent: "0", coordinator_message_share: "51-75%", terminal_message_share: "26-50%",
	});
	// By the priority the agent gave; a day file of a dev3 from before there were any still counts.
	expect(sent.slice(1).map(({ properties }) => properties.priority)).toEqual(["P2", "none"]);
	expect(sent[1].properties).toMatchObject({ answered: "1", waited_30m_4h: "1", chose_recommended: "1", chose_other_option: "1", chose_own_words: "1", chose_no_recommendation: "1" });
	expect(sent[2].properties.dismissed).toBe("51+");
	expect(JSON.stringify(sent)).not.toMatch(/SECRET|1234/);
});

it("counts nothing while telemetry is off, and drops the days it kept", async () => {
	mkdirSync(dir());
	appendFileSync(join(dir(), `${dayOf(new Date(), 1)}.jsonl`), '{"v":"1.2.3","n":{"message|coordinator|dev3":1}}\n');
	vi.stubEnv("DO_NOT_TRACK", "1");
	countUserMessage(boss as never, "dev3");
	countOwnDecision("decided_for_you");
	countPassage("discussion");
	await new Promise((resolve) => setTimeout(resolve, 20));
	expect(lines()).toHaveLength(1);
	expect(await takeAttentionEvents()).toEqual([]);
	expect(lines()).toEqual([]);
});
