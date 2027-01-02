import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memorySubscriptions } from "./fixtures/chat-subscriptions";
import type { HarnessApproval, HarnessComposerAccount, HarnessConversationEvent } from "../../../shared/harness-conversation";
import type { HarnessAccountWorker } from "../account-worker";
import { argsHash } from "../approvals";
import { appendLedger, readLedger, type LedgerRecord } from "../ledger";
import { STEER_DELIVERED, type HarnessConfirmMessage, type HarnessEvent, type HarnessTurnRequest, type HarnessTurnResult } from "../protocol";
import type { SubagentKind } from "../../../shared/harness-subagent-kinds";
import type { SubagentRoute } from "../../../shared/harness-subagent-roles";
import { type PreparedSubagent, SubagentRouting } from "../subagent-routing";
import { FIXED_ROUTE, fixedRoutes } from "./fixtures/fixed-routes";
import { type FinishedSubagent, type SubagentChat, SubagentDesk, type SubagentDeskLimits, type SubagentRoutes } from "../subagent-desk";
import { isSubagentHeld } from "../subagent-held";
import { liveSubagents, subagentPart, subagentState } from "../subagent-state";
import { NO_USAGE, subagentHandle, type SubagentDetails, type SubagentParams } from "../subagents";

const AT = "2026-12-23T10:00:00.000Z";
let dir = "";

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "dev3-subagent-desk-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

interface Turn {
	request: HarnessTurnRequest;
	deadlines?: { wallMs?: number; idleMs?: number };
	emit: (event: HarnessEvent) => void;
	confirm: (message: HarnessConfirmMessage) => void;
	finish: (result?: Partial<HarnessTurnResult>) => void;
}

const parent = (overrides: Partial<HarnessTurnRequest> = {}): HarnessTurnRequest => ({ runId: "run-1", taskId: "task-1", cwd: "/w", sessionDir: dir, sessionId: "dev3-task-1", prompt: "p", foreignCode: false, taskEnv: {}, ...overrides });

function setup(limits: Partial<SubagentDeskLimits> = {}) {
	const turns: Turn[] = [];
	const aborted: string[] = [];
	const toolAborts: string[] = [];
	const steered: { runId: string; id: string; text: string }[] = [];
	const answered: { runId: string; run: boolean }[] = [];
	const shown: string[] = [];
	const limitsSeen: string[] = [];
	const events: HarnessConversationEvent[] = [];
	const approvals: (HarnessApproval | null)[] = [];
	const told: boolean[] = [];
	const leases = { out: 0, sealed: false };
	const afterRestart: (() => void)[] = [];
	const ended = vi.fn(async () => {});
	const worker = {
		runTurn: (request: HarnessTurnRequest, onEvent: Turn["emit"], deadlines: Turn["deadlines"], onConfirm: Turn["confirm"]) => new Promise<HarnessTurnResult>((resolve) => {
			turns.push({ request, deadlines, emit: onEvent, confirm: onConfirm, finish: (result = {}) => resolve({ runId: request.runId, outcome: "settled", extensionErrors: [], piVersion: "1.7.0", contextMessages: 0, lastText: "answer", activeTools: [], durationMs: 0, ...result }) });
		}),
		// The test decides whether the stop or the child's own end comes first.
		abort: (runId: string) => { aborted.push(runId); },
		abortToolCall: async (runId: string, toolCallId: string) => (toolAborts.push(`${runId} ${toolCallId}`), "aborting" as const),
		steer: (runId: string, steer: { id: string; text: string }) => (steered.push({ runId, ...steer }), true),
		answerConfirm: (runId: string, answer: { run: boolean }) => { answered.push({ runId, run: answer.run }); },
		showConfirm: (runId: string, confirmId: string, on: boolean) => { shown.push(`${runId} ${confirmId} ${on}`); },
	} as unknown as HarnessAccountWorker;
	const desk = new SubagentDesk({ push: (event) => events.push(event), now: () => Date.parse(AT), liveConfirmMs: () => 5_000, usageSink: (accountId) => (event) => { limitsSeen.push(`${accountId} ${event.type}`); }, limits });
	const chat = (key = "task-1", folder = dir): SubagentChat => ({
		projectId: "p", key, dir: folder,
		lease: () => {
			if (leases.sealed) return null;
			leases.out++;
			let out = true;
			return { key: "", release: () => { if (out) leases.out--; out = false; } };
		},
		pause: () => null,
		restarting: () => leases.sealed,
		afterRestart: (run) => void afterRestart.push(run),
		changed: () => {}, confirm: (approval) => approvals.push(approval), waits: (again) => void told.push(again), ended, subscription: () => false,
	});
	const launch = (label: string, params: Partial<SubagentParams> = {}, options: { from?: HarnessTurnRequest; chat?: SubagentChat; open?: () => Promise<HarnessAccountWorker>; routes?: Partial<SubagentRoutes>; kind?: SubagentKind } = {}) =>
		desk.launch(options.chat ?? chat(), options.from ?? parent(), { toolCallId: "call_1", params: { task: `do ${label}`, label, role: "worker", ...params } }, fixedRoutes(options.open ?? (async () => worker), options.routes), undefined, options.kind);
	const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
	/** The restart is over without happening: the gate opens, and what it held back goes on. */
	const reopen = () => {
		leases.sealed = false;
		for (const run of afterRestart.splice(0)) run();
	};
	return { told, reopen, desk, turns, steered, aborted, toolAborts, answered, shown, limitsSeen, events, approvals, leases, ended, chat, launch, tick, worker, ends: () => readLedger(dir).flatMap((record) => (record.type === "subagent-ended" ? [record] : [])), states: () => desk.active("task-1", dir).map((child) => `${child.label}:${child.state}`) };
}

