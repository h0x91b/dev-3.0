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

function seedCodexRollout(taskId: string, messages: Array<{ role: "user" | "assistant"; text: string }>): void {
	const cwd = wtPath(taskId);
	const dir = join(home, ".codex", "sessions", "2026", "01", "01");
	mkdirSync(dir, { recursive: true });
	const lines = [
		JSON.stringify({ timestamp: "2026-01-01T00:00:00Z", type: "session_meta", payload: { id: taskId, cwd } }),
		...messages.map((m) =>
			JSON.stringify({
				type: "response_item",
				payload: { type: "message", role: m.role, content: [{ type: m.role === "user" ? "input_text" : "output_text", text: m.text }] },
			}),
		),
	];
	writeFileSync(join(dir, `rollout-${taskId}.jsonl`), lines.join("\n") + "\n");
}

function seedGeminiChat(taskId: string, alias: string, messages: Array<{ type: string; text: string }>): void {
	const projectRoot = wtPath(taskId);
	const aliasDir = join(home, ".gemini", "tmp", alias);
	mkdirSync(join(aliasDir, "chats"), { recursive: true });
	writeFileSync(join(aliasDir, ".project_root"), projectRoot);
	writeFileSync(
		join(aliasDir, "chats", "session-x.json"),
		JSON.stringify({ messages: messages.map((m) => ({ type: m.type, content: [{ text: m.text }] })) }),
	);
}

