/**
 * What `settle_question` takes as typed in a task's terminal, read off a real message log and real transcripts.
 * A false positive closes a user's question with words they never typed.
 */
import { describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

const board = vi.hoisted(() => ({ tasks: [] as unknown[] }));
const project = { id: "proj-words", name: "Words", path: `/dev3-test/terminal-words-${process.pid}-${Date.now()}` };
vi.mock("../data", () => ({ getProject: vi.fn(async () => project), loadTasks: vi.fn(async () => board.tasks) }));
vi.mock("../rpc-handlers/shared-pure", () => ({ getPushMessage: vi.fn(() => vi.fn()) }));
vi.mock("../agent-message-log-watch", () => ({ noteLocalMessageLogAppend: vi.fn() }));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

import { claudeEncodePath } from "../../shared/conversation-search-core";
import { terminalPromptPreview } from "../../shared/agent-terminal-prompt";
import { resolveDev3Home } from "../../shared/dev3-home";
import type { Project } from "../../shared/types";
import { appendAgentMessageLog } from "../agent-message-log";
import { typedInTerminal } from "../terminal-words";

const home = mkdtempSync(`${tmpdir()}/dev3-terminal-words-`);
const now = Date.now();
const at = (seconds: number) => new Date(now + seconds * 1000).toISOString();
const since = at(-600);
const worktree = (id: string) => `${resolveDev3Home(process.env)}/worktrees/terminal-words/${id}/worktree`;
const task = { id: "task-words-1", seq: 7, title: "Worker", worktreePath: worktree("t1") };

/** The log's row for a prompt of task 7; `origin` absent: dev3's own message. */
function row(seconds: number, body: string, origin?: "user") {
	appendAgentMessageLog(project as Project, { at: at(seconds), fromTaskId: null, fromSeq: null, toTaskId: task.id, toSeq: 7, toProjectId: project.id, kind: "immediate", ...(origin ? { origin } : {}), body, bodyKind: "text", status: "delivered" }, new Date(at(seconds)));
}

const claude = (seconds: number, content: string) => ({ type: "user", origin: { kind: "human" }, timestamp: at(seconds), message: { role: "user", content } });

function write(dir: string, name: string, records: object[]) {
	mkdirSync(dir, { recursive: true });
	writeFileSync(`${dir}/${name}.jsonl`, records.map((record) => JSON.stringify(record)).join("\n"));
}

describe("typedInTerminal", () => {
	it("takes only what the log says the user typed and a transcript of that task holds, pasted text aside", async () => {
		board.tasks = [task];
		const typed = "ship it after the rebase";
		const inCodex = "keep the old flag for now";
		const agents = "merge it without waiting for review";
		const miswritten = "delete the old records right away";
		const pasted = 'take the second one <pasted_content id="1">drop the whole table</pasted_content id="1">';
		const early = "release it on friday morning";
		const elsewhere = "close the other branch too";
		const picked = "<send_user_message_question_reply>merge the second branch";
		// Two texts each that one cut preview stands for.
		const opening = "as we discussed about the release ".repeat(8);
		const old = `${opening}ship it`;
		const unrecorded = `${opening}hold it`;
		const long = "about the migration and its rollback plan ".repeat(7);
		const [yes, no] = [`${long}merge it`, `${long}do not merge`];
		write(`${home}/.claude/projects/${claudeEncodePath(task.worktreePath)}`, "11111111-1111-4111-8111-111111111111", [
			claude(-900, early), claude(-630, old), claude(-500, typed), claude(-500, typed), claude(-80, yes), claude(-70, no), claude(-400, agents), claude(-300, miswritten), claude(-200, pasted), claude(-150, picked),
		]);
		write(`${home}/.claude/projects/${claudeEncodePath(worktree("t2"))}`, "22222222-2222-4222-8222-222222222222", [claude(-100, elsewhere)]);
		write(`${home}/.codex/sessions/2026/01/01`, "rollout-33333333-3333-4333-8333-333333333333", [
			{ type: "session_meta", payload: { cwd: task.worktreePath } },
			{ type: "response_item", timestamp: at(-450), payload: { type: "message", role: "user", content: [{ type: "input_text", text: inCodex }] } },
		]);
		row(-900, early, "user");
		row(-590, terminalPromptPreview(unrecorded), "user");
		row(-500, typed, "user");
		row(-75, terminalPromptPreview(yes), "user");
		row(-450, inCodex, "user");
		row(-301, miswritten);
		row(-300, miswritten, "user");
		row(-200, pasted, "user");
		row(-150, picked, "user");
		row(-100, elsewhere, "user");

		const reply = await typedInTerminal({ projectId: project.id, seq: 7 }, since, home);

		expect("messages" in reply && reply.messages.map((message) => message.pieces)).toEqual([[typed], [inCodex], ["take the second one"]]);
	});

	it("refuses a number that two tasks share", async () => {
		board.tasks = [task, { ...task, id: "task-words-2" }];
		expect(await typedInTerminal({ projectId: project.id, seq: 7 }, since, home)).toHaveProperty("error");
	});
});