describe("a restart holds back children that have not begun", () => {
	const start = (worker: HarnessAccountWorker) => () => ({
		routes: fixedRoutes(async () => worker), request: { cwd: "/w", taskEnv: { FRESH: "1" } }, approvals: true,
	});

	it("answers the call at once, holds no lease and runs nothing until the restart is called off, then starts it once", async () => {
		const { launch, leases, turns, tick, states, reopen, ends } = setup();
		leases.sealed = true;
		expect(launch("late")).toMatchObject({ ok: true, state: "held" });
		await tick();
		expect(turns).toHaveLength(0);
		expect(leases.out).toBe(0);
		expect(states()).toEqual(["late:setup"]);
		reopen();
		reopen();
		await tick();
		expect(turns.map((turn) => turn.request.prompt)).toEqual(["do late"]);
		expect(isSubagentHeld(dir, turns[0].request.sessionId)).toBe(false);
		turns[0].finish();
		await tick();
		expect(ends()).toHaveLength(1);
		expect(leases.out).toBe(0);
	});

	it("starts it once in the next dev3, with its work, fresh env and permissions, and never stores the old env", async () => {
		const before = setup();
		before.leases.sealed = true;
		before.launch("late", {}, { from: parent({ taskEnv: { TOKEN: "s3cret" } }) });
		const { sessionId } = subagentState(readLedger(dir)).children[0];
		expect(readFileSync(join(dir, "subagents", `${sessionId}.held.json`), "utf8")).not.toContain("s3cret");

		const next = setup();
		expect(next.desk.dead(next.chat())).toEqual([]);
		next.desk.adopt(next.chat(), start(next.worker));
		next.desk.adopt(next.chat(), start(next.worker));
		await next.tick();
		expect(next.turns).toHaveLength(1);
		expect(next.turns[0].request).toMatchObject({ runId: "run-1:sub:1", prompt: "do late", model: FIXED_ROUTE.model, cwd: "/w", sessionDir: join(dir, "subagents"), taskEnv: { FRESH: "1" } });
		expect(Atomics.load(next.turns[0].request.approvals as Int32Array, 0)).toBe(1);
		next.turns[0].finish();
		await next.tick();
		expect(next.ends()).toHaveLength(1);
	});
});

it("holds only the expired Bedrock child and resumes it once without rerunning its parent or a finished sibling", async () => {
	const { desk, launch, chat, turns, tick, ended, states, ends } = setup({ running: 1 });
	const waits: { runId: string; accountId: string; again: boolean }[] = [];
	const endCommands = vi.fn(async () => {});
	const scope = { ...chat(), commands: { call: vi.fn(async () => ({ ok: true as const, text: "" })), end: endCommands }, awsSessionEnded: (failure: (typeof waits)[number]) => waits.push(failure) };
	launch("bedrock", { task: "do the original work" }, { chat: scope, from: parent({ cwd: dir, model: { provider: "openai", id: "parent" } }), routes: {
		prepare: async () => ({ ok: true, route: { ...FIXED_ROUTE, accountId: "aws-child", model: { provider: "amazon-bedrock", id: "child" } }, images: [] }),
	} });
	launch("sibling", {}, { chat: scope, from: parent({ cwd: dir }) });
	await tick();
	const expired = turns[0];
	expired.finish({ outcome: "error", lastText: "", activeTools: ["bash", "read"], failure: { kind: "sign-in", provider: "amazon-bedrock", credential: "api_key", phase: "before-reply", session: "aws-sso" } });
	await tick();
	expect(waits).toEqual([{ runId: expired.request.runId, accountId: "aws-child", again: false }]);
	expect(states()).toEqual(["bedrock:aws-sign-in", "sibling:running"]);
	expect(ended).not.toHaveBeenCalled();
	expect(endCommands).not.toHaveBeenCalled();
	turns[1].finish();
	await tick();
	expect(desk.resumeAwsSignIn(scope.key, expired.request.runId, "parent-account", dir)).toBe(false);
	expect(desk.resumeAwsSignIn(scope.key, expired.request.runId, "aws-child", dir)).toBe(true);
	expect(desk.resumeAwsSignIn(scope.key, expired.request.runId, "aws-child", dir)).toBe(false);
	await tick();
	expect(turns.map(({ request }) => request.prompt)).toEqual(["do the original work", "do sibling", "do the original work"]);
	expect(turns[2].request).toMatchObject({ runId: expired.request.runId, sessionId: expired.request.sessionId, model: expired.request.model });
	const resumed = turns[2];
	const sessionFile = join(dir, "subagents", `qa_${resumed.request.sessionId}.jsonl`);
	const timestamp = new Date().toISOString();
	const entries = [
		{ type: "session", id: resumed.request.sessionId },
		{ type: "message", id: "ask", parentId: null, message: { role: "user", content: resumed.request.prompt } },
		{ type: "message", id: "call", parentId: "ask", message: { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: "once", name: "bash", arguments: {} }] } },
		{ type: "message", id: "result", parentId: "call", message: { role: "toolResult", toolCallId: "once", content: "completed once" } },
		{ type: "message", id: "error", parentId: "result", message: { role: "assistant", stopReason: "error", content: [] } },
	];
	resumed.emit({ type: "tool_execution_start", toolCallId: "once", toolName: "bash", args: {} });
	resumed.emit({ type: "tool_execution_end", toolCallId: "once", toolName: "bash", result: {}, isError: false });
	writeFileSync(sessionFile, entries.map((entry) => JSON.stringify({ ...entry, timestamp })).join("\n") + "\n");
	resumed.finish({ outcome: "error", lastText: "", sessionFile, failure: { kind: "sign-in", provider: "amazon-bedrock", credential: "api_key", phase: "before-reply", session: "aws-sso" } });
	await tick();
	expect(waits[waits.length - 1]).toEqual({ runId: expired.request.runId, accountId: "aws-child", again: false });
	expect(desk.resumeAwsSignIn(scope.key, expired.request.runId, "aws-child", dir)).toBe(true);
	await vi.waitFor(() => expect(turns).toHaveLength(4));
	expect(turns[3].request).toMatchObject({ sessionId: expired.request.sessionId, goOn: { since: expect.any(String) }, subagent: { continues: true } });
	expect(turns[3].request).not.toHaveProperty("resumeEntryId");
	turns[3].finish({ sessionFile });
	await desk.settled(scope.key);
	expect(ends().map(({ details }) => [details.label, details.outcome, details.toolCalls])).toEqual([["sibling", "settled", 0], ["bedrock", "settled", 1]]);
});

it("asks for no second AWS sign-in when dev3 restarts before the child is back at work", async () => {
	const before = setup();
	const scope = { ...before.chat(), awsSessionEnded: () => {} };
	before.launch("bedrock", {}, { chat: scope, from: parent({ cwd: dir }) });
	await before.tick();
	const { runId } = before.turns[0].request;
	before.turns[0].finish({ outcome: "error", lastText: "", failure: { kind: "sign-in", provider: "amazon-bedrock", credential: "api_key", phase: "before-reply", session: "aws-sso" } });
	await before.tick();
	before.leases.sealed = true;
	expect(before.desk.resumeAwsSignIn(scope.key, runId, "contract", dir)).toBe(true);
	expect(before.turns).toHaveLength(1);

	const next = setup();
	const asked = vi.fn();
	next.desk.adopt({ ...next.chat(), awsSessionEnded: asked }, () => ({ routes: fixedRoutes(async () => next.worker), request: { cwd: dir, taskEnv: {} }, approvals: false }));
	await vi.waitFor(() => expect(next.turns.map(({ request }) => request.runId)).toEqual([runId]));
	expect(asked).not.toHaveBeenCalled();
});

