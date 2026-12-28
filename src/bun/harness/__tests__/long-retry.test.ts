import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileWorkDone } from "../../../../test-wait-for";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessConversationEvent } from "../../../shared/harness-conversation";
import { harnessTaskDataDir } from "../../../shared/project-storage";
import { setOwnHarnessEnabled } from "../../harness-visibility";
import type { HarnessAccountWorker } from "../account-worker";
import { harnessBoardMove, harnessIdleState, type HarnessTurnChange } from "../board";
import { type ConversationDeps, HarnessConversations } from "../conversation";
import { appendLedger, openRetryWait, readLedger, runStarts } from "../ledger";
import { markDev3HostThread, runLockLive } from "../lock";
import { passesByItself } from "../long-retry";
import type { HarnessEvent, HarnessTurnRequest, HarnessTurnResult } from "../protocol";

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
		OFFLINE, "Connection error.: ECONNRESET: The socket connection was closed unexpectedly.", "503 overloaded", "500 Internal server error",
	])("tries again after %s", (error) => expect(passesByItself(error)).toBe(true));

	it.each(["401 unauthorized", "403 network error", "insufficient_quota", "429 rate limited"])("leaves %s to the user", (error) => expect(passesByItself(error)).toBe(false));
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
			runTurn: async (request: HarnessTurnRequest, onEvent?: (event: HarnessEvent) => void) => {
				requests.push({ ...request, sentAt: Date.now() - zero });
				await Promise.resolve();
				const { hang, ...result } = answers(request);
				await hang;
				store(request, result);
				if (request.goOn && result.tools) onEvent?.({ type: "message_end", message: { role: "assistant", stopReason: "toolUse", content: [] } } satisfies HarnessEvent);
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

	it("comes back by itself after 10 minutes with no network, after three finished tools", async () => {
		const host = dev3();
		answers = (request) => (request.goOn ? offline() : { ...offline(), tools: 3 });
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

	it("waits for the user where the AWS session ended, and then goes on after the finished tools", async () => {
		const ended: { runId: string; accountId: string; again: boolean }[] = [];
		const host = dev3({ awsSessionEnded: (_ids, run) => void ended.push(run) });
		const failure = { kind: "sign-in", provider: "amazon-bedrock", credential: "api_key", phase: "before-reply", session: "aws-sso" } as const;
		answers = () => ({ outcome: "error", error: "The SSO session has expired.", failure, tools: 2 });
		await host.send(project, task(), "Cut the film");
		await tick(60 * MIN);
		expect(requests).toHaveLength(1);
		const { runId } = requests[0];
		expect(ended).toEqual([{ runId, accountId: "acc-1", again: false }]);
		expect(harnessBoardMove(lastEnd(), "in-progress")).toMatchObject({ status: "user-questions" });
		expect(await view(host)).toMatchObject({ action: "retry", goesOn: true, failure });
		answers = () => ({ outcome: "error", error: "The SSO session has expired.", failure });
		expect(await host.retry(project, task(), runId)).toBe(true);
		await tick();
		expect(requests[1]).toMatchObject({ goOn: {}, prompt: "" });
		expect(ended[1]).toMatchObject({ again: true });
		expect(host.awsSignInAccount(project, task(), runId)).toBeNull();
		// It worked again before the next session ended: that is a new expiry, not the same failure.
		answers = () => ({ outcome: "error", error: "The SSO session has expired.", failure, tools: 1 });
		expect(await host.retry(project, task(), requests[1].runId)).toBe(true);
		await tick();
		expect(ended[2]).toMatchObject({ again: false });
	});

	it("takes an AWS session that ended while the chat was offline for a new expiry", async () => {
		const ended: { again: boolean }[] = [];
		const host = dev3({ awsSessionEnded: (_ids, run) => void ended.push(run) });
		const failure = { kind: "sign-in", provider: "amazon-bedrock", credential: "api_key", phase: "before-reply", session: "aws-sso" } as const;
		answers = (request) => (request.goOn ? { outcome: "error", error: "The SSO session has expired.", failure } : offline());
		await host.send(project, task(), "Cut the film");
		await tick(MIN);
		expect(ended).toMatchObject([{ again: false }]);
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
});
