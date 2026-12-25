import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { searchConversations as runSearch, type EngineTask, type SearchConversationsParams } from "../conversation-search";
import { claudeEncodePath, reconstructWorktreePath } from "../../shared/conversation-search-core";
import { harnessTaskDataDir } from "../../shared/project-storage";
import { discussionText } from "../harness/discussions";
import { appendLedger } from "../harness/ledger";

const PROJECT = { path: "/test-proj" };
const searchConversations = (params: SearchConversationsParams) => runSearch(params).matches;
const wtPath = (taskId: string) => reconstructWorktreePath(dev3Home, PROJECT, { id: taskId });

let home: string;
let dev3Home: string;

function seedTranscript(taskId: string, lines: string[]): void {
	const wt = wtPath(taskId);
	const dir = join(home, ".claude", "projects", claudeEncodePath(wt));
	mkdirSync(dir, { recursive: true });
	const jsonl = lines
		.map((text) => JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } }))
		.join("\n");
	writeFileSync(join(dir, "session.jsonl"), jsonl + "\n");
}

function task(id: string, over: Partial<EngineTask> = {}): EngineTask {
	return { id, title: id, description: "", status: "completed", groupId: null, agentId: "builtin-claude", ...over };
}

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "convsearch-"));
	dev3Home = join(home, ".dev3.0");
});

afterEach(() => {
	rmSync(home, { recursive: true, force: true });
});

