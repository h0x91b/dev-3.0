import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessApproval, HarnessConversationEvent } from "../../../shared/harness-conversation";
import type { HarnessAccountWorker } from "../account-worker";
import { argsHash } from "../approvals";
import { appendLedger, readLedger, type LedgerRecord } from "../ledger";
import { STEER_DELIVERED, type HarnessConfirmMessage, type HarnessEvent, type HarnessTurnRequest, type HarnessTurnResult, SUBAGENT_EVENT_TASK_CHARS, USAGE_LIMITS_EVENT } from "../protocol";
import type { SubagentKind } from "../../../shared/harness-subagent-kinds";
import type { SubagentRoute } from "../../../shared/harness-subagent-roles";
import type { PreparedSubagent, SubagentSpawn } from "../subagent-routing";
import { FIXED_ROUTE, fixedRoutes } from "./fixtures/fixed-routes";
import { type FinishedSubagent, type SubagentChat, SubagentDesk, type SubagentDeskLimits, type SubagentRoutes } from "../subagent-desk";
import { type HeldSubagent, isSubagentHeld } from "../subagent-held";
import { liveSubagents, lostSubagentResults, subagentAlive, subagentNoticesOf, subagentPart, subagentsStartedAfter, subagentState } from "../subagent-state";
import { NO_USAGE, subagentHandle, subagentOpening, type SubagentDetails, type SubagentParams } from "../subagents";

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
			return { release: () => { if (out) leases.out--; out = false; } };
		},
		restarting: () => leases.sealed,
		afterRestart: (run) => void afterRestart.push(run),
		changed: () => {}, confirm: (approval) => approvals.push(approval), ended, subscription: () => false,
	});
	const launch = (label: string, params: Partial<SubagentParams> = {}, options: { from?: HarnessTurnRequest; chat?: SubagentChat; open?: () => Promise<HarnessAccountWorker>; routes?: Partial<SubagentRoutes>; kind?: SubagentKind } = {}) =>
		desk.launch(options.chat ?? chat(), options.from ?? parent(), { toolCallId: "call_1", params: { task: `do ${label}`, label, role: "worker", ...params } }, fixedRoutes(options.open ?? (async () => worker), options.routes), undefined, options.kind);
	const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
	/** The restart is over without happening: the gate opens, and what it held back goes on. */
	const reopen = () => {
		leases.sealed = false;
		for (const run of afterRestart.splice(0)) run();
	};
	return { reopen, desk, turns, steered, aborted, toolAborts, answered, shown, limitsSeen, events, approvals, leases, ended, chat, launch, tick, worker, ends: () => readLedger(dir).flatMap((record) => (record.type === "subagent-ended" ? [record] : [])), states: () => desk.active("task-1", dir).map((child) => `${child.label}:${child.state}`) };
}

