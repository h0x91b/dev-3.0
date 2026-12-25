import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileWorkDone } from "../../../../test-wait-for";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessConversationEvent } from "../../../shared/harness-conversation";
import { harnessTaskDataDir } from "../../../shared/project-storage";
import { setOwnHarnessEnabled } from "../../harness-visibility";
import { RestartGate } from "../../restart-gate";
import type { HarnessAccountWorker } from "../account-worker";
import { harnessBoardMove, harnessIdleState, type HarnessTurnChange } from "../board";
import { beforeFailedRequests, goOnNote } from "../continuation";
import { type ConversationDeps, HarnessConversations } from "../conversation";
import { readInbox } from "../inbox";
import { appendLedger, harnessSessionId, type LedgerRecord, openRetryWait, readLedger, runStarts } from "../ledger";
import { LOCK_FILE, markDev3HostThread, runLockLive } from "../lock";
import { LongRetryClock, longRetryDue, longRetryPlan, passesByItself } from "../long-retry";
import type { HarnessTurnRequest, HarnessTurnResult } from "../protocol";

markDev3HostThread();

const OFFLINE = "Connection error.: getaddrinfo ENOTFOUND api.anthropic.com";
const MIN = 60_000;
const project = { id: "p1", path: "/projects/app" };
/** Steps the clock and lets each step's file work finish: the host reads real session files. */
async function tick(ms = 0): Promise<void> {
	const step = ms > 10 * MIN ? 5_000 : 200;
	for (let left = ms; ; left -= step) {
		await vi.advanceTimersByTimeAsync(Math.max(0, Math.min(step, left)));
		await fileWorkDone();
		if (left <= step) break;
	}
	await vi.advanceTimersByTimeAsync(0);
	await fileWorkDone();
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date("2026-12-24T12:31:00.000Z"));
	vi.spyOn(Math, "random").mockReturnValue(0);
	setOwnHarnessEnabled(true);
});
afterEach(() => {
	vi.mocked(Math.random).mockRestore();
	vi.useRealTimers();
	setOwnHarnessEnabled(false);
});

describe("which failures pass by themselves", () => {
	it.each([
		OFFLINE, "getaddrinfo ENOTFOUND chatgpt.com", "Connection error.: ECONNRESET: The socket connection was closed unexpectedly.", "Connection error.", "ETIMEDOUT",
		"Unable to connect. Is the computer able to access the url?", "WebSocket closed 1006", "fetch failed", "request timed out", "503 overloaded", "529 {\"type\":\"overloaded_error\"}", "500 Internal server error", '{"type":"api_error"}',
	])("tries again after %s", (error) => expect(passesByItself(error)).toBe(true));

	it.each(["401 unauthorized", "403 network error", "invalid_request_error", "context length exceeded", "usage limit reached", "insufficient_quota", "429 rate limited", "extensions failed to load", ""])("leaves %s to the user", (error) => expect(passesByItself(error)).toBe(false));

	it("goes by what the provider said when it answered", () => {
		const failure = (kind: string, retryAt?: string) => ({ kind, provider: "anthropic", credential: "oauth", phase: "before-reply", ...(retryAt ? { retryAt } : {}) }) as never;
		expect(passesByItself("429", failure("rate-limit", "2026-12-24T15:00:00.000Z"))).toBe(true);
		expect(passesByItself("429", failure("rate-limit"))).toBe(false);
		expect(passesByItself("", failure("renewal"))).toBe(true);
		for (const kind of ["usage-limit", "sign-in", "access", "account-changed"]) expect(passesByItself("fetch failed", failure(kind, "2026-12-24T15:00:00.000Z"))).toBe(false);
	});

	it("waits 30 s, 1 min, 2 min, then 5 min for good, with a little at random, never before the provider's own time", () => {
		expect([1, 2, 3, 4, 5, 500].map((attempt) => longRetryDue(attempt, 0, 0, 0))).toEqual([30_000, MIN, 2 * MIN, 5 * MIN, 5 * MIN, 5 * MIN]);
		expect(longRetryDue(4, 0, 0, 0.999)).toBeLessThanOrEqual(5.5 * MIN);
		expect(longRetryDue(1, 0, 3 * 60 * MIN, 0)).toBe(3 * 60 * MIN);
	});
});