describe("searchConversations", () => {
	it("finds a matching terminal task and returns a snippet", () => {
		const tasks = [task("aaaaaaaa-1"), task("bbbbbbbb-2")];
		seedTranscript("aaaaaaaa-1", ["We fixed the websocket reconnect loop in the transport layer."]);
		seedTranscript("bbbbbbbb-2", ["Unrelated work about CSS tokens."]);

		const results = searchConversations({
			query: "websocket reconnect",
			tasks,
			project: PROJECT,
			currentTaskId: null,
			currentGroupId: null,
			home,
			dev3Home,
		});

		expect(results).toHaveLength(1);
		expect(results[0].taskId).toBe("aaaaaaaa-1");
		expect(results[0].snippets[0]).toContain("websocket");
		expect(results[0].transcriptPaths).toHaveLength(1);
		// An empty query returns nothing.
		expect(searchConversations({ query: "   ", tasks, project: PROJECT, currentTaskId: null, currentGroupId: null, home, dev3Home })).toEqual([]);
	});

	it("excludes the current task and all same-group siblings, and respects the limit", () => {
		const tasks = [
			task("self0000-x", { groupId: "grp" }),
			task("sibl0000-y", { groupId: "grp" }),
			task("othr0000-z", { groupId: null }),
		];
		// All three strongly match — only the non-sibling should survive.
		seedTranscript("self0000-x", ["websocket websocket websocket"]);
		seedTranscript("sibl0000-y", ["websocket websocket websocket"]);
		seedTranscript("othr0000-z", ["websocket websocket"]);

		const results = searchConversations({
			query: "websocket",
			tasks,
			project: PROJECT,
			currentTaskId: "self0000-x",
			currentGroupId: "grp",
			home,
			dev3Home,
		});

		expect(results.map((r) => r.taskId)).toEqual(["othr0000-z"]);

		// The limit is respected (highest score first).
		const limited = searchConversations({
			query: "websocket",
			tasks,
			project: PROJECT,
			currentTaskId: null,
			currentGroupId: null,
			limit: 2,
			home,
			dev3Home,
		});
		expect(limited.map((r) => r.taskId)).toHaveLength(2);
		expect(limited[0].taskId).not.toBe("othr0000-z");
	});

	it("does not find a discussion the user removed, before its text is erased", () => {
		const id = "dev3task-b";
		const folder = harnessTaskDataDir(dev3Home, PROJECT, id);
		mkdirSync(folder, { recursive: true });
		const at = "2026-12-24T10:00:00.000Z";
		const anchor = { entryId: "a1", quote: "pelican timeout", before: "", after: "", nth: 0 };
		const opened = { type: "discussion-opened", at, id: "d-1", anchor, anchorAt: at, text: "why pelican", notice: "n1" } as const;
		const text = discussionText({ id: "d-1", anchor, messages: [{ id: "n1", at, from: "user", text: "why pelican" }] }, 0);
		writeFileSync(join(folder, `2026-12-24T10-00-00-000Z_dev3-${id}.jsonl`), `${JSON.stringify({ type: "message", message: { role: "user", content: [{ type: "text", text }] } })}\n`);
		appendLedger(folder, opened);
		const search = () => searchConversations({ query: "pelican", tasks: [task(id, { agentId: "builtin-dev3" })], project: PROJECT, currentTaskId: null, currentGroupId: null, home, dev3Home });
		expect(search()).toHaveLength(1);
		appendLedger(folder, { type: "discussion-removed", at, id: "d-1" });
		expect(search()).toEqual([]);
	});

	it("finds a Russian query in transcripts stored as text or as \\u escapes, and in notes", () => {
		seedTranscript("text0000-a", ["Починил Поиск по разговорам"]);
		seedTranscript("escd0000-b", ["Ускорил Поиск по заметкам"]);
		const escaped = join(home, ".claude", "projects", claudeEncodePath(wtPath("escd0000-b")), "session.jsonl");
		const ascii = readFileSync(escaped, "utf-8").replace(/[^\x00-\x7f]/g, (char) => `\\u${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`);
		writeFileSync(escaped, ascii);
		expect(ascii).toContain("\\u041F");
		const tasks = [task("text0000-a"), task("escd0000-b"), task("note0000-c", { notes: ["ПОИСК ускорен"] }), task("none0000-d", { notes: ["поисковик"] })];

		const results = searchConversations({ query: "поиск", tasks, project: PROJECT, currentTaskId: null, currentGroupId: null, home, dev3Home });

		expect(results.map((r) => r.taskId).sort()).toEqual(["escd0000-b", "note0000-c", "text0000-a"]);
		expect(results.find((r) => r.taskId === "escd0000-b")?.snippets[0]).toContain("Поиск");
	});

	it("finds other forms of a Russian word and ё as е, the form in the query first", () => {
		seedTranscript("form0000-a", ["Починил поиска индекс"]);
		seedTranscript("same0000-b", ["Починил поиском индекс"]);
		seedTranscript("else0000-c", ["Удалил поисковик, отчёт готов"]);
		const tasks = [task("form0000-a"), task("same0000-b"), task("else0000-c")];
		const search = (query: string) => searchConversations({ query, tasks, project: PROJECT, currentTaskId: null, currentGroupId: null, home, dev3Home });

		expect(search("поиском").map((r) => r.taskId)).toEqual(["same0000-b", "form0000-a"]);
		expect(search("отчеты").map((r) => r.taskId)).toEqual(["else0000-c"]);
	});

	describe("on a large store", () => {
		const base = () => ({ project: PROJECT, currentTaskId: null, currentGroupId: null, home, dev3Home });
		const transcriptOf = (id: string) => join(home, ".claude", "projects", claudeEncodePath(wtPath(id)), "session.jsonl");
		const touch = (path: string, seconds: number) => utimesSync(path, seconds, seconds);

		it("reads a store that several accounts link to only once", () => {
			seedTranscript("link0000-a", ["the zebra handshake"]);
			for (const account of ["one", "two"]) {
				const dir = join(dev3Home, "agent-accounts", "claude", account);
				mkdirSync(dir, { recursive: true });
				symlinkSync(join(home, ".claude", "projects"), join(dir, "projects"), "junction");
			}
			const [found] = searchConversations({ ...base(), query: "zebra", tasks: [task("link0000-a")] });
			expect(found.bodyMatches).toBe(1);
			expect(found.transcriptPaths).toHaveLength(1);
		});

		it("reads a dump in place of its transcript until the transcript changes", () => {
			const id = "swap0000-a";
			seedTranscript(id, ["pelican and later ostrich"]);
			const dir = join(wtPath(id), "..", "conversations");
			mkdirSync(dir, { recursive: true });
			const dump = join(dir, "claude-session.json");
			writeFileSync(dump, JSON.stringify({ sourcePath: transcriptOf(id), turns: [{ events: [{ kind: "message", text: "pelican" }] }] }, null, 2));
			touch(transcriptOf(id), 1_000);
			touch(dump, 1_000);
			const search = (query: string) => searchConversations({ ...base(), query, tasks: [task(id)] });

			expect(search("ostrich")).toEqual([]);
			expect(search("pelican")[0].bodyMatches).toBe(1);
			// The full transcript is what a reader is pointed to.
			expect(search("pelican")[0].transcriptPaths[0]).toContain("session.jsonl");

			touch(transcriptOf(id), 2_000);
			expect(search("ostrich")).toHaveLength(1);
			expect(search("pelican")[0].bodyMatches).toBe(1);
		});

		it("reads the newest conversations first and says what the budget left out", () => {
			const ids = ["old00000-a", "new00000-b", "mid00000-c"];
			for (const [i, id] of ids.entries()) {
				seedTranscript(id, ["zebra"]);
				touch(transcriptOf(id), [1_000, 3_000, 2_000][i]);
			}
			const tasks = [...ids.map((id) => task(id)), task("note0000-d", { notes: ["zebra note"] })];
			let now = 0;
			const result = runSearch({ ...base(), query: "zebra", tasks, budgetMs: 2, clock: () => now++ });

			expect(result).toMatchObject({ searchedTasks: 1, totalTasks: 3 });
			expect(result.matches.map((match) => match.taskId).sort()).toEqual(["new00000-b", "note0000-d"]);
			expect(runSearch({ ...base(), query: "zebra", tasks })).toMatchObject({ searchedTasks: 3, totalTasks: 3 });
		});
	});
});