it("ends a child stopped while it waits for AWS with what it did, only after its commands", async () => {
	const { desk, launch, chat, turns, tick, ends, leases } = setup();
	let ended!: () => void;
	const scope = { ...chat(), awsSessionEnded: () => {}, commands: { call: vi.fn(), end: () => new Promise<void>((resolve) => (ended = resolve)) } };
	launch("bedrock", {}, { chat: scope, from: parent({ cwd: dir }) });
	await tick();
	const { sessionId } = turns[0].request;
	const timestamp = new Date().toISOString();
	mkdirSync(join(dir, "subagents"), { recursive: true });
	writeFileSync(join(dir, "subagents", `qa_${sessionId}.jsonl`), [
		{ type: "session", id: sessionId },
		{ type: "message", id: "ask", parentId: null, message: { role: "user", content: "do bedrock" } },
		{ type: "message", id: "said", parentId: "ask", message: { role: "assistant", stopReason: "toolUse", content: [{ type: "text", text: "found it" }] } },
	].map((entry) => JSON.stringify({ ...entry, timestamp })).join("\n") + "\n");
	turns[0].finish({ outcome: "error", lastText: "", failure: { kind: "sign-in", provider: "amazon-bedrock", credential: "api_key", phase: "before-reply", session: "aws-sso" } });
	await tick();
	expect(desk.stop(scope.key, "user-aborted")).toBe(1);
	expect(desk.stop(scope.key, "user-aborted")).toBe(1);
	await tick();
	expect(ends()).toEqual([]);
	expect(leases.out).toBe(1);
	ended();
	await desk.settled(scope.key);
	expect(leases.out).toBe(0);
	expect(ends().map(({ details }) => [details.outcome, details.stopCause, details.sessionFile])).toEqual([["aborted", "user-aborted", `subagents/qa_${sessionId}.jsonl`]]);
	expect(readFileSync(join(dir, "subagents", `${sessionId}.answer.md`), "utf8")).toBe("found it");
});

it("goes on without asking when a sibling's AWS sign-in was done as its request failed", async () => {
	const { launch, chat, turns, tick } = setup();
	const asked = vi.fn();
	launch("late", {}, { chat: { ...chat(), awsSessionEnded: asked, awsJustSignedIn: () => true }, from: parent({ cwd: dir }) });
	await tick();
	const expired = { outcome: "error" as const, lastText: "", failure: { kind: "sign-in" as const, provider: "amazon-bedrock", credential: "api_key" as const, phase: "before-reply" as const, session: "aws-sso" as const } };
	turns[0].finish(expired);
	await vi.waitFor(() => expect(turns).toHaveLength(2));
	expect(asked).not.toHaveBeenCalled();
	turns[1].finish(expired);
	await tick();
	expect(asked).toHaveBeenCalledTimes(1);
	expect(turns).toHaveLength(2);
});

describe("SubagentDesk launch", () => {
	it("refuses past the outstanding limit, leaving nothing behind", () => {
		const { launch } = setup({ outstanding: 1 });
		launch("a");
		expect(launch("b")).toEqual({ ok: false, error: "not started: 1 subagents already run or wait. Start more once some have ended" });
		expect(readLedger(dir)).toHaveLength(1);
	});

	it("gives each child its own id though the provider repeats a call id, and counts on after a restart (issue 2918, review 2665 W1)", () => {
		const first = setup();
		first.launch("a");
		first.launch("b");
		const next = setup();
		next.launch("c");
		next.launch("d", {}, { from: parent({ runId: "run-2" }) });
		expect(readLedger(dir).flatMap((record) => (record.type === "subagent-started" ? [record.id] : []))).toEqual(["run-1:sub:1", "run-1:sub:2", "run-1:sub:3", "run-2:sub:1"]);
	});
});

