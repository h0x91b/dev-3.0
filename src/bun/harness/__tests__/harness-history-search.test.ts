import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HistorySearchEngine } from "../history-search-engine";
import { INBOX_LOG_FILE, inboxTextHash } from "../inbox";
import { LEDGER_FILE } from "../ledger";
import { composePrompt } from "../prompt-pastes";

const SESSION = "dev3-task";
let dir: string;
let parent: string | null;
let clock: number;
const file = () => join(dir, `2026-01-01T00-00-00-000Z_${SESSION}.jsonl`);
const at = (tick: number) => new Date(Date.parse("2026-01-01T00:00:00Z") + tick * 60_000).toISOString();

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "dev3-history-search-"));
	parent = null;
	clock = 0;
	writeFileSync(file(), `${JSON.stringify({ type: "session", version: 3, id: SESSION, timestamp: at(0), cwd: "/x" })}\n`);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function entry(id: string, fields: object, under = parent): void {
	appendFileSync(file(), `${JSON.stringify({ type: "message", id, parentId: under, timestamp: at(++clock), ...fields })}\n`);
	parent = id;
}
const user = (id: string, text: string, under = parent) => entry(id, { message: { role: "user", content: [{ type: "text", text }] } }, under);
const agent = (id: string, content: unknown) => entry(id, { message: { role: "assistant", content, stopReason: "stop" } });
const say = (id: string, text: string) => agent(id, [{ type: "text", text }]);

const engine = (budget?: number) => new HistorySearchEngine(budget);
const search = async (query: string, options: { start?: number; limit?: number; on?: HistorySearchEngine; session?: string } = {}) => {
	const result = await (options.on ?? engine()).search({ view: "v", dir, sessionId: options.session ?? SESSION, query, start: options.start, limit: options.limit });
	if (result.status !== "ok") throw new Error(result.status);
	return result;
};
const ids = async (query: string, on?: HistorySearchEngine) => (await search(query, { on })).hits.map((hit) => hit.entryId);

