import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Task } from "../../shared/types";

/**
 * Synthetic turns through the real mod source, CLI forwarder, socket handlers and hook handlers. The engine's side is a
 * script of its documented events; process and hook delays are assumed, so the times here are not a live measurement.
 */
const fixtures = vi.hoisted(() => ({ task: {} as Task, reachable: true, on: true }));
vi.mock("../cli-socket/task-resolution", () => ({ resolveTaskFromParams: async () => ({ project: { id: "project", path: "/nowhere" }, task: fixtures.task }) }));
vi.mock("../rpc-handlers", () => ({
	moveTask: vi.fn(async (params) => {
		if (fixtures.task.status === params.ifStatus) fixtures.task = { ...fixtures.task, status: params.newStatus };
		return fixtures.task;
	}),
	getPushMessage: () => undefined,
	isNotificationSuppressed: () => false,
	setFocusMode: vi.fn(),
	notifyFromCliDesktop: vi.fn(),
	pushCliAttention: vi.fn(),
}));
vi.mock("../cli-socket/pane-sessions", () => ({ capturePaneSession: vi.fn(async () => {}) }));
vi.mock("../agent-terminal-prompt-log", () => ({ recordTerminalPromptSubmission: vi.fn(() => "suppressed") }));
vi.mock("../settings", async (original) => ({ ...(await original<typeof import("../settings")>()), loadSettings: async () => ({ claudeLifecycleShadow: fixtures.on }) }));
vi.mock("../../cli/socket-client", () => ({
	sendRequest: async (_socket: string, method: string, params: Record<string, unknown>) => {
		if (!fixtures.reachable) throw new Error("app not running");
		return { id: "1", ok: true, data: await claudeLifecycleHandlers[method]!(JSON.parse(JSON.stringify(params))) };
	},
}));

import { forwardClaudeLifecycle } from "../../cli/commands/claude-lifecycle";
import type { CliContext } from "../../cli/context";
import { buildClaudeMod } from "../../shared/claude-mod";
import { ClaudeLifecycleShadow, claudeLifecycleShadow, MATCH_WINDOW_MS, setClaudeLifecycleShadow, shadowFileWriter, type ClaudePhase, type ClaudeShadowLine } from "../claude-lifecycle-shadow";
import { agentPromptLedger } from "../agent-prompt-ledger";
import { claudeApprovals } from "../claude-approval-state";
import { claudeSessionWatches } from "../claude-session-watch";
import { moveTask } from "../rpc-handlers";
import { agentHandlers } from "../cli-socket/agent-commands";
import { claudeLifecycleHandlers } from "../cli-socket/claude-lifecycle-commands";
import { claudePromptHookHandlers } from "../cli-socket/claude-prompt-hook-commands";
import { hookMailboxHandlers } from "../cli-socket/hook-mailbox-commands";

type Hook = ($: unknown, e: Record<string, unknown>, next: (e: unknown) => Promise<unknown>) => unknown;
const SECRET = "SECRET-prompt-/Users/someone/repo rm -rf";
const CONTEXT = { taskId: "task", projectId: "project" } as CliContext;

let seed = 7;
const random = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const between = (from: number, to: number) => from + Math.floor(random() * (to - from));
const uuid = () => "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () => Math.floor(random() * 16).toString(16));
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** One Claude process with the mod in it. */
class FakeClaude {
	private hooks = new Map<string, Hook[]>();
	private timers: ReturnType<typeof setInterval>[] = [];
	sent: unknown[] = [];

	constructor(public sessionId: string) {
		const source = buildClaudeMod({ dev3Home: "/home/.dev3.0", cli: "/dev3", lifecycleShadow: true })["hooks/register.js"]!;
		const register = new Function(source.replace("export const register =", "return"))() as (on: unknown) => void;
		register((event: string, hook: Hook) => this.hooks.set(event, [...(this.hooks.get(event) ?? []), hook]));
	}