function seedCursorChat(dirName: string, trustedPath: string | null, sessionId: string, messages: Array<{ role: string; text: string }>): void {
	const project = join(home, ".cursor", "projects", dirName);
	mkdirSync(join(project, "agent-transcripts", sessionId), { recursive: true });
	if (trustedPath) writeFileSync(join(project, ".workspace-trusted"), JSON.stringify({ workspacePath: trustedPath }));
	writeFileSync(
		join(project, "agent-transcripts", sessionId, `${sessionId}.jsonl`),
		messages.map((m) => JSON.stringify({ role: m.role, message: { content: [{ type: "text", text: m.text }] } })).join("\n") + "\n",
	);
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

	it("finds a transcript of a task whose dir lives inside the project", () => {
		const project = { path: join(home, "repo"), storageRoot: "project" as const };
		const id = "inprj000-1";
		const wt = reconstructWorktreePath(dev3Home, project, { id, taskDirLocation: "project" });
		expect(wt).toBe(`${project.path}/.dev3/worktrees/inprj000/worktree`);
		const dir = join(home, ".claude", "projects", claudeEncodePath(wt));
		mkdirSync(dir, { recursive: true });
		const line = { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Fixed the websocket reconnect loop." }] } };
		writeFileSync(join(dir, "session.jsonl"), JSON.stringify(line) + "\n");

		const results = searchConversations({
			query: "websocket reconnect",
			tasks: [task(id, { taskDirLocation: "project" })],
			project,
			currentTaskId: null,
			currentGroupId: null,
			home,
			dev3Home,
		});

		expect(results.map((r) => r.taskId)).toEqual([id]);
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

	it("searches only terminal statuses by default, but --all-statuses widens it", () => {
		const tasks = [task("live0000-a", { status: "in-progress" })];
		seedTranscript("live0000-a", ["websocket reconnect logic"]);

		const def = searchConversations({
			query: "websocket",
			tasks,
			project: PROJECT,
			currentTaskId: null,
			currentGroupId: null,
			home,
			dev3Home,
		});
		expect(def).toHaveLength(0);

		const all = searchConversations({
			query: "websocket",
			tasks,
			project: PROJECT,
			currentTaskId: null,
			currentGroupId: null,
			statuses: ["todo", "in-progress", "completed", "cancelled"],
			home,
			dev3Home,
		});
		expect(all.map((r) => r.taskId)).toEqual(["live0000-a"]);
	});

	it("matches a task by its notes/overview even with no transcript on disk", () => {
		const tasks = [
			task("notes000-a", { notes: ["Root cause was a websocket heartbeat timeout in the proxy."] }),
			task("over0000-b", { overview: "Refactored the websocket transport layer." }),
		];
		// Deliberately seed NO transcript files.
		const results = searchConversations({
			query: "websocket",
			tasks,
			project: PROJECT,
			currentTaskId: null,
			currentGroupId: null,
			home,
			dev3Home,
		});

		expect(results.map((r) => r.taskId).sort()).toEqual(["notes000-a", "over0000-b"]);
		// The leading snippet comes from the curated meta text.
		expect(results.find((r) => r.taskId === "notes000-a")?.snippets[0]).toContain("websocket");
		expect(results.every((r) => r.transcriptPaths.length === 0)).toBe(true);

		// A historical (renamed-away) title or overview matches too.
		const history = searchConversations({
			query: "kafka rebalance",
			tasks: [task("hist0000-a", { title: "Current unrelated title", historyTexts: ["Investigate kafka rebalance storm", "old overview about consumer lag"] })],
			project: PROJECT,
			currentTaskId: null,
			currentGroupId: null,
			home,
			dev3Home,
		});
		expect(history.map((r) => r.taskId)).toEqual(["hist0000-a"]);
		expect(history[0].snippets[0].toLowerCase()).toContain("kafka");
	});

	it("finds a match in a codex rollout (cwd from the session header) and a gemini chat (cwd from .project_root)", () => {
		const tasks = [task("codex000-a", { agentId: "builtin-codex" })];
		seedCodexRollout("codex000-a", [
			{ role: "user", text: "please debug the kafka consumer lag" },
			{ role: "assistant", text: "The kafka consumer lag was caused by a rebalance storm." },
		]);

		const results = searchConversations({
			query: "kafka consumer lag",
			tasks,
			project: PROJECT,
			currentTaskId: null,
			currentGroupId: null,
			home,
			dev3Home,
		});

		expect(results.map((r) => r.taskId)).toEqual(["codex000-a"]);
		expect(results[0].snippets.join(" ")).toContain("kafka");
		expect(results[0].transcriptPaths[0]).toContain(".codex/sessions");

		// ...and in a gemini chat (cwd from .project_root).
		seedGeminiChat("gem00000-a", "worktree-7", [
			{ type: "user", text: "how do we throttle the webhook retries" },
			{ type: "gemini", text: "Add exponential backoff to the webhook retry queue." },
		]);
		const gemini = searchConversations({
			query: "webhook retries backoff",
			tasks: [task("gem00000-a", { agentId: "builtin-gemini" })],
			project: PROJECT,
			currentTaskId: null,
			currentGroupId: null,
			home,
			dev3Home,
		});
		expect(gemini.map((r) => r.taskId)).toEqual(["gem00000-a"]);
		expect(gemini[0].snippets.join(" ").toLowerCase()).toContain("webhook");
		expect(gemini[0].transcriptPaths[0]).toContain(".gemini/tmp");
	});

	describe("cursor agent transcripts", () => {
		const search = (query: string, tasks: EngineTask[]) =>
			searchConversations({ query, tasks, project: PROJECT, currentTaskId: null, currentGroupId: null, home, dev3Home });

		it("finds every hash-named dir that names the worktree, matching the user's words only", () => {
			const wt = wtPath("cur00000-a");
			seedCursorChat("Users-x-Docume-1111111", wt, "s1", [
				{ role: "user", text: "<timestamp>Sunday, Oct 18</timestamp>\n<user_query>\nthrottle the webhook\n</user_query>" },
			]);
			seedCursorChat("Users-x-Docume-2222222", wt, "s2", [{ role: "assistant", text: "added kafka backoff" }]);
			const tasks = [task("cur00000-a", { agentId: "builtin-cursor" })];

			expect(search("webhook", tasks).map((r) => r.taskId)).toEqual(["cur00000-a"]);
			expect(search("kafka", tasks).map((r) => r.taskId)).toEqual(["cur00000-a"]);
			expect(search("sunday", tasks)).toEqual([]);
		});

		it("does not claim a derived-name dir whose trust record names another workspace", () => {
			const wt = wtPath("cur00000-b");
			const derived = wt.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
			seedCursorChat(derived, "/somewhere/else", "s1", [{ role: "assistant", text: "unrelated zebra work" }]);

			expect(search("zebra", [task("cur00000-b", { agentId: "builtin-cursor" })])).toEqual([]);
		});
	});

	it("finds a transcript written under a dev3 Claude agent account", () => {
		// dev3 injects the account dir as CLAUDE_CONFIG_DIR, so half a machine's
		// history lives here and a home-only scan cannot see it.
		const wt = wtPath("acct0000-a");
		const dir = join(dev3Home, "agent-accounts", "claude", "acc-1", "projects", claudeEncodePath(wt));
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "session.jsonl"),
			JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "the tunnel handshake failed" }] } }) + "\n",
		);

		const results = searchConversations({
			query: "tunnel handshake",
			tasks: [task("acct0000-a")],
			project: PROJECT,
			currentTaskId: null,
			currentGroupId: null,
			home,
			dev3Home,
		});
		expect(results.map((r) => r.taskId)).toEqual(["acct0000-a"]);
		expect(results[0].transcriptPaths[0]).toContain("agent-accounts/claude/acc-1");
	});

	it("keeps finding a task through dev3's own dump after the transcript is gone", () => {
		// The dump is written when a task goes terminal, and it is the only copy
		// that outlives Claude's retention window.
		const wt = wtPath("dump0000-a");
		const container = wt.slice(0, wt.lastIndexOf("/"));
		mkdirSync(join(container, "conversations"), { recursive: true });
		writeFileSync(
			join(container, "conversations", "claude-sess.json"),
			JSON.stringify({ turns: [{ events: [{ kind: "message", text: "the retention window pruned it" }] }] }),
		);

		const results = searchConversations({
			query: "retention window",
			tasks: [task("dump0000-a")],
			project: PROJECT,
			currentTaskId: null,
			currentGroupId: null,
			home,
			dev3Home,
		});
		expect(results.map((r) => r.taskId)).toEqual(["dump0000-a"]);
		expect(results[0].transcriptPaths[0]).toContain("/conversations/claude-sess.json");
	});

	it("searches a dev3 task's own conversation folder, user and agent text only", () => {
		const id = "dev3task-a";
		const folder = harnessTaskDataDir(dev3Home, PROJECT, id);
		mkdirSync(folder, { recursive: true });
		const entry = (role: string, content: unknown[]) => JSON.stringify({ type: "message", message: { role, content } });
		writeFileSync(
			join(folder, `2026-12-12T10-00-00-000Z_dev3-${id}.jsonl`),
			[
				JSON.stringify({ type: "session", id: `dev3-${id}` }),
				entry("user", [{ type: "text", text: "rename the flaky lockfile helper" }]),
				entry("assistant", [{ type: "thinking", thinking: "secret plan about zebras" }, { type: "text", text: "Renamed the lockfile helper.\n\n<!-- dev3-topics: Kubernetes -->" }]),
				entry("toolResult", [{ type: "text", text: "zebras in a tool result" }]),
			].join("\n") + "\n",
		);
		// A file of another session in the same folder is not this task's conversation.
		writeFileSync(join(folder, "2026-12-12T10-00-00-000Z_other.jsonl"), entry("user", [{ type: "text", text: "lockfile helper elsewhere" }]) + "\n");

		const search = (query: string, agentId: string) =>
			searchConversations({ query, tasks: [task(id, { agentId })], project: PROJECT, currentTaskId: null, currentGroupId: null, home, dev3Home });

		const results = search("lockfile helper", "builtin-dev3");
		expect(results.map((r) => r.taskId)).toEqual([id]);
		expect(results[0].transcriptPaths).toEqual([join(folder, `2026-12-12T10-00-00-000Z_dev3-${id}.jsonl`)]);
		expect(search("zebras", "builtin-dev3")).toEqual([]);
		// Nor the hidden line that names the answer's profile topics.
		expect(search("kubernetes", "builtin-dev3")).toEqual([]);
		expect(search("lockfile helper", "builtin-claude")).toEqual([]);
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