describe("chat history search", () => {
	it("finds Russian text whatever its case", async () => {
		user("a", "Запусти СБОРКУ проекта");
		say("b", "Сборка прошла");
		expect(await ids("сборк")).toEqual(["a", "b"]);
	});

	it("matches composed and decomposed letters alike", async () => {
		user("a", "ма\u0438\u0306 и ёж".normalize("NFD"));
		expect(await ids("май")).toEqual(["a"]);
	});

	it("never finds the hidden line that names an answer's profile topics", async () => {
		say("a", "The queue keeps the order.\n\n<!-- dev3-topics: Backend -->");
		expect(await ids("backend")).toEqual([]);
		expect(await ids("dev3-topics")).toEqual([]);
		expect((await search("order")).hits[0].after).toBe(".");
	});

	it("takes regular expression characters literally", async () => {
		user("a", "what is a.b(c)*?");
		user("b", "what is axb");
		expect(await ids("a.b(c)*?")).toEqual(["a"]);
	});

	it("finds words split by a line break or Markdown emphasis", async () => {
		say("a", "The **deep\n  history** search");
		expect(await ids("deep history search")).toEqual(["a"]);
	});

	it("finds the oldest of many messages", async () => {
		user("first", "синхрофазотрон");
		for (let index = 0; index < 400; index++) say(`m${index}`, "filler");
		expect(await ids("Синхрофазотрон")).toEqual(["first"]);
	});

	it("keeps messages from before a compaction and inside a folded topic", async () => {
		user("a", "before the compaction");
		entry("c", { type: "compaction", summary: "summary compaction text", tokensBefore: 10 });
		user("b", "after");
		expect(await ids("compaction")).toEqual(["a"]);
	});

	it("leaves out thinking, tool calls, tool output and hidden prompts", async () => {
		agent("a", [{ type: "thinking", thinking: "needle" }, { type: "toolCall", id: "t", name: "bash", arguments: { command: "needle" } }]);
		entry("r", { message: { role: "toolResult", toolCallId: "t", toolName: "bash", content: [{ type: "text", text: "needle" }] } });
		entry("h", { type: "custom_message", customType: "dev3-crash-continuation", content: "needle" });
		user("s", '<skill name="qa" location="/secret/needle">\nneedle\n</skill>\n\ncheck it');
		expect(await ids("needle")).toEqual([]);
	});

	it("finds a skill command as the user sees it", async () => {
		user("s", '<skill name="qa" location="/secret">\nhidden\n</skill>\n\ncheck it');
		expect(await ids("/skill:qa check")).toEqual(["s"]);
	});

	it("finds the agent's question and its options", async () => {
		agent("a", [{ type: "toolCall", id: "q", name: "ask_user", arguments: { question: "Which база?", options: ["Postgres"] } }]);
		expect(await ids("postgres")).toEqual(["a"]);
	});

	it("finds a decision sheet's items and their options", async () => {
		agent("a", [{ type: "toolCall", id: "q", name: "ask_user", arguments: { question: "Findings", items: [{ question: "Fix the race?", options: ["Later"] }, null, { question: 7 }] } }]);
		expect(await ids("race")).toEqual(["a"]);
		expect(await ids("later")).toEqual(["a"]);
	});

	const ask = () => agent("a", [{ type: "toolCall", id: "q", name: "ask_user", arguments: { question: "Which database?" } }]);
	const answer = (status: string, text: string) => entry("r", { message: { role: "toolResult", toolCallId: "q", toolName: "ask_user", content: [{ type: "text", text }], details: { questionId: "q-1", status } } });

	it("finds an answer the agent waited for, and shows it on the question's card", async () => {
		ask();
		answer("answered", "The user answered question q-1:\n\nTake needle\n\nplease");
		expect((await search("needle")).hits).toMatchObject([{ entryId: "a", speaker: "you", matches: 1 }]);
		expect(await ids("q-1")).toEqual([]);
	});

	it("reads such an answer again when the index has no room for its text", async () => {
		ask();
		answer("answered", "The user answered question q-1:\n\nneedle");
		expect(await ids("needle", engine(0))).toEqual(["a"]);
	});

	it("leaves out what dev3 tells the agent about a question nobody answered", async () => {
		ask();
		answer("timeout", "Unanswered timeout:\n\nneedle");
		expect(await ids("needle")).toEqual([]);
	});

	it.each([["answered", ["n"]], ["timeout", []]])("reads the user's own words from a delivered notice: %s", async (event, found) => {
		const text = '[dev3] The user answered your question q-1 "Which wrapper?":\n\nTake needle';
		writeFileSync(join(dir, INBOX_LOG_FILE), `${JSON.stringify({ id: "in", chars: text.length, sha256: inboxTextHash(text), question: { kind: "question", id: "q-1", event, question: "Which wrapper?", answer: "Take needle" } })}\n`);
		writeFileSync(join(dir, LEDGER_FILE), `${JSON.stringify({ type: "run-start", runId: "r", at: at(1), pid: 1, instance: "i", inbox: ["in"] })}\n`);
		user("n", text);
		expect(await ids("needle")).toEqual(found);
		expect(await ids("wrapper")).toEqual([]);
	});

	it("leaves out a discussion's message, which shows beside its reply", async () => {
		const text = "[dev3] Discussion d-1\n\nneedle";
		writeFileSync(join(dir, INBOX_LOG_FILE), `${JSON.stringify({ id: "in", chars: text.length, sha256: inboxTextHash(text), discussion: { kind: "discussion", id: "d-1", messageId: "m", entryId: "a", quote: "needle", text: "needle" } })}\n`);
		writeFileSync(join(dir, LEDGER_FILE), `${JSON.stringify({ type: "run-start", runId: "r", at: at(1), pid: 1, instance: "i", inbox: ["in"] })}\n`);
		user("n", text);
		expect(await ids("needle")).toEqual([]);
	});

	it("leaves out a branch the user edited away", async () => {
		user("root", "start");
		user("old", "needle in the old wording", "root");
		user("new", "needle in the new wording", "root");
		expect(await ids("needle")).toEqual(["new"]);
	});

	it("never reads another session of the task", async () => {
		writeFileSync(join(dir, "2026-01-02T00-00-00-000Z_dev3-task-1.jsonl"), `${JSON.stringify({ type: "message", id: "x", parentId: null, timestamp: at(1), message: { role: "user", content: "needle" } })}\n`);
		user("a", "nothing here");
		expect(await ids("needle")).toEqual([]);
		expect((await search("needle", { session: "dev3-task-1" })).total).toBe(1);
	});

	it("answers an unknown session with no hits", async () => {
		expect((await search("x", { session: "dev3-other" })).total).toBe(0);
	});

	it("skips a torn last line and reads it once whole", async () => {
		const on = engine();
		user("a", "needle one");
		const line = JSON.stringify({ type: "message", id: "b", parentId: "a", timestamp: at(9), message: { role: "user", content: "needle two" } });
		appendFileSync(file(), line.slice(0, 40));
		expect(await ids("needle", on)).toEqual(["a"]);
		appendFileSync(file(), `${line.slice(40)}\n`);
		expect(await ids("needle", on)).toEqual(["a", "b"]);
	});

	it("reads the file again when it was rewritten in place", async () => {
		const on = engine();
		user("a", "needle");
		expect(await ids("needle", on)).toEqual(["a"]);
		writeFileSync(file(), `${JSON.stringify({ type: "message", id: "z", parentId: null, timestamp: at(1), message: { role: "user", content: `rewritten ${"needle ".repeat(80)}` } })}\n`);
		expect(await ids("needle", on)).toEqual(["z"]);
	});

	it("pages every hit by rank from the oldest, the newest page first", async () => {
		for (let index = 0; index < 120; index++) user(`m${index}`, `needle ${index}`);
		const newest = await search("needle");
		expect([newest.total, newest.start, newest.hits.slice(-1)[0]?.entryId]).toEqual([120, 70, "m119"]);
		const oldest = await search("needle", { start: 0, limit: 30 });
		expect(oldest.hits.map((hit) => hit.rank)).toEqual(Array.from({ length: 30 }, (_, index) => index));
		expect((await search("needle", { start: 500 })).hits).toEqual([]);
	});

	it("keeps ranks when a message is added", async () => {
		const on = engine();
		user("a", "needle");
		await search("needle", { on });
		user("b", "needle");
		expect((await search("needle", { on })).hits.map((hit) => [hit.entryId, hit.rank])).toEqual([["a", 0], ["b", 1]]);
	});

	it("finds text past its memory budget by reading it back", async () => {
		const on = engine(10);
		user("a", "a long message with a needle");
		say("b", "another long message with a needle");
		expect(await ids("needle", on)).toEqual(["a", "b"]);
		expect(await ids("another", on)).toEqual(["b"]);
	});

	it("gives a one-line snippet around the first match and counts them all", async () => {
		say("a", `${"lead ".repeat(40)}\nthe Needle\n\nand needle ${"tail ".repeat(80)}`);
		const [hit] = (await search("needle")).hits;
		expect(hit).toMatchObject({ match: "Needle", matches: 2, speaker: "agent" });
		expect(hit.before).toMatch(/^….*the $/);
		expect(hit.after.length).toBeLessThan(170);
	});

	it("reads another agent's message without its envelope", async () => {
		const text = "<dev3-ai-message>\n<reply-with>secret command</reply-with>\n<message>\nship the needle\n</message>\n</dev3-ai-message>";
		writeFileSync(join(dir, INBOX_LOG_FILE), `${JSON.stringify({ id: "in", chars: text.length, sha256: inboxTextHash(text), origin: { kind: "agent-message", from: { kind: "task", ref: "<seq:7>" }, body: "ship the needle" } })}\n`);
		writeFileSync(join(dir, LEDGER_FILE), `${JSON.stringify({ type: "run-start", runId: "r", at: at(1), pid: 1, instance: "i", inbox: ["in"] })}\n`);
		user("a", text);
		expect((await search("needle")).hits).toMatchObject([{ entryId: "a", speaker: "traffic", from: "<seq:7>" }]);
		expect(await ids("secret command")).toEqual([]);
	});

	it("says a match sits in pasted text", async () => {
		const { prompt, pieces } = composePrompt("look", ["line\nneedle"]);
		writeFileSync(join(dir, LEDGER_FILE), `${JSON.stringify({ type: "run-start", runId: "r", at: at(1), pid: 1, instance: "i", prompt: pieces })}\n`);
		user("a", prompt);
		expect((await search("needle")).hits).toMatchObject([{ entryId: "a", pasted: true }]);
	});

	it("drops a query its own view replaced, and only that one", async () => {
		user("a", "needle thread");
		const on = engine();
		const job = (view: string, query: string) => on.search({ view, dir, sessionId: SESSION, query });
		const results = await Promise.all([job("one", "needle"), job("two", "needle"), job("one", "thread")]);
		expect(results.map((result) => result.status)).toEqual(["superseded", "ok", "ok"]);
	});

	it("drops a cancelled query and answers the next", async () => {
		user("a", "needle");
		const on = engine();
		const dropped = on.search({ view: "v", dir, sessionId: SESSION, query: "needle" });
		on.cancel("v");
		expect((await dropped).status).toBe("superseded");
		expect(await ids("needle", on)).toEqual(["a"]);
	});
});