	/** The process is gone, and its timers with it. */
	die = () => this.timers.forEach(clearInterval);

	private async run(_argv: string[], init: { stdin: string }) {
		await new Promise((resolve) => setTimeout(resolve, between(60, 160)));
		const request = JSON.parse(init.stdin);
		const answer = request.op === "lifecycle" ? (this.sent.push(request), await forwardClaudeLifecycle(request, "/socket", CONTEXT)) : null;
		return { exitCode: 0, stdout: answer ? JSON.stringify(answer) : "" };
	}

	private $ = {
		session: { id: async () => this.sessionId },
		clock: { every: (ms: number, run: () => void) => this.timers.push(setInterval(run, ms)) },
		process: { run: (argv: string[], init: { stdin: string }) => this.run(argv, init) },
		fs: { stat: async () => null },
	};

	async fire(event: string, e: Record<string, unknown> = {}, answer: unknown = {}): Promise<unknown> {
		let next = async (_e: unknown): Promise<unknown> => answer;
		for (const hook of this.hooks.get(event) ?? []) {
			const beneath = next;
			next = async (value) => hook(this.$, value as Record<string, unknown>, beneath);
		}
		return next(e);
	}

	start = () => this.fire("session.start", { cwd: SECRET, isInteractive: true });
	state = (status: string, waitingFor?: string) => this.fire("session.state", { status, ...(waitingFor ? { waitingFor } : {}) });
	turnStart = (turnId: string, agentId?: string) => this.fire("turn.start", { text: SECRET, turnId, ...(agentId ? { agentId } : {}) });
	turnEnd = (turnId: string, reason: string, agentId?: string) => this.fire("turn.complete", { answer: SECRET, turnId, reason, ...(agentId ? { agentId } : {}) });
	stop = () => this.fire("session.stop", { isTurnRunning: true, source: "user" });
}

let directory: string;
let stateTime = 10;
/** dev3's hook commands, each arriving after its own process start. */
async function hook(claude: FakeClaude, name: string, extra: Record<string, unknown> = {}): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, between(40, 140)));
	if (!fixtures.reachable) return;
	const params = { taskId: "task", projectId: "project", paneId: "%1", sessionId: claude.sessionId, ...extra };
	switch (name) {
		case "UserPromptSubmit":
			sessionFile(claude, "busy");
			return void (await agentHandlers["task.promptSubmitted"]!({ ...params, harness: "claude", prompt: SECRET, sessionStateDirectory: directory }));
		case "PreToolUse": return void (await claudePromptHookHandlers["task.claudePreToolUse"]!(params));
		case "PermissionRequest": return void (await claudePromptHookHandlers["task.claudePermissionRequest"]!(params));
		case "PostToolUse": return void (await hookMailboxHandlers["task.claudePostToolUse"]!(params));
		case "SubagentStop": return void (await hookMailboxHandlers["task.claudeToolStatus"]!({ ...params, event: "SubagentStop" }));
		case "Stop": return void (await agentHandlers["task.claudeTurnEnded"]!({ ...params, stopTarget: "review-by-user" }));
		case "SessionEnd": return void (await agentHandlers["task.claudeTurnEnded"]!({ ...params, sessionEnded: true }));
		case "StopFailure": return void (await agentHandlers["task.claudeStopFailure"]!({ ...params, error: "server_error" }));
		default: throw new Error(name);
	}
}
function sessionFile(claude: FakeClaude, status: string): void {
	writeFileSync(join(directory, `${process.pid}.json`), JSON.stringify({ pid: process.pid, startedAt: 1, sessionId: claude.sessionId, cwd: directory, kind: "interactive", entrypoint: "cli", status, statusUpdatedAt: ++stateTime }));
}
/** Claude's own session file goes idle, which is how dev3 notices Esc today. */
async function fileIdle(claude: FakeClaude): Promise<void> {
	sessionFile(claude, "idle");
	await claudeSessionWatches.check("task", "%1");
}