describe("a restart holds back children that have not begun", () => {
	const start = (worker: HarnessAccountWorker) => (_held: HeldSubagent) => ({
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

	it("does not start one that waits for a slot, and lets the running one end", async () => {
		const { launch, leases, turns, tick, states } = setup({ running: 1 });
		launch("a");
		launch("b");
		await tick();
		leases.sealed = true;
		turns[0].finish();
		await tick();
		expect(turns).toHaveLength(1);
		expect(states()).toEqual(["b:queued"]);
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
		// This dev3 dies too: the child had begun, so a third one only tells of it.
		const third = setup();
		expect(third.desk.held(third.chat())).toEqual([]);
		expect(third.desk.dead(third.chat())).toHaveLength(1);
		next.turns[0].finish();
		await next.tick();
		expect(next.ends()).toHaveLength(1);
	});

	it("lets go of one that waits for the user to pick who runs it, and keeps what they pick for the next dev3", async () => {
		const before = setup();
		const picked = Promise.withResolvers<PreparedSubagent>();
		const image = { mimeType: "image/png", data: "aW1n" };
		before.launch("asks", { role: "vision", images: ["img-1"] }, { routes: { prepare: () => picked.promise } });
		await before.tick();
		expect(before.leases.out).toBe(1);
		before.leases.sealed = true;
		before.desk.holdWaiting();
		expect(before.leases.out).toBe(0);
		const route: SubagentRoute = { ...FIXED_ROUTE, accountId: "picked", model: { provider: "fake", id: "sees" }, thinkingLevel: "high" };
		picked.resolve({ ok: true, route, images: [image] });
		await before.tick();
		expect(before.turns).toHaveLength(0);
		expect(before.states()).toEqual(["asks:queued"]);

		const next = setup();
		const prepare = vi.fn(async (): Promise<PreparedSubagent> => ({ ok: true, route: FIXED_ROUTE, images: [] }));
		next.desk.adopt(next.chat(), () => ({ routes: fixedRoutes(async () => next.worker, { prepare }), request: { cwd: "/w", taskEnv: {} }, approvals: true }));
		await next.tick();
		expect(prepare).not.toHaveBeenCalled();
		expect(next.turns.map((turn) => turn.request)).toMatchObject([{ model: route.model, thinkingLevel: "high", images: [image] }]);
		expect(readLedger(dir).filter((record) => record.type === "subagent-routed")).toHaveLength(1);
		next.turns[0].finish();
		await next.tick();
		expect(next.ends()[0].details).toMatchObject({ outcome: "settled", route: { accountId: "picked" } });
	});

	it("asks again in the next dev3 when the user had not picked, and goes on in this one when the restart is called off", async () => {
		const before = setup();
		const picked = Promise.withResolvers<PreparedSubagent>();
		before.launch("asks", { role: "vision", images: ["img-1"] }, { routes: { prepare: () => picked.promise } });
		before.leases.sealed = true;
		before.desk.holdWaiting();

		const prepare = vi.fn(async (): Promise<PreparedSubagent> => ({ ok: false, code: "cancelled", message: "cancelled" }));
		const next = setup();
		next.desk.adopt(next.chat(), () => ({ routes: fixedRoutes(async () => next.worker, { prepare }), request: { cwd: "/w", taskEnv: {} }, approvals: true }));
		expect(prepare).toHaveBeenCalledWith({ childId: "run-1:sub:1", label: "asks", role: "vision", images: ["img-1"] }, expect.anything());
		await next.tick();
		expect(next.turns).toHaveLength(0);

		const stays = setup();
		const answer = Promise.withResolvers<PreparedSubagent>();
		const asked = vi.fn(() => answer.promise);
		stays.launch("later", {}, { routes: { prepare: asked } });
		stays.leases.sealed = true;
		stays.desk.holdWaiting();
		stays.reopen();
		expect(stays.leases.out).toBe(1);
		answer.resolve({ ok: true, route: FIXED_ROUTE, images: [] });
		await stays.tick();
		expect(asked).toHaveBeenCalledOnce();
		expect(stays.turns).toHaveLength(1);
	});

	it("drops one the user stopped meanwhile, and says why one could not start", async () => {
		const { desk, launch, leases, reopen, turns, tick, ends } = setup();
		leases.sealed = true;
		launch("stopped");
		desk.stop("task-1", "user-aborted");
		reopen();
		await tick();
		expect(turns).toHaveLength(0);
		expect(ends()[0].details).toMatchObject({ outcome: "aborted", stopCause: "user-aborted" });

		leases.sealed = true;
		launch("moved");
		const next = setup();
		next.desk.adopt(next.chat(), () => ({ error: "the task's code ownership changed" }));
		await next.tick();
		expect(next.turns).toHaveLength(0);
		expect(next.ends()[1].details).toMatchObject({ label: "moved", outcome: "error", error: "not started: the task's code ownership changed" });
		expect(next.desk.held(next.chat())).toEqual([]);
	});
});

describe("SubagentDesk launch", () => {
	it("answers at once with the child's handle and id, on record before the answer", async () => {
		const { launch, turns, tick, leases, states } = setup();
		const reply = launch("probe", { role: "scout" });
		expect(reply).toEqual({ ok: true, subagentId: "run-1:sub:1", handle: subagentHandle("run-1:sub:1"), label: "probe", role: "scout", state: "setup" });
		expect(readLedger(dir).map((record) => record.type)).toEqual(["subagent-started"]);
		await tick();
		expect(readLedger(dir).map((record) => record.type)).toEqual(["subagent-started", "subagent-routed"]);
		expect(turns).toHaveLength(1);
		expect(turns[0].request).toMatchObject({ runId: "run-1:sub:1", prompt: "do probe", subagent: { role: "scout" } });
		expect(leases.out).toBe(1);
		expect(states()).toEqual(["probe:running"]);
	});

	it("runs up to its limit, queues the rest in order, and starts the next as a slot frees", async () => {
		const { launch, turns, tick, states, ends } = setup({ running: 2 });
		for (const label of ["a", "b", "c", "d"]) launch(label);
		await tick();
		expect(states()).toEqual(["a:running", "b:running", "c:queued", "d:queued"]);
		expect(turns).toHaveLength(2);
		turns[1].finish();
		await tick();
		expect(states()).toEqual(["a:running", "c:running", "d:queued"]);
		expect(ends().map((end) => end.details.label)).toEqual(["b"]);
		expect(ends()[0].details.queuedMs).toBeLessThan(1_000);
	});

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

	it("passes over a number whose session an older dev3 already wrote", () => {
		const { launch } = setup();
		launch("probe");
		const [started] = readLedger(dir);
		const session = started.type === "subagent-started" ? started.sessionId : "";
		const other = mkdtempSync(join(tmpdir(), "dev3-subagent-desk-"));
		mkdirSync(join(other, "subagents"));
		writeFileSync(join(other, "subagents", `2026-01-01_${session}.jsonl`), "");
		const next = setup();
		expect(next.launch("again", {}, { chat: next.chat("task-1", other), from: parent({ sessionDir: other }) })).toMatchObject({ subagentId: "run-1:sub:2" });
		rmSync(other, { recursive: true, force: true });
	});

	it("caps the wall deadline a call asks for", async () => {
		const { launch, turns, tick } = setup({ maxWallMs: 60 * 60_000 });
		launch("a", { timeoutMinutes: 5 });
		launch("b", { timeoutMinutes: 600 });
		await tick();
		expect(turns.map((turn) => turn.deadlines?.wallMs)).toEqual([5 * 60_000, 60 * 60_000]);
	});

	it("ends a child whose worker cannot be had, with its reason", async () => {
		const { launch, tick, ends, leases } = setup();
		launch("a", {}, { open: async () => { throw new Error("the account is gone"); } });
		await tick();
		expect(ends()[0].details).toMatchObject({ outcome: "error", error: "the account is gone", usage: NO_USAGE });
		expect(leases.out).toBe(0);
	});

	it("tries once more, on a fresh worker, when the first was recycled before it took the child", async () => {
		const { launch, turns, tick, ends } = setup();
		launch("a");
		await tick();
		turns[0].finish({ outcome: "interrupted", promptSent: false, stopCause: "worker-stopped" });
		await tick();
		expect(turns).toHaveLength(2);
		turns[1].finish({ outcome: "interrupted", promptSent: false, stopCause: "worker-stopped" });
		await tick();
		expect(turns).toHaveLength(2);
		expect(ends()).toHaveLength(1);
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

	it("takes no slot for a child whose executor is not settled, and lets the others work", async () => {
		const { launch, tick, states } = setup({ running: 1 });
		const hand = byHand();
		launch("waits", {}, { routes: { prepare: hand.prepare } });
		launch("ready");
		await tick();
		expect(states()).toEqual(["waits:setup", "ready:running"]);
		hand.settle("waits");
		await tick();
		expect(states()).toEqual(["waits:queued", "ready:running"]);
	});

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

	it("stops the wait for the user with the child", async () => {
		const { desk, launch, tick, turns, states } = setup();
		const hand = byHand();
		launch("waits", {}, { routes: { prepare: hand.prepare } });
		await tick();
		desk.stop("task-1", "cancelled");
		expect(hand.aborted("waits")).toBe(true);
		hand.settle("waits");
		await tick();
		expect(turns).toHaveLength(0);
		expect(states()).toEqual([]);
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

	it("frees the slot at once when the route no longer works, with the problem the user reads", async () => {
		const { launch, tick, ends, states } = setup({ running: 1 });
		const failed = vi.fn();
		launch("gone", {}, { routes: { open: async () => ({ ok: false, routeAgain: false, code: "unavailable", problem: { code: "signed-out", account: "Red", provider: "fake" }, message: "its account is signed out" }), failed } });
		launch("next");
		await tick();
		await tick();
		expect(ends()[0].details).toMatchObject({ label: "gone", outcome: "error", error: "its account is signed out", problem: { code: "signed-out", account: "Red", provider: "fake" } });
		expect(failed).not.toHaveBeenCalled();
		expect(states()).toEqual(["next:running"]);
	});

	it("waits for another account when only its own fails it, frees the slot meanwhile, and begins once", async () => {
		const { launch, tick, ends, states, turns } = setup({ running: 1 });
		const asked = Promise.withResolvers<void>();
		const prepare = vi.fn(async ({ queued }: SubagentSpawn) => {
			if (queued) await asked.promise;
			return { ok: true as const, route: queued ? { ...RED, accountId: "green" } : RED, images: [] };
		});
		launch("moved", {}, { routes: { prepare, open: async (route) => (route.accountId === "green" ? { ok: true, worker: {} as never } : { ok: false, routeAgain: true, code: "unavailable", problem: { code: "limit", account: "Red" }, message: "at its limit" }) } });
		launch("next");
		await tick();
		await tick();
		expect(states()).toEqual(["moved:setup", "next:running"]);
		expect(prepare.mock.calls[1][0].queued).toEqual(RED);
		asked.resolve();
		await tick();
		expect([states(), ends(), turns.length]).toEqual([["moved:queued", "next:running"], [], 1]);
	});

	it("reports a provider's refusal of the route, and what the provider says of the account's limits", async () => {
		const { launch, tick, turns, limitsSeen, ends } = setup();
		const failed = vi.fn();
		launch("spent", {}, { routes: { prepare: async () => ({ ok: true, route: RED, images: [] }), failed } });
		await tick();
		turns[0].emit({ type: USAGE_LIMITS_EVENT });
		const failure = { kind: "usage-limit", provider: "fake", credential: "oauth", phase: "before-reply" } as const;
		turns[0].finish({ outcome: "error", error: "429 quota exceeded", failure });
		await tick();
		expect(limitsSeen).toEqual([`red ${USAGE_LIMITS_EVENT}`]);
		expect(failed).toHaveBeenCalledWith(RED, expect.objectContaining({ error: "429 quota exceeded", failure, startedAt: Date.parse(AT) }));
		expect(ends()[0].details.failure).toEqual(failure);
	});
});

describe("SubagentDesk restart", () => {
	const failedWorker = async () => {
		const it = setup();
		it.launch("broken");
		await it.tick();
		it.turns[0].finish({ outcome: "error", error: "boom" });
		await it.tick();
		return { ...it, handle: subagentHandle("run-1:sub:1") };
	};

	it("takes one Restart of a failed child, and none of a finished one, one at work or an unknown one", async () => {
		const { desk, chat, launch, tick, turns } = await failedWorker();
		launch("fine");
		await tick();
		expect(desk.restart(chat(), "run-1:sub:2")).toBe(false);
		turns[1].finish();
		await tick();
		expect(desk.restart(chat(), "run-1:sub:2")).toBe(false);
		expect(desk.restart(chat(), "nobody")).toBe(false);
		expect([desk.restart(chat(), "run-1:sub:1"), desk.restart(chat(), "run-1:sub:1")]).toEqual([true, false]);
		expect(readLedger(dir).filter((record) => record.type === "subagent-restart")).toHaveLength(1);
	});

	it("lets the agent replace a child only after the user pressed Restart, once, and in the same role", async () => {
		const { desk, chat, launch, handle } = await failedWorker();
		const prepare = vi.fn<SubagentRoutes["prepare"]>(async () => ({ ok: true, route: FIXED_ROUTE, images: [] }));
		const again = (role: "worker" | "scout" = "worker") => launch("rest", { restartOf: handle, role }, { routes: { prepare } });
		expect(again()).toEqual({ ok: false, error: `not started: the user did not ask to restart ${handle}` });
		desk.restart(chat(), "run-1:sub:1");
		expect(again("scout")).toMatchObject({ ok: false, error: expect.stringContaining("was a worker") });
		expect(again()).toMatchObject({ ok: true });
		expect(prepare.mock.calls[0][0]).toMatchObject({ replaces: { id: "run-1:sub:1", route: FIXED_ROUTE } });
		expect(again()).toMatchObject({ ok: false, error: expect.stringContaining("already goes on with") });
	});

	it("tells the agent of a Restart once, and again only when the turn that took it was lost", async () => {
		const { desk, chat } = await failedWorker();
		desk.restart(chat(), "run-1:sub:1");
		const notices = () => subagentState(readLedger(dir)).notices.filter((notice) => notice.restart);
		expect(notices()).toHaveLength(1);
		appendLedger(dir, { type: "run-start", runId: "run-2", at: AT, inbox: [notices()[0].notice] } as unknown as LedgerRecord);
		expect(notices()).toHaveLength(0);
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

	it("goes on after a Restart with what the user changed, and keeps the failed one's route only while its model stands", async () => {
		const { launch, turns, tick, desk, chat } = setup();
		launch("a", { role: "scout" }, { kind: reviewer });
		await tick();
		turns[0].finish({ outcome: "error", error: "boom" });
		await tick();
		const restartOf = subagentHandle("run-1:sub:1");
		desk.restart(chat(), "run-1:sub:1");
		expect(desk.startedKind(chat(), restartOf)).toEqual(reviewer);
		expect(launch("rest", { role: "scout", restartOf })).toMatchObject({ ok: false, error: expect.stringContaining("was a Reviewer") });
		const prepare = vi.fn<SubagentRoutes["prepare"]>(async () => ({ ok: true, route: FIXED_ROUTE, images: [] }));
		const changed = { ...reviewer, access: "write" as const, choice: { model: { provider: "p", id: "two" }, thinkingLevel: null } };
		expect(launch("rest", { role: "worker", restartOf }, { kind: changed, routes: { prepare } })).toMatchObject({ ok: true, role: "worker" });
		expect(prepare.mock.calls[0][0].replaces).toEqual({ id: "run-1:sub:1" });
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

	it("keeps the slots moving when handing a result on fails", async () => {
		const { launch, turns, tick, ended, leases } = setup({ running: 1 });
		ended.mockRejectedValueOnce(new Error("disk full"));
		launch("a");
		launch("b");
		await tick();
		turns[0].finish();
		await tick();
		expect(turns).toHaveLength(2);
		expect(leases.out).toBe(1);
	});

	it("names a deadline as the cause, and the calls that waited for the user", async () => {
		const { launch, turns, tick, ends } = setup();
		launch("a");
		launch("b");
		await tick();
		turns[0].finish({ outcome: "aborted", stopCause: "wall-deadline" });
		turns[1].finish({ parked: [{ toolCallId: "x", name: "bash", argsHash: "h", gated: true, summary: "bash: rm" }] });
		await tick();
		expect(ends().map((end) => end.details.stopCause)).toEqual(["wall-deadline", undefined]);
		expect(ends()[1].details.notRun).toEqual([{ name: "bash", summary: "bash: rm", gated: true }]);
	});

	it("makes visible, in what it pushes, whatever would hide or reorder text, and clips the task (review 2676 N4, R3)", async () => {
		const { launch, tick, events, turns } = setup();
		launch("scan\u202Elogs", { task: "\u202E".repeat(SUBAGENT_EVENT_TASK_CHARS) });
		await tick();
		const [event] = events;
		expect(event).toMatchObject({ kind: "subagent-started", label: "scan⟨U+202E⟩logs" });
		expect(event.kind === "subagent-started" && event.task).toHaveLength(SUBAGENT_EVENT_TASK_CHARS);
		expect(turns[0].request.prompt).toHaveLength(SUBAGENT_EVENT_TASK_CHARS);
	});

	it("pushes a child's own calls and counts them, and nothing it writes", async () => {
		const { launch, turns, tick, events, ends } = setup();
		launch("a");
		await tick();
		turns[0].emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "secret thoughts" } });
		turns[0].emit({ type: "tool_execution_start", toolCallId: "c1", toolName: "read", args: { path: "a" } });
		// A call codemode makes inside the child's own is not the child's (review 2571 W3).
		turns[0].emit({ type: "tool_execution_start", toolCallId: "c2", parentToolCallId: "c1", toolName: "read", args: {} });
		turns[0].emit({ type: "tool_execution_end", toolCallId: "c1", toolName: "read", result: { content: [] }, isError: false });
		turns[0].finish();
		await tick();
		expect(events.map((event) => event.kind)).toEqual(["subagent-started", "subagent-tool-started", "subagent-tool-ended", "subagent-ended"]);
		expect(events.every((event) => event.runId === "run-1" && event.taskId === "task-1")).toBe(true);
		expect(JSON.stringify(events)).not.toContain("secret thoughts");
		expect(ends()[0].details.toolCalls).toBe(1);
	});

	it("hands on what the provider says of the account's limits, as no call of the child's", async () => {
		const { launch, turns, tick, events, limitsSeen } = setup();
		launch("a");
		await tick();
		const pushed = events.length;
		turns[0].emit({ type: USAGE_LIMITS_EVENT, provider: "anthropic", windows: [], answered: true });
		expect(limitsSeen).toEqual([`contract ${USAGE_LIMITS_EVENT}`]);
		expect(events).toHaveLength(pushed);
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

	it("ends queued children without starting them, and a freed slot starts none that was stopped", async () => {
		const { desk, launch, turns, tick, ends } = setup({ running: 1 });
		for (const label of ["a", "b", "c"]) launch(label);
		await tick();
		expect(desk.stop("task-1", "cancelled", { quiet: true })).toBe(3);
		turns[0].finish({ outcome: "aborted" });
		await desk.settled("task-1");
		expect(turns).toHaveLength(1);
		expect(ends().map((end) => [end.details.label, end.details.stopCause, end.quiet])).toEqual([["b", "cancelled", true], ["c", "cancelled", true], ["a", "cancelled", true]]);
	});

	it("keeps the answer of a child that finished before the stop reached it", async () => {
		const { desk, launch, turns, tick, ends } = setup();
		launch("a");
		await tick();
		desk.stop("task-1", "cancelled");
		turns[0].finish({ lastText: "done already" });
		await tick();
		expect(ends()[0].details).toMatchObject({ outcome: "settled" });
		expect(ends()[0].details.stopCause).toBeUndefined();
		expect(ends()).toHaveLength(1);
		expect(desk.stop("task-1", "cancelled")).toBe(0);
	});

	it("keeps the first stop's cause and either one's quiet", async () => {
		const { desk, launch, turns, tick, ends } = setup();
		launch("a");
		await tick();
		desk.stop("task-1", "user-aborted");
		desk.stop("task-1", "cancelled", { quiet: true });
		turns[0].finish({ outcome: "aborted" });
		await tick();
		expect(ends()[0]).toMatchObject({ quiet: true, details: { stopCause: "user-aborted" } });
	});

	it("runs no child stopped while its worker was being opened", async () => {
		const { desk, launch, worker, turns, tick, ends } = setup();
		const opened = Promise.withResolvers<HarnessAccountWorker>();
		launch("a", {}, { open: () => opened.promise });
		await tick();
		desk.stop("task-1", "cancelled");
		opened.resolve(worker);
		await tick();
		expect(turns).toHaveLength(0);
		expect(ends()[0].details).toMatchObject({ outcome: "aborted", stopCause: "cancelled" });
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

	it("holds the clock of a question nobody sees, by the worker it came from", async () => {
		const { desk, turns, launch, tick, shown } = setup();
		launch("a");
		launch("b");
		await tick();
		for (const [index, turn] of turns.entries()) turn.confirm({ type: "confirm", confirmId: `c${index}`, calls: [{ toolCallId: "t", name: "bash", summary: "bash: x", argsHash: argsHash({ command: "x" }), gated: true, args: { command: "x" } }] } as unknown as HarnessConfirmMessage);
		const asking = desk.asking("task-1");
		expect(asking.map(({ live }) => live.confirmId)).toEqual(["c0", "c1"]);
		asking[1].show(false);
		expect(shown).toEqual(["run-1:sub:2 c1 false"]);
	});

	it("asks nothing for a child that was stopped, and closes the question of one that ends", async () => {
		const { desk, launch, turns, tick, approvals } = setup();
		launch("a");
		await tick();
		turns[0].confirm(ask("q1"));
		turns[0].finish({ outcome: "aborted" });
		await tick();
		expect(approvals[approvals.length - 1]).toBeNull();
		launch("b");
		await tick();
		desk.stop("task-1", "cancelled");
		const before = approvals.length;
		turns[1].confirm(ask("q2"));
		expect(approvals).toHaveLength(before);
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
const waiting = (records: LedgerRecord[]) => subagentState(records).notices.map((notice) => notice.notice);

describe("subagentState", () => {
	it("lists what the agent has not heard, in the order the children ended; the first end wins", () => {
		const records = [started("a"), started("b"), end("b", "nb"), end("a", "na"), end("b", "again", { details: details("b", { outcome: "interrupted" }) })];
		expect(waiting(records)).toEqual(["nb", "na"]);
		expect(subagentState(records).children.map((child) => child.end?.details.outcome)).toEqual(["settled", "settled"]);
	});

	it("counts a result as heard once a run took it, by steer, prompt or note, and not when that run never reached the model", () => {
		const base = [started("a"), started("b"), started("c"), end("a", "na"), end("b", "nb"), end("c", "nc")];
		expect(waiting([...base, runStart("r", { inbox: ["na"], told: ["nb"] }), steer("r", "nc")])).toEqual([]);
		expect(waiting([...base, runStart("r", { inbox: ["na"], told: ["nb"] }), runEnd("r", "error", { promptSent: false })])).toEqual(["na", "nb", "nc"]);
		expect(waiting([...base, runStart("r"), steer("r", "nc"), runEnd("r", "settled", { steersUndelivered: ["nc"] })])).toEqual(["na", "nb", "nc"]);
	});

	it("forgets the children of a message an edit replaced, and of a conversation a Restart ended", () => {
		expect(subagentState([started("a"), end("a", "na"), runStart("r", { droppedSubagents: ["a"] })])).toEqual({ children: [], notices: [] });
		expect(subagentState([started("a"), end("a", "na"), { type: "new-conversation", at: AT, generation: 2 }])).toEqual({ children: [], notices: [] });
	});

	it("names the children started after a message, and the results a run's own prompt carried", () => {
		const later = "2026-12-23T10:05:00.000Z";
		expect(subagentsStartedAfter([started("a"), started("b", { at: later })], AT)).toEqual(["b"]);
		expect(subagentNoticesOf([started("a"), end("a", "na"), runStart("r", { inbox: ["na", "a message"] })], "r")).toEqual(["na"]);
	});
});

describe("subagentAlive", () => {
	const child = (over = {}) => subagentState([started("a", over)]).children[0];
	it("believes another dev3 that still lives, for as long as a child may run", () => {
		const now = Date.parse(AT);
		expect(subagentAlive(child(), now, () => true)).toBe(true);
		expect(subagentAlive(child(), now, () => false)).toBe(false);
		expect(subagentAlive(child(), now + 13 * 60 * 60_000, () => true)).toBe(false);
	});
	it("does not take a reused pid of its own for the dev3 that had it before", () => {
		expect(subagentAlive(child({ pid: process.pid, instance: "before" }))).toBe(false);
	});
});

describe("lostSubagentResults", () => {
	const took = [started("a"), end("a", "na"), runStart("r"), steer("r", "na")];
	const session = (text: string) => {
		const file = join(dir, "session.jsonl");
		appendFileSync(file, `${JSON.stringify({ type: "message", id: "1", message: { role: "user", content: [{ type: "text", text }] } })}\n`);
		return file;
	};

	it("sends again what only a failed run took and the session lacks", () => {
		for (const outcome of ["error", "interrupted"] as const) expect(lostSubagentResults([...took, runEnd("r", outcome)], session("something else"))).toEqual({ again: ["a"], told: [], restarts: [] });
		expect(lostSubagentResults([...took, runEnd("r", "error")], null)).toEqual({ again: ["a"], told: [], restarts: [] });
	});

	it("settles for good what the session holds, and leaves what a finished run took", () => {
		expect(lostSubagentResults([...took, runEnd("r", "error")], session(`${subagentOpening(subagentHandle("a"))} (settled): "a"`))).toEqual({ again: [], told: ["a"], restarts: [] });
		expect(lostSubagentResults([...took, runEnd("r", "settled")], null)).toEqual({ again: [], told: [], restarts: [] });
		expect(lostSubagentResults([...took, runEnd("r", "error"), { type: "subagent-told", at: AT, id: "a" }], null)).toEqual({ again: [], told: [], restarts: [] });
	});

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

	it("leaves its own children at work alone, and another live dev3's", async () => {
		const { desk, chat, launch, tick, ends } = setup();
		launch("a");
		appendLedger(dir, started("other:sub:1", { pid: process.ppid, at: new Date().toISOString() }));
		await tick();
		await desk.reconcile(chat());
		expect(ends()).toEqual([]);
		expect(desk.active("task-1", dir)).toMatchObject([{ label: "a" }, { label: "other:sub:1", elsewhere: true }]);
		expect(desk.elsewhere(dir)).toBe(true);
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
	const write = (host: ReturnType<typeof setup>, task: string) => {
		const finished = () => host.desk.finished(host.chat(), HANDLE);
		return say(host, task) ?? ("error" in finished() ? finished() : host.desk.goOn(host.chat(), parent({ runId: "run-2" }), { toolCallId: "call_3" }, { to: HANDLE, task }, finished() as FinishedSubagent, fixedRoutes(async () => host.worker)));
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

	it("keeps a run that goes on through a planned restart, and ends it as interrupted after a crash, to be continued once more", async () => {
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
		await third.desk.reconcile(third.chat());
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