describe("SubagentDesk routes", () => {
	const RED: SubagentRoute = { ...FIXED_ROUTE, accountId: "red", accountLabel: "Red", model: { provider: "fake", id: "first" }, modelLabel: "First", thinkingLevel: "high", payment: "subscription" };
	/** Routes the test settles by hand, one per child. */
	const byHand = () => {
		const waiting = new Map<string, { settle: (prepared: PreparedSubagent) => void; signal: AbortSignal }>();
		const prepare: SubagentRoutes["prepare"] = ({ label }, signal) => new Promise((settle) => waiting.set(label, { settle, signal }));
		return { prepare, settle: (label: string, route = RED) => waiting.get(label)?.settle({ ok: true, route, images: [] }), refuse: (label: string, prepared: PreparedSubagent) => waiting.get(label)?.settle(prepared), aborted: (label: string) => waiting.get(label)?.signal.aborted };
	};

	it("runs a child on its route's model, effort and images, and keeps the route on record", async () => {
		const { launch, tick, turns, ends } = setup();
		const images = [{ type: "image" as const, data: "AAAA", mimeType: "image/png" }];
		launch("look", { role: "vision" }, { routes: { prepare: async () => ({ ok: true, route: RED, images }) } });
		await tick();
		expect(turns[0].request).toMatchObject({ model: RED.model, thinkingLevel: "high", images });
		turns[0].finish();
		await tick();
		expect(ends()[0].details).toMatchObject({ model: "fake/first", modelLabel: "First", route: RED });
		expect(liveSubagents(readLedger(dir))).toEqual([]);
	});

	it("says at once that a child waits for the user's choice, tells its parent again when that takes long, and a stop ends the wait", async () => {
		const { launch, desk, chat, states, turns, told, ends, tick } = setup({ tellAgainMs: 20 });
		let signal: AbortSignal | undefined;
		const prepare: SubagentRoutes["prepare"] = (_spawn, stopped, asks) => {
			signal = stopped;
			asks("its account is at its limit");
			return new Promise(() => {});
		};
		expect(await desk.answered(chat(), launch("a", {}, { routes: { prepare } }))).toMatchObject({ ok: true, state: "choosing", why: "its account is at its limit" });
		expect(states()).toEqual(["a:choosing"]);
		expect(told).toEqual([]);
		await vi.waitFor(() => expect(told).toEqual([true]));
		expect(subagentState(readLedger(dir)).waits).toMatchObject([{ again: true, child: { label: "a" } }]);
		expect(turns).toHaveLength(0);
		desk.stopFor(chat(), { to: subagentHandle("run-1:sub:1"), task: "not needed", stop: true });
		await tick();
		expect(signal?.aborted).toBe(true);
		expect(ends()).toHaveLength(1);
		expect(subagentState(readLedger(dir)).waits).toEqual([]);
	});

	it("moves to another subscription when the first one turns it away before any work, and never once it has worked", async () => {
		const host = setup();
		const refused: Partial<HarnessTurnResult> = { outcome: "error", error: "usage limit", failure: { kind: "usage-limit", provider: "anthropic", credential: "oauth", phase: "before-reply" }, sessionFile: join(dir, "refused.jsonl") };
		writeFileSync(join(dir, "refused.jsonl"), "{}");
		const failed = vi.fn();
		const queued: (string | undefined)[] = [];
		host.launch("a", {}, { routes: { failed, prepare: async (spawn) => (queued.push(spawn.queued?.accountId), { ok: true, route: { ...FIXED_ROUTE, accountId: queued.length === 1 ? "full" : "free", payment: "subscription", auto: true }, images: [] }) } });
		await host.tick();
		host.turns[0].finish(refused);
		await vi.waitFor(() => expect(host.turns).toHaveLength(2));
		expect(queued).toEqual([undefined, "full"]);
		expect(failed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ accountId: "full" }), expect.anything());
		expect(existsSync(join(dir, "refused.jsonl"))).toBe(false);
		host.turns[1].emit({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash", args: {} });
		host.turns[1].finish(refused);
		await vi.waitFor(() => expect(host.ends()).toHaveLength(1));
		expect(host.turns).toHaveLength(2);
	});

	it("waits for its chat's account when a limit meets its very first request, and tries it once more", async () => {
		const host = setup();
		const route = { ...FIXED_ROUTE, payment: "api" as const, from: "inherit" as const, always: true as const };
		const queued: unknown[] = [];
		host.launch("a", {}, { routes: { failed: vi.fn(), prepare: async (spawn) => (queued.push(spawn.queued), { ok: true, route, images: [] }) } });
		await host.tick();
		const refused: Partial<HarnessTurnResult> = { outcome: "error", error: "usage limit", failure: { kind: "usage-limit", provider: "anthropic", credential: "oauth", phase: "before-reply" } };
		host.turns[0].finish(refused);
		await vi.waitFor(() => expect(host.turns).toHaveLength(2));
		// Not as one whose "always" was taken back: a "no" to the limit covers it.
		expect(queued).toEqual([undefined, { ...route, always: undefined }]);
		host.turns[1].finish(refused);
		await vi.waitFor(() => expect(host.ends()).toHaveLength(1));
	});

	it("brings the card back each time the subscription the user moved it to is at its limit on the first request, also once it has worked, and never takes a kept key", async () => {
		const host = setup();
		const [sol, opus] = [{ provider: "openai", id: "sol" }, { provider: "anthropic", id: "opus" }];
		const option = { contextWindow: 200_000, thinkingLevels: [], images: false };
		const spent = new Set<string>();
		const routing = new SubagentRouting({
			accounts: async () => [
				// One account signed in to both: a limit on one provider says nothing of the other.
				{ id: "both", label: "Both", signedIn: true, signIns: [{ provider: "openai", type: "oauth" }, { provider: "anthropic", type: "oauth" }] },
				{ id: "key", label: "Key", signedIn: true, signIns: [{ provider: "anthropic", type: "api_key" }] },
			],
			models: async (id: string) => (id === "both" ? [{ ...option, ...sol, name: "Sol" }, { ...option, ...opus, name: "Opus" }] : [{ ...option, ...opus, name: "Opus" }]),
			worker: async () => host.worker,
			shared: () => ({}), saveShared: async () => {}, saveAccounts: async () => {},
			chosenAccounts: () => ({ anthropic: { accountId: "key", payment: "api", pinned: true } }),
			limits: { out: (id: string, provider: string) => (spent.has(`${id} ${provider}`) ? { until: null, spent: true } : null), noteRefused: (id: string, provider: string) => void spent.add(`${id} ${provider}`), release: () => {}, auto: async () => ({ ok: false, why: "no-account" }) },
		} as unknown as ConstructorParameters<typeof SubagentRouting>[0]);
		const accounts = (): HarnessComposerAccount[] => [{ id: "both", label: "Both", signedIn: true, signIns: [{ provider: "openai", type: "oauth" }, { provider: "anthropic", type: "oauth" }] }];
		const { take, bind } = memorySubscriptions("chat", accounts, { openai: { mode: "picked", accountId: "both" }, anthropic: { mode: "picked", accountId: "both" } });
		const chat = { id: "chat", take, bind, runsOn: async () => null, choices: async () => ({}), saveChoices: async () => {}, images: async () => ({ images: [] }), setupChanged: () => {} };
		const session = { accountId: "both", model: sol, thinkingLevel: null, payment: "subscription" as const };
		host.launch("a", {}, { from: parent({ cwd: dir }), routes: {
			prepare: (spawn, signal, asks) => routing.prepare(chat, { ...spawn, session }, signal, asks),
			open: (route, role) => routing.open(route, role, "", "chat"),
			failed: (route, end) => routing.failed(route, end),
		} });
		const refuse = async (turn: number, provider: string) => {
			await vi.waitFor(() => expect(host.turns).toHaveLength(turn));
			host.turns[turn - 1].finish({ outcome: "error", error: "usage limit", failure: { kind: "usage-limit", provider, credential: "oauth", phase: "before-reply" } });
		};
		const card = async (provider: string) => {
			await vi.waitFor(() => expect(routing.setup("chat")).toMatchObject([{ account: { provider }, moves: { jobs: ["run-1:sub:1"] } }]));
			return routing.setup("chat")[0].key;
		};
		const move = async (key: string, model: typeof sol) => {
			spent.delete(`both ${model.provider}`);
			expect(await routing.answer("chat", [{ key, pick: { model, thinkingLevel: null }, accountId: "both", payment: "subscription" }], "shared")).toEqual({ problems: {} });
		};
		await refuse(1, "openai");
		await move(await card("openai"), opus);
		await refuse(2, "anthropic");
		await move(await card("anthropic"), sol);
		await refuse(3, "openai");
		await move(await card("openai"), opus);
		await vi.waitFor(() => expect(host.turns).toHaveLength(4));
		host.turns[3].emit({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash", args: {} });
		host.turns[3].emit({ type: "tool_execution_end", toolCallId: "c1", toolName: "bash", result: {} });
		await refuse(4, "anthropic");
		// It has worked by then, and waits as well: it goes on where it stood.
		await card("anthropic");
		expect([host.turns.map(({ request }) => request.model), host.ends()]).toEqual([[sol, opus, sol, opus], []]);
	});

	it("asks again when Auto takes over from the user's pick on an account that refused the job before that pick", async () => {
		const host = setup();
		const picked: SubagentRoute = { ...FIXED_ROUTE, payment: "subscription", from: "attempt" };
		const routes: SubagentRoute[] = [{ ...picked, accountId: "first", from: "inherit" }, { ...picked, accountId: "second" }, { ...picked, accountId: "first", auto: true }];
		const asked = vi.fn();
		host.launch("a", {}, { routes: { prepare: async () => {
			const route = routes.shift();
			return route ? { ok: true, route, images: [] } : (asked(), new Promise(() => {}));
		} } });
		for (const turn of [1, 2, 3]) {
			await vi.waitFor(() => expect(host.turns).toHaveLength(turn));
			host.turns[turn - 1].finish({ outcome: "error", error: "usage limit", failure: { kind: "usage-limit", provider: "fake", credential: "oauth", phase: "before-reply" } });
		}
		await vi.waitFor(() => expect(asked).toHaveBeenCalledOnce());
		expect(host.ends()).toEqual([]);
	});

	it("looks for no other account when the key the user picked for this start is at its limit", async () => {
		const host = setup();
		host.launch("a", {}, { routes: { prepare: async () => ({ ok: true, route: { ...FIXED_ROUTE, from: "attempt" }, images: [] }) } });
		await host.tick();
		host.turns[0].finish({ outcome: "error", error: "usage limit", failure: { kind: "usage-limit", provider: "anthropic", credential: "api_key", phase: "before-reply" } });
		await vi.waitFor(() => expect(host.ends()).toMatchObject([{ details: { outcome: "error" } }]));
		expect(host.turns).toHaveLength(1);
	});

	it("ends only the child whose route the user cancelled, and tells its parent why", async () => {
		const { launch, tick, ends, states, ended } = setup();
		const hand = byHand();
		launch("cancelled", {}, { routes: { prepare: hand.prepare } });
		launch("other");
		await tick();
		hand.refuse("cancelled", { ok: false, code: "cancelled", message: "the user chose nobody for the worker role" });
		await tick();
		expect(ends().map(({ details }) => [details.label, details.outcome, details.error])).toEqual([["cancelled", "aborted", "the user chose nobody for the worker role"]]);
		expect(ended).toHaveBeenCalledTimes(1);
		expect(states()).toEqual(["other:running"]);
	});
});

describe("the user's own subagent", () => {
	const reviewer: SubagentKind = { id: "k", name: "Reviewer", when: "Reviews.", access: "read", instructions: "Look for bugs.", choice: { model: { provider: "p", id: "one" }, thinkingLevel: null }, projectId: null, revision: 1, updatedAt: AT };
	const own = { id: "k", name: "Reviewer" };

	it("tells it the user's instructions after dev3's rules, and is named by them on every record", async () => {
		const { launch, turns, tick, desk, events, ends } = setup();
		expect(launch("a", { role: "scout" }, { kind: reviewer })).toMatchObject({ ok: true, role: "scout", own });
		await tick();
		const [part, ...more] = turns[0].request.appendSystemPrompt ?? [];
		expect(more).toEqual([]);
		expect(part.text).toMatch(/You are a subagent[\s\S]+"Reviewer"[\s\S]+Look for bugs\.$/);
		expect(turns[0].request.subagent?.role).toBe("scout");
		expect(desk.active("task-1", dir)[0]).toMatchObject({ role: "scout", own });
		expect(events.find((event) => event.kind === "subagent-started")).toMatchObject({ own });
		turns[0].finish();
		await tick();
		expect(ends()[0].details).toMatchObject({ role: "scout", own });
	});
});

describe("SubagentDesk ends", () => {
	it("records the end before it tells anyone, and holds the restart until the result is handed on", async () => {
		const { launch, turns, tick, ended, leases, ends, desk } = setup();
		launch("a");
		await tick();
		let handed: () => void = () => {};
		ended.mockImplementation(() => {
			expect(ends()).toHaveLength(1);
			return new Promise<void>((resolve) => (handed = resolve));
		});
		turns[0].finish({ lastText: "found it" });
		await tick();
		expect(desk.count("task-1")).toBe(0);
		expect(leases.out).toBe(1);
		handed();
		await tick();
		expect(leases.out).toBe(0);
		expect(subagentPart(dir, subagentState(readLedger(dir)).notices[0].child)).toMatchObject({ kind: "subagent", handle: subagentHandle("run-1:sub:1"), answer: "found it" });
	});
});

describe("SubagentDesk stop", () => {
	it("stops one child and leaves the others", async () => {
		const { desk, launch, turns, tick, aborted, states, ends } = setup();
		launch("a");
		launch("b");
		await tick();
		expect(desk.stop("task-1", "user-aborted", { id: "run-1:sub:2" })).toBe(1);
		expect(aborted).toEqual(["run-1:sub:2"]);
		expect(states()).toEqual(["a:running", "b:stopping"]);
		turns[1].finish({ outcome: "aborted", lastText: "" });
		await tick();
		expect(ends()[0]).toMatchObject({ details: { label: "b", outcome: "aborted", stopCause: "user-aborted" } });
		expect(ends()[0].quiet).toBeUndefined();
	});

	it("touches only its own chat", async () => {
		const other = mkdtempSync(join(tmpdir(), "dev3-subagent-desk-"));
		const { desk, launch, chat, tick, aborted } = setup();
		launch("a");
		launch("b", {}, { chat: chat("task-1/chat/2", other), from: parent({ runId: "run-9", sessionDir: other }) });
		await tick();
		desk.stop("task-1", "cancelled");
		expect(aborted).toEqual(["run-1:sub:1"]);
		expect(desk.count("task-1/chat/2")).toBe(1);
		rmSync(other, { recursive: true, force: true });
	});

	it("aborts a call inside the child it names, and only one that runs and can be", async () => {
		const { desk, launch, turns, tick, toolAborts } = setup();
		launch("a");
		await tick();
		turns[0].emit({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash", args: {} });
		turns[0].emit({ type: "tool_execution_start", toolCallId: "c2", toolName: "read", args: {} });
		const abort = (id: string, call: string) => desk.abortTool("task-1", id, call);
		expect(await Promise.all([abort("run-1:sub:1", "c1"), abort("run-1:sub:1", "c2"), abort("run-1:sub:1", "c9"), abort("run-1:sub:7", "c1")])).toEqual(["aborting", "unsupported", "not-running", "stale"]);
		expect(toolAborts).toEqual(["run-1:sub:1 c1"]);
	});
});

describe("SubagentDesk approvals", () => {
	const hash = argsHash({ command: "rm x" });
	const ask = (confirmId: string): HarnessConfirmMessage => ({ type: "confirm", confirmId, calls: [{ toolCallId: "t", name: "bash", argsHash: hash, gated: true, summary: "bash: rm x", arguments: { command: "rm x" } }] });

	it("shows a child's question under its name and takes only the answer that names it", async () => {
		const { desk, launch, turns, tick, answered, approvals, states } = setup();
		launch("cleaner");
		await tick();
		turns[0].confirm(ask("q1"));
		const approval = desk.asking("task-1")[0].live.approval;
		expect(approval.subagent).toEqual({ id: "run-1:sub:1", label: "cleaner" });
		expect(states()).toEqual(["cleaner:approval"]);
		expect(desk.decide("task-1", { parkedAt: approval.parkedAt, argsHashes: ["other"] }, true)).toBe(false);
		expect(desk.decide("task-1", { parkedAt: approval.parkedAt, argsHashes: [hash] }, true)).toBe(true);
		expect(answered).toEqual([{ runId: "run-1:sub:1", run: true }]);
		// A second click answers nothing.
		expect(desk.decide("task-1", { parkedAt: approval.parkedAt, argsHashes: [hash] }, false)).toBe(false);
		turns[0].confirm({ type: "confirm-closed", confirmId: "q1", outcome: "run" } as HarnessConfirmMessage);
		expect(approvals[approvals.length - 1]).toBeNull();
	});

	it("changes the permissions of children at work and queued", async () => {
		const { desk, launch, turns, tick } = setup({ running: 1 });
		launch("a");
		launch("b");
		await tick();
		const on = (turn: Turn) => Atomics.load(turn.request.approvals as Int32Array, 0);
		expect(on(turns[0])).toBe(0);
		desk.setApprovals("task-1", true);
		expect(on(turns[0])).toBe(1);
		turns[0].finish();
		await tick();
		expect(on(turns[1])).toBe(1);
	});
});

const details = (id: string, over: Partial<SubagentDetails> = {}): SubagentDetails => ({ subagentId: id, toolCallId: "c", label: id, role: "worker", outcome: "settled", usage: NO_USAGE, durationMs: 0, queuedMs: 0, notRun: [], ...over });
const started = (id: string, over: Partial<Extract<LedgerRecord, { type: "subagent-started" }>> = {}): LedgerRecord => ({ type: "subagent-started", at: AT, id, runId: "run-1", toolCallId: "c", handle: subagentHandle(id), label: id, role: "worker", sessionId: `s-${id}`, pid: 999_999, instance: "old", ...over });
const end = (id: string, notice: string, over: Partial<Extract<LedgerRecord, { type: "subagent-ended" }>> = {}): LedgerRecord => ({ type: "subagent-ended", at: AT, id, notice, details: details(id), ...over });
const runStart = (runId: string, over: Partial<Extract<LedgerRecord, { type: "run-start" }>> = {}): LedgerRecord => ({ type: "run-start", runId, at: AT, pid: 1, instance: "x", ...over });
const runEnd = (runId: string, outcome: HarnessTurnResult["outcome"], over: Partial<Extract<LedgerRecord, { type: "run-end" }>> = {}): LedgerRecord => ({ type: "run-end", runId, at: AT, outcome, piVersion: "1.7.0", ...over });
const steer = (runId: string, inbox: string): LedgerRecord => ({ type: "steer", runId, at: AT, inbox });
const waiting = (records: readonly LedgerRecord[]) => subagentState(records).notices.map((notice) => notice.notice);

describe("subagentState", () => {
	it("counts a result as heard once a run took it, by steer, prompt or note, and not when that run never reached the model", () => {
		const base = [started("a"), started("b"), started("c"), end("a", "na"), end("b", "nb"), end("c", "nc")];
		expect(waiting([...base, runStart("r", { inbox: ["na"], told: ["nb"] }), steer("r", "nc")])).toEqual([]);
		expect(waiting([...base, runStart("r", { inbox: ["na"], told: ["nb"] }), runEnd("r", "error", { promptSent: false })])).toEqual(["na", "nb", "nc"]);
		expect(waiting([...base, runStart("r"), steer("r", "nc"), runEnd("r", "settled", { steersUndelivered: ["nc"] })])).toEqual(["na", "nb", "nc"]);
	});
});

describe("lostSubagentResults", () => {
	const took = [started("a"), end("a", "na"), runStart("r"), steer("r", "na")];

	it("returns a lost result once, under a new id", () => {
		const { desk } = setup();
		for (const record of [...took, runEnd("r", "error")]) appendLedger(dir, record);
		expect(desk.returnLost(dir, null)).toBe(true);
		expect(waiting(readLedger(dir))).toHaveLength(1);
		expect(waiting(readLedger(dir))).not.toEqual(["na"]);
		expect(desk.returnLost(dir, null)).toBe(false);
	});
});

describe("SubagentDesk.reconcile", () => {
	it("ends as interrupted, once, the children of a dev3 that is gone, and starts none again", async () => {
		const { desk, chat, turns, ends } = setup();
		appendLedger(dir, started("run-0:sub:1", { pid: process.pid, instance: "before" }));
		appendLedger(dir, started("run-0:sub:2", { pid: process.pid, instance: "before" }));
		appendLedger(dir, end("run-0:sub:2", "n2"));
		await Promise.all([desk.reconcile(chat()), desk.reconcile(chat())]);
		await desk.reconcile(chat());
		expect(ends().map((record) => [record.id, record.details.outcome])).toEqual([["run-0:sub:2", "settled"], ["run-0:sub:1", "interrupted"]]);
		expect(turns).toHaveLength(0);
		expect(liveSubagents(readLedger(dir))).toEqual([]);
	});
});

describe("a parent writes to its subagent, or stops it", () => {
	const HANDLE = subagentHandle("run-1:sub:1");
	/** What the worker leaves behind: the session a later run goes on in. */
	const store = (sessionId: string) => {
		mkdirSync(join(dir, "subagents"), { recursive: true });
		writeFileSync(join(dir, "subagents", `2026_${sessionId}.jsonl`), "{}\n");
		return join(dir, "subagents", `2026_${sessionId}.jsonl`);
	};
	const starts = () => readLedger(dir).flatMap((record) => (record.type === "subagent-started" ? [record] : []));
	const say = ({ desk, chat }: ReturnType<typeof setup>, task: string) => desk.tell(chat(), "call_2", { to: HANDLE, task });
	/** As `HarnessConversations` sends one: into the run at work, else as one more run. */
	const write = (host: ReturnType<typeof setup>, task: string, routes: Partial<SubagentRoutes> = {}) => {
		const finished = () => host.desk.finished(host.chat(), HANDLE);
		return say(host, task) ?? ("error" in finished() ? finished() : host.desk.goOn(host.chat(), parent({ runId: "run-2" }), { toolCallId: "call_3" }, { to: HANDLE, task }, finished() as FinishedSubagent, fixedRoutes(async () => host.worker, routes)));
	};

	it("loses no message to the child's end, and starts one run for all that came too late", async () => {
		const host = setup();
		host.launch("a");
		await host.tick();
		for (const task of ["read", "late one", "late two"]) expect(say(host, task)).toMatchObject({ ok: true, act: "message", state: "running" });
		host.turns[0].emit({ type: STEER_DELIVERED, steerId: host.steered[0].id });
		host.turns[0].finish({ sessionFile: store(host.turns[0].request.sessionId) });
		await host.tick();
		expect(host.ends().map((end) => end.details.goesOn)).toEqual([true]);
		expect(host.turns).toHaveLength(2);
		const { prompt, sessionId, subagent } = host.turns[1].request;
		expect(prompt).toContain("late one");
		expect(prompt).toContain("late two");
		expect(prompt).not.toContain("<agent-message>\nread");
		expect(prompt).toContain("not the user's word");
		expect({ sessionId, continues: subagent?.continues }).toEqual({ sessionId: host.turns[0].request.sessionId, continues: true });
		// One more finds that run at work and starts no third.
		expect(write(host, "and this")).toMatchObject({ act: "message" });
		host.turns[1].emit({ type: STEER_DELIVERED, steerId: host.steered[3].id });
		host.turns[1].finish({ lastText: "second" });
		await host.tick();
		expect(host.turns).toHaveLength(2);
		expect(subagentState(readLedger(dir)).notices.map(({ child }) => subagentPart(dir, child)?.answer)).toEqual(["answer", "second"]);
		expect(host.leases.out).toBe(0);
	});

	it("starts one run for two messages to a finished child, under the same name and within the limits", async () => {
		const host = setup({ outstanding: 1 });
		host.launch("a", { role: "scout" });
		await host.tick();
		host.turns[0].finish({ sessionFile: store(host.turns[0].request.sessionId) });
		await host.tick();
		expect(write(host, "one")).toMatchObject({ ok: true, handle: HANDLE, role: "scout", run: 2 });
		expect(write(host, "two")).toMatchObject({ ok: true, act: "message" });
		expect(host.launch("other")).toMatchObject({ ok: false });
		await host.tick();
		expect(host.turns).toHaveLength(2);
		expect(host.turns[1].request).toMatchObject({ runId: "run-2:sub:1", model: FIXED_ROUTE.model, subagent: { role: "scout", continues: true } });
		// The second one reached it before or after its worker took it, and either way once.
		expect([host.turns[1].request.prompt, ...host.steered.map((each) => each.text)].join().split("<agent-message>\ntwo")).toHaveLength(2);
	});

	it("waits for the user before a key paid for one run pays for the next, keeps every message and starts once", async () => {
		const host = setup();
		const answers: ((prepared: PreparedSubagent) => void)[] = [];
		const prepare: SubagentRoutes["prepare"] = ({ goesOn }, _signal, asks) => {
			expect(goesOn).toEqual(FIXED_ROUTE);
			asks("only an API key could pay for it");
			return new Promise((resolve) => answers.push(resolve));
		};
		host.launch("a");
		await host.tick();
		host.turns[0].finish({ outcome: "error", error: "boom", sessionFile: store(host.turns[0].request.sessionId) });
		await host.tick();
		const sent = write(host, "one", { prepare });
		expect(await host.desk.answered(host.chat(), sent as Extract<typeof sent, { ok: boolean }>)).toMatchObject({ ok: true, run: 2, state: "choosing", why: "only an API key could pay for it" });
		// Stopped while it waits, it can still be written to, and asks again.
		host.desk.stopFor(host.chat(), { to: HANDLE, task: "" });
		await host.tick();
		expect(write(host, "two", { prepare })).toMatchObject({ ok: true, run: 3 });
		expect(write(host, "three", { prepare })).toMatchObject({ ok: true, act: "message", state: "choosing" });
		await host.tick();
		expect(host.turns).toHaveLength(1);
		answers[1]({ ok: true, route: FIXED_ROUTE, images: [] });
		await host.tick();
		expect(host.turns).toHaveLength(2);
		expect(host.turns[1].request).toMatchObject({ sessionId: host.turns[0].request.sessionId, prompt: expect.stringMatching(/two[^]*three/), subagent: { continues: true } });
	});

	it("asks again for a child, a copy of its chat or one going on, whose Always was taken back while it was in line, and starts it once", async () => {
		const host = setup({ running: 1 });
		const always = { ...FIXED_ROUTE, from: "lower" as const, always: true as const };
		let kept = true;
		const queued: boolean[] = [];
		const answers: (() => void)[] = [];
		const routes: Partial<SubagentRoutes> = {
			prepare: (spawn) => {
				queued.push(!!spawn.queued);
				if (!spawn.queued) return Promise.resolve({ ok: true, route: always, images: [] });
				return new Promise((resolve) => answers.push(() => resolve({ ok: true, route: { ...always, always: undefined }, images: [] })));
			},
			open: async (route) => (route.always && !kept ? { ok: false, code: "unasked" } : { ok: true, worker: host.worker }),
		};
		host.launch("a", {}, { routes });
		await host.tick();
		host.turns[0].finish({ sessionFile: store(host.turns[0].request.sessionId) });
		await vi.waitFor(() => expect(host.ends()).toHaveLength(1));
		host.launch("b", {}, { routes });
		await host.tick();
		const copy = { session: { model: FIXED_ROUTE.model, thinkingLevel: null, payment: "api" as const }, accountId: FIXED_ROUTE.accountId, snapshot: "the copy" };
		expect(host.desk.launch(host.chat(), parent(), { ...copy, toolCallId: "call_1", params: { task: "do c", label: "c", role: "worker", fork: true } }, fixedRoutes(async () => host.worker, routes))).toMatchObject({ ok: true });
		write(host, "more", routes);
		await host.tick();
		kept = false;
		host.turns[1].finish();
		await vi.waitFor(() => expect(answers).toHaveLength(2));
		expect(host.turns).toHaveLength(2);
		expect(queued).toEqual([false, false, false, false, true, true]);
		for (const answer of answers) answer();
		await vi.waitFor(() => expect(host.turns).toHaveLength(3));
		host.turns[2].finish();
		await vi.waitFor(() => expect(host.turns).toHaveLength(4));
		expect(host.turns.slice(2).map(({ request }) => request.prompt).join()).toMatch(/do c[^]*more/);
		expect(host.turns[2].request.subagent?.snapshot).toBe("the copy");
	});

	it.each(["its dev3 died before it began", "its worker went before it took its prompt, and a restart came"])("asks again when %s, and loses no message", async (how) => {
		const died = how.startsWith("its dev3");
		const always = { ...FIXED_ROUTE, from: "lower" as const, always: true as const };
		const first = setup();
		let kept = true;
		first.launch("a", {}, { from: parent({ cwd: dir }), routes: { prepare: async () => ({ ok: true, route: always, images: [] }), open: () => (died ? new Promise(() => {}) : Promise.resolve(kept ? { ok: true, worker: first.worker } : { ok: false, code: "unasked" })) } });
		await first.tick();
		if (!died) {
			say(first, "IMPORTANT");
			kept = false;
			first.leases.sealed = true;
			first.turns[0].finish({ outcome: "interrupted", stopCause: "worker-stopped", promptSent: false });
			await first.tick();
		}
		const next = setup();
		const asked: (() => void)[] = [];
		const routes = fixedRoutes(async () => next.worker, {
			prepare: () => new Promise((resolve) => asked.push(() => resolve({ ok: true, route: FIXED_ROUTE, images: [] }))),
			open: async (route) => (route.always ? { ok: false, code: "unasked" } : { ok: true, worker: next.worker }),
		});
		next.desk.adopt(next.chat(), () => ({ routes, request: { cwd: dir, taskEnv: {} }, approvals: true }));
		await vi.waitFor(() => expect(asked).toHaveLength(1));
		expect(next.turns).toHaveLength(0);
		asked[0]();
		await vi.waitFor(() => expect(next.turns).toHaveLength(1));
		expect(next.turns[0].request.prompt).toMatch(died ? /do a/ : /do a[^]*IMPORTANT/);
	});

	it("adds a message to a child that has not begun, through a restart too", async () => {
		const before = setup();
		before.leases.sealed = true;
		before.launch("late");
		expect(say(before, "new fact")).toMatchObject({ ok: true, state: "queued" });
		const next = setup();
		next.desk.adopt(next.chat(), () => ({ routes: fixedRoutes(async () => next.worker), request: { cwd: "/w", taskEnv: {} }, approvals: false }));
		await next.tick();
		expect(next.turns).toHaveLength(1);
		expect(next.turns[0].request.prompt).toMatch(/^do late[^]*new fact/);
	});

	it("keeps a run that goes on through a planned restart, and ends it as interrupted when its worktree is gone after a crash, to be continued once more", async () => {
		const first = setup();
		first.launch("a");
		await first.tick();
		first.turns[0].finish({ sessionFile: store(first.turns[0].request.sessionId) });
		await first.tick();
		first.leases.sealed = true;
		expect(write(first, "go on")).toMatchObject({ ok: true, state: "held" });
		expect(first.leases.out).toBe(0);
		const second = setup();
		second.desk.adopt(second.chat(), () => ({ routes: fixedRoutes(async () => second.worker), request: { cwd: "/w", taskEnv: {} }, approvals: false }));
		await second.tick();
		expect(second.turns.map((turn) => turn.request.subagent?.continues)).toEqual([true]);
		// That dev3 dies with it at work.
		const third = setup();
		expect(write(third, "too early")).toMatchObject({ error: expect.stringContaining("its result comes first") });
		third.desk.adopt(third.chat(), () => ({ routes: fixedRoutes(async () => third.worker), request: { cwd: "/w", taskEnv: {} }, approvals: false }));
		await vi.waitFor(() => expect(third.ends()).toHaveLength(2));
		expect(third.turns).toHaveLength(0);
		expect(third.ends().map((end) => [end.details.outcome, end.details.run])).toEqual([["settled", undefined], ["interrupted", 2]]);
		expect(write(third, "what did you do?")).toMatchObject({ ok: true, run: 3 });
	});

	it("stops one at work or in line for its parent, tells it once, and starts nothing for an unread message", async () => {
		const host = setup({ running: 1 });
		host.launch("a");
		host.launch("b");
		await host.tick();
		say(host, "never read");
		expect(host.desk.stopFor(host.chat(), { to: subagentHandle("run-1:sub:2"), task: "" })).toMatchObject({ ok: true, act: "stop" });
		expect(host.desk.stopFor(host.chat(), { to: HANDLE, task: "" })).toMatchObject({ ok: true, act: "stop" });
		expect(say(host, "wait")).toMatchObject({ ok: false });
		host.turns[0].finish({ outcome: "aborted", lastText: "so far" });
		await host.tick();
		expect(host.turns).toHaveLength(1);
		expect(host.ends().map((end) => [end.details.label, end.details.stopCause, end.details.unread])).toEqual([["b", "agent-stopped", undefined], ["a", "agent-stopped", 1]]);
		expect(host.desk.stopFor(host.chat(), { to: HANDLE, task: "" })).toEqual({ ok: false, error: `not stopped: ${HANDLE} had already ended, and its result stands` });
	});

	it("says why a finished one cannot go on", async () => {
		const host = setup();
		const why = () => (host.desk.finished(host.chat(), HANDLE) as { error?: string }).error;
		expect(why()).toContain("no subagent");
		appendLedger(dir, { ...{ type: "subagent-started" as const, at: AT, id: "run-1:sub:1", runId: "run-1", toolCallId: "c", handle: HANDLE, label: "a", role: "worker" as const, sessionId: "s", pid: process.pid, instance: "old" } });
		appendLedger(dir, { type: "subagent-ended", at: AT, id: "run-1:sub:1", notice: "n", details: { subagentId: "run-1:sub:1", toolCallId: "c", label: "a", role: "worker", outcome: "settled", usage: NO_USAGE, durationMs: 0, queuedMs: 0, notRun: [] } });
		expect(why()).toContain("its stored session is gone");
		store("s");
		expect(why()).toContain("an older dev3 ran it");
		appendLedger(dir, { type: "new-conversation", at: AT, generation: 1 });
		expect(why()).toContain("no subagent");
		expect(starts()).toHaveLength(1);
	});
});