interface Check { scenario: string; truth: ClaudePhase; mod: boolean; hooks: boolean }
const checks: Check[] = [];
const lines: ClaudeShadowLine[] = [];
let scenario = "";
let begun = 0;
/** The truth, and what each side says two seconds later. */
async function truth(claude: FakeClaude, phase: ClaudePhase): Promise<void> {
	await wait(2_000);
	const seen = claudeLifecycleShadow()!.phases("task", claude.sessionId);
	checks.push({ scenario, truth: phase, mod: seen?.mod === phase, hooks: seen?.hooks === phase });
}
/** Long enough for every open question to be judged. */
const settle = () => wait(MATCH_WINDOW_MS + 1_000);

async function begin(claude: FakeClaude): Promise<string> {
	const turn = uuid();
	begun++;
	void hook(claude, "UserPromptSubmit");
	await claude.turnStart(turn);
	await claude.state("busy");
	await truth(claude, "working");
	return turn;
}
async function finish(claude: FakeClaude, turn: string): Promise<void> {
	await Promise.all([hook(claude, "Stop"), wait(200)]);
	await claude.turnEnd(turn, "answer");
	await claude.state("idle");
	await truth(claude, "idle");
}
async function tool(claude: FakeClaude, ms: number, agentId?: string): Promise<void> {
	const call = { toolName: "Bash", toolUseId: uuid(), ...(agentId ? { agentId } : {}) };
	await Promise.all([hook(claude, "PreToolUse", call), wait(200)]);
	await wait(ms);
	await Promise.all([hook(claude, "PostToolUse", call), wait(200)]);
}
async function ask(claude: FakeClaude, waitingFor: string): Promise<Record<string, unknown>> {
	const call = { toolName: waitingFor === "input needed" ? "AskUserQuestion" : "Bash", toolUseId: uuid() };
	await Promise.all([hook(claude, "PreToolUse", call), wait(200)]);
	void hook(claude, "PermissionRequest", call);
	await claude.state("waiting", waitingFor);
	await truth(claude, "waiting");
	return call;
}
async function answered(claude: FakeClaude, call: Record<string, unknown>, toolMs: number): Promise<void> {
	await claude.state("busy");
	await wait(toolMs);
	void hook(claude, "PostToolUse", call);
	await truth(claude, "working");
}

