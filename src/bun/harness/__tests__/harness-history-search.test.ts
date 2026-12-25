import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HistorySearchEngine } from "../history-search-engine";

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

	it("leaves out thinking, tool calls, tool output and hidden prompts", async () => {
		agent("a", [{ type: "thinking", thinking: "needle" }, { type: "toolCall", id: "t", name: "bash", arguments: { command: "needle" } }]);
		entry("r", { message: { role: "toolResult", toolCallId: "t", toolName: "bash", content: [{ type: "text", text: "needle" }] } });
		entry("h", { type: "custom_message", customType: "dev3-crash-continuation", content: "needle" });
		user("s", '<skill name="qa" location="/secret/needle">\nneedle\n</skill>\n\ncheck it');
		expect(await ids("needle")).toEqual([]);
	});

	it("never reads another session of the task", async () => {
		writeFileSync(join(dir, "2026-01-02T00-00-00-000Z_dev3-task-1.jsonl"), `${JSON.stringify({ type: "message", id: "x", parentId: null, timestamp: at(1), message: { role: "user", content: "needle" } })}\n`);
		user("a", "nothing here");
		expect(await ids("needle")).toEqual([]);
		expect((await search("needle", { session: "dev3-task-1" })).total).toBe(1);
	});
});
