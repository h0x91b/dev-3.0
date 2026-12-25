/**
 * Fills the bench's own HOME before dev3 starts: an account on the fake model, a board of the live board's size, and one
 * session per chat. The long sessions copy the make-up of a real 67 MB chat (measured 2026-12-24 by seq:3277).
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEV3_AGENT_ID, DEV3_MODE_NEVER_ASK, dev3ConfigId } from "../../../../shared/dev3-agent";
import { harnessTaskDataDir, projectTasksFile } from "../../../../shared/project-storage";
import type { Project, Task } from "../../../../shared/types";
import { buildFixtureTasks, fixtureProject } from "../../../__tests__/task-store-fixture";
import type { LedgerRecord } from "../../ledger";
import { STAMP_ENTRY_TYPE } from "../../meter";
import { SUBAGENT_ROLES_FILE } from "../../subagent-role-store";
import { BUNDLED_PI_SESSION_VERSION } from "../../versions";
import type { BenchLayout } from "./layout";
import { type ChatPlan, type HistoryShape, historyMb, TOOL_SCRIPT, type Workload } from "./workload";

export const BENCH_MODEL = { provider: "bench", id: "bench" };
export const accountId = (index: number) => `bench-account-${index}`;
const SKILLS = 70;
/** Of the newest history, how much the model still sees; everything before it is compacted. */
const LIVE_BYTES = 350_000;
/** Per MB of a real long chat: one `run-start` each 14th of a MB, with these beside it. */
const RUNS_PER_MB = 14;
const POINTS_PER_RUN = 10;

const text = (words: string, bytes: number) => `${words} `.repeat(Math.ceil(bytes / (words.length + 1))).slice(0, bytes);

export function benchProject(layout: BenchLayout): Project {
	return { ...fixtureProject(), path: layout.project };
}

function writeAccounts(layout: BenchLayout, load: Workload, port: number): void {
	const root = join(layout.dev3Home, "harness-accounts");
	const accounts = Array.from({ length: load.accounts }, (_, index) => ({ id: accountId(index), label: `Bench ${index}`, createdAt: index }));
	for (const { id } of accounts) {
		mkdirSync(join(root, id), { recursive: true });
		writeFileSync(join(root, id, "auth.json"), JSON.stringify({ [BENCH_MODEL.provider]: { type: "api_key", key: "fake" } }));
		writeFileSync(join(root, id, "models.json"), JSON.stringify({ providers: { [BENCH_MODEL.provider]: { baseUrl: `http://127.0.0.1:${port}/v1`, api: "openai-completions", apiKey: "fake", models: [{ id: BENCH_MODEL.id, contextWindow: 400_000 }] } } }));
	}
	writeFileSync(join(root, "accounts.json"), JSON.stringify({ version: 1, defaultId: accountId(0), accounts }));
	const worker = { accountId: accountId(0), accountLabel: "Bench 0", model: BENCH_MODEL, modelLabel: BENCH_MODEL.id, thinkingLevel: null, payment: "api" };
	writeFileSync(join(layout.dev3Home, SUBAGENT_ROLES_FILE), JSON.stringify({ roles: { worker } }));
	writeFileSync(join(layout.dev3Home, "settings.json"), JSON.stringify({ experimentalOwnHarness: true }));
}

function writeWorktrees(layout: BenchLayout, plan: readonly ChatPlan[]): void {
	mkdirSync(join(layout.project, "src"), { recursive: true });
	const files = { "AGENTS.md": text("Keep changes small and tested.", 4_000), "src/module-0.ts": text("export const value = 1;", 5_000), "src/module-2.ts": text("export const other = 2;", 5_000) };
	for (const [name, content] of Object.entries(files)) writeFileSync(join(layout.project, name), content);
	const git = (...args: string[]) => execFileSync("/usr/bin/git", ["-c", "user.name=bench", "-c", "user.email=bench@localhost", ...args], { cwd: layout.project, stdio: "ignore" });
	git("init", "-b", "main");
	git("add", "-A");
	git("commit", "-m", "bench");
	for (const { taskId } of plan) {
		const dir = layout.worktree(taskId);
		mkdirSync(join(dir, "src"), { recursive: true });
		for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
		writeFileSync(join(dir, ".git"), `gitdir: ${layout.project}/.git\n`);
	}
	for (let index = 0; index < SKILLS; index++) {
		const dir = join(layout.home, ".agents", "skills", `bench-skill-${index}`);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "SKILL.md"), `---\nname: bench-skill-${index}\ndescription: Synthetic skill number ${index}, listed to the model and never loaded.\n---\n${text("Body line.", 2_000)}\n`);
	}
}