const SCENARIOS: Record<string, (claude: FakeClaude) => Promise<void>> = {
	"answer with tools": async (c) => { const t = await begin(c); await tool(c, 700); await tool(c, 300); await finish(c, t); },
	"answer without tools": async (c) => { const t = await begin(c); await finish(c, t); },
	"permission allowed, short command": async (c) => { const t = await begin(c); await answered(c, await ask(c, "permission prompt"), 400); await finish(c, t); },
	"permission allowed, long command": async (c) => {
		const t = await begin(c);
		const call = await ask(c, "permission prompt");
		await c.state("busy");
		await truth(c, "working");
		await wait(30_000);
		void hook(c, "PostToolUse", call);
		await truth(c, "working");
		await finish(c, t);
	},
	"permission declined": async (c) => {
		const t = await begin(c);
		await ask(c, "permission prompt");
		await c.turnEnd(t, "aborted");
		await c.state("idle");
		await fileIdle(c);
		await truth(c, "idle");
	},
	"question answered": async (c) => { const t = await begin(c); await answered(c, await ask(c, "input needed"), 50); await finish(c, t); },
	"question dismissed with Esc": async (c) => {
		const t = await begin(c);
		await ask(c, "input needed");
		await c.stop();
		await c.turnEnd(t, "aborted");
		await c.state("idle");
		await fileIdle(c);
		await truth(c, "idle");
	},
	"Esc in a turn": async (c) => {
		const t = await begin(c);
		await c.stop();
		await c.turnEnd(t, "aborted");
		await c.state("idle");
		await wait(250);
		await fileIdle(c);
		await truth(c, "idle");
	},
	"refusal, Stop hook fires": async (c) => { const t = await begin(c); void hook(c, "Stop"); await c.turnEnd(t, "refusal"); await c.state("idle"); await truth(c, "idle"); },
	"refusal, no hook fires": async (c) => { const t = await begin(c); await c.turnEnd(t, "refusal"); await c.state("idle"); await truth(c, "idle"); },
	"API error": async (c) => { const t = await begin(c); void hook(c, "StopFailure"); await c.turnEnd(t, "error"); await c.state("idle"); await truth(c, "idle"); },
	"subagent": async (c) => {
		const t = await begin(c), agent = uuid(), run = uuid();
		await c.turnStart(run, agent);
		await tool(c, 400, agent);
		void hook(c, "SubagentStop", { agentId: agent });
		await c.turnEnd(run, "answer", agent);
		await truth(c, "working");
		await finish(c, t);
	},
	"background agent, then a turn it starts": async (c) => {
		const t = await begin(c), agent = uuid(), run = uuid();
		await c.turnStart(run, agent);
		await tool(c, 200, agent);
		void hook(c, "Stop");
		await c.turnEnd(t, "answer");
		await truth(c, "working");
		await tool(c, 3_000, agent);
		void hook(c, "SubagentStop", { agentId: agent });
		await c.turnEnd(run, "answer", agent);
		const woken = uuid();
		await c.turnStart(woken);
		await truth(c, "working");
		await wait(8_000);
		await finish(c, woken);
	},
	"background agent that never reports": async (c) => {
		const t = await begin(c), agent = uuid(), run = uuid();
		await c.turnStart(run, agent);
		await tool(c, 200, agent);
		void hook(c, "Stop");
		await c.turnEnd(t, "answer");
		await truth(c, "working");
		await c.turnEnd(run, "aborted", agent);
		await c.state("idle");
		await truth(c, "idle");
		await wait(5 * 60_000);
	},
	"background shell": async (c) => { const t = await begin(c); await tool(c, 100); await finish(c, t); await wait(20_000); await truth(c, "idle"); },
	"dialog the hooks do not know": async (c) => { await c.state("waiting", "dialog open"); await truth(c, "waiting"); await settle(); await c.state("idle"); await truth(c, "idle"); const t = await begin(c); await finish(c, t); },
	"message sent into a running turn": async (c) => { const t = await begin(c); void hook(c, "UserPromptSubmit"); await tool(c, 200); await truth(c, "working"); await finish(c, t); },
};

async function closed(claude: FakeClaude): Promise<void> {
	void hook(claude, "SessionEnd");
	await claude.fire("session.end", { reason: "prompt_input_exit", sessionId: claude.sessionId });
	await settle();
	claude.die();
}
function useSession(claude: FakeClaude): void {
	fixtures.task = { ...fixtures.task, sessionState: { panes: [{ paneId: "%1", sessionId: claude.sessionId, agentCmd: "claude", agentId: null, configId: null }] } } as Task;
}
async function open(sessionId = uuid()): Promise<FakeClaude> {
	const claude = new FakeClaude(sessionId);
	useSession(claude);
	await claude.start();
	return claude;
}

beforeAll(() => {
	vi.useFakeTimers({ now: 1_700_000_000_000 });
	directory = mkdtempSync(join(tmpdir(), "claude-lifecycle-"));
	fixtures.task = { id: "task", projectId: "project", status: "in-progress", worktreePath: directory } as Task;
});
afterAll(() => {
	setClaudeLifecycleShadow(false);
	claudeSessionWatches.close();
	rmSync(directory, { recursive: true, force: true });
	vi.useRealTimers();
});
/** The running comparison, with its lines kept here instead of a file. */
function freshShadow(): ClaudeLifecycleShadow {
	setClaudeLifecycleShadow(false);
	const shadow = setClaudeLifecycleShadow(true)!;
	lines.length = 0;
	(shadow as unknown as { write: (line: ClaudeShadowLine) => void }).write = (line) => lines.push(line);
	return shadow;
}

