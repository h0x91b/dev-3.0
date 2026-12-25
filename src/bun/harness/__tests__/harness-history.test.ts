import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { harnessTaskDataDir } from "../../../shared/project-storage";
import { setOwnHarnessEnabled } from "../../harness-visibility";
import { HarnessConversations } from "../conversation";
import { _resetHistoryIndexes } from "../history-index";
import { harnessSessionId, readLedger } from "../ledger";
import { markDev3HostThread } from "../lock";

markDev3HostThread();

const project = { id: "p1", path: "/projects/app" };
const task = { id: "t1", worktreePath: "/wt/t1", accountId: "acc-1" };
const RUNS = 120;
const REPLIES = 4;
let conversations: HarnessConversations;
let sessionId: string;
let dir: string;

const time = (n: number) => new Date(1_700_000_000_000 + n * 1000).toISOString();

/** `RUNS` turns: a prompt `u<run>`, then replies `a<run>-<n>`, each a tool call but the first and the last, which speak. */
function writeChat(): void {
	const lines = [JSON.stringify({ type: "session", version: 3, id: "s" })];
	const ledger: object[] = [];
	let parentId: string | null = null;
	let clock = 0;
	const add = (id: string, message: object) => {
		lines.push(JSON.stringify({ type: "message", id, parentId, timestamp: time(++clock), message }));
		parentId = id;
	};
	for (let run = 1; run <= RUNS; run++) {
		ledger.push({ type: "run-start", runId: `run-${run}`, at: time(++clock), pid: 1, kind: "prompt", route: { accountId: "acc-1" } });
		add(`u${run}`, { role: "user", content: `prompt ${run}` });
		for (let n = 1; n <= REPLIES; n++) {
			const speaks = n === 1 || n === REPLIES;
			add(`a${run}-${n}`, { role: "assistant", stopReason: "stop", content: speaks ? [{ type: "text", text: `reply ${run}.${n}` }] : [{ type: "toolCall", id: `c${run}-${n}`, name: "bash", arguments: { command: "ls" } }] });
		}
		ledger.push({ type: "run-end", runId: `run-${run}`, at: time(++clock), outcome: "settled", stats: { durationMs: run } });
	}
	writeFileSync(join(dir, `2026_${sessionId}.jsonl`), `${lines.join("\n")}\n`);
	writeFileSync(join(dir, "runs.jsonl"), `${ledger.map((record) => JSON.stringify(record)).join("\n")}\n`);
}

beforeEach(() => {
	_resetHistoryIndexes();
	const dev3Home = mkdtempSync(join(tmpdir(), "harness-history-"));
	dir = harnessTaskDataDir(dev3Home, project, task.id);
	mkdirSync(dir, { recursive: true });
	sessionId = harnessSessionId(task.id, readLedger(dir));
	writeChat();
	conversations = new HarnessConversations({
		dev3Home,
		harnessAccounts: async () => ({ accounts: [{ id: "acc-1", label: "Work", signedIn: true }], activeId: null }),
		defaultModel: () => null,
		account: async (id) => ({ id, agentDir: `/accounts/${id}` }),
		worker: () => {
			throw new Error("reading history never starts a worker");
		},
		push: () => {},
		bundledPiVersion: () => "1.7.0",
		turnStatus: async () => {},
		reconcile: async () => {},
		liveTask: async () => task,
		saveAccount: async () => {},
	});
	setOwnHarnessEnabled(true);
});
afterEach(() => setOwnHarnessEnabled(false));

describe("a page of older history", () => {
	it("is gone for another conversation's session or an unknown message", async () => {
		expect(await conversations.history(project, task, "dev3-before-restart", { around: "u1" }, 6)).toEqual({ status: "gone" });
		expect(await conversations.history(project, task, sessionId, { around: "nope" }, 6)).toEqual({ status: "gone" });
	});
});

describe("an ended turn's whole reply", () => {
	it("holds every word of that turn and none of its neighbours", async () => {
		expect(await conversations.replyMarkdown(project, task, sessionId, "a50-4")).toBe("reply 50.1\n\nreply 50.4");
		expect(await conversations.replyMarkdown(project, task, sessionId, "a1-4")).toBe("reply 1.1\n\nreply 1.4");
		expect(await conversations.replyMarkdown(project, task, sessionId, "nope")).toBeNull();
	});
});