/** The live board's count of tasks per MB (3411 in 31 MB); the fixture's own tasks are smaller, so each is padded to match. */
const TASKS_PER_MB = 110;

/** Fixture tasks as a board that dev3 has already saved: their history lives in task-blobs, not here. Then one card per chat. */
function writeBoard(layout: BenchLayout, load: Workload, plan: readonly ChatPlan[]): number {
	const project = benchProject(layout);
	const count = Math.max(1, Math.round(load.boardMb * TASKS_PER_MB));
	const tasks: Task[] = buildFixtureTasks(count).map(({ history: _history, ...task }) => ({ ...task, completedDiffStats: null }));
	const short = Math.max(0, load.boardMb * 1_000_000 - JSON.stringify(tasks, null, 2).length);
	for (const task of tasks) task.description += text(" More of the request, as people write them.", Math.floor(short / count));
	const now = new Date().toISOString();
	for (const chat of plan) {
		tasks.push({
			...tasks[0], id: chat.taskId, seq: tasks.length + 1, projectId: project.id, title: `Bench chat ${chat.index}`, description: "A synthetic chat.",
			status: "review-by-user", worktreePath: layout.worktree(chat.taskId), branchName: "main", agentId: DEV3_AGENT_ID, configId: dev3ConfigId(DEV3_MODE_NEVER_ASK, BENCH_MODEL),
			accountId: accountId(chat.account), accountLabel: `Bench ${chat.account}`,
			// Said yes to beforehand: dev3 sends nothing on an API key until the user has.
			harnessPayment: { kind: "api", accountId: accountId(chat.account), provider: BENCH_MODEL.provider, at: now }, createdAt: now, updatedAt: now, statusEnteredAt: now, movedAt: now,
		});
	}
	const file = projectTasksFile(layout.dev3Home, project);
	mkdirSync(file.slice(0, file.lastIndexOf("/")), { recursive: true });
	const json = JSON.stringify(tasks, null, 2);
	writeFileSync(file, json);
	writeFileSync(join(layout.dev3Home, "projects.json"), JSON.stringify([project], null, 2));
	return json.length;
}