describe("the clock", () => {
	it("starts everything at once when the network returns, one chat at a time, but none before its provider's time", async () => {
		let addresses = "";
		const clock = new LongRetryClock({ addresses: () => addresses });
		const started: { key: string; at: number; early: boolean }[] = [];
		const zero = Date.now();
		for (let i = 0; i < 20; i++) clock.set(`t${i}`, { due: zero + 5 * MIN }, (early) => started.push({ key: `t${i}`, at: Date.now() - zero, early }));
		clock.set("limited", { due: zero + 30 * MIN, notBefore: zero + 20 * MIN }, () => started.push({ key: "limited", at: Date.now() - zero, early: false }));
		await tick(MIN);
		expect(started).toEqual([]);
		addresses = "192.168.1.7";
		await tick(20_000);
		expect(started).toHaveLength(20);
		expect(started.every(({ early }) => early)).toBe(true);
		for (let i = 1; i < 20; i++) expect(started[i].at - started[i - 1].at).toBeGreaterThanOrEqual(400);
		await tick(20 * MIN);
		expect(started.map(({ key }) => key)).toContain("limited");
		expect(started[20].at).toBeGreaterThanOrEqual(20 * MIN);
	});

	it("notices that the computer slept", async () => {
		const clock = new LongRetryClock({ addresses: () => "10.0.0.2" });
		const start = vi.fn();
		clock.set("t", { due: Date.now() + 60 * MIN }, start);
		await tick(5_000);
		vi.setSystemTime(Date.now() + 28 * MIN);
		await tick(5_000);
		expect(start).toHaveBeenCalledWith(true);
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe("where the session goes on", () => {
	const entry = (id: string, over: object) => ({ id, parentId: null, timestamp: "2026-12-24T12:00:00.000Z", type: "message", ...over });
	const failed = (id: string, content: object[] = []) => entry(id, { message: { role: "assistant", content, stopReason: "error", errorMessage: OFFLINE } });
	const user = entry("u", { message: { role: "user", content: "go" } });
	const call = entry("a", { message: { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: "c1", name: "bash", arguments: {} }] } });
	const result = entry("r", { message: { role: "toolResult", toolCallId: "c1", content: [] } });
	const stamp = (id: string) => entry(id, { type: "custom", customType: "dev3-meter-stamp" });
	const note = (id: string) => entry(id, { type: "custom_message", customType: "dev3-retry", content: "go on" });
	const omit = (id: string, targetId: string) => entry(id, { type: "context_edit", targetId, replacement: null });
	const point = (...entries: object[]) => beforeFailedRequests(entries as never);

	it("drops the requests that got nothing back, their notes and their stamps", () => {
		expect(point(user, stamp("s1"), failed("f1"), omit("o1", "f1"), stamp("s2"), failed("f2"), note("n1"), stamp("s3"), failed("f3"))).toBe("s1");
		expect(point(user, call, result, note("n1"), failed("f1"))).toBe("r");
		expect(point(user, call, result)).toBeNull();
	});

	it("keeps words the reply already said, and anything it does not know", () => {
		expect(point(user, failed("f1", [{ type: "text", text: "Half an ans" }]), note("n1"), failed("f2"))).toBe("f1");
		expect(point(user, failed("f1"), entry("x", { type: "compaction" }), failed("f2"))).toBe("x");
		expect(point(user, failed("f1"), entry("x", { type: "custom", customType: "dev3-context-fold" }), failed("f2"))).toBe("x");
		expect(point(user, call, result, omit("cleanup", "r"), failed("f1"))).toBe("cleanup");
	});

	it("tells the model whether every result is known", () => {
		const said = (...entries: object[]) => goOnNote(entries as never).content;
		expect(said(user, failed("f"))).toContain("last user message");
		expect(said(user, call, result, failed("f"))).toContain("Every tool call above finished");
		expect(said(user, call, failed("f"))).toContain("I don't know which actions finished");
	});
});

describe("a chat that failed on something that passes", () => {
	let home: string;
	let addresses: string;
	let answers: (request: HarnessTurnRequest) => Partial<HarnessTurnResult> & { tools?: number; hang?: Promise<void> };
	let requests: (HarnessTurnRequest & { sentAt: number })[];
	let pushes: HarnessConversationEvent[];
	let board: HarnessTurnChange[];
	let zero: number;
	const task = (id = "t1") => ({ id, worktreePath: "/wt/t1", accountId: "acc-1" }) as { id: string; worktreePath: string; accountId: string; configId?: string; accountLabel?: string };
	const dir = (id = "t1") => harnessTaskDataDir(home, project, id);
	const offline = () => ({ outcome: "error" as const, error: OFFLINE });
	let live: (id: string) => ReturnType<typeof task> | null;

	/** Stores what pi would: the prompt, the finished tools, and an empty failed reply. */
	const store = (request: HarnessTurnRequest, result: Partial<HarnessTurnResult> & { tools?: number }) => {
		const file = join(request.sessionDir, `s_${request.sessionId}.jsonl`);
		const lines: Record<string, unknown>[] = [];
		const message = (body: object) => lines.push({ type: "message", id: `e${Math.floor(performance.now() * 1000)}-${lines.length}-${requests.length}`, message: body });
		if (request.prompt) message({ role: "user", content: [{ type: "text", text: request.prompt }] });
		for (let i = 0; i < (result.tools ?? 0); i++) {
			message({ role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: `c${i}`, name: "bash", arguments: {} }] });
			message({ role: "toolResult", toolCallId: `c${i}`, toolName: "bash", content: [{ type: "text", text: "ok" }] });
		}
		message(result.outcome === "error" ? { role: "assistant", content: [], stopReason: "error", errorMessage: result.error } : { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] });
		let text = "";
		try {
			text = readFileSync(file, "utf8");
		} catch {
			text = `${JSON.stringify({ type: "session", version: 3, id: request.sessionId, cwd: request.cwd, timestamp: new Date().toISOString() })}\n`;
			mkdirSync(request.sessionDir, { recursive: true });
			writeFileSync(file, text);
		}
		let parent = (text.trim().split("\n").slice(1).map((line) => JSON.parse(line).id).pop() as string | undefined) ?? null;
		for (const line of lines) {
			appendFileSync(file, `${JSON.stringify({ ...line, parentId: parent, timestamp: new Date().toISOString() })}\n`);
			parent = line.id as string;
		}
	};

	function dev3(over: Partial<ConversationDeps> = {}) {
		const worker = {
			piVersion: "1.7.0",
			abort: () => true,
			models: async () => [{ provider: "fake", id: "m", name: "M" }],
			steer: () => true,
			runTurn: async (request: HarnessTurnRequest) => {
				requests.push({ ...request, sentAt: Date.now() - zero });
				await Promise.resolve();
				const { hang, ...result } = answers(request);
				await hang;
				store(request, result);
				// As the worker leaves it: the three short retries are spent, or the provider named a time too far off for one.
				if (!request.goOn && result.outcome === "error") {
					const due = Date.parse(result.failure?.retryAt ?? "");
					appendLedger(request.sessionDir, { type: "recovery", runId: request.runId, at: new Date().toISOString(), state: "failed", ...(due ? { due } : { attempt: 3 }) });
				}
				return { runId: request.runId, outcome: "settled", piVersion: "1.7.0", extensionErrors: [], ...result };
			},
		};
		return new HarnessConversations({
			dev3Home: home,
			harnessAccounts: async () => ({ accounts: [{ id: "acc-1", label: "Work", signedIn: true }, { id: "acc-2", label: "Other", signedIn: true }], activeId: null }),
			defaultModel: () => ({ provider: "fake", id: "m" }),
			account: async (id) => ({ id, agentDir: `/accounts/${id}` }),
			worker: () => worker as unknown as HarnessAccountWorker,
			push: (event) => pushes.push(event),
			bundledPiVersion: () => "1.7.0",
			turnStatus: async (_ids, change) => void board.push(change),
			reconcile: async () => {},
			liveTask: async ({ taskId }) => live(taskId),
			saveAccount: async () => {},
			networkAddresses: () => addresses,
			...over,
		});
	}
	const view = async (host: HarnessConversations, id = "t1") => (await host.conversation(project, task(id))).recovery;
	const lastEnd = () => board.filter((change) => change.kind === "ended").pop() as Extract<HarnessTurnChange, { kind: "ended" }>;

	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "long-retry-"));
		addresses = "10.0.0.2";
		requests = [];
		pushes = [];
		board = [];
		zero = Date.now();
		answers = offline;
		live = task;
	});

	it.each([["before the turn got anywhere", 0], ["after three finished tools", 3]])("comes back by itself after 10 minutes with no network, %s", async (_name, tools) => {
		const host = dev3();
		answers = (request) => (request.goOn ? offline() : { ...offline(), tools });
		await host.send(project, task(), "Cut the film");
		await tick();
		expect(await view(host)).toMatchObject({ action: "retry", wait: { due: zero + 30_000, offline: true } });
		expect(lastEnd()).toMatchObject({ outcome: "error", retrying: true });
		expect(harnessBoardMove(lastEnd(), "in-progress")).toEqual({ status: "in-progress" });
		// The wait holds nothing: no lock, and the board's own check leaves the card at work.
		expect(runLockLive(dir())).toBe(false);
		expect(harnessIdleState(dir())).toBeNull();
		await tick(10 * MIN);
		// 0, then 30 s, 1 min, 2 min and 5 min apart.
		expect(requests.map(({ sentAt }) => Math.round(sentAt / 1000))).toEqual([0, 30, 90, 210, 510]);
		expect(requests.slice(1).every(({ prompt, goOn, retries }) => prompt === "" && !!goOn && retries === 3)).toBe(true);
		answers = () => ({});
		await tick(5 * MIN);
		expect(requests).toHaveLength(6);
		expect(await view(host)).toBeUndefined();
		expect(openRetryWait(readLedger(dir()))).toBeNull();
		expect(lastEnd()).toMatchObject({ outcome: "settled" });
		// The tries that did nothing do not crowd out the turns the chat shows.
		expect(Object.keys(runStarts(readLedger(dir())))).toHaveLength(2);
		await tick(60 * MIN);
		expect(requests).toHaveLength(6);
	});

	it("goes on with a turn another agent's message started", async () => {
		const host = dev3();
		host.enqueue(project, task(), "from a peer", { origin: { kind: "agent-message", from: { kind: "task", label: "Peer" }, body: "from a peer" } as never });
		await tick();
		expect(await view(host)).toMatchObject({ wait: { offline: true } });
		answers = () => ({});
		await tick(31_000);
		expect(requests).toHaveLength(2);
		expect(requests[1]).toMatchObject({ prompt: "", goOn: {} });
		expect(readInbox(dir(), readLedger(dir()))).toEqual([]);
	});

	it("survives an app restart, on the due time it had", async () => {
		const first = dev3();
		await first.send(project, task(), "Cut the film");
		await tick(10_000);
		// The old process is gone with its clock.
		live = () => null;
		await tick(60_000);
		expect(requests).toHaveLength(1);
		live = task;
		const next = dev3();
		expect(await next.recoverAtBoot(project, task())).toBe(false);
		answers = () => ({});
		await tick(1_000);
		expect(requests).toHaveLength(2);
		expect(await view(next)).toBeUndefined();
	});

	it("counts a try that dev3 died in as one more failed try", async () => {
		await dev3().send(project, task(), "Cut the film");
		await tick();
		answers = () => ({ hang: new Promise(() => {}) });
		await tick(30_000);
		expect(requests).toHaveLength(2);
		const ledger = join(dir(), "runs.jsonl");
		writeFileSync(ledger, readFileSync(ledger, "utf8").replaceAll(`"pid":${process.pid}`, '"pid":2147483640'));
		writeFileSync(join(dir(), LOCK_FILE), JSON.stringify({ runId: requests[1].runId, pid: 2147483640, instance: "old", startedAt: new Date().toISOString() }));
		const next = dev3();
		board = [];
		await next.recoverAtBoot(project, task());
		expect(openRetryWait(readLedger(dir()))).toMatchObject({ attempt: 2 });
		expect(board).toContainEqual(expect.objectContaining({ retrying: true }));
		answers = () => ({});
		await tick(MIN);
		expect(requests).toHaveLength(3);
	});

	it("stops for good when the user says so, and Retry still goes on from there", async () => {
		const host = dev3();
		await host.send(project, task(), "Cut the film");
		await tick();
		const { runId } = (await view(host))!;
		expect(host.stopRetryWait(project, task(), "another-run")).toBe(false);
		expect(host.stopRetryWait(project, task(), runId)).toBe(true);
		await tick();
		expect(pushes.some((event) => event.kind === "retry-wait")).toBe(true);
		expect(harnessBoardMove(lastEnd(), "in-progress")).toEqual({ status: "review-by-user" });
		await tick(60 * MIN);
		expect(requests).toHaveLength(1);
		// A restart does not bring the wait back either.
		await dev3().recoverAtBoot(project, task());
		await tick(60 * MIN);
		expect(requests).toHaveLength(1);
		const recovery = await view(host);
		expect(recovery).toMatchObject({ action: "retry", goesOn: true });
		expect(recovery).not.toHaveProperty("wait");
		answers = () => ({});
		expect(await host.retry(project, task(), runId)).toBe(true);
		await tick();
		expect(requests[1]).toMatchObject({ goOn: {}, prompt: "" });
	});

	it("tries now on a click, once, and waits from the first step again", async () => {
		const host = dev3();
		await host.send(project, task(), "Cut the film");
		await tick(4 * MIN);
		expect(requests).toHaveLength(4);
		const { runId } = (await view(host))!;
		expect(await Promise.all([host.retry(project, task(), runId).catch(() => false), host.retry(project, task(), runId).catch(() => false)])).toContain(true);
		await tick();
		expect(requests).toHaveLength(5);
		expect(openRetryWait(readLedger(dir()))).toMatchObject({ attempt: 1 });
		await tick(30_000);
		expect(requests).toHaveLength(6);
	});

	it("starts at once with a new message, from the user or an agent, and never sends the old one twice", async () => {
		const host = dev3();
		await host.send(project, task(), "Cut the film");
		await tick(5_000);
		await host.sendOrQueue(project, task(), "And add a title");
		await tick();
		expect(requests.map(({ prompt }) => prompt)).toEqual(["Cut the film", "And add a title"]);
		expect(requests[1].goOn).toBeUndefined();
		answers = () => ({});
		host.enqueue(project, task(), "News from a peer", { origin: { kind: "agent-message", from: { kind: "task", label: "Peer" }, body: "News" } as never });
		await tick();
		expect(requests.map(({ prompt }) => prompt)).toEqual(["Cut the film", "And add a title", "News from a peer"]);
		await tick(60 * MIN);
		expect(requests).toHaveLength(3);
	});

	it("goes on on the account and model the chat was switched to meanwhile", async () => {
		const host = dev3();
		await host.send(project, task(), "Cut the film");
		await tick();
		live = (id) => ({ ...task(id), accountId: "acc-2", accountLabel: "Other" });
		answers = () => ({});
		await tick(31_000);
		const routes = readLedger(dir()).flatMap((record) => (record.type === "run-start" ? [record.route?.accountId] : []));
		expect(routes).toEqual(["acc-1", "acc-2"]);
	});

	it("leaves it to the user once the chat has no signed-in account, and picks no other", async () => {
		let signedIn = true;
		const host = dev3({ harnessAccounts: async () => ({ accounts: [{ id: "acc-1", label: "Work", signedIn }, { id: "acc-2", label: "Other", signedIn: true }], activeId: "acc-2" }) });
		await host.send(project, task(), "Cut the film");
		await tick();
		signedIn = false;
		await tick(60 * MIN);
		expect(requests).toHaveLength(1);
		expect(openRetryWait(readLedger(dir()))).toBeNull();
		expect(harnessBoardMove(lastEnd(), "in-progress")).toMatchObject({ status: "user-questions" });
	});

	it("does not start into a planned restart, and tries again if that does not come", async () => {
		const gate = new RestartGate();
		const host = dev3({ restartGate: gate });
		await host.send(project, task(), "Cut the film");
		await tick();
		const admit = vi.spyOn(gate, "admitTurn").mockReturnValue(null);
		await tick(40_000);
		expect(requests).toHaveLength(1);
		expect(openRetryWait(readLedger(dir()))).not.toBeNull();
		admit.mockRestore();
		answers = () => ({});
		await tick(31_000);
		expect(requests).toHaveLength(2);
	});

	it("brings 20 chats back one after another when the network returns, each once", async () => {
		const host = dev3();
		addresses = "";
		const ids = Array.from({ length: 20 }, (_, index) => `t${index}`);
		for (const id of ids) await host.send(project, task(id), `Work ${id}`);
		await tick(10 * MIN);
		const before = requests.length;
		answers = () => ({});
		addresses = "10.0.0.2";
		await tick(20_000);
		const back = requests.slice(before);
		expect(new Set(back.map(({ taskId }) => taskId)).size).toBe(20);
		expect(back).toHaveLength(20);
		for (let i = 1; i < 20; i++) expect(back[i].sentAt - back[i - 1].sentAt).toBeGreaterThanOrEqual(400);
	});

	it.each([
		["a refused sign-in", { outcome: "error", error: "401 unauthorized" }],
		["a bad request", { outcome: "error", error: "400 invalid_request_error" }],
		["a used-up plan", { outcome: "error", error: "429 usage limit", failure: { kind: "usage-limit", provider: "openai-codex", credential: "oauth", phase: "before-reply", retryAt: "2026-12-24T15:00:00.000Z" } }],
	] as const)("does not wait on %s", async (_name, result) => {
		const host = dev3();
		answers = () => result as never;
		await host.send(project, task(), "Cut the film");
		await tick(60 * MIN);
		expect(requests).toHaveLength(1);
		expect(await view(host)).not.toHaveProperty("wait");
		expect(lastEnd().retrying).toBeUndefined();
	});

	it("comes back when the provider said to, and not a moment sooner", async () => {
		const host = dev3();
		const retryAt = new Date(zero + 47 * MIN).toISOString();
		answers = () => ({ outcome: "error", error: "429", failure: { kind: "rate-limit", provider: "anthropic", credential: "oauth", phase: "before-reply", retryAt } });
		await host.send(project, task(), "Cut the film");
		await tick(20 * MIN);
		addresses = "10.0.0.9";
		answers = () => ({});
		await tick(26 * MIN);
		expect(requests).toHaveLength(1);
		await tick(2 * MIN);
		expect(requests).toHaveLength(2);
	});

	it("starts its waits over once a try got work done", () => {
		const at = (minute: number) => new Date(zero + minute * MIN).toISOString();
		const records = [
			{ type: "run-start", runId: "b", at: at(2), pid: 1, instance: "x", longRetry: { attempt: 7, origin: at(0) } },
			{ type: "run-end", runId: "b", at: at(3), outcome: "error", error: OFFLINE, piVersion: "" },
		] as LedgerRecord[];
		const failed = { role: "assistant", id: "f", at: at(3), blocks: [], error: OFFLINE } as const;
		const user = { role: "user", id: "u", at: at(0), text: "go" } as const;
		expect(longRetryPlan(records, [user, failed] as never)).toMatchObject({ attempt: 8, origin: at(0) });
		expect(longRetryPlan(records, [user, { role: "assistant", id: "a", at: at(2.5), blocks: [{ kind: "text", text: "Working" }] }, failed] as never)).toMatchObject({ attempt: 1 });
		expect(harnessSessionId("t1", records)).toBe("dev3-t1");
	});
});