describe("Claude session events beside the hooks", () => {
	it("misses no change over 200 and more turns, and explains every difference", async () => {
		const shadow = freshShadow();
		const names = Object.keys(SCENARIOS);
		for (let round = 0; round < 12; round++) {
			let claude = await open();
			for (const [index, name] of names.entries()) {
				scenario = name;
				await SCENARIOS[name]!(claude);
				await settle();
				if (index % 6 === 5) {
					scenario = "resumed after the process died in a turn";
					await begin(claude);
					const old = claude;
					claude = await open(old.sessionId);
					// The dead process had one more report on its way, and it comes after the new one's first.
					await wait(1_500);
					await old.turnEnd(uuid(), "answer");
					await old.state("idle");
					await finish(claude, await begin(claude));
					await settle();
					old.die();
				}
				if (index % 6 === 2) {
					scenario = "/clear";
					void hook(claude, "SessionEnd");
					await claude.fire("session.load", {}, { id: claude.sessionId });
					await claude.fire("session.end", { reason: "clear", sessionId: claude.sessionId });
					claude.sessionId = uuid();
					useSession(claude);
					await claude.fire("session.load", {}, { id: claude.sessionId });
					await finish(claude, await begin(claude));
				}
			}
			await closed(claude);
		}

		const summary = shadow.summary();
		expect(begun).toBeGreaterThanOrEqual(200);
		expect(summary).toMatchObject({ missedByMod: 0, unexplained: 0, lostEvents: 0, ready: true });
		expect(summary.staleBatches).toBeGreaterThan(0);
		expect(summary.latencyMs.p95).toBeLessThanOrEqual(2_000);
		expect(Object.keys(summary.missedByHooks).sort()).toEqual(["agent-aborted", "answered", "background-silent", "declined", "interrupted", "refusal", "self-resumed", "unseen-wait"]);
		expect(checks.filter((check) => !check.mod)).toEqual([]);

		if (process.env.LIFECYCLE_EVIDENCE) {
			const wrong: Record<string, number> = {};
			for (const check of checks) if (!check.hooks) wrong[`${check.scenario} → ${check.truth}`] = (wrong[`${check.scenario} → ${check.truth}`] ?? 0) + 1;
			writeFileSync(process.env.LIFECYCLE_EVIDENCE, JSON.stringify({ turns: begun, summary, checks: checks.length, modWrong: checks.filter((c) => !c.mod).length, hooksWrong: wrong, scenarios: names }, null, 2));
		}
	}, 60_000);

	it("keeps every text and identifier out of the reports and the file lines", async () => {
		freshShadow();
		const claude = await open();
		await SCENARIOS["permission declined"]!(claude);
		await settle();
		const written = JSON.stringify([claude.sent, lines]);
		expect(claude.sent.length).toBeGreaterThan(0);
		expect(lines).not.toEqual([]);
		expect(written).not.toContain("SECRET");
		expect(written).not.toContain("Bash");
		expect(JSON.stringify(lines)).not.toContain(claude.sessionId);
	});

	it("fails the comparison when the mod does not report a wait the hooks saw", async () => {
		const shadow = freshShadow();
		const claude = await open();
		const turn = await begin(claude);
		const call = { toolName: "Bash", toolUseId: uuid() };
		await hookNow(claude, "PreToolUse", call);
		await hookNow(claude, "PermissionRequest", call);
		await settle();
		expect(shadow.summary()).toMatchObject({ missedByMod: 1, ready: false });
		expect(lines).toContainEqual(expect.objectContaining({ seenBy: "hooks", to: "waiting", hook: "PermissionRequest" }));
		await finish(claude, turn);
	});

	it("does not call it a miss when dev3 restarts in the middle of a turn", async () => {
		freshShadow();
		const claude = await open();
		const turn = await begin(claude);
		const shadow = freshShadow();
		await tool(claude, 200);
		await settle();
		await finish(claude, turn);
		await settle();
		expect(shadow.summary()).toMatchObject({ missedByMod: 0, unexplained: 0 });
	});

	it("sends again what dev3 was not there for, once", async () => {
		const shadow = freshShadow();
		const claude = await open();
		await wait(1_000);
		fixtures.reachable = false;
		await claude.turnStart("turn");
		await claude.state("busy");
		await wait(3_000);
		fixtures.reachable = true;
		await wait(10_000);
		expect(shadow.phases("task", claude.sessionId)?.mod).toBe("working");
		await claude.turnEnd("turn", "answer");
		await claude.state("idle");
		await wait(1_000);
		expect(shadow.summary()).toMatchObject({ lostEvents: 0, turns: { answer: 1 } });
	});

	it("goes quiet in a running session once the comparison is switched off", async () => {
		freshShadow();
		const claude = await open();
		await wait(1_000);
		fixtures.on = false;
		await claude.state("busy");
		await wait(1_000);
		const sent = claude.sent.length;
		await claude.state("idle");
		await wait(5_000);
		expect(claude.sent).toHaveLength(sent);
		expect(claudeLifecycleShadow()).toBeNull();
		fixtures.on = true;
	});

	it("leaves every card move to the hooks, also when the mod says otherwise", async () => {
		const moves = async (on: boolean, contradict: boolean) => {
			setClaudeLifecycleShadow(false);
			fixtures.on = on;
			if (on) freshShadow();
			// Waits that earlier tests declined are still open on this task.
			claudeApprovals.forgetTask("task");
			agentPromptLedger.forgetTask("task");
			fixtures.task = { ...fixtures.task, status: "in-progress" };
			const claude = await open();
			vi.mocked(moveTask).mockClear();
			const call = { toolName: "Bash", toolUseId: uuid() };
			for (const [name, extra, opposite] of [["UserPromptSubmit", {}, "idle"], ["PreToolUse", call, "waiting"], ["PermissionRequest", call, "idle"], ["PostToolUse", call, "waiting"], ["Stop", {}, "busy"]] as const) {
				await hookNow(claude, name, extra);
				if (contradict) await claude.state(opposite, opposite === "waiting" ? "permission prompt" : undefined);
				await wait(2_000);
			}
			await settle();
			expect(claudeLifecycleShadow() !== null).toBe(on);
			if (contradict) expect(claude.sent.length).toBeGreaterThan(1);
			claude.die();
			fixtures.on = true;
			return vi.mocked(moveTask).mock.calls.map(([move]) => [move.newStatus, move.ifStatus]);
		};
		const byHooks = await moves(false, false);
		expect(byHooks).toEqual([["user-questions", "in-progress"], ["in-progress", "user-questions"], ["review-by-user", "in-progress"]]);
		expect(await moves(true, true)).toEqual(byHooks);
	});

	it("keeps its file small and its newest lines whole", () => {
		const path = join(directory, "logs", "shadow.jsonl");
		const write = shadowFileWriter(path, 2_000);
		for (let n = 1; n <= 500; n++) write({ type: "gap", n });
		const kept = readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line).n);
		expect(readFileSync(path).length).toBeLessThanOrEqual(2_000);
		expect(kept[kept.length - 1]).toBe(500);
	});

	it("reports nothing without a person at the prompt", async () => {
		freshShadow();
		const claude = new FakeClaude(uuid());
		await claude.fire("session.start", { cwd: SECRET, isInteractive: false });
		await claude.state("busy");
		await wait(5_000);
		expect(claude.sent).toEqual([]);
	});
});

async function hookNow(claude: FakeClaude, name: string, extra: Record<string, unknown>): Promise<void> {
	await Promise.all([hook(claude, name, extra), wait(200)]);
}