/** One history without its header line, whose id and folder differ per chat. */
export function buildHistory(mb: number, shape?: HistoryShape, now = Date.now()): string {
	const target = mb * 1_000_000;
	// Four fifths of a real chat's bytes are in lines with more than ASCII and with escapes, which parse slower and take twice the memory.
	const words = shape ? (line: string, size: number) => text(`${line}\n«строка» →`, size) : text;
	const lines: string[] = [];
	let bytes = 0;
	let serial = 0;
	let parent: string | null = null;
	let clock = now - 86_400_000;
	const add = (entry: { type: string } & Record<string, unknown>): string => {
		const id = (++serial).toString(16).padStart(8, "0");
		clock += 1_000;
		const line = JSON.stringify({ ...entry, id, parentId: parent, timestamp: new Date(clock).toISOString() });
		lines.push(line);
		bytes += (shape ? Buffer.byteLength(line) : line.length) + 1;
		parent = id;
		return id;
	};
	const usage = { input: 2_000, output: 400, cacheRead: 80_000, cacheWrite: 0, totalTokens: 82_400, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
	const reply = (content: unknown[], stopReason: string) => add({ type: "message", message: { role: "assistant", content, api: "openai-completions", provider: BENCH_MODEL.provider, model: BENCH_MODEL.id, usage, stopReason, timestamp: clock } });
	const liveFrom = Math.max(0, target - LIVE_BYTES);
	let compactions = 0;
	let stale: string[] = [];
	const compact = (kept: string) => add({ type: "compaction", summary: words("Earlier work, summarized for the agent.", 8_000), firstKeptEntryId: kept, tokensBefore: 90_000, fromHook: false });
	add({ type: "model_change", provider: BENCH_MODEL.provider, modelId: BENCH_MODEL.id });
	let finalCompaction = liveFrom === 0 || shape !== undefined;
	const compactUntil = shape ? Math.min(liveFrom, target * shape.compactedShare) : liveFrom;
	for (let step = 0; bytes < target; step++) {
		let first = "";
		if (step % 5 === 0) first = add({ type: "message", message: { role: "user", content: [{ type: "text", text: words(`Request ${step}: go on with the next part of the work.`, 3_500) }], timestamp: clock } });
		const callId = `h${step}`;
		// One read in twenty opens a Markdown file: the skill list matches every such path against every skill.
		const call = step % 20 === 0 ? { name: "read", arguments: { path: `docs/guide-${step}.md` } } : { name: "bash", arguments: { command: `bun run check --part ${step}` } };
		const asked = reply([{ type: "text", text: words(`Step ${step}: what I found and what I do next.`, 4_200) }, { type: "toolCall", id: callId, ...call }], "toolUse");
		if (step % 2 === 0) add({ type: "custom", customType: STAMP_ENTRY_TYPE, data: { text: "24 Dec 2026 at 10:00 · turn 2 min · call 30 s", day: "2026-12-24", turnAt: clock } });
		const result = add({ type: "message", message: { role: "toolResult", toolCallId: callId, toolName: call.name, content: [{ type: "text", text: words(`${step}: a line of synthetic tool output`, 2_600) }], isError: false, timestamp: clock } });
		const done = step % 5 === 4 ? reply([{ type: "text", text: `Part ${step} is done.` }], "stop") : null;
		stale.push(...(first ? [first] : []), asked, result, ...(done && shape ? [done] : []));
		// Old results are cut from the context in groups, as dev3's cleanup does, so nearly every edit is a null.
		if (bytes < liveFrom && stale.length > 60) {
			for (const targetId of stale.slice(0, -20)) add({ type: "context_edit", targetId, replacement: null });
			stale = stale.slice(-20);
		}
		if (step % 5 === 0 && ((!finalCompaction && bytes >= liveFrom) || (bytes < compactUntil && bytes > (compactions + 1) * 5_000_000))) {
			finalCompaction ||= bytes >= liveFrom;
			compactions++;
			compact(result);
			stale = [];
		}
	}
	reply([{ type: "text", text: "Ready for the next request." }], "stop");
	return `${lines.join("\n")}\n`;
}

function buildLedger(mb: number, piVersion: string, file: string, worktree: string): string {
	const lines: string[] = [];
	const add = (record: LedgerRecord) => lines.push(JSON.stringify(record));
	const at = new Date(Date.now() - 3_600_000).toISOString();
	for (let run = 0; run < Math.max(1, Math.round(mb * RUNS_PER_MB)); run++) {
		const runId = `00000000-0000-4000-8000-${String(run).padStart(12, "0")}`;
		add({ type: "run-start", runId, at, pid: 1, instance: "bench-seed", piVersion, route: { accountId: accountId(0), model: BENCH_MODEL, thinkingLevel: null } });
		for (let point = 0; point < POINTS_PER_RUN; point++) add({ type: "continuation-point", runId, at, point: { entryId: "00000001", leaf: "00000002", file, worktree } });
		add({ type: "recovery", runId, at, state: "completed" });
		add({ type: "run-end", runId, at, outcome: "settled", piVersion });
	}
	return `${lines.join("\n")}\n`;
}

function writeSessions(layout: BenchLayout, plan: readonly ChatPlan[], piVersion: string, requireTime: () => void): void {
	const histories = new Map<string, string>();
	for (const chat of plan) {
		requireTime();
		const dir = harnessTaskDataDir(layout.dev3Home, benchProject(layout), chat.taskId);
		const cwd = layout.worktree(chat.taskId);
		const mb = historyMb(chat);
		const key = JSON.stringify([mb, chat.history ?? null]);
		if (!histories.has(key)) histories.set(key, buildHistory(mb, chat.history));
		mkdirSync(dir, { recursive: true });
		const file = join(dir, `2026-12-23T10-00-00-000Z_dev3-${chat.taskId}.jsonl`);
		const header = JSON.stringify({ type: "session", version: BUNDLED_PI_SESSION_VERSION, id: `dev3-${chat.taskId}`, timestamp: "2026-12-23T10:00:00.000Z", cwd });
		writeFileSync(file, `${header}\n${histories.get(key)}`);
		writeFileSync(join(dir, "runs.jsonl"), buildLedger(mb, piVersion, "0".repeat(64), cwd));
	}
}

/** Returns the seeded board's size in bytes. `requireTime` throws once the bench is out of time. */
export function seed(layout: BenchLayout, load: Workload, plan: readonly ChatPlan[], port: number, piVersion: string, requireTime: () => void): number {
	writeFileSync(layout.tool, TOOL_SCRIPT);
	mkdirSync(layout.dev3Home, { recursive: true });
	writeAccounts(layout, load, port);
	writeWorktrees(layout, plan);
	writeSessions(layout, plan, piVersion, requireTime);
	return writeBoard(layout, load, plan);
}
