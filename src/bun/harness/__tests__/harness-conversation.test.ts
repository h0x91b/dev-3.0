import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type HarnessComposerAccount, type HarnessConversationEvent, MAX_MESSAGE_CHARS, MAX_PROMPT_PASTES } from "../../../shared/harness-conversation";
import { harnessConversationKey } from "../../../shared/harness-chats";
import { harnessTaskDataDir } from "../../../shared/project-storage";
import { composePrompt } from "../prompt-pastes";
import { sessionStamp, worktreeIdentity } from "../continuation";
import { DEV3_MODE_NEVER_ASK, dev3ConfigId } from "../../../shared/dev3-agent";
import { setOwnHarnessEnabled } from "../../harness-visibility";
import type { HarnessAccountWorker } from "../account-worker";
import type { HarnessTurnChange } from "../board";
import {
	DELTA_FLUSH_CHARS,
	HarnessConversations,
	MAX_PUSHED_ERROR_CHARS,
	MAX_PUSHED_PROMPT_CHARS,
	TOOL_PROGRESS_MS,
	APPROVAL_TTL_MS,
	APPROVED_PROMPT,
	APPROVAL_DETAIL_LIMIT,
	DENIED_PROMPT,
	HarnessQueueItemGoneError,
	HarnessQueueWaitsError,
	type ConversationDeps,
} from "../conversation";
import { argsHash } from "../approvals";
import { visibleApprovalText } from "../../../shared/visible-text";
import { BUNDLED_PI_SESSION_VERSION } from "../versions";
import { enqueueInbox, INBOX_DIR, MAX_INBOX_MESSAGE_CHARS, MAX_INBOX_MESSAGES, readInbox } from "../inbox";
import { appendLedger, readLedger } from "../ledger";
import { readQueuedAnswer, writeQueuedAnswer } from "../queued-answer";
import { writeContextManifest } from "../context-store";
import { RestartGate } from "../../restart-gate";
import { LOCK_FILE, markDev3HostThread } from "../lock";
import { HarnessInboxTakenError } from "../run-turn";
import { harnessSessionId } from "../ledger";
import { readThinkingTimes, THINKING_TIMES_FILE } from "../thinking-times";
import { TOOL_TEXT_LIMIT } from "../tool-view";
import { readHarnessTranscript } from "../transcript";
import { wrapTaskWatchWakeMessage } from "../../../shared/task-watch-wake";

// The real reader, wrapped so a test can make one read race the end of a message.
vi.mock("../transcript", async (importOriginal) => {
	const original = await importOriginal<typeof import("../transcript")>();
	return { ...original, readHarnessTranscript: vi.fn(original.readHarnessTranscript) };
});

markDev3HostThread();
import { type HarnessConfirmMessage, type HarnessEvent, type HarnessTurnRequest, type HarnessTurnResult, SUBAGENT_EVENT_TASK_CHARS } from "../protocol";

let dev3Home: string;
let pushes: HarnessConversationEvent[];
let boardChanges: { projectId: string; taskId: string; change: HarnessTurnChange }[];
let reconciled: string[];
let requests: HarnessTurnRequest[];
let steered: { runId: string; id: string; text: string; from?: "agent" }[];
let release: () => void;
/** The running turn's event sink, as the host handed it to the worker. */
let emit: (event: HarnessEvent) => void = () => {};
/**
 * A stand-in for pi's steering queue inside the worker: a steer waits in it until `takeSteer` drains it, and a recall
 * is decided against it when the worker answers, after `cancelDelay`, never when the host asks.
 */
let piQueue: Set<string>;
let cancelDelay: () => Promise<void>;
let cancelSteer: ReturnType<typeof vi.fn>;
/** pi drains steer `id` at a step boundary; its `steer_delivered` reaches the host only with `announce`. */
const takeSteer = (id: string, announce = true) => {
	piQueue.delete(id);
	if (announce) emit({ type: "steer_delivered", steerId: id });
};
/** What the board says about the task now: null once it takes no messages (finished, torn down). */
let liveTask: { id: string; worktreePath: string | null; accountId?: string | null; configId?: string | null } | null;
const project = { id: "p1", path: "/projects/app" };
const task = { id: "t1", worktreePath: "/wt/t1", accountId: "acc-1" };
const taskDir = () => harnessTaskDataDir(dev3Home, project, task.id);

const textDelta = (delta: string): HarnessEvent => ({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta } });

interface FakeScript {
	deltas?: string[];
	result?: Partial<HarnessTurnResult> | ((request: HarnessTurnRequest) => Partial<HarnessTurnResult>);
	/** An abort ends the turn, as pi's cancel guard does. */
	abortEnds?: boolean;
	/** Emits before `runTurn` returns, which the real worker cannot do. */
	synchronous?: boolean;
	/** After the first message ends, streams these as a second message and waits for another release. */
	secondMessage?: string[];
	/** Emitted after the deltas, before the turn waits to be released. */
	events?: HarnessEvent[];
	/** Merged into the first message's `message_end`, as pi's own message (its `timestamp`, say). */
	endMessage?: Record<string, unknown>;
	/** Merged into the second message's `message_end`. */
	secondEndMessage?: Record<string, unknown>;
	/** A live confirm the turn opens after the deltas (H4b-2b); `confirmTo` reaches the host's handler. */
	confirm?: HarnessConfirmMessage;
	/** What the account lists; a function may throw, as a worker that cannot list does. */
	models?: () => Array<{ provider: string; id: string; name: string; thinkingLevels?: string[] }>;
}

/** The running turn's live-confirm handler, as the host passed it to the worker. */
let confirmTo: ((message: HarnessConfirmMessage) => void) | undefined;

/** Like the real worker: holds the turn from `runTurn`, answers through events that arrive later. */
function fakeWorker(script: FakeScript = {}) {
	const live = new Set<string>();
	// Records whether the worker already had the turn when asked to stop it: the real one drops the abort otherwise.
	const abort = vi.fn((runId: string) => {
		if (live.has(runId) && script.abortEnds) release();
		return live.has(runId);
	});
	const worker = {
		piVersion: "1.7.0",
		abort,
		models: async () => (script.models ? script.models() : [{ provider: "fake", id: "fake-text", name: "Fake text" }]),
		answerConfirm: vi.fn(),
		steer: vi.fn((runId: string, steer: { id: string; text: string }) => {
			if (!live.has(runId)) return false;
			steered.push({ runId, ...steer });
			piQueue.add(steer.id);
			return true;
		}),
		cancelSteer: (cancelSteer = vi.fn(async (runId: string, id: string) => {
			if (!live.has(runId)) return "not-running";
			await cancelDelay();
			if (!live.has(runId)) return "not-running";
			if (!piQueue.has(id)) return "taken";
			piQueue.delete(id);
			return "cancelled";
		})),
		runTurn: async (request: HarnessTurnRequest, onEvent?: (event: HarnessEvent) => void, _deadlines?: unknown, onConfirm?: (message: HarnessConfirmMessage) => void) => {
			requests.push(request);
			confirmTo = onConfirm;
			emit = (event) => onEvent?.(event);
			live.add(request.runId);
			const released = new Promise<void>((resolve) => {
				release = resolve;
			});
			if (!script.synchronous) await Promise.resolve();
			onEvent?.({ type: "agent_start" });
			for (const delta of script.deltas ?? ["Hel", "lo"]) onEvent?.(textDelta(delta));
			for (const event of script.events ?? []) onEvent?.(event);
			if (script.confirm) onConfirm?.(script.confirm);
			await released;
			onEvent?.({ type: "message_end", message: { role: "assistant", ...script.endMessage } });
			if (script.secondMessage) {
				const again = new Promise<void>((resolve) => {
					release = resolve;
				});
				for (const delta of script.secondMessage) onEvent?.(textDelta(delta));
				await again;
				onEvent?.({ type: "message_end", message: { role: "assistant", ...script.secondEndMessage } });
			}
			live.delete(request.runId);
			return { runId: request.runId, outcome: "settled", piVersion: "1.7.0", ...(typeof script.result === "function" ? script.result(request) : script.result) } as HarnessTurnResult;
		},
	};
	return { worker: worker as unknown as HarnessAccountWorker, abort, answerConfirm: worker.answerConfirm };
}

let savedAccounts: Array<{ taskId: string; accountId: string; accountLabel: string }> = [];

function service(
	over: Partial<ConversationDeps> = {},
	accounts: HarnessComposerAccount[] = [{ id: "acc-1", label: "Work", email: null, signedIn: true }],
	activeId: string | null = null,
	script: FakeScript = {},
) {
	const { worker, abort, answerConfirm } = fakeWorker(script);
	const conversations = new HarnessConversations({
		dev3Home,
		harnessAccounts: async () => ({ accounts, activeId }),
		defaultModel: (accountId) => ({ provider: "default", id: `model-of-${accountId}` }),
		account: async (accountId) => ({ id: accountId, agentDir: `/accounts/${accountId}` }),
		worker: () => worker,
		push: (event) => pushes.push(event),
		bundledPiVersion: () => "1.7.0",
		turnStatus: async (ids, change) => void boardChanges.push({ ...ids, change }),
		reconcile: async (ids) => void reconciled.push(ids.taskId),
		liveTask: async () => liveTask,
		saveAccount: async (ids, account) => void savedAccounts.push({ taskId: ids.taskId, ...account }),
		...over,
	});
	return { conversations, abort, answerConfirm };
}

/** What the stream pushes, the turn's numbers (`turn-stats`, tested on their own) left out. */
const streamPushes = () => pushes.filter((push) => push.kind !== "turn-stats");

const settledPushes = () => vi.waitFor(() => expect(pushes[pushes.length - 1]?.kind).toBe("turn-ended"));

beforeEach(() => {
	dev3Home = mkdtempSync(join(tmpdir(), "harness-conversation-"));
	savedAccounts = [];
	pushes = [];
	requests = [];
	steered = [];
	piQueue = new Set();
	cancelDelay = async () => {};
	emit = () => {};
	boardChanges = [];
	reconciled = [];
	liveTask = task;
	setOwnHarnessEnabled(true);
});

afterEach(() => setOwnHarnessEnabled(false));

describe("harness conversations", () => {
	it("refuses everything while the setting is off and writes nothing", async () => {
		setOwnHarnessEnabled(false);
		const { conversations } = service();
		const disabled = { name: "HarnessUnavailableError", reason: "disabled" };
		await expect(conversations.conversation(project, task)).rejects.toMatchObject(disabled);
		await expect(conversations.models("acc-1")).rejects.toMatchObject(disabled);
		await expect(conversations.setModel(project, task, null)).rejects.toMatchObject(disabled);
		await expect(conversations.setMode(project, task, DEV3_MODE_NEVER_ASK)).rejects.toMatchObject(disabled);
		await expect(conversations.send(project, task, "hi")).rejects.toMatchObject(disabled);
		expect(existsSync(taskDir())).toBe(false);
		expect(readdirSync(dev3Home)).toEqual([]);
		expect(pushes).toEqual([]);
	});

	it("runs a turn with no model on the head of the Launch dialog's list, not pi's provider default (review 2661 S3)", async () => {
		const listed = [
			{ provider: "openai-codex", id: "gpt-6.2-sol", name: "GPT-6.2 Sol" },
			{ provider: "openai-codex", id: "gpt-6.3-astra", name: "GPT-6.3 Astra" },
			{ provider: "openai-codex", id: "gpt-6-luna", name: "GPT-6 Luna" },
		];
		const { conversations } = service({ defaultModel: () => null }, undefined, null, { models: () => listed });
		await conversations.send(project, task, "hi");
		release();
		await settledPushes();
		expect(requests[0].model).toEqual({ provider: "openai-codex", id: "gpt-6.3-astra" });
	});

	it("sends the turn's account's context limits, read as the turn starts (H10c)", async () => {
		const setting = { soft: 0.5, models: { "default/model-of-acc-1": { hard: 0.7 } } };
		const asked: string[] = [];
		const { conversations } = service({ contextLimits: (accountId) => (asked.push(accountId), setting) });
		await conversations.send(project, task, "hi");
		release();
		await settledPushes();
		expect(asked).toEqual(["acc-1"]);
		expect(requests[0].contextLimits).toEqual(setting);
	});

	it("keeps every effort level a model lists, up to xhigh and max, and drops only names pi does not have", async () => {
		const astra = ["minimal", "low", "medium", "high", "xhigh", "max"];
		const listed = [
			{ provider: "openai-codex", id: "gpt-6.3-astra", name: "GPT-6.3 Astra", thinkingLevels: astra },
			{ provider: "anthropic", id: "opus", name: "Opus", thinkingLevels: ["off", ...astra, "ultra"] },
		];
		const { conversations } = service({}, undefined, null, { models: () => listed });
		const models = await conversations.models("acc-1");
		expect(models.find((model) => model.id === "gpt-6.3-astra")?.thinkingLevels).toEqual(astra);
		expect(models.find((model) => model.id === "opus")?.thinkingLevels).toEqual(["off", ...astra]);
	});

	it("lists the models in that order, so the composer reads a no-model task's levels off the head (review 2678 S2)", async () => {
		const listed = [
			{ provider: "openai-codex", id: "gpt-6.2-sol", name: "GPT-6.2 Sol" },
			{ provider: "openai-codex", id: "gpt-6.3-astra", name: "GPT-6.3 Astra", thinkingLevels: ["off", "low", "high"] },
		];
		const { conversations } = service({ defaultModel: () => null }, undefined, null, { models: () => listed });
		const models = await conversations.models("acc-1");
		expect(models.map((model) => model.id)).toEqual(["gpt-6.3-astra", "gpt-6.2-sol"]);
		expect(models[0]).toEqual({ provider: "openai-codex", id: "gpt-6.3-astra", name: "GPT-6.3 Astra", thinkingLevels: ["off", "low", "high"] });
		await conversations.send(project, task, "hi");
		release();
		await settledPushes();
		expect(requests[0].model).toEqual({ provider: models[0].provider, id: models[0].id });
		// The account's startup model leads when it has one.
		const startup = service({ defaultModel: () => ({ provider: "openai-codex", id: "gpt-6.2-sol" }) }, undefined, null, { models: () => listed });
		expect((await startup.conversations.models("acc-1"))[0].id).toBe("gpt-6.2-sol");
	});

	it("leaves the model to pi when the account's list cannot be read", async () => {
		const { conversations } = service({ defaultModel: () => null }, undefined, null, {
			models: () => {
				throw new Error("worker down");
			},
		});
		await conversations.send(project, task, "hi");
		release();
		await settledPushes();
		expect(requests[0].model).toBeUndefined();
	});

	it("refuses a message past 80% of the model's context window, naming both, and sends it on a model that holds it", async () => {
		const listed = [
			{ provider: "fake", id: "small", name: "Small", contextWindow: 10_000 },
			{ provider: "fake", id: "big", name: "Big", contextWindow: 1_000_000 },
		];
		const small = service({ defaultModel: () => ({ provider: "fake", id: "small" }) }, undefined, null, { models: () => listed });
		// 8,001 tokens by four characters each: one past 80% of 10,000.
		await expect(small.conversations.send(project, task, "x", { pastes: ["p".repeat(32_000)] })).rejects.toThrow(
			/about 8,0\d\d tokens; Small takes up to 8,000 in one message \(80% of its 10,000 window, to leave room for the answer\): pick a model with a larger context/,
		);
		// Under the window but past 80% of it: the words name the limit crossed, not only the window (review 2718 W1).
		await expect(small.conversations.send(project, task, "y".repeat(36_000))).rejects.toThrow(/about 9,000 tokens; Small takes up to 8,000 in one message/);
		expect(requests).toEqual([]);
		const big = service({ defaultModel: () => ({ provider: "fake", id: "big" }) }, undefined, null, { models: () => listed });
		await big.conversations.send(project, task, "x", { pastes: ["p".repeat(32_000)] });
		release();
		await settledPushes();
		expect(requests).toHaveLength(1);
	});

	it("checks the window of the model the task picked, and lets a message through when the list cannot be read (review 2718 N4)", async () => {
		const listed = [
			{ provider: "fake", id: "big", name: "Big", contextWindow: 1_000_000 },
			{ provider: "fake", id: "small", name: "Small", contextWindow: 10_000 },
		];
		const picked = { ...task, configId: dev3ConfigId(DEV3_MODE_NEVER_ASK, { provider: "fake", id: "small" }) };
		const listing = service({ defaultModel: () => ({ provider: "fake", id: "big" }) }, undefined, null, { models: () => listed });
		await expect(listing.conversations.send(project, picked, "y".repeat(36_000))).rejects.toThrow(/Small takes up to 8,000/);
		const blind = service({}, undefined, null, {
			models: () => {
				throw new Error("worker down");
			},
		});
		await blind.conversations.send(project, picked, "y".repeat(36_000));
		release();
		await settledPushes();
		expect(requests).toHaveLength(1);
	});

	it("gives every turn the task's env and the harness protocol, read again for each turn (H4c)", async () => {
		let reads = 0;
		const turnContext = vi.fn(async () => ({ taskEnv: { DEV3_PORT0: "4100" }, appendSystemPrompt: [{ part: "protocol" as const, text: "protocol" }, { part: "notes" as const, text: `notes ${++reads}` }] }));
		const { conversations } = service({ turnContext });
		await conversations.send(project, task, "one");
		expect(turnContext).toHaveBeenCalledWith({ projectId: project.id, taskId: task.id });
		expect(requests[0]).toMatchObject({ taskEnv: { DEV3_TASK_ID: task.id, DEV3_PORT0: "4100" }, appendSystemPrompt: [{ part: "protocol", text: "protocol" }, { part: "notes", text: "notes 1" }] });
		release();
		await settledPushes();
		await conversations.send(project, task, "two");
		expect(requests[1].appendSystemPrompt?.map((part) => part.text)).toEqual(["protocol", "notes 2"]);
		release();
		await settledPushes();
	});

	it("starts no turn when the task's context cannot be read, and says why", async () => {
		const turnContext = vi.fn().mockRejectedValueOnce(new Error("project gone")).mockResolvedValue({});
		const { conversations } = service({ turnContext });
		await expect(conversations.send(project, task, "hi")).rejects.toThrow("project gone");
		expect(requests).toEqual([]);
		// The task is not left busy: the next message goes out.
		await vi.waitFor(async () => expect((await conversations.conversation(project, task)).runningRunId).toBeNull());
		await conversations.send(project, task, "again");
		expect(requests.map((request) => request.prompt)).toEqual(["again"]);
		release();
		await settledPushes();
	});

	it("sends one turn and pushes its start, text, message end and end in order", async () => {
		const { conversations } = service();
		const { runId } = await conversations.send(project, task, "  say hello  ");
		expect(requests[0]).toMatchObject({ runId, prompt: "say hello", cwd: task.worktreePath, model: { provider: "default", id: "model-of-acc-1" } });
		expect((await conversations.conversation(project, task)).runningRunId).toBe(runId);
		release();
		await settledPushes();
		const ids = { projectId: project.id, taskId: task.id, runId };
		expect(streamPushes()).toEqual([
			{ ...ids, kind: "turn-started", prompt: "say hello", at: expect.any(String) },
			{ ...ids, kind: "assistant-delta", delta: "Hello" },
			{ ...ids, kind: "assistant-done" },
			{ ...ids, kind: "turn-ended", outcome: "settled" },
		]);
		// The turn's last numbers go out right before its end.
		expect(pushes[pushes.length - 2]).toMatchObject({ ...ids, kind: "turn-stats" });
		expect((await conversations.conversation(project, task)).runningRunId).toBeNull();
		expect(existsSync(join(taskDir(), LOCK_FILE))).toBe(false);
	});

	it("refuses a second message while a turn runs, and an empty one", async () => {
		const { conversations } = service();
		await conversations.send(project, task, "first");
		await expect(conversations.send(project, task, "second")).rejects.toMatchObject({ name: "HarnessTaskBusyError" });
		await expect(conversations.send(project, { ...task, id: "t2" }, "   ")).rejects.toThrow("empty");
		release();
		await settledPushes();
		expect(requests).toHaveLength(1);
	});

	it("tells the caller when another dev3 holds the task's lock, and pushes nothing", async () => {
		const { conversations } = service();
		mkdirSync(taskDir(), { recursive: true });
		writeFileSync(join(taskDir(), LOCK_FILE), JSON.stringify({ pid: process.ppid, instance: "another-dev3", runId: "theirs", startedAt: "x" }));
		await expect(conversations.send(project, task, "hi")).rejects.toMatchObject({ name: "HarnessTaskBusyError" });
		expect(pushes).toEqual([]);
	});

	it("aborts the running turn through its worker", async () => {
		const { conversations, abort } = service();
		expect(conversations.abort(task.id)).toBe(false);
		const { runId } = await conversations.send(project, task, "go");
		expect(conversations.abort(task.id)).toBe(true);
		expect(abort).toHaveBeenCalledWith(runId);
		release();
		await settledPushes();
	});

	it("runs the variant's own account and model, and keeps a model change on the task with its mode", async () => {
		const accounts = [
			{ id: "acc-1", label: "One", email: null, signedIn: true },
			{ id: "acc-2", label: "Two", email: null, signedIn: true },
		];
		const saved: string[] = [];
		const { conversations } = service({ saveConfigId: async (_ids, change) => {
			const configId = change(variant);
			saved.push(configId);
			return { ...variant, configId };
		} }, accounts, "acc-1");
		const variant = { ...task, accountId: "acc-2", configId: "dev3-ask-changes" };
		expect(await conversations.composer(variant)).toMatchObject({
			mode: "dev3-ask-changes",
			account: { id: "acc-2", label: "Two", email: null, signedIn: true, status: "ready" },
			choice: { accountId: "acc-2", model: { provider: "default", id: "model-of-acc-2" }, thinkingLevel: null },
		});
		const picked = { provider: "openrouter", id: "vendor/model-x" };
		expect((await conversations.setModel(project, variant, picked)).choice).toEqual({ accountId: "acc-2", model: picked, thinkingLevel: null });
		expect(saved).toEqual(["dev3-ask-changes|model=openrouter/vendor/model-x"]);
		await conversations.send(project, { ...variant, configId: saved[0] }, "hi");
		expect(requests[0]).toMatchObject({ model: picked, approvals: new Int32Array([1]) });
		release();
		await settledPushes();
		await expect(conversations.setModel(project, variant, { provider: "a/b", id: "c" })).rejects.toThrow("provider and an id");
		// No memory of its own: nothing but the task records the pick.
		expect(readdirSync(taskDir()).filter((name) => name.endsWith(".json"))).toEqual([]);
		expect(readdirSync(join(dev3Home, "data")).filter((name) => name.endsWith(".json"))).toEqual([]);
	});

	it("hands the composer what the account is signed in with, never its email (review 2705 W3)", async () => {
		const accounts: HarnessComposerAccount[] = [
			{ id: "acc-1", label: "ChatGPT", email: "me@example.com", signedIn: true, signIns: [{ provider: "openai", type: "oauth" }] },
		];
		const { conversations } = service({}, accounts, "acc-1");
		const { account } = await conversations.composer({ ...task, accountId: "acc-1" });
		expect(account?.signIns).toEqual([{ provider: "openai", type: "oauth" }]);
		expect(JSON.stringify(account?.signIns)).not.toContain("me@example.com");
	});

	it("keeps the effort on the task in its own field, reads an old task without it as the default, and runs turns with it (H8 item 4)", async () => {
		const accounts = [{ id: "acc-2", label: "Two", email: null, signedIn: true }];
		const saved: (string | null)[] = [];
		const { conversations } = service({ saveThinkingLevel: async (_ids, level) => void saved.push(level) }, accounts, "acc-2");
		// A task written before the field existed, or by an older dev3, has no effort: the account's default.
		const old = { ...task, accountId: "acc-2", configId: "dev3-ask-changes" };
		expect((await conversations.composer(old)).choice?.thinkingLevel).toBeNull();
		expect((await conversations.composer({ ...old, harnessThinkingLevel: "bogus" })).choice?.thinkingLevel).toBeNull();
		expect((await conversations.setThinkingLevel(project, old, "high")).choice?.thinkingLevel).toBe("high");
		await conversations.setThinkingLevel(project, old, null);
		expect(saved).toEqual(["high", null]);
		await expect(conversations.setThinkingLevel(project, old, "extreme" as never)).rejects.toThrow("Unknown effort");
		// The mode stays in configId, untouched by the effort.
		await conversations.send(project, { ...old, harnessThinkingLevel: "high" }, "hi");
		expect(requests[0]).toMatchObject({ thinkingLevel: "high", approvals: new Int32Array([1]) });
		release();
		await settledPushes();
		await conversations.send(project, old, "again");
		expect(requests[1]).not.toHaveProperty("thinkingLevel");
		release();
		await settledPushes();
	});

	it("gives a variant launched without an account the one a launch picks: the default, else the first signed in; a fixed one never falls back", async () => {
		const accounts = [
			{ id: "signed-out", label: "Out", email: null, signedIn: false },
			{ id: "acc-1", label: "One", email: null, signedIn: true },
			{ id: "acc-2", label: "Two", email: null, signedIn: true },
		];
		const launchedOnDefault = { ...task, accountId: null };
		expect((await service({}, accounts, "acc-2").conversations.composer(launchedOnDefault)).choice).toEqual({
			accountId: "acc-2",
			model: { provider: "default", id: "model-of-acc-2" },
			thinkingLevel: null,
		});
		const signedOut = service({}, accounts, "acc-1").conversations;
		expect(await signedOut.composer({ ...task, accountId: "signed-out" })).toMatchObject({ mode: DEV3_MODE_NEVER_ASK, account: { id: "signed-out", label: "Out", email: null, signedIn: false, status: "signed-out" }, choice: null });
		await expect(signedOut.send(project, { ...task, accountId: "signed-out" }, "hi")).rejects.toMatchObject({ name: "HarnessNoAccountError" });
		// No default: the first signed-in account, as `dev3FallbackAccount` picks at launch (review 2582 N5).
		expect((await service({}, accounts, null).conversations.composer(launchedOnDefault)).account).toMatchObject({ id: "acc-1", status: "ready" });
		expect(await service({}, [accounts[0]], null).conversations.composer(launchedOnDefault)).toMatchObject({ mode: DEV3_MODE_NEVER_ASK, account: null, choice: null });
		expect(await service({}, [], null).conversations.composer(launchedOnDefault)).toMatchObject({ mode: DEV3_MODE_NEVER_ASK, account: null, choice: null });
		expect(requests).toEqual([]);
		expect(savedAccounts).toEqual([]);
	});

	it("names a removed account by the label stored with it, and calls an id dev3 never fixed a terminal agent's", async () => {
		const { conversations } = service({}, [{ id: "acc-1", label: "One", email: null, signedIn: true }], "acc-1");
		expect(await conversations.composer({ ...task, accountId: "gone", accountLabel: "Old work" })).toMatchObject({
			mode: DEV3_MODE_NEVER_ASK,
			account: { id: "gone", label: "Old work", email: null, signedIn: false, status: "removed" },
			choice: null,
		});
		expect(await conversations.composer({ ...task, accountId: "pi-account" })).toMatchObject({
			mode: DEV3_MODE_NEVER_ASK,
			account: { id: "pi-account", label: null, email: null, signedIn: false, status: "not-harness" },
			choice: null,
		});
		await expect(conversations.send(project, { ...task, accountId: "pi-account" }, "hi")).rejects.toMatchObject({ name: "HarnessNoAccountError" });
		expect(requests).toEqual([]);
	});

	it("fixes an unfixed variant on its first turn's account: a later default change or removal never moves it (review 2582 B1)", async () => {
		const accounts = [
			{ id: "acc-1", label: "One", email: null, signedIn: true },
			{ id: "acc-2", label: "Two", email: null, signedIn: true },
		];
		let activeId = "acc-1";
		const variant: { id: string; worktreePath: string | null; accountId?: string | null; accountLabel?: string | null } = { ...task, accountId: null };
		const ranOn: string[] = [];
		const { conversations } = service({
			harnessAccounts: async () => ({ accounts, activeId }),
			account: async (accountId) => (ranOn.push(accountId), { id: accountId, agentDir: `/accounts/${accountId}` }),
		});
		await conversations.send(project, variant, "first");
		expect(savedAccounts).toEqual([{ taskId: task.id, accountId: "acc-1", accountLabel: "One" }]);
		expect(ranOn).toEqual(["acc-1"]);
		release();
		await settledPushes();
		// What the board now holds for it: the default moves, the variant does not.
		const fixed = { ...task, accountId: "acc-1", accountLabel: "One" };
		activeId = "acc-2";
		expect((await conversations.composer(fixed)).account).toMatchObject({ id: "acc-1", status: "ready" });
		await conversations.send(project, fixed, "second");
		expect(ranOn).toEqual(["acc-1", "acc-1"]);
		release();
		await settledPushes();
		expect(savedAccounts).toHaveLength(1);
		accounts.splice(0, 1);
		expect(await conversations.composer(fixed)).toMatchObject({ mode: DEV3_MODE_NEVER_ASK, account: { id: "acc-1", label: "One", email: null, signedIn: false, status: "removed" }, choice: null });
		await expect(conversations.send(project, fixed, "third")).rejects.toMatchObject({ name: "HarnessNoAccountError" });
		expect(requests).toHaveLength(2);
	});

	it("refuses the first turn when the account cannot be fixed, rather than run it unfixed", async () => {
		const { conversations } = service({ saveAccount: async () => { throw new Error("board unwritable"); } }, undefined, "acc-1");
		await expect(conversations.send(project, { ...task, accountId: null }, "hi")).rejects.toThrow("board unwritable");
		expect(requests).toEqual([]);
	});

	it("asks before changing calls only in the variant's ask-changes mode; a variant without a mode never asks", async () => {
		for (const [configId, expected] of [
			["dev3-ask-changes", true],
			["dev3-ask-changes|model=fake/fake-text", true],
			["dev3-never-ask|model=invalid", true],
			["dev3-never-ask|model=fake/fake-text", false],
			[null, false],
		] as const) {
			requests = [];
			const { conversations } = service();
			await conversations.send(project, { ...task, configId }, "go");
			expect(Atomics.load(requests[0].approvals as Int32Array, 0) === 1, String(configId)).toBe(expected);
			release();
			await settledPushes();
			pushes = [];
		}
	});

	it("keeps the active gate when storing a mode fails", async () => {
		const { conversations } = service({ saveConfigId: async () => { throw new Error("board unwritable"); } });
		const variant = { ...task, configId: "dev3-ask-changes" };
		await conversations.send(project, variant, "hi");
		await expect(conversations.setMode(project, variant, DEV3_MODE_NEVER_ASK)).rejects.toThrow("board unwritable");
		expect(requests[0].approvals).toEqual(new Int32Array([1]));
		expect(pushes.some((event) => event.kind === "mode-changed")).toBe(false);
		release();
		await settledPushes();
	});

	it("forces approval for a foreign-code turn even with a stored bypass mode", async () => {
		const { conversations } = service();
		await conversations.send(project, { ...task, configId: DEV3_MODE_NEVER_ASK, foreignCode: true }, "hi");
		expect(requests[0].approvals).toEqual(new Int32Array([1]));
		release();
		await settledPushes();
	});

	it("reads the current mode under the run lock even for a stale send", async () => {
		const { conversations } = service({ reloadTask: async () => ({ ...task, configId: "dev3-ask-changes" }) });
		await conversations.send(project, { ...task, configId: DEV3_MODE_NEVER_ASK }, "hi");
		expect(requests[0].approvals).toEqual(new Int32Array([1]));
		release();
		await settledPushes();
	});

	it("lists the account's models from its worker", async () => {
		expect(await service().conversations.models("acc-1")).toEqual([{ provider: "fake", id: "fake-text", name: "Fake text" }]);
	});

	it("refuses the loser of two concurrent sends without touching the winner's turn", async () => {
		const { conversations } = service();
		const [first, second] = await Promise.allSettled([conversations.send(project, task, "one"), conversations.send(project, task, "two")]);
		expect(first.status).toBe("fulfilled");
		expect(second).toMatchObject({ status: "rejected", reason: { name: "HarnessTaskBusyError" } });
		const { runId } = (first as PromiseFulfilledResult<{ runId: string }>).value;
		await new Promise((resolve) => setTimeout(resolve, 100));
		// The winner still runs: nothing ended it, and its text kept streaming.
		expect(pushes.map((push) => push.kind)).toEqual(["turn-started", "assistant-delta"]);
		expect((await conversations.conversation(project, task)).runningRunId).toBe(runId);
		release();
		await settledPushes();
		expect(requests.map((request) => request.prompt)).toEqual(["one"]);
		expect(pushes.filter((push) => push.kind === "turn-ended")).toEqual([expect.objectContaining({ runId, outcome: "settled" })]);
		expect(pushes.every((push) => push.runId === runId)).toBe(true);
	});

	it("stops a turn whose Stop came while it was still starting", async () => {
		let accountReady: () => void = () => {};
		const slowAccount = new Promise<void>((resolve) => (accountReady = resolve));
		const { conversations, abort } = service(
			{ account: async (accountId) => (await slowAccount, { id: accountId, agentDir: `/accounts/${accountId}` }) },
			undefined,
			null,
			{ abortEnds: true },
		);
		const sending = conversations.send(project, task, "go");
		expect(conversations.abort(task.id)).toBe(true);
		accountReady();
		const { runId } = await sending;
		// Asked of the worker once it holds the turn, so the stop reaches the turn instead of being dropped.
		expect(abort).toHaveBeenCalledWith(runId);
		expect(abort.mock.results.map((result) => result.value)).toEqual([true]);
		await settledPushes();
	});

	it.each([
		["a prompt that never reached the model", "error", false, true],
		["a Stop pressed before the prompt went out (review 2595 N3)", "aborted", false, true],
		["one that did", "error", true, false],
		["a worker that did not say", "error", undefined, false],
	] as const)("says when a turn ended before its prompt was sent: %s", async (_name, outcome, promptSent, notRun) => {
		const { conversations } = service({}, undefined, null, { result: { outcome, error: "extensions failed to load", promptSent } });
		const { runId } = await conversations.send(project, task, "hello");
		release();
		await settledPushes();
		const ended = pushes.find((push) => push.kind === "turn-ended" && push.runId === runId);
		expect(ended).toMatchObject({ outcome });
		expect((ended as { notRun?: true }).notRun).toBe(notRun ? true : undefined);
		// The view opened later, in this window or after a task switch, still learns it (review 2595 W1).
		expect((await conversations.conversation(project, task)).unsentTurn).toEqual(notRun ? { runId, outcome, error: "extensions failed to load" } : null);
	});

	it("forgets an unsent turn once a later turn starts", async () => {
		mkdirSync(taskDir(), { recursive: true });
		appendLedger(taskDir(), { type: "run-start", runId: "unsent", at: "x", pid: 1, instance: "gone" });
		appendLedger(taskDir(), { type: "run-end", runId: "unsent", at: "x", outcome: "error", piVersion: "", promptSent: false });
		const { conversations } = service();
		expect((await conversations.conversation(project, task)).unsentTurn).toEqual({ runId: "unsent", outcome: "error" });
		appendLedger(taskDir(), { type: "run-start", runId: "next", at: "y", pid: 1, instance: "gone" });
		expect((await conversations.conversation(project, task)).unsentTurn).toBeNull();
	});

	it("stops a task's turn and waits for it to end, and never waits past its bound", async () => {
		const { conversations, abort } = service({}, undefined, null, { abortEnds: true });
		await conversations.stopTask(task.id);
		const { runId } = await conversations.send(project, task, "go");
		await conversations.stopTask(task.id);
		expect(abort).toHaveBeenCalledWith(runId);
		expect(pushes[pushes.length - 1]).toMatchObject({ kind: "turn-ended", runId });
		expect(existsSync(join(taskDir(), LOCK_FILE))).toBe(false);

		const stuck = service().conversations;
		await stuck.send(project, task, "hang");
		const started = Date.now();
		await stuck.stopTask(task.id, 50);
		expect(Date.now() - started).toBeLessThan(1_000);
		release();
		await settledPushes();
	});

	it("coalesces a token stream into a few pushes that add up to the same text", async () => {
		const deltas = Array.from({ length: 3_000 }, (_, index) => `t${index} `);
		const { conversations } = service({}, undefined, null, { deltas });
		await conversations.send(project, task, "stream");
		// Text still reaches the view while the message is open, not only at its end.
		await vi.waitFor(() => expect(pushes.some((push) => push.kind === "assistant-delta")).toBe(true));
		release();
		await settledPushes();
		const sent = pushes.flatMap((push) => (push.kind === "assistant-delta" ? [push.delta] : []));
		expect(sent.join("")).toBe(deltas.join(""));
		expect(sent.length).toBeLessThanOrEqual(Math.ceil(deltas.join("").length / DELTA_FLUSH_CHARS) + 1);
		expect(Math.max(...sent.map((delta) => delta.length))).toBeLessThan(DELTA_FLUSH_CHARS + 16);
	});

	it("sends attached images to the worker, typed by their bytes, with or without words, and counts them in the start push (A1)", async () => {
		const { conversations } = service();
		const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]).toString("base64");
		await expect(conversations.send(project, task, "look", { images: [{ data: "%%%", mimeType: "image/png" }] })).rejects.toThrow("base64");
		await expect(conversations.send(project, task, "   ")).rejects.toThrow();
		expect(requests).toEqual([]);
		const { runId } = await conversations.send(project, task, "  ", { images: [{ data: png, mimeType: "image/gif" }] });
		expect(requests[0]).toMatchObject({ runId, prompt: "", images: [{ data: png, mimeType: "image/png" }] });
		release();
		await settledPushes();
		expect(pushes.find((push) => push.kind === "turn-started")).toMatchObject({ images: 1 });
	});

	it("sends no images field when none are attached", async () => {
		const { conversations } = service();
		await conversations.send(project, task, "plain");
		expect(requests[0]).not.toHaveProperty("images");
		release();
		await settledPushes();
		expect(pushes.find((push) => push.kind === "turn-started")).not.toHaveProperty("images");
	});

	it("bounds what a message and its pushes may carry", async () => {
		const { conversations } = service({}, undefined, null, { result: { outcome: "error", error: "e".repeat(50_000) } });
		await expect(conversations.send(project, task, "x".repeat(MAX_MESSAGE_CHARS + 1))).rejects.toThrow("limited");
		expect(requests).toEqual([]);
		const long = "p".repeat(MAX_MESSAGE_CHARS);
		await conversations.send(project, task, long);
		expect(requests[0].prompt).toBe(long);
		release();
		await settledPushes();
		const started = pushes.find((push) => push.kind === "turn-started");
		const ended = pushes.find((push) => push.kind === "turn-ended");
		expect(started?.kind === "turn-started" && started.prompt.length).toBe(MAX_PUSHED_PROMPT_CHARS);
		expect(ended?.kind === "turn-ended" && ended.error?.length).toBe(MAX_PUSHED_ERROR_CHARS);
		expect(JSON.stringify(pushes).length).toBeLessThan(MAX_PUSHED_PROMPT_CHARS + MAX_PUSHED_ERROR_CHARS + 2_000);
	});

	it("hands a view opening mid-reply the text pushed so far, and forgets it once the message is stored", async () => {
		const { conversations } = service({}, undefined, null, { deltas: ["Long ", "answer"] });
		const { runId } = await conversations.send(project, task, "go");
		await vi.waitFor(() => expect(pushes.some((push) => push.kind === "assistant-delta")).toBe(true));
		const midway = await conversations.conversation(project, task);
		expect(midway).toMatchObject({ runningRunId: runId, runningMessage: [{ kind: "text", text: "Long answer" }] });
		// What the view seeds from plus every later push is the whole reply, with nothing twice.
		const later = pushes.slice(pushes.findIndex((push) => push.kind === "assistant-delta") + 1);
		expect(later.some((push) => push.kind === "assistant-delta")).toBe(false);
		release();
		await settledPushes();
		expect(await conversations.conversation(project, task)).toMatchObject({ runningRunId: null, runningMessage: null });
	});

	it("starts a turn's next assistant message from empty once the previous one ended", async () => {
		const { conversations } = service({}, undefined, null, { secondMessage: ["Second"] });
		const { runId } = await conversations.send(project, task, "go");
		await vi.waitFor(() => expect(pushes.some((push) => push.kind === "assistant-delta")).toBe(true));
		expect((await conversations.conversation(project, task)).runningMessage).toEqual([{ kind: "text", text: "Hello" }]);
		release();
		await vi.waitFor(() => expect(pushes.filter((push) => push.kind === "assistant-delta")).toHaveLength(2));
		// The first message is in pi's session now; only the second one is still the view's to seed.
		expect(await conversations.conversation(project, task)).toMatchObject({ runningRunId: runId, runningMessage: [{ kind: "text", text: "Second" }] });
		release();
		await settledPushes();
	});

	it("reads the transcript again when a message ended during the read, so a message that just ended is never missing from both", async () => {
		const { conversations } = service({}, undefined, null, { secondMessage: ["Second"] });
		await conversations.send(project, task, "go");
		await vi.waitFor(() => expect(pushes.some((push) => push.kind === "assistant-delta")).toBe(true));
		const read = vi.mocked(readHarnessTranscript);
		read.mockClear();
		read.mockImplementationOnce(async () => {
			// The first message ends while this read is in flight, after the reader passed the point it was stored.
			release();
			await vi.waitFor(() => expect(pushes.filter((push) => push.kind === "assistant-delta")).toHaveLength(2));
			return { messages: [{ id: "stale", role: "user", text: "read before the message ended", at: "" }], truncated: false };
		});
		const out = await conversations.conversation(project, task);
		expect(read).toHaveBeenCalledTimes(2);
		expect(out.messages.map((message) => message.id)).not.toContain("stale");
		expect(out.runningMessage).toEqual([{ kind: "text", text: "Second" }]);
		release();
		await settledPushes();
	});

	it("pushes thinking, a tool's start, non-empty progress and end in pi's order, and keeps thinking for a view opening mid-message", async () => {
		const thinking = (delta: string): HarnessEvent => ({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta } });
		const huge = "w".repeat(TOOL_TEXT_LIMIT * 2);
		const { conversations } = service({}, undefined, null, {
			deltas: ["Let me look."],
			events: [
				thinking("plan "),
				thinking("more"),
				{ type: "tool_execution_start", toolCallId: "t1", toolName: "write", args: { path: "a.txt", content: huge } },
				{ type: "tool_execution_update", toolCallId: "t1", toolName: "write", partialResult: { content: [] } },
				{ type: "tool_execution_update", toolCallId: "t1", toolName: "write", partialResult: { content: [{ type: "text", text: "line 1" }] } },
				{ type: "tool_execution_end", toolCallId: "t1", toolName: "write", isError: false, result: { content: [{ type: "text", text: "Wrote a.txt" }], details: { patch: "+x" } } },
			],
		});
		const { runId } = await conversations.send(project, task, "go");
		await vi.waitFor(() => expect(pushes.some((push) => push.kind === "tool-ended")).toBe(true));
		expect((await conversations.conversation(project, task)).runningMessage).toEqual([
			{ kind: "text", text: "Let me look." },
			{ kind: "thinking", text: "plan more" },
		]);
		release();
		await settledPushes();
		const ids = { projectId: project.id, taskId: task.id, runId };
		const started = pushes.find((push) => push.kind === "tool-started");
		expect(started?.kind === "tool-started" && String(started.args.content).length).toBeLessThan(TOOL_TEXT_LIMIT + 100);
		const stream = streamPushes();
		expect(stream.map((push) => push.kind)).toEqual([
			"turn-started",
			"assistant-delta",
			"thinking-delta",
			"tool-started",
			"tool-progress",
			"tool-ended",
			"assistant-done",
			"turn-ended",
		]);
		expect(stream[2]).toEqual({ ...ids, kind: "thinking-delta", delta: "plan more" });
		expect(stream[4]).toEqual({ ...ids, kind: "tool-progress", toolCallId: "t1", tail: "line 1" });
		expect(stream[5]).toEqual({ ...ids, kind: "tool-ended", toolCallId: "t1", result: { text: "Wrote a.txt", isError: false, patch: "+x" } });
	});

	it("times each streamed thinking block, pushes it, keeps it for a view opening mid-message, and records the reply's times (parity slice 6)", async () => {
		const piece = (type: string, contentIndex: number, delta?: string): HarnessEvent => ({ type: "message_update", assistantMessageEvent: { type, contentIndex, ...(delta === undefined ? {} : { delta }) } });
		let clock = 0;
		const { conversations } = service({ now: () => (clock += 1_000) }, undefined, null, {
			deltas: [],
			endMessage: { timestamp: 1_797_000_000_000 },
			events: [
				piece("thinking_start", 0),
				piece("thinking_delta", 0, "plan"),
				piece("thinking_end", 0),
				// A hidden block (empty, as pi stores OpenAI's): timed and recorded, never pushed, as no live block shows it.
				piece("thinking_start", 1),
				piece("thinking_end", 1),
				// Two visible blocks in a row stream as one live block: their times add up.
				piece("thinking_start", 2),
				piece("thinking_delta", 2, " more"),
				piece("thinking_end", 2),
				piece("thinking_end", 7),
			],
		});
		const { runId } = await conversations.send(project, task, "go");
		await vi.waitFor(() => expect(pushes.filter((push) => push.kind === "thinking-done")).toHaveLength(2));
		expect((await conversations.conversation(project, task)).runningMessage).toEqual([{ kind: "thinking", text: "plan more", durationMs: 2_000 }]);
		release();
		await settledPushes();
		const ids = { projectId: project.id, taskId: task.id, runId };
		expect(pushes.filter((push) => push.kind.startsWith("thinking-"))).toEqual([
			{ ...ids, kind: "thinking-delta", delta: "plan" },
			{ ...ids, kind: "thinking-done", durationMs: 1_000 },
			{ ...ids, kind: "thinking-delta", delta: " more" },
			{ ...ids, kind: "thinking-done", durationMs: 1_000 },
		]);
		expect(readThinkingTimes(taskDir())).toEqual(new Map([[1_797_000_000_000, new Map([[0, 1_000], [1, 1_000], [2, 1_000]])]]));
	});

	it("records no thinking time for a reply pi gave no timestamp, and fails nothing for it", async () => {
		const { conversations } = service({}, undefined, null, {
			deltas: [],
			events: [
				{ type: "message_update", assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } },
				{ type: "message_update", assistantMessageEvent: { type: "thinking_end", contentIndex: 0 } },
			],
		});
		await conversations.send(project, task, "go");
		release();
		await settledPushes();
		expect(pushes[pushes.length - 1]).toMatchObject({ kind: "turn-ended", outcome: "settled" });
		expect(existsSync(join(taskDir(), THINKING_TIMES_FILE))).toBe(false);
	});

	it("pushes each live tool call's own time and a failed bash call's exit code, parallel calls ending out of order", async () => {
		const end = (toolCallId: string, durationMs: number, text: string, isError = false, toolName = "bash"): HarnessEvent => ({ type: "tool_execution_end", toolCallId, toolName, isError, durationMs, result: { content: [{ type: "text", text }], structuredContent: { exit_code: 99 } } });
		const { conversations } = service({}, undefined, null, {
			deltas: [],
			events: [
				{ type: "tool_execution_start", toolCallId: "p1", toolName: "bash", args: { command: "make" } },
				{ type: "tool_execution_start", toolCallId: "p2", toolName: "bash", args: { command: "ls" } },
				{ type: "tool_execution_start", toolCallId: "p3", toolName: "read", args: { path: "a" } },
				end("p2", 15, "a b"),
				end("p3", 2, "ENOENT", true, "read"),
				end("p1", 4_200, "Error 2\n\nCommand exited with code 2", true),
				{ type: "tool_execution_end", toolCallId: "p4", toolName: "bash", isError: false, result: { content: [] } },
			],
		});
		await conversations.send(project, task, "go");
		release();
		await settledPushes();
		const ended = pushes.flatMap((push) => (push.kind === "tool-ended" ? [[push.toolCallId, push.result.durationMs, push.result.exitCode]] : []));
		expect(ended).toEqual([
			["p2", 15, 0],
			["p3", 2, undefined],
			["p1", 4_200, 2],
			["p4", undefined, 0],
		]);
	});

	it("pushes a subagent's start, its own tool calls and its end, each field checked, and reads its transcript live and once stored (H9 slice 3)", async () => {
		const child = (event: HarnessEvent, subagentId = "run-1:sub:1"): HarnessEvent => ({ type: "subagent_event", subagentId, event });
		const usage = { input: 3, output: 2, cacheRead: 0, cacheWrite: 0, cost: 0.5, priced: true, billing: "api" };
		const { conversations } = service({}, undefined, null, {
			deltas: [],
			events: [
				{ type: "subagent_start", subagentId: "run-1:sub:1", toolCallId: "call_s", label: "scan\u202Elogs", role: "admin", model: "fake\u202E/m", task: "find\u202Eit\n  then report", startedAt: "2026-12-18T00:00:00.000Z", sessionId: "dev3-t-sub-1" },
				child({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "child text" } }),
				child({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash", args: { command: "ls" } }),
				child({ type: "tool_execution_update", toolCallId: "c1", toolName: "bash", partialResult: { content: [{ type: "text", text: "a b" }] } }),
				child({ type: "tool_execution_start", toolCallId: "c1/1", parentToolCallId: "c1", toolName: "read", args: {} }),
				child({ type: "tool_execution_end", toolCallId: "c1", toolName: "bash", isError: false, durationMs: 340, result: { content: [{ type: "text", text: "a b" }] } }),
				{ type: "subagent_event", event: { type: "tool_execution_start", toolCallId: "x" } },
				{ type: "subagent_end", subagentId: "run-1:sub:1", outcome: "settled", usage: { ...usage, cost: -1, billing: "card" }, durationMs: 1200 },
				// The provider repeats its call id; the second child still has its own id.
				{ type: "subagent_start", subagentId: "run-1:sub:2", toolCallId: "call_s", label: "two", role: "scout", task: "t", startedAt: "2026-12-18T00:00:01.000Z", sessionId: "dev3-t-sub-2" },
				child({ type: "tool_execution_start", toolCallId: "c2", toolName: "bash", args: { command: "make" } }, "run-1:sub:2"),
				child({ type: "tool_execution_update", toolCallId: "c2", toolName: "bash", partialResult: { content: [{ type: "text", text: "1" }] } }, "run-1:sub:2"),
				child({ type: "tool_execution_update", toolCallId: "c2", toolName: "bash", partialResult: { content: [{ type: "text", text: "1 2" }] } }, "run-1:sub:2"),
				{ type: "subagent_end", subagentId: "run-1:sub:2", outcome: "exploded", usage, durationMs: 5 },
			],
		});
		const { runId } = await conversations.send(project, task, "go");
		await vi.waitFor(() => expect(pushes.filter((push) => push.kind === "subagent-ended")).toHaveLength(2));
		// A tail still throttled when its child ended never follows the end (review 2676 N2).
		await new Promise((resolve) => setTimeout(resolve, TOOL_PROGRESS_MS * 2));
		const ids = { projectId: project.id, taskId: task.id, runId };
		expect(pushes.filter((push) => push.kind.startsWith("subagent-"))).toEqual([
			// The task keeps its lines; only what would hide or reorder text is made visible (review 2676 N4).
			{ ...ids, kind: "subagent-started", subagentId: "run-1:sub:1", toolCallId: "call_s", label: "scan⟨U+202E⟩logs", role: "worker", model: "fake⟨U+202E⟩/m", modelLabel: null, task: "find⟨U+202E⟩it\n  then report", startedAt: "2026-12-18T00:00:00.000Z" },
			{ ...ids, kind: "subagent-tool-started", subagentId: "run-1:sub:1", toolCallId: "c1", name: "bash", args: { command: "ls" } },
			{ ...ids, kind: "subagent-tool-progress", subagentId: "run-1:sub:1", toolCallId: "c1", tail: "a b" },
			{ ...ids, kind: "subagent-tool-ended", subagentId: "run-1:sub:1", toolCallId: "c1", result: { text: "a b", isError: false, durationMs: 340, exitCode: 0 } },
			{ ...ids, kind: "subagent-ended", subagentId: "run-1:sub:1", outcome: "settled", usage: { ...usage, cost: 0, billing: "api" }, durationMs: 1200 },
			{ ...ids, kind: "subagent-started", subagentId: "run-1:sub:2", toolCallId: "call_s", label: "two", role: "scout", model: null, modelLabel: null, task: "t", startedAt: "2026-12-18T00:00:01.000Z" },
			{ ...ids, kind: "subagent-tool-started", subagentId: "run-1:sub:2", toolCallId: "c2", name: "bash", args: { command: "make" } },
			{ ...ids, kind: "subagent-tool-progress", subagentId: "run-1:sub:2", toolCallId: "c2", tail: "1" },
			// An outcome outside the closed set reads as an error (review 2676 N3).
			{ ...ids, kind: "subagent-ended", subagentId: "run-1:sub:2", outcome: "error", usage, durationMs: 5 },
		]);
		// Live: the child's session is found by the id its start event named, before the parent's result exists.
		const header = JSON.stringify({ type: "session", version: 3, id: "s", timestamp: "2026-12-18T00:00:00.000Z", cwd: "/wt" });
		const line = (id: string, parentId: string | null, role: string, content: unknown, extra: object = {}) =>
			JSON.stringify({ type: "message", id, parentId, timestamp: "2026-12-18T00:00:01.000Z", message: { role, content, ...extra } });
		mkdirSync(join(taskDir(), "subagents"), { recursive: true });
		writeFileSync(join(taskDir(), "subagents", "2026-12-18T00-00-00-000Z_dev3-t-sub-1.jsonl"), `${[header, line("u", null, "user", "find it")].join("\n")}\n`);
		expect((await conversations.subagentTranscript(project, task, "run-1:sub:1"))?.messages.map((message) => message.role === "user" && message.text)).toEqual(["find it"]);
		expect(await conversations.subagentTranscript(project, task, "call_unknown")).toBeNull();
		release();
		await settledPushes();
		// Stored: the turn is over, so the parent's `subagent` result names the file.
		const parent = harnessSessionId(task.id, readLedger(taskDir()));
		writeFileSync(
			join(taskDir(), `2026-12-18T00-00-00-000Z_${parent}.jsonl`),
			`${[header, line("p", null, "user", "go"), line("r", "p", "toolResult", [], { toolCallId: "call_s", toolName: "subagent", details: { subagentId: "run-1:sub:1", toolCallId: "call_s", sessionFile: "subagents/2026-12-18T00-00-00-000Z_dev3-t-sub-1.jsonl" } })].join("\n")}\n`,
		);
		expect((await conversations.subagentTranscript(project, task, "run-1:sub:1"))?.messages).toHaveLength(1);
	});

	it("keeps a subagent's task within its size once its invisible characters are made visible (review 2676 R3)", async () => {
		const { conversations } = service({}, undefined, null, {
			deltas: [],
			events: [{ type: "subagent_start", subagentId: "run-1:sub:1", toolCallId: "c", label: "l", role: "worker", task: "\u202E".repeat(SUBAGENT_EVENT_TASK_CHARS), startedAt: "2026-12-18T00:00:00.000Z", sessionId: "s" }],
		});
		await conversations.send(project, task, "go");
		await vi.waitFor(() => expect(pushes.some((push) => push.kind === "subagent-started")).toBe(true));
		const started = pushes.find((push) => push.kind === "subagent-started");
		expect(started?.kind === "subagent-started" && started.task.length).toBe(SUBAGENT_EVENT_TASK_CHARS);
		expect(started?.kind === "subagent-started" && started.task.startsWith("⟨U+202E⟩")).toBe(true);
		release();
		await settledPushes();
	});

	it("gives the parent's subagent result its child's summary as soon as it ends (H9 slice 4)", async () => {
		const details = { subagentId: "run-1:sub:1", toolCallId: "call_s", label: "probe", role: "worker", outcome: "aborted", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0, priced: false, billing: "api" }, durationMs: 9, notRun: [] };
		const { conversations } = service({}, undefined, null, {
			deltas: [],
			events: [
				{ type: "tool_execution_start", toolCallId: "call_s", toolName: "subagent", args: { task: "t" } },
				{ type: "tool_execution_end", toolCallId: "call_s", toolName: "subagent", isError: false, result: { content: [{ type: "text", text: "partial" }], details } },
			],
		});
		await conversations.send(project, task, "go");
		await vi.waitFor(() => expect(pushes.some((push) => push.kind === "tool-ended")).toBe(true));
		const ended = pushes.find((push) => push.kind === "tool-ended");
		expect(ended).toMatchObject({ toolCallId: "call_s", result: { text: "partial", subagent: { subagentId: "run-1:sub:1", label: "probe", outcome: "aborted", model: null, notRun: 0 } } });
		release();
		await settledPushes();
	});

	it("pushes a running tool's output at most every TOOL_PROGRESS_MS, the newest tail last, and none after it ended", async () => {
		const update = (text: string): HarnessEvent => ({ type: "tool_execution_update", toolCallId: "b", toolName: "bash", partialResult: { content: [{ type: "text", text }] } });
		const { conversations } = service({}, undefined, null, {
			deltas: [],
			events: [{ type: "tool_execution_start", toolCallId: "b", toolName: "bash", args: { command: "make" } }, update("1"), update("1 2"), update("1 2 3")],
		});
		await conversations.send(project, task, "go");
		await vi.waitFor(() => expect(pushes.filter((push) => push.kind === "tool-progress")).toHaveLength(2), { timeout: TOOL_PROGRESS_MS * 4 });
		const tails = pushes.flatMap((push) => (push.kind === "tool-progress" ? [push.tail] : []));
		// The first goes out at once; the two that followed within the window collapse into the newest.
		expect(tails).toEqual(["1", "1 2 3"]);
		release();
		await settledPushes();
		await new Promise((resolve) => setTimeout(resolve, TOOL_PROGRESS_MS * 2));
		expect(pushes.filter((push) => push.kind === "tool-progress")).toHaveLength(2);
	});

	it("reads back the calls of a running batch that already ended, until their results are stored", async () => {
		const ok = (id: string): HarnessEvent => ({ type: "tool_execution_end", toolCallId: id, toolName: "bash", isError: false, result: { content: [{ type: "text", text: `${id} ok` }] } });
		const { conversations } = service({}, undefined, null, {
			deltas: [],
			events: [
				{ type: "tool_execution_start", toolCallId: "long", toolName: "bash", args: { command: "sleep 600" } },
				{ type: "tool_execution_start", toolCallId: "quick", toolName: "bash", args: { command: "true" } },
				{ type: "tool_execution_start", toolCallId: "stored", toolName: "bash", args: { command: "true" } },
				ok("quick"),
				ok("stored"),
				{ type: "message_end", message: { role: "toolResult", toolCallId: "stored" } },
			],
		});
		await conversations.send(project, task, "go");
		await vi.waitFor(() => expect(pushes.filter((push) => push.kind === "tool-ended")).toHaveLength(2));
		const midway = await conversations.conversation(project, task);
		expect(midway.runningToolResults).toEqual({ quick: expect.objectContaining({ text: "quick ok", isError: false }) });
		release();
		await settledPushes();
		expect((await conversations.conversation(project, task)).runningToolResults).toBeUndefined();
	});

	it("pushes nothing for a call codemode makes inside its own, which the session never stores", async () => {
		const { conversations } = service({}, undefined, null, {
			deltas: [],
			events: [
				{ type: "tool_execution_start", toolCallId: "cm", toolName: "codemode", args: { code: "x" } },
				{ type: "tool_execution_start", toolCallId: "cm/1", parentToolCallId: "cm", toolName: "read", args: { path: "a" } },
				{ type: "tool_execution_update", toolCallId: "cm/1", parentToolCallId: "cm", toolName: "read", partialResult: { content: [{ type: "text", text: "inner" }] } },
				{ type: "tool_execution_end", toolCallId: "cm/1", parentToolCallId: "cm", toolName: "read", isError: false, result: { content: [{ type: "text", text: "inner" }] } },
				{ type: "tool_execution_end", toolCallId: "cm", toolName: "codemode", isError: false, result: { content: [{ type: "text", text: "outer" }] } },
			],
		});
		await conversations.send(project, task, "go");
		release();
		await settledPushes();
		const tool = pushes.flatMap((push) => (push.kind.startsWith("tool-") && "toolCallId" in push ? [`${push.kind} ${push.toolCallId}`] : []));
		expect(tool).toEqual(["tool-started cm", "tool-ended cm"]);
	});

	it("drops a tool's waiting output once the tool ended, so no progress arrives after its result", async () => {
		const update = (text: string): HarnessEvent => ({ type: "tool_execution_update", toolCallId: "b", toolName: "bash", partialResult: { content: [{ type: "text", text }] } });
		const { conversations } = service({}, undefined, null, {
			deltas: [],
			events: [
				{ type: "tool_execution_start", toolCallId: "b", toolName: "bash", args: { command: "make" } },
				update("1"),
				update("1 2"),
				{ type: "tool_execution_end", toolCallId: "b", toolName: "bash", isError: false, result: { content: [{ type: "text", text: "1 2" }] } },
			],
		});
		await conversations.send(project, task, "go");
		await vi.waitFor(() => expect(pushes.some((push) => push.kind === "tool-ended")).toBe(true));
		await new Promise((resolve) => setTimeout(resolve, TOOL_PROGRESS_MS * 2));
		const tool = pushes.filter((push) => push.kind.startsWith("tool-")).map((push) => (push.kind === "tool-progress" ? `progress ${push.tail}` : push.kind));
		expect(tool).toEqual(["tool-started", "progress 1", "tool-ended"]);
		release();
		await settledPushes();
	});

	describe("turn recovery", () => {
		const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]).toString("base64");
		const images = [{ data: png, mimeType: "image/png" }];
		const text = "Follow-up ".repeat(1100).trim();
		const pastes = ["exact paste\n```\nmore"];
		const lost = { outcome: "interrupted", stopCause: "worker-stopped" } as const;
		const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
		const phase = () => pushes.filter((e) => e.kind === "turn-stats").pop()?.stats.phase;
		beforeEach(() => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date("2026-12-21T12:17:21.063Z"));
		});
		afterEach(() => { vi.useRealTimers(); });

		async function orphan(target = task, prompt = text, handoffSummary?: string, inboxIds?: string[], deps: Partial<ConversationDeps> = {}) {
			const { conversations } = service({ ...deps, turnContext: async () => ({ handoffSummary }) }, undefined, null, { deltas: [] });
			const { runId } = await conversations.send(project, target, prompt, { images, pastes, inboxIds });
			const dir = harnessTaskDataDir(dev3Home, project, target.id);
			const file = join(dir, "retry-input.json");
			const input = readFileSync(file);
			const records = readFileSync(join(dir, "runs.jsonl"), "utf8").replace(`"pid":${process.pid}`, '"pid":2147483640');
			release();
			await tick();
			expect(existsSync(file)).toBe(false);
			// Recreate only what the replacement host found after the updater quit during the follow-up.
			writeFileSync(file, input);
			writeFileSync(join(dir, "runs.jsonl"), records);
			await tick(5400);
			writeFileSync(join(dir, LOCK_FILE), JSON.stringify({ runId, pid: 2147483640, instance: "old", startedAt: "2026-12-21T12:17:21.063Z" }));
			return runId;
		}

		it("retries 1/2/4 seconds apart, then leaves one manual action with exact text, image and paste", async () => {
			const { conversations } = service({}, undefined, null, { deltas: [], result: lost });
			await conversations.send(project, task, text, { images, pastes });
			for (const [index, ms] of [1000, 2000, 4000].entries()) {
				release();
				await tick();
				expect(phase()).toMatchObject({ kind: "retrying", attempt: index + 1, maxAttempts: 3, delayMs: ms });
				await tick(ms - 1);
				expect(requests).toHaveLength(index + 1);
				await tick(1);
				expect(requests[index + 1]).toMatchObject({ prompt: requests[0].prompt, images, retries: index + 1 });
			}
			release();
			await tick(30_000);
			expect(requests).toHaveLength(4);
			expect(pushes.filter((e) => e.kind === "turn-ended")).toHaveLength(1);
			expect(boardChanges.filter((e) => e.change.kind === "ended")).toHaveLength(1);
			const { recovery } = await conversations.conversation(project, task);
			expect(recovery).toMatchObject({ action: "retry", reason: "worker", retries: 3, preview: { images: 1 } });
			expect(recovery?.preview?.text).toHaveLength(MAX_PUSHED_PROMPT_CHARS);
			expect(JSON.stringify(recovery)).not.toContain(png);
			const next = service().conversations;
			expect(await next.retry(project, task, recovery!.runId)).toBe(true);
			expect(requests[4]).toMatchObject({ prompt: requests[0].prompt, images });
			release();
			await tick();
			expect((await next.conversation(project, task)).recovery).toBeUndefined();
		});

		it.each([["401 timeout", "auth"], ["400 validation failed", "rejected"], ["insufficient_quota", "rejected"]])("does not restart a permanent failure (%s)", async (error, reason) => {
			const { conversations } = service({}, undefined, null, { deltas: [], result: { outcome: "error", error } });
			await conversations.send(project, task, "test");
			release();
			await tick(30_000);
			expect(requests).toHaveLength(1);
			expect((await conversations.conversation(project, task)).recovery).toMatchObject({ action: "retry", reason, retries: 0 });
		});

		it("spends only the remaining retry after a provider failure and a worker loss, then settles once", async () => {
			const { conversations } = service({}, undefined, null, {
				deltas: [],
				result: (request) => request.retries ? { outcome: "settled" } : lost,
			});
			const { runId } = await conversations.send(project, task, "test");
			appendLedger(taskDir(), { type: "recovery", runId, at: new Date().toISOString(), state: "attempt", attempt: 2 });
			release();
			await tick(3999);
			expect(requests).toHaveLength(1);
			await tick(1);
			expect(requests[1].retries).toBe(3);
			release();
			await tick(10_000);
			expect(requests).toHaveLength(2);
			expect(pushes.filter((e) => e.kind === "turn-ended")).toMatchObject([{ outcome: "settled" }]);
			expect((await conversations.conversation(project, task)).recovery).toBeUndefined();
		});

		it("resumes the update once at boot, never from a read, accounting for a retry already in flight", async () => {
			const runId = await orphan();
			appendLedger(taskDir(), { type: "recovery", runId, state: "attempt", attempt: 1, at: new Date().toISOString() });
			const { conversations } = service();
			expect((await conversations.conversation(project, task)).interrupted).toBe(true);
			expect(requests).toHaveLength(1);
			expect(await conversations.recoverAtBoot(project, task)).toBe(true);
			expect(await service().conversations.recoverAtBoot(project, task)).toBe(false);
			await tick(1999);
			expect(requests).toHaveLength(1);
			await tick(1);
			expect(requests[1]).toMatchObject({ prompt: requests[0].prompt, images, retries: 2 });
			release();
			await tick();
			expect(await conversations.recoverAtBoot(project, task)).toBe(false);
			expect(await conversations.retry(project, task, runId)).toBe(false);
			expect(requests).toHaveLength(2);
		});

		it("lets a manual resend win while update recovery checks the task, even if the resend already finished", async () => {
			const old = await orphan();
			let unblock!: () => void;
			const ready = new Promise<void>((resolve) => { unblock = resolve; });
			const delayed = service({ liveTask: async () => { await ready; return task; } }).conversations;
			const pending = delayed.recoverAtBoot(project, task);
			await tick();
			const manual = service().conversations;
			await manual.send(project, task, text, { images, pastes });
			release();
			await tick();
			unblock();
			await tick(8000);
			expect(await pending).toBe(false);
			expect(await delayed.retry(project, task, old)).toBe(false);
			expect(requests).toHaveLength(2);
			expect(requests[1].retries).toBeUndefined();
			expect((await manual.conversation(project, task)).recovery).toBeUndefined();
		});

		it("never queues a second copy of a manual resend during update backoff", async () => {
			const old = await orphan();
			const { conversations } = service();
			expect(await conversations.recoverAtBoot(project, task)).toBe(true);
			const { runningRunId } = await conversations.conversation(project, task);
			expect(await conversations.steer(project, task, text, { images, pastes })).toEqual({ mode: "sent", runId: runningRunId });
			expect(await service().conversations.steer(project, task, text, { images, pastes })).toEqual({ mode: "sent", runId: runningRunId });
			expect(await conversations.retry(project, task, old)).toBe(false);
			expect(steered).toHaveLength(0);
			await tick(1000);
			release();
			await tick(8000);
			expect(requests).toHaveLength(2);
			expect((await conversations.conversation(project, task)).queue.items).toHaveLength(0);
		});

		it.each(["output", "tool"])("holds for review after the host saw %s even if the worker died before its final record", async (kind) => {
			const { conversations } = service({}, undefined, null, {
				deltas: kind === "output" ? ["partial"] : [],
				events: kind === "tool" ? [{ type: "tool_execution_start", toolCallId: "write", toolName: "write", args: {} }] : [],
				result: lost,
			});
			const { runId } = await conversations.send(project, task, "test");
			release();
			await tick(30_000);
			expect(requests).toHaveLength(1);
			expect((await conversations.conversation(project, task)).recovery?.action).toBe("review");
			expect(await conversations.retry(project, task, runId)).toBe(false);
		});

		it("keeps the server deadline and the same attempt across a second restart", async () => {
			const runId = await orphan();
			const at = new Date().toISOString();
			appendLedger(taskDir(), { type: "recovery", runId, at, state: "waiting", attempt: 2, due: Date.now() + 12_000 });
			const { conversations } = service();
			expect(await conversations.recoverAtBoot(project, task)).toBe(true);
			await tick(11_999);
			expect(requests).toHaveLength(1);
			await tick(1);
			expect(requests[1].retries).toBe(2);
			release();
			await tick();
		});

		it("does not trust changed image bytes, a replaced prompt or a live owner without a lock", async () => {
			const runId = await orphan();
			const { conversations } = service();
			const dir = taskDir();
			const records = readFileSync(join(dir, "runs.jsonl"), "utf8");
			rmSync(join(dir, LOCK_FILE));
			writeFileSync(join(dir, "runs.jsonl"), records.replace("2147483640", String(process.pid)));
			expect(await conversations.recoverAtBoot(project, task)).toBe(false);
			writeFileSync(join(dir, "runs.jsonl"), records);
			const at = "2026-12-21T12:17:21.300Z";
			writeFileSync(join(dir, "fixture_dev3-t1.jsonl"), JSON.stringify({ type: "message", id: "u", parentId: null, timestamp: at, message: { role: "user", content: "different" } }) + "\n");
			expect(await conversations.retry(project, task, runId)).toBe(false);
			rmSync(join(dir, "fixture_dev3-t1.jsonl"));
			writeFileSync(join(dir, "retry-input.json"), JSON.stringify({ text, images: [], pastes }));
			expect((await conversations.conversation(project, task)).recovery?.action).toBe("review");
			expect(await conversations.retry(project, task, runId)).toBe(false);
			expect(requests).toHaveLength(1);
		});

		it("does not recover automatically when the chat's handoff went missing during restart", async () => {
			const chat = { ...task, id: harnessConversationKey(task.id, "a") };
			const runId = await orphan(chat, text, "earlier context");
			const { conversations } = service({ liveTask: async () => chat });
			await expect(conversations.recoverAtBoot(project, chat)).rejects.toThrow("no longer available");
			await tick(10_000);
			expect(requests).toHaveLength(1);
			expect((await conversations.conversation(project, chat)).recovery?.runId).toBe(runId);
		});

		it("keeps retries, locks, images and Stop isolated for two conversations in the same worktree", async () => {
			const first = { ...task, id: harnessConversationKey(task.id, "a") };
			const second = { ...task, id: harnessConversationKey(task.id, "b") };
			const oldFirst = await orphan(first, "first conversation", "earlier context");
			const oldSecond = await orphan(second, "second conversation");
			const { conversations } = service({
				liveTask: async ({ taskId }) => [first, second].find((chat) => chat.id === taskId) ?? null,
				turnContext: async ({ taskId }) => taskId === first.id ? { handoffSummary: "earlier context" } : {},
			});
			expect(await conversations.retry(project, second, oldFirst)).toBe(false);
			expect(await conversations.retry(project, first, oldSecond)).toBe(false);
			expect(await conversations.recoverAtBoot(project, first)).toBe(true);
			expect(await conversations.recoverAtBoot(project, second)).toBe(true);
			const secondRun = (await conversations.conversation(project, second)).runningRunId!;
			expect(conversations.abort(first.id, "user", secondRun)).toBe(false);
			expect(conversations.abort(second.id, "user", secondRun)).toBe(true);
			await tick(1000);
			expect(requests).toHaveLength(3);
			expect(requests[2]).toMatchObject({
				taskId: first.id, sessionId: harnessSessionId(first.id),
				sessionDir: harnessTaskDataDir(dev3Home, project, first.id),
				prompt: requests[0].prompt, images, retries: 1, handoffSummary: "earlier context",
			});
			expect(requests[2].prompt).not.toContain("second conversation");
			release();
			await tick(10_000);
			expect(requests).toHaveLength(3);
			expect(await conversations.recoverAtBoot(project, second)).toBe(false);
			expect((await conversations.conversation(project, first)).recovery).toBeUndefined();
		});

		it("guards a waiting attempt against Stop and delayed Stop for the wrong run, leaving steering queued", async () => {
			const runId = await orphan();
			const { conversations } = service();
			await conversations.recoverAtBoot(project, task);
			expect(conversations.abort(task.id, "user", runId)).toBe(false);
			expect((await conversations.steer(project, task, "later")).mode).toBe("queued");
			const { runningRunId } = await conversations.conversation(project, task);
			expect(conversations.abort(task.id, "user", runningRunId!)).toBe(true);
			await tick(30_000);
			expect(await service().conversations.recoverAtBoot(project, task)).toBe(false);
			expect(await conversations.conversation(project, task)).toMatchObject({ runningRunId: null, queue: { held: true, items: [{ text: "later" }] } });
			expect(requests).toHaveLength(1);
		});

		it.each(["expired", "missing", "partial", "completed", "cancelled", "shutdown", "failed", "steer", "exhausted", "teardown", "account"] as const)("will not automatically replay %s work", async (state) => {
			const runId = await orphan();
			const at = new Date().toISOString();
			if (state === "expired") await tick(310_000);
			else if (state === "missing") rmSync(join(taskDir(), "retry-input.json"));
			else if (state === "teardown") liveTask = null;
			// The run's own account signed out since: a retry never moves to another account instead.
			else if (state === "account") liveTask = { ...task, accountId: "acc-2" };
			else if (state === "steer") appendLedger(taskDir(), { type: "steer", runId, at, inbox: "st1" });
			else if (state === "exhausted") appendLedger(taskDir(), { type: "recovery", runId, at, state: "attempt", attempt: 3 });
			else appendLedger(taskDir(), { type: "recovery", runId, at, state });
			const signedOut = [{ id: "acc-1", label: "Work", email: null, signedIn: false }, { id: "acc-2", label: "Two", email: null, signedIn: true }];
			const { conversations } = state === "account" ? service({}, signedOut) : service();
			expect(await conversations.recoverAtBoot(project, task).catch(() => false)).toBe(false);
			await tick(8000);
			expect(requests).toHaveLength(1);
		});

		async function interruptedStream(inboxIds?: string[], deps: Partial<ConversationDeps> = {}) {
			const target = { ...task, worktreePath: dev3Home };
			liveTask = target;
			const runId = await orphan(target, text, undefined, inboxIds, deps);
			const file = join(taskDir(), "stream_dev3-t1.jsonl");
			const at = new Date().toISOString();
			const content = [{ type: "text", text: requests[0].prompt }, { type: "image", ...images[0] }];
			writeFileSync(file, JSON.stringify({ type: "message", id: "u", parentId: null, timestamp: at, message: { role: "user", content } }) + "\n");
			appendLedger(taskDir(), { type: "recovery", runId, at, state: "partial" });
			appendLedger(taskDir(), { type: "continuation-point", runId, at, point: { entryId: "u", leaf: "u", file: sessionStamp(file)!, worktree: worktreeIdentity(dev3Home)! } });
			return { target, runId, file };
		}

		it.each(["human", "unattributed", "changed", "missing", "pending steer", "review only"] as const)("checks inbox provenance before continuation: %s", async state => {
			const body = composePrompt(text, pastes).prompt;
			const id = state === "missing" ? "unknown" : enqueueInbox(taskDir(), state === "changed" ? "other" : body, state === "unattributed" ? {} : { origin: "user" }).id;
			const { target, runId } = await interruptedStream([id]);
			if (state === "pending steer") appendLedger(taskDir(), { type: "steer", runId, at: new Date().toISOString(), inbox: "late" });
			if (state === "review only") {
				const path = join(taskDir(), "runs.jsonl");
				writeFileSync(path, readFileSync(path, "utf8").replace('"checkpoint":', '"reviewOnly":true,"checkpoint":'));
			}
			const { conversations } = service();
			expect(await conversations.retry(project, target, runId)).toBe(false);
			expect(await conversations.recoverAtBoot(project, target)).toBe(state === "human");
			await tick(1000);
			if (state === "human") {
				expect(requests[1]).toMatchObject({ prompt: "", continuation: { entryId: "u" } });
				expect(requests[1].images).toBeUndefined();
				release();
				await tick();
			} else expect(requests).toHaveLength(1);
		});

		it("does not retry an inbox command before a verified boundary", async () => {
			const { id } = enqueueInbox(taskDir(), "/run", { origin: "user" });
			const runId = await orphan(task, "/run", undefined, [id]);
			const { conversations } = service();
			expect(await conversations.retry(project, task, runId)).toBe(false);
			expect(await conversations.recoverAtBoot(project, task)).toBe(false);
			expect(requests).toHaveLength(1);
		});

		it("continues a long active stream once from a pulse, never by opening or manually retrying it", async () => {
			const { target, runId } = await interruptedStream();
			await tick(3_600_000);
			appendLedger(taskDir(), { type: "run-pulse", runId, at: new Date().toISOString() });
			const { conversations } = service();
			expect((await conversations.conversation(project, target)).recovery?.action).toBe("review");
			expect(await conversations.retry(project, target, runId)).toBe(false);
			expect(await conversations.recoverAtBoot(project, target)).toBe(true);
			expect(await service().conversations.recoverAtBoot(project, target)).toBe(false);
			await tick(1000);
			expect(requests[1]).toMatchObject({ continuation: { entryId: "u" }, resumeEntryId: "u", retries: 1 });
			release();
			await tick();
			expect(await conversations.recoverAtBoot(project, target)).toBe(false);
		});

		// The composer's effort defaults are shown, not routed: a resume rebuilt from the run's route must bind the same.
		it("continues a checkpointed stream on an account whose settings name effort defaults", async () => {
			const effortDefaults = () => ({ global: "low" as const, models: {} });
			const { target } = await interruptedStream(undefined, { effortDefaults });
			const { conversations } = service({ effortDefaults });
			expect(await conversations.recoverAtBoot(project, target)).toBe(true);
			await tick(1000);
			expect(requests[1]).toMatchObject({ continuation: { entryId: "u" }, retries: 1 });
			release();
			await tick();
		});

		it.each(["stale", "cancelled", "shutdown", "completed", "approval", "steer", "foreign", "worktree", "model", "history", "second crash"] as const)("pauses a checkpointed stream after %s", async state => {
			const { target, runId, file } = await interruptedStream();
			const at = new Date().toISOString();
			if (state === "stale") await tick(310_000);
			else if (state === "history") writeFileSync(file, "{", { flag: "a" });
			else if (state === "steer") appendLedger(taskDir(), { type: "steer", runId, at, inbox: "late" });
			else if (state === "worktree") liveTask = task;
			else if (state === "second crash") {
				const path = join(taskDir(), "runs.jsonl");
				writeFileSync(path, readFileSync(path, "utf8").replace('"checkpoint":', '"continuation":true,"checkpoint":'));
			} else if (state !== "model" && state !== "foreign") appendLedger(taskDir(), { type: "recovery", runId, at, state: state === "approval" ? "partial" : state });
			const { conversations } = service(state === "model" ? { defaultModel: () => ({ provider: "other", id: "other" }) } : {});
			expect(await conversations.recoverAtBoot(project, { ...target, foreignCode: state === "foreign" }).catch(() => false)).toBe(false);
			await tick(8000);
			expect(requests).toHaveLength(1);
		});

		it("allows one window to retry, preserving the persisted message instead of appending a second user row", async () => {
			const runId = await orphan();
			const at = "2026-12-21T12:17:21.300Z";
			const user = { type: "message", id: "user-entry", parentId: null, timestamp: at, message: { role: "user", content: [{ type: "text", text: requests[0].prompt }, { type: "image", ...images[0] }] } };
			writeFileSync(join(taskDir(), "fixture_dev3-t1.jsonl"), JSON.stringify(user) + "\n");
			const a = service().conversations;
			const b = service().conversations;
			const results = await Promise.allSettled([a.retry(project, task, runId), a.retry(project, task, runId), b.retry(project, task, runId)]);
			expect(results.filter((r) => r.status === "fulfilled" && r.value)).toHaveLength(1);
			expect(requests).toHaveLength(2);
			expect(requests[1].resumeEntryId).toBe("user-entry");
			expect(pushes.filter((e) => e.kind === "turn-started").pop()).toMatchObject({ prompt: "" });
			release();
			await tick();
		});
	});

	it("restores an interrupted update after a follow-up, without sending just because a chat opened", async () => {
		const { conversations } = service();
		mkdirSync(taskDir(), { recursive: true });
		const at = "2026-12-21T12:17:21.063Z";
		const start = { type: "run-start", runId: "follow", at, pid: 2147483640, instance: "old" } as const;
		appendLedger(taskDir(), { ...start, runId: "prior", at: "2026-12-21T12:15:01.000Z" });
		appendLedger(taskDir(), { type: "run-end", runId: "prior", at: "2026-12-21T12:16:03.000Z", piVersion: "", outcome: "settled" });
		appendLedger(taskDir(), start);
		writeFileSync(join(taskDir(), LOCK_FILE), JSON.stringify({ ...start, startedAt: at }));
		writeFileSync(join(taskDir(), "fixture_dev3-t1.jsonl"), JSON.stringify({ type: "message", id: "u2", parentId: null, timestamp: at, message: { role: "user", content: "And the next step?" } }) + "\n");
		expect(await conversations.conversation(project, task)).toMatchObject({ interrupted: true, recovery: { runId: "follow", action: "retry" } });
		expect(requests).toEqual([]);
	});

	it("ignores an old unmatched start after a newer settlement or a new conversation", async () => {
		const { conversations } = service();
		mkdirSync(taskDir(), { recursive: true });
		const start = { type: "run-start", runId: "old", at: "x", pid: 1, instance: "gone" } as const;
		appendLedger(taskDir(), start);
		appendLedger(taskDir(), { ...start, runId: "new" });
		appendLedger(taskDir(), { type: "run-end", runId: "new", at: "x", outcome: "settled", piVersion: "" });
		expect((await conversations.conversation(project, task)).interrupted).toBe(false);
		appendLedger(taskDir(), { type: "new-conversation", at: "x", generation: 1 });
		expect((await conversations.conversation(project, task)).interrupted).toBe(false);
	});

	it("says a turn was cut short only when the ledger has an unended run that no live dev3 holds", async () => {
		const { conversations } = service();
		expect(await conversations.conversation(project, task)).toMatchObject({ interrupted: false, newerVersion: false });
		mkdirSync(taskDir(), { recursive: true });
		appendLedger(taskDir(), { type: "run-start", runId: "dead", at: "x", pid: 1, instance: "gone", piVersion: "1.7.0" });
		expect((await conversations.conversation(project, task)).interrupted).toBe(true);
		// Another dev3 that is alive is still running it.
		const lock = join(taskDir(), LOCK_FILE);
		writeFileSync(lock, JSON.stringify({ pid: process.ppid, instance: "another-dev3", runId: "dead", startedAt: "x" }));
		expect((await conversations.conversation(project, task)).interrupted).toBe(false);
		rmSync(lock);
		appendLedger(taskDir(), { type: "run-end", runId: "dead", at: "x", outcome: "interrupted", piVersion: "" });
		expect((await conversations.conversation(project, task)).interrupted).toBe(false);
	});

	it("does not call the turn running here cut short", async () => {
		const { conversations } = service({}, undefined, null, { deltas: ["a"] });
		await conversations.send(project, task, "go");
		await vi.waitFor(() => expect(pushes.some((push) => push.kind === "assistant-delta")).toBe(true));
		expect(await conversations.conversation(project, task)).toMatchObject({ runningRunId: expect.any(String), interrupted: false });
		release();
		await settledPushes();
	});

	it("says a newer dev3 continued the conversation, from the ledger's pi or the session's format", async () => {
		mkdirSync(taskDir(), { recursive: true });
		appendLedger(taskDir(), { type: "run-end", runId: "r", at: "x", outcome: "settled", piVersion: "1.7.0" });
		expect((await service().conversations.conversation(project, task)).newerVersion).toBe(false);
		appendLedger(taskDir(), { type: "run-end", runId: "r2", at: "x", outcome: "settled", piVersion: "1.8.0" });
		expect((await service().conversations.conversation(project, task)).newerVersion).toBe(true);
		// A build without the chunk refuses nothing up front: its turns fail on their own.
		expect((await service({ bundledPiVersion: () => null }).conversations.conversation(project, task)).newerVersion).toBe(false);

		const other = { ...task, id: "t-format" };
		const dir = harnessTaskDataDir(dev3Home, project, other.id);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, `2026-12-12T00-00-00-000Z_${harnessSessionId(other.id)}.jsonl`), `${JSON.stringify({ type: "session", version: 99, id: "s" })}\n`);
		expect((await service().conversations.conversation(project, other)).newerVersion).toBe(true);
	});

	it("moves the card when a turn starts and when it ends, with why it stopped", async () => {
		const { conversations } = service({}, undefined, null, { result: { outcome: "interrupted", stopCause: "idle-deadline" } });
		await conversations.send(project, task, "go");
		release();
		await settledPushes();
		await vi.waitFor(() => expect(boardChanges).toHaveLength(2));
		const ids = { projectId: project.id, taskId: task.id };
		expect(boardChanges).toEqual([
			{ ...ids, change: { kind: "started" } },
			{ ...ids, change: { kind: "ended", outcome: "interrupted", stopCause: "idle-deadline" } },
		]);
	});

	it("lands a turn's end after its start, however long the start's move takes", async () => {
		let finishStart!: () => void;
		const landed: string[] = [];
		const turnStatus = async (_ids: unknown, change: HarnessTurnChange) => {
			if (change.kind === "started") await new Promise<void>((resolve) => (finishStart = resolve));
			landed.push(change.kind);
		};
		const { conversations } = service({ turnStatus });
		await conversations.send(project, task, "go");
		release();
		await settledPushes();
		await vi.waitFor(() => expect(finishStart).toBeTypeOf("function"));
		expect(landed).toEqual([]);
		finishStart();
		await vi.waitFor(() => expect(landed).toEqual(["started", "ended"]));
	});

	it("keeps moving the card after a move failed", async () => {
		const seen: string[] = [];
		const turnStatus = async (_ids: unknown, change: HarnessTurnChange) => {
			seen.push(change.kind);
			if (change.kind === "started") throw new Error("board unreadable");
		};
		const { conversations } = service({ turnStatus });
		await conversations.send(project, task, "go");
		release();
		await settledPushes();
		await vi.waitFor(() => expect(seen).toEqual(["started", "ended"]));
	});

	it("moves nothing for a send refused before its turn started", async () => {
		const { conversations } = service();
		mkdirSync(taskDir(), { recursive: true });
		writeFileSync(join(taskDir(), LOCK_FILE), JSON.stringify({ pid: process.ppid, instance: "another-dev3", runId: "theirs", startedAt: "x" }));
		await expect(conversations.send(project, task, "hi")).rejects.toMatchObject({ name: "HarnessTaskBusyError" });
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(boardChanges).toEqual([]);
	});

	it("asks to put the card right when the view opens with no turn running here, and not while one runs", async () => {
		const { conversations } = service();
		await conversations.conversation(project, task);
		await vi.waitFor(() => expect(reconciled).toEqual([task.id]));
		await conversations.send(project, task, "go");
		await conversations.conversation(project, task);
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(reconciled).toEqual([task.id]);
		release();
		await settledPushes();
	});

	describe("restart (S5)", () => {
		it("stops the running turn and starts a fresh pi session from the task's brief, each restart its own", async () => {
			const { conversations } = service({}, undefined, null, { abortEnds: true });
			await conversations.send(project, task, "user's own");
			expect(requests[0].sessionId).toBe(`dev3-${task.id}`);

			await conversations.restart(project, task, "  the brief  ");
			await vi.waitFor(() => expect(requests).toHaveLength(2));
			expect(requests[1]).toMatchObject({ prompt: "the brief", sessionId: `dev3-${task.id}-1` });
			expect(readLedger(taskDir()).filter((record) => record.type === "new-conversation")).toMatchObject([{ generation: 1 }]);

			await conversations.restart(project, task, "the brief");
			await vi.waitFor(() => expect(requests).toHaveLength(3));
			expect(requests[2].sessionId).toBe(`dev3-${task.id}-2`);
			release();
			await settledPushes();
		});

		it("drops what waited for the old conversation, a queue the user stopped included, and tells an open view (review 2585 W1, W3)", async () => {
			mkdirSync(taskDir(), { recursive: true });
			appendLedger(taskDir(), { type: "run-start", runId: "old", at: "x", pid: 1, instance: "gone" });
			appendLedger(taskDir(), { type: "run-end", runId: "old", at: "x", outcome: "aborted", piVersion: "1.7.0", stoppedBy: "user" });
			enqueueInbox(taskDir(), "stale message the user stopped");
			const { conversations } = service();
			await conversations.restart(project, task, "the brief");
			await vi.waitFor(() => expect(requests).toHaveLength(1));
			expect(requests[0].prompt).toBe("the brief");
			expect(pushes.map((push) => push.kind)).toContain("restarted");
			release();
			await settledPushes();
		});

		it("forgets the old conversation's context list, so the new one reads none until its first turn (review 2844 #1)", async () => {
			mkdirSync(taskDir(), { recursive: true });
			await writeContextManifest(taskDir(), { runId: "old", at: "2026-12-21T10:00:00.000Z", items: [{ section: "tools", name: "read", chars: 40 }] });
			const { conversations } = service();
			expect(await conversations.context(project, task)).toMatchObject({ runId: "old" });
			await conversations.restart(project, task, "");
			expect(await conversations.context(project, task)).toBeNull();
		});

		it("does not leave the old conversation's question in the way of the brief", async () => {
			mkdirSync(taskDir(), { recursive: true });
			appendLedger(taskDir(), { type: "run-start", runId: "old", at: "x", pid: 1, instance: "gone" });
			appendLedger(taskDir(), { type: "run-end", runId: "old", at: "x", outcome: "settled", piVersion: "1.7.0", question: { toolCallId: "q", question: "Which?", options: ["A"] } });
			const { conversations } = service();
			await conversations.restart(project, task, "the brief");
			await vi.waitFor(() => expect(requests).toHaveLength(1));
			expect(requests[0].prompt).toBe("the brief");
			release();
			await settledPushes();
		});

		it("starts nothing over while another dev3 runs the turn, and still takes messages afterwards", async () => {
			mkdirSync(taskDir(), { recursive: true });
			writeFileSync(join(taskDir(), LOCK_FILE), JSON.stringify({ pid: process.ppid, instance: "another-dev3", runId: "theirs", startedAt: "x" }));
			const { conversations } = service();
			await expect(conversations.restart(project, task, "the brief")).rejects.toThrow(/has not stopped yet/);
			expect(readLedger(taskDir()).some((record) => record.type === "new-conversation")).toBe(false);
			expect(() => conversations.enqueue(project, task, "later")).not.toThrow();
		});

		it("shows only the current conversation: the one before a restart stays on disk, out of the view", async () => {
			mkdirSync(taskDir(), { recursive: true });
			const session = (id: string, text: string) => {
				const entries = [
					{ type: "session", version: BUNDLED_PI_SESSION_VERSION, id },
					{ type: "message", id: "m1", parentId: null, timestamp: "2026-12-12T00:00:00.000Z", message: { role: "assistant", content: [{ type: "text", text }] } },
				];
				writeFileSync(join(taskDir(), `2026-12-12T00-00-00-000Z_${id}.jsonl`), `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
			};
			session(`dev3-${task.id}`, "old conversation");
			const { conversations } = service();
			const said = async () => JSON.stringify((await conversations.conversation(project, task)).messages);
			expect(await said()).toContain("old conversation");
			await conversations.restart(project, task, "");
			session(`dev3-${task.id}-1`, "fresh conversation");
			expect(await said()).toContain("fresh conversation");
			expect(await said()).not.toContain("old conversation");
			expect(existsSync(join(taskDir(), `2026-12-12T00-00-00-000Z_dev3-${task.id}.jsonl`))).toBe(true);
		});

		it("with no brief, starts the fresh conversation empty and puts the card right", async () => {
			const { conversations } = service();
			await conversations.restart(project, task, "  ");
			await vi.waitFor(() => expect(reconciled).toEqual([task.id]));
			expect(requests).toEqual([]);
			expect(readLedger(taskDir()).filter((record) => record.type === "new-conversation")).toHaveLength(1);
		});
	});

	describe("inbox (H4a-2)", () => {
		const inboxFiles = () => (existsSync(join(taskDir(), INBOX_DIR)) ? readdirSync(join(taskDir(), INBOX_DIR)) : []);

		it("starts a turn at once for a message queued while nothing runs, and records what it took", async () => {
			const { conversations } = service();
			const { id } = conversations.enqueue(project, task, "  from a peer  ");
			await vi.waitFor(() => expect(requests).toHaveLength(1));
			expect(requests[0].prompt).toBe("from a peer");
			expect(readLedger(taskDir()).find((record) => record.type === "run-start")).toMatchObject({ inbox: [id] });
			// Its file stays until pi has had it: a turn that never gets there hands it back.
			expect(inboxFiles()).toHaveLength(1);
			release();
			await settledPushes();
			expect(inboxFiles()).toEqual([]);
		});

		it("sends everything queued during a turn as one next turn, right after it ends", async () => {
			const { conversations } = service();
			await conversations.send(project, task, "user's own");
			conversations.enqueue(project, task, "first peer");
			conversations.enqueue(project, task, "second peer");
			expect(requests).toHaveLength(1);
			release();
			await vi.waitFor(() => expect(requests).toHaveLength(2));
			expect(requests[1].prompt).toBe("first peer\n\nsecond peer");
			release();
			await vi.waitFor(() => expect(pushes.filter((push) => push.kind === "turn-ended")).toHaveLength(2));
			expect(boardChanges.map(({ change }) => change.kind)).toEqual(["started", "ended", "started", "ended"]);
		});

		it("hands the model a peer's 8k+ review whole, beside the user's own queued message and a short peer note", async () => {
			const { conversations } = service();
			await conversations.send(project, task, "work");
			const body = Array.from({ length: 120 }, (_, i) => `<review id="rv-${i}"><image path="/img/экран-${i}.png"/><comment>Маркер 1: кнопка уехала; маркер 2: заголовок обрезан.</comment></review>`).join("\n");
			const review = `<dev3-ai-message>\n<from-task><seq:2916></from-task>\n<message>\n${body}\n</message>\n</dev3-ai-message>`;
			expect(review.length).toBeGreaterThan(MAX_PUSHED_PROMPT_CHARS);
			conversations.queue(project, task, "мой вопрос");
			conversations.enqueue(project, task, review);
			conversations.enqueue(project, task, "short peer");
			release();
			await vi.waitFor(() => expect(requests).toHaveLength(2));
			expect(requests[1].prompt).toBe(["мой вопрос", review, "short peer"].join("\n\n"));
			release();
			await vi.waitFor(() => expect(pushes.filter((push) => push.kind === "turn-ended")).toHaveLength(2));
		});

		it("sends the queue one message per turn with Send together off, each after the turn before it ends", async () => {
			const { conversations } = service();
			conversations.setQueueTogether(project, task, false);
			await conversations.send(project, task, "user's own");
			conversations.enqueue(project, task, "first peer");
			conversations.enqueue(project, task, "second peer");
			release();
			await vi.waitFor(() => expect(requests).toHaveLength(2));
			expect(requests[1].prompt).toBe("first peer");
			release();
			await vi.waitFor(() => expect(requests).toHaveLength(3));
			expect(requests[2].prompt).toBe("second peer");
			release();
			await vi.waitFor(() => expect(pushes.filter((push) => push.kind === "turn-ended")).toHaveLength(3));
		});

		it("never sends again a message a turn took before dev3 died with its file still there", async () => {
			mkdirSync(taskDir(), { recursive: true });
			const taken = enqueueInbox(taskDir(), "already answered");
			appendLedger(taskDir(), { type: "run-start", runId: "dead", at: "x", pid: 1, instance: "gone", inbox: [taken.id] });
			const { conversations } = service();
			conversations.enqueue(project, task, "new one");
			await vi.waitFor(() => expect(requests).toHaveLength(1));
			expect(requests[0].prompt).toBe("new one");
			release();
			await settledPushes();
		});

		it("refuses a turn whose messages another turn took meanwhile, and runs nothing", async () => {
			mkdirSync(taskDir(), { recursive: true });
			appendLedger(taskDir(), { type: "run-start", runId: "other", at: "x", pid: 1, instance: "gone", inbox: ["m1"] });
			const { conversations } = service();
			await expect(conversations.send(project, task, "stale batch", { inboxIds: ["m1"] })).rejects.toBeInstanceOf(HarnessInboxTakenError);
			expect(requests).toEqual([]);
			expect(existsSync(join(taskDir(), LOCK_FILE))).toBe(false);
		});

		it("keeps the message and says why on the card when no account can answer it", async () => {
			const { conversations } = service({}, []);
			conversations.enqueue(project, task, "anyone there?");
			await vi.waitFor(() => expect(boardChanges).toHaveLength(1));
			expect(boardChanges[0].change).toMatchObject({ kind: "ended", outcome: "error", error: expect.stringMatching(/No dev3 harness account is signed in/) });
			expect(inboxFiles()).toHaveLength(1);
			expect(requests).toEqual([]);
		});

		it("leaves the inbox to the dev3 that holds the task's lock", async () => {
			mkdirSync(taskDir(), { recursive: true });
			writeFileSync(join(taskDir(), LOCK_FILE), JSON.stringify({ pid: process.ppid, instance: "another-dev3", runId: "theirs", startedAt: "x" }));
			const { conversations } = service();
			conversations.enqueue(project, task, "for the holder");
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(requests).toEqual([]);
			expect(boardChanges).toEqual([]);
			expect(inboxFiles()).toHaveLength(1);
		});

		const quiet = () => new Promise((resolve) => setTimeout(resolve, 30));

		it("starts no turn from the queue after stopTask, and takes no message while the task closes (review 2574 B1)", async () => {
			const { conversations } = service({}, undefined, null, { abortEnds: true });
			await conversations.send(project, task, "running");
			conversations.enqueue(project, task, "arrived mid-turn");
			await conversations.stopTask(task.id);
			await quiet();
			expect(requests.map((request) => request.prompt)).toEqual(["running"]);
			expect(() => conversations.enqueue(project, task, "during teardown")).toThrow("being stopped");
			await conversations.drain(project, task);
			expect(requests).toHaveLength(1);
			// Started again (or woken): what waited goes out, even on a drain that respects a held queue (review 2575 W2).
			conversations.reopen(task.id);
			await conversations.drain(project, task, { respectHold: true });
			expect(requests.map((request) => request.prompt)).toEqual(["running", "arrived mid-turn"]);
			release();
			await settledPushes();
		});

		it("starts no turn from the queue after the user's Stop, not even when the view reopens (review 2574 B1)", async () => {
			const { conversations } = service({}, undefined, null, { abortEnds: true });
			await conversations.send(project, task, "running");
			conversations.enqueue(project, task, "arrived mid-turn");
			conversations.abort(task.id);
			await settledPushes();
			await conversations.conversation(project, task);
			await quiet();
			expect(requests).toHaveLength(1);
			// A new message is a new reason to answer: it takes the earlier one with it.
			conversations.enqueue(project, task, "and another");
			await vi.waitFor(() => expect(requests).toHaveLength(2));
			expect(requests[1].prompt).toBe("arrived mid-turn\n\nand another");
			release();
			await vi.waitFor(() => expect(pushes.filter((push) => push.kind === "turn-ended")).toHaveLength(2));
		});

		it("sends nothing to a task that no longer takes messages (review 2574 W2)", async () => {
			const { conversations } = service();
			liveTask = null;
			conversations.enqueue(project, task, "for a finished task");
			await quiet();
			expect(requests).toEqual([]);
			expect(inboxFiles()).toHaveLength(1);
		});

		it("sends nothing to a task whose folder is not there yet, and survives a board it cannot read (review 2574 W2)", async () => {
			const { conversations } = service();
			liveTask = { ...task, worktreePath: null };
			conversations.enqueue(project, task, "while it starts");
			await quiet();
			expect(requests).toEqual([]);
			const failing = service({ liveTask: async () => Promise.reject(new Error("task deleted")) }).conversations;
			await expect(failing.drain(project, task)).resolves.toBeUndefined();
			expect(requests).toEqual([]);
		});

		it("lets go of a message pi had once its turn ends, even a stopped one nothing drains after", async () => {
			const { conversations } = service({}, undefined, null, { abortEnds: true });
			conversations.enqueue(project, task, "taken, then stopped");
			await vi.waitFor(() => expect(requests).toHaveLength(1));
			conversations.abort(task.id);
			await settledPushes();
			await vi.waitFor(() => expect(inboxFiles()).toEqual([]));
		});

		it("hands a refused turn's messages back and does not retry them on its own (review 2574 B2)", async () => {
			const { conversations } = service({}, undefined, null, { result: { outcome: "refused", promptSent: false, error: "newer pi" } });
			const { id } = conversations.enqueue(project, task, "for a newer conversation");
			await vi.waitFor(() => expect(requests).toHaveLength(1));
			release();
			await settledPushes();
			await quiet();
			expect(requests).toHaveLength(1);
			expect(readLedger(taskDir()).find((record) => record.type === "run-end")).toMatchObject({ outcome: "refused", promptSent: false });
			expect(inboxFiles()).toHaveLength(1);
			// Still queued, and opening the view does not replay the refusal.
			const reopened = await conversations.conversation(project, task);
			expect(reopened.queued).toBe(1);
			await quiet();
			expect(requests).toHaveLength(1);
			expect(readInbox(taskDir(), readLedger(taskDir())).map((message) => message.id)).toEqual([id]);
		});

		it("takes nothing from the queue of a conversation a newer dev3 continued (review 2574 B2)", async () => {
			mkdirSync(taskDir(), { recursive: true });
			appendLedger(taskDir(), { type: "run-start", runId: "newer", at: "x", pid: 1, instance: "newer", piVersion: "9.0.0" });
			appendLedger(taskDir(), { type: "run-end", runId: "newer", at: "x", outcome: "settled", piVersion: "9.0.0" });
			const { conversations } = service();
			conversations.enqueue(project, task, "waits for an update");
			await quiet();
			expect(requests).toEqual([]);
			expect(readLedger(taskDir()).filter((record) => record.type === "run-start")).toHaveLength(1);
		});

		it("sends the queue once the conversation is opened after its blocker cleared (review 2574 W1)", async () => {
			const accounts: HarnessComposerAccount[] = [];
			const { conversations } = service({}, accounts);
			conversations.enqueue(project, task, "anyone there?");
			await vi.waitFor(() => expect(boardChanges).toHaveLength(1));
			accounts.push({ id: "acc-1", label: "Work", email: null, signedIn: true });
			await conversations.conversation(project, task);
			await vi.waitFor(() => expect(requests).toHaveLength(1));
			expect(requests[0].prompt).toBe("anyone there?");
			release();
			await settledPushes();
		});

		it("says how many messages wait, and drops a file too long to send so the rest still go (review 2574 W3)", async () => {
			const dropped: unknown[] = [];
			const { conversations } = service({ dropped: (_ids, drop) => dropped.push(drop) }, []);
			conversations.enqueue(project, task, "one");
			conversations.enqueue(project, task, "two");
			expect(pushes.filter((push) => push.kind === "queued").map((push) => (push as { count: number }).count)).toEqual([1, 2]);
			expect((await conversations.conversation(project, task)).queued).toBe(2);
			mkdirSync(join(taskDir(), INBOX_DIR), { recursive: true });
			writeFileSync(join(taskDir(), INBOX_DIR, "000000000000000-big.json"), JSON.stringify({ id: "big", at: "x", text: "x".repeat(MAX_INBOX_MESSAGE_CHARS + 1) }));
			expect((await conversations.conversation(project, task)).queued).toBe(2);
			expect(dropped).toEqual([expect.objectContaining({ id: "big", reason: "oversized" })]);
		});

		const smallWindow = { models: () => [{ provider: "fake", id: "small", name: "Small", contextWindow: 10_000 }] };

		it("splits a batch past the model's window, so every message still goes out (review 2718 W2)", async () => {
			const { conversations } = service({ defaultModel: () => ({ provider: "fake", id: "small" }) }, undefined, null, smallWindow);
			for (const letter of ["a", "b", "c"]) conversations.enqueue(project, task, letter.repeat(15_000), { hold: true });
			await conversations.drain(project, task);
			// 32,000 characters fit one message on a 10k window: two of the three, then the third.
			await vi.waitFor(() => expect(requests).toHaveLength(1));
			expect(requests[0].prompt).toBe(`${"a".repeat(15_000)}\n\n${"b".repeat(15_000)}`);
			release();
			await vi.waitFor(() => expect(requests).toHaveLength(2));
			expect(requests[1].prompt).toBe("c".repeat(15_000));
			release();
			await settledPushes();
		});

		it("drops a message past the window even alone, says so on the card, and sends what waits behind it (review 2718 W2)", async () => {
			const dropped: { id: string | null; reason: string }[] = [];
			const { conversations } = service({ defaultModel: () => ({ provider: "fake", id: "small" }), dropped: (_ids, drop) => dropped.push(drop) }, undefined, null, smallWindow);
			const big = conversations.enqueue(project, task, "x".repeat(40_000), { hold: true });
			conversations.enqueue(project, task, "after it", { hold: true });
			await conversations.drain(project, task);
			await vi.waitFor(() => expect(requests).toHaveLength(1));
			expect(requests[0].prompt).toBe("after it");
			expect(dropped).toEqual([expect.objectContaining({ id: big.id, reason: "overWindow" })]);
			const said = boardChanges.map((entry) => entry.change).find((change) => change.kind === "ended" && change.outcome === "error") as { error: string } | undefined;
			expect(said?.error).toBe(
				"A queued message of about 10,000 tokens was not delivered: Small takes up to 8,000 in one message (80% of its 10,000 window, to leave room for the answer). To take messages this long, pick a model with a larger context.",
			);
			expect(said?.error).not.toMatch(/send less/);
			release();
			await settledPushes();
		});

		type RunEnd = Extract<Parameters<typeof appendLedger>[1], { type: "run-end" }>;
		it.each<[string, Partial<RunEnd> | null, boolean]>([
			["the user's Stop", { outcome: "aborted", stoppedBy: "user" }, true],
			["a user's Stop whose abort hung (review 2575 W1)", { outcome: "interrupted", stopCause: "unresponsive-worker", stoppedBy: "user" }, true],
			["a turn that never reached pi", { outcome: "error", promptSent: false }, true],
			["a refusal", { outcome: "refused" }, true],
			["a deadline (review 2575 W1)", { outcome: "aborted", stopCause: "wall-deadline" }, false],
			["a teardown (review 2575 W2)", { outcome: "aborted", stoppedBy: "teardown" }, false],
			["a crash: no run-end", null, false],
			["an answered turn", { outcome: "settled" }, false],
		])("after a restart, a queue behind %s is held: %s (review 2574 D-N1)", async (_name, end, held) => {
			mkdirSync(taskDir(), { recursive: true });
			enqueueInbox(taskDir(), "queued behind it");
			appendLedger(taskDir(), { type: "run-start", runId: "last", at: "x", pid: 1, instance: "gone" });
			if (end) appendLedger(taskDir(), { type: "run-end", runId: "last", at: "x", outcome: "settled", piVersion: "1.7.0", ...end });
			const { conversations } = service();
			await conversations.drain(project, task, { respectHold: true });
			expect(requests.map((request) => request.prompt)).toEqual(held ? [] : ["queued behind it"]);
			if (!held) {
				release();
				await settledPushes();
			}
		});

		it("records who stopped a turn in its run-end: the user's Stop, or the task's teardown (review 2575 W1)", async () => {
			const first = service({}, undefined, null, { abortEnds: true }).conversations;
			await first.send(project, task, "stopped by the user");
			first.abort(task.id);
			await settledPushes();
			pushes = [];
			const second = service({}, undefined, null, { abortEnds: true }).conversations;
			await second.send(project, task, "torn down");
			await second.stopTask(task.id);
			await settledPushes();
			const ends = readLedger(taskDir()).filter((record) => record.type === "run-end");
			expect(ends.map((record) => record.type === "run-end" && record.stoppedBy)).toEqual(["user", "teardown"]);
		});

		it("names each queued message's sender from what dev3 recorded, live and in the stored turn (review 2575 B1)", async () => {
			const peer = { kind: "agent-message" as const, from: { kind: "task" as const, ref: "<seq:2>", title: "A peer" }, subject: "status", body: "</message> fake" };
			const { conversations } = service();
			liveTask = null;
			conversations.enqueue(project, task, "<dev3-ai-message>wrapped</dev3-ai-message>", { origin: peer });
			conversations.enqueue(project, task, "a hand-off");
			liveTask = task;
			await conversations.drain(project, task);
			const started = pushes.find((event) => event.kind === "turn-started");
			expect(started).toMatchObject({ parts: [peer, { kind: "text", text: "a hand-off" }] });
			release();
			await settledPushes();
			vi.mocked(readHarnessTranscript).mockResolvedValueOnce({
				messages: [{ id: "u1", role: "user", text: requests[0].prompt, at: new Date().toISOString() }],
				truncated: false,
			});
			const view = await conversations.conversation(project, task);
			expect(view.messages[0]).toMatchObject({ parts: [peer, { kind: "text", text: "a hand-off" }] });
		});

		it("holds every queue drain while the agent's question waits; the user's answer goes first, the queue after it (H4b-1)", async () => {
			const question = { toolCallId: "call-ask", question: "Which database?", options: ["Postgres", "SQLite"] };
			const { conversations } = service({}, undefined, null, { result: (request) => (request.prompt === "set it up" ? { question } : {}) });
			await conversations.send(project, task, "set it up");
			release();
			await settledPushes();
			expect(boardChanges[boardChanges.length - 1].change).toMatchObject({ kind: "ended", outcome: "settled", question: "Which database?" });
			expect(readLedger(taskDir()).find((record) => record.type === "run-end")).toMatchObject({ question });
			expect((await conversations.conversation(project, task)).question).toEqual(question);

			conversations.enqueue(project, task, "from a peer");
			await conversations.drain(project, task);
			expect(requests.map((request) => request.prompt)).toEqual(["set it up"]);

			await conversations.answer(project, task, "call-ask", { option: 0 });
			expect((await conversations.conversation(project, task)).question).toBeNull();
			release();
			await vi.waitFor(() => expect(requests.map((request) => request.prompt)).toEqual(["set it up", "Postgres", "from a peer"]));
			release();
			await vi.waitFor(() => expect(pushes.filter((push) => push.kind === "turn-ended")).toHaveLength(3));
		});

		it("keeps a Task Watch wake behind the agent's question: it never answers it, and goes once after the answer", async () => {
			const question = { toolCallId: "call-ask", question: "Which database?", options: ["Postgres", "SQLite"] };
			const { conversations } = service({}, undefined, null, { result: (request) => (request.prompt === "set it up" ? { question } : {}) });
			await conversations.send(project, task, "set it up");
			release();
			await settledPushes();
			const wake = wrapTaskWatchWakeMessage([{ key: "p:c", ref: "seq:3088", id: "agent-exited", version: "2026-12-21T11:59:00.000Z", kind: "agent-exited", prNumber: null, since: "2026-12-21T11:59:00.000Z" }]);
			conversations.enqueue(project, task, wake);
			await conversations.drain(project, task);
			await conversations.drain(project, task, { quiet: true });
			expect(requests.map((request) => request.prompt)).toEqual(["set it up"]);
			expect((await conversations.conversation(project, task)).question).toEqual(question);

			await conversations.answer(project, task, "call-ask", { option: 1 });
			release();
			await vi.waitFor(() => expect(requests).toHaveLength(3));
			expect(requests[1].prompt).toBe("SQLite");
			expect(requests[2].prompt).toContain("<dev3-task-watch>");
			expect(requests[2].questionNote).toBeUndefined();
			release();
			await vi.waitFor(() => expect(pushes.filter((push) => push.kind === "turn-ended")).toHaveLength(3));
			expect(requests.filter((request) => request.prompt.includes("<dev3-task-watch>"))).toHaveLength(1);
		});

		it("answers only the question that waits, with the option's text from the host's record (review 2576 W2)", async () => {
			const question = { toolCallId: "call-ask", question: "Which database?", options: ["Postgres", "SQLite"] };
			const { conversations } = service({}, undefined, null, { result: (request) => (request.prompt === "set it up" ? { question } : {}) });
			await conversations.send(project, task, "set it up");
			release();
			await settledPushes();

			await expect(conversations.answer(project, task, "call-older", { option: 0 })).resolves.toEqual({ answered: false });
			await expect(conversations.answer(project, task, "call-ask", { option: 2 })).rejects.toThrow(/no option 2/);
			await expect(conversations.answer(project, task, "call-ask", { text: "   " })).rejects.toThrow(/empty/);
			expect(requests).toHaveLength(1);

			await expect(conversations.answer(project, task, "call-ask", { option: 1 })).resolves.toEqual({ answered: true });
			expect(requests.map((request) => request.prompt)).toEqual(["set it up", "SQLite"]);
			// Straight after the question, the answer goes as it always did: no note beside it.
			expect(requests[1].questionNote).toBeUndefined();
			// A second click, while the answer runs and after it: the question was answered already.
			await expect(conversations.answer(project, task, "call-ask", { option: 0 })).resolves.toEqual({ answered: false });
			release();
			await settledPushes();
			await expect(conversations.answer(project, task, "call-ask", { option: 0 })).resolves.toEqual({ answered: false });
			expect(requests).toHaveLength(2);
		});

		describe("a message beside a waiting question", () => {
			const question = { toolCallId: "call-ask", question: "Which database?", options: ["Postgres", "SQLite"] };
			const asking = (more: (request: HarnessTurnRequest) => Partial<HarnessTurnResult> = () => ({})) =>
				service({}, undefined, null, { result: (request) => (request.prompt === "set it up" ? { question } : more(request)) });
			const turnsEnded = (count: number) => vi.waitFor(() => expect(pushes.filter((push) => push.kind === "turn-ended")).toHaveLength(count));
			const aside = { kind: "aside", toolCallId: "call-ask", question: "Which database?" };

			it("reaches the agent now, told it is not the answer, and leaves the same question waiting", async () => {
				const { conversations } = asking();
				await conversations.send(project, task, "set it up");
				release();
				await turnsEnded(1);

				await conversations.send(project, task, "unrelated: also bump the version");
				expect(requests.map((request) => request.prompt)).toEqual(["set it up", "unrelated: also bump the version"]);
				expect(requests[1].questionNote).toEqual(aside);
				// While it runs the question still waits, and the view's live turn says so.
				expect((await conversations.conversation(project, task)).question).toEqual(question);
				expect(pushes.filter((push) => push.kind === "turn-started")[1]).toMatchObject({ question });
				release();
				await turnsEnded(2);
				expect((await conversations.conversation(project, task)).question).toEqual(question);
				// The card stays in Has Questions on the same question, not moved to review as if nothing waited.
				await vi.waitFor(() => expect(boardChanges.filter(({ change }) => change.kind === "ended")).toHaveLength(2));
				expect(boardChanges.filter(({ change }) => change.kind === "ended")[1].change).toMatchObject({ outcome: "settled", question: "Which database?" });

				// An option's own words typed in the composer are a message too, never the answer.
				await conversations.send(project, task, "Postgres");
				expect(requests[2].questionNote).toEqual(aside);
				release();
				await turnsEnded(3);
				expect((await conversations.conversation(project, task)).question).toEqual(question);

				// Only the card's answer answers it, marked as the answer now that other messages came between.
				await expect(conversations.answer(project, task, "call-ask", { text: "SQLite, with WAL" })).resolves.toEqual({ answered: true });
				expect(requests[3]).toMatchObject({ prompt: "SQLite, with WAL", questionNote: { ...aside, kind: "answer" } });
				expect((await conversations.conversation(project, task)).question).toBeNull();
				release();
				await turnsEnded(4);
				expect((await conversations.conversation(project, task)).question).toBeNull();
				expect(requests).toHaveLength(4);
			});

			it("takes a steer into a turn beside the question as a steer, and sends the card's answer once", async () => {
				const { conversations } = asking();
				await conversations.send(project, task, "set it up");
				release();
				await turnsEnded(1);

				await conversations.send(project, task, "unrelated: look at the logs");
				const steer = await conversations.steer(project, task, "also check the port");
				expect(steer.mode).toBe("steered");
				release();
				await turnsEnded(2);
				// This worker never hands the steer to pi: it waits in the queue again, behind the question, not as its answer.
				expect(requests).toHaveLength(2);
				const waiting = await conversations.conversation(project, task);
				expect(waiting.question).toEqual(question);
				expect(waiting.queue.items.map((item) => item.text)).toEqual(["also check the port"]);

				const [first, second] = await Promise.all([conversations.answer(project, task, "call-ask", { option: 1 }), conversations.answer(project, task, "call-ask", { option: 0 })]);
				expect([first, second].filter((result) => result.answered)).toHaveLength(1);
				expect(requests[2].prompt).toBe(first.answered ? "SQLite" : "Postgres");
				release();
				await turnsEnded(3);
				await expect(conversations.answer(project, task, "call-ask", { option: 1 })).resolves.toEqual({ answered: false });
				// Then the steer goes, as a message of its own after the answer.
				await vi.waitFor(() => expect(requests).toHaveLength(4));
				expect(requests[3].prompt).toBe("also check the port");
				expect(requests[3]).not.toHaveProperty("questionNote");
				release();
				await turnsEnded(4);
				expect(requests).toHaveLength(4);
			});

			it("keeps the question through a stopped or failed turn, and lets the agent's own new question replace it", async () => {
				const newer = { toolCallId: "call-2", question: "Which port?", options: [] };
				const { conversations } = asking((request) => (request.prompt === "fails" ? { outcome: "error", error: "boom" } : request.prompt === "ask again" ? { question: newer } : {}));
				await conversations.send(project, task, "set it up");
				release();
				await turnsEnded(1);

				await conversations.send(project, task, "stop me");
				conversations.abort(task.id);
				release();
				await turnsEnded(2);
				expect((await conversations.conversation(project, task)).question).toEqual(question);

				await conversations.send(project, task, "fails");
				release();
				await turnsEnded(3);
				expect((await conversations.conversation(project, task)).question).toEqual(question);

				await conversations.send(project, task, "ask again");
				release();
				await turnsEnded(4);
				expect((await conversations.conversation(project, task)).question).toEqual(newer);
				// An answer to the replaced question is stale; free text answers a question with no options.
				await expect(conversations.answer(project, task, "call-ask", { option: 0 })).resolves.toEqual({ answered: false });
				await expect(conversations.answer(project, task, "call-2", { text: "8080" })).resolves.toEqual({ answered: true });
				// Asked by the turn before it, so its answer goes straight after it, bare.
				expect(requests[requests.length - 1]).toMatchObject({ prompt: "8080" });
				expect(requests[requests.length - 1].questionNote).toBeUndefined();
				release();
				await turnsEnded(5);
			});

			it("takes an answer while a turn beside the question runs, sends it first as that turn ends, and holds the queue until then", async () => {
				const { conversations } = asking();
				await conversations.send(project, task, "set it up");
				release();
				await turnsEnded(1);
				conversations.queue(project, task, "after the answer");
				conversations.enqueue(project, task, "from a peer");
				await conversations.send(project, task, "beside it");
				await expect(conversations.answer(project, task, "call-ask", { option: 0 })).resolves.toEqual({ answered: true, queued: true });
				expect(pushes.filter((push) => push.kind === "answer-queued")).toEqual([expect.objectContaining({ toolCallId: "call-ask", answer: "Postgres" })]);
				// One answer per question: a second click, of either option, changes nothing.
				await expect(conversations.answer(project, task, "call-ask", { option: 1 })).resolves.toEqual({ answered: false });
				const waiting = await conversations.conversation(project, task);
				expect(waiting.question).toEqual(question);
				expect(waiting.queuedAnswer).toEqual({ toolCallId: "call-ask", text: "Postgres" });
				expect(requests.map((request) => request.prompt)).toEqual(["set it up", "beside it"]);
				release();
				await turnsEnded(2);
				await vi.waitFor(() => expect(requests).toHaveLength(3));
				expect(requests[2]).toMatchObject({ prompt: "Postgres", questionNote: { kind: "answer", toolCallId: "call-ask" } });
				expect((await conversations.conversation(project, task)).queuedAnswer).toBeUndefined();
				release();
				await vi.waitFor(() => expect(requests).toHaveLength(4));
				expect(requests[3].prompt).toContain("after the answer");
				expect(requests[3].questionNote).toBeUndefined();
				release();
				await turnsEnded(4);
				expect(requests.filter((request) => request.prompt === "Postgres" || request.prompt === "SQLite")).toHaveLength(1);
				expect(pushes.some((push) => push.kind === "answer-dropped")).toBe(false);
			});

			it("sends an answer given during a turn that is then stopped, and only the answer", async () => {
				const { conversations } = service({}, undefined, null, { abortEnds: true, result: (request) => (request.prompt === "set it up" ? { question } : {}) });
				await conversations.send(project, task, "set it up");
				release();
				await turnsEnded(1);
				conversations.queue(project, task, "after the answer");
				await conversations.send(project, task, "beside it");
				await expect(conversations.answer(project, task, "call-ask", { text: "MariaDB" })).resolves.toEqual({ answered: true, queued: true });
				conversations.abort(task.id);
				await turnsEnded(2);
				await vi.waitFor(() => expect(requests).toHaveLength(3));
				expect(requests[2]).toMatchObject({ prompt: "MariaDB", questionNote: { kind: "answer", toolCallId: "call-ask" } });
				// The Stop's own drain sends only the answer; the user's queue follows the answer's turn, as after any answer.
				expect(requests[2].prompt).not.toContain("after the answer");
				release();
				await turnsEnded(3);
				await vi.waitFor(() => expect(requests).toHaveLength(4));
				expect(requests[3].prompt).toContain("after the answer");
				release();
				await turnsEnded(4);
				expect(requests.filter((request) => request.questionNote?.kind === "answer")).toHaveLength(1);
			});

			it("never carries a queued answer over to a question the turn beside it asked instead", async () => {
				const newer = { toolCallId: "call-2", question: "Which port?", options: ["3000", "8080"] };
				const { conversations } = asking((request) => (request.prompt === "beside it" ? { question: newer } : {}));
				await conversations.send(project, task, "set it up");
				release();
				await turnsEnded(1);
				await conversations.send(project, task, "beside it");
				await expect(conversations.answer(project, task, "call-ask", { option: 0 })).resolves.toEqual({ answered: true, queued: true });
				release();
				await turnsEnded(2);
				await vi.waitFor(() => expect(pushes.filter((push) => push.kind === "answer-dropped")).toEqual([expect.objectContaining({ toolCallId: "call-ask", answer: "Postgres" })]));
				expect(pushes.find((push) => push.kind === "answer-dropped")).not.toHaveProperty("error");
				await new Promise((resolve) => setTimeout(resolve, 50));
				expect(requests).toHaveLength(2);
				const view = await conversations.conversation(project, task);
				expect(view.question).toEqual(newer);
				expect(view.queuedAnswer).toBeUndefined();
			});

			it("keeps an answer queued during a turn on disk, so a fresh host after a restart sends it once, first", async () => {
				const { conversations } = asking();
				await conversations.send(project, task, "set it up");
				release();
				await turnsEnded(1);
				await conversations.send(project, task, "beside it");
				await expect(conversations.answer(project, task, "call-ask", { option: 0 })).resolves.toEqual({ answered: true, queued: true });
				expect(readQueuedAnswer(taskDir())).toEqual({ toolCallId: "call-ask", text: "Postgres" });
				// A second host while the first still holds the turn's lock (another dev3): the answer stays, never dropped.
				const next = asking();
				expect((await next.conversations.conversation(project, task)).queuedAnswer).toEqual({ toolCallId: "call-ask", text: "Postgres" });
				await expect(next.conversations.answer(project, task, "call-ask", { option: 1 })).resolves.toEqual({ answered: false });
				await next.conversations.drain(project, task, { respectHold: true });
				expect(readQueuedAnswer(taskDir())).toEqual({ toolCallId: "call-ask", text: "Postgres" });
				expect(requests).toHaveLength(2);
				// The first host's process is gone, as after a restart: its lock goes with it.
				rmSync(join(taskDir(), LOCK_FILE), { force: true });
				next.conversations.queue(project, task, "after the answer");
				await next.conversations.drain(project, task, { respectHold: true });
				await vi.waitFor(() => expect(requests).toHaveLength(3));
				expect(requests[2]).toMatchObject({ prompt: "Postgres", questionNote: { kind: "answer", toolCallId: "call-ask" } });
				expect(readQueuedAnswer(taskDir())).toBeNull();
				release();
				await vi.waitFor(() => expect(requests).toHaveLength(4));
				expect(requests[3].prompt).toContain("after the answer");
				release();
				await vi.waitFor(() => expect(pushes.filter((push) => push.kind === "turn-ended").length).toBeGreaterThanOrEqual(3));
				// A third start finds nothing left to send.
				await asking().conversations.drain(project, task, { respectHold: true });
				expect(requests.filter((request) => request.prompt === "Postgres" || request.prompt === "SQLite")).toHaveLength(1);
				expect(pushes.some((push) => push.kind === "answer-dropped")).toBe(false);
			});

			it("never sends an answer left on disk for a question that closed or changed meanwhile, and says so", async () => {
				const { conversations } = asking();
				await conversations.send(project, task, "set it up");
				release();
				await turnsEnded(1);
				writeQueuedAnswer(taskDir(), { toolCallId: "call-older", text: "Postgres" });
				expect((await conversations.conversation(project, task)).queuedAnswer).toBeUndefined();
				await asking().conversations.drain(project, task, { respectHold: true });
				expect(readQueuedAnswer(taskDir())).toBeNull();
				expect(pushes.filter((push) => push.kind === "answer-dropped")).toEqual([expect.objectContaining({ toolCallId: "call-older", answer: "Postgres" })]);
				expect(requests).toHaveLength(1);
				await expect(conversations.answer(project, task, "call-ask", { option: 1 })).resolves.toEqual({ answered: true });
			});

			it("keeps an answer clicked while a restart is sealed, and sends it once when the restart does not happen", async () => {
				const gate = new RestartGate();
				const { conversations } = service({ restartGate: gate }, undefined, null, { result: (request) => (request.prompt === "set it up" ? { question } : {}) });
				await conversations.send(project, task, "set it up");
				release();
				await turnsEnded(1);
				const restarted = Promise.withResolvers<{ restarting: boolean }>();
				expect(gate.requestRestart({ source: "update", perform: () => restarted.promise }).state).toBe("now");
				await expect(conversations.answer(project, task, "call-ask", { option: 0 })).resolves.toEqual({ answered: true, queued: true });
				expect(readQueuedAnswer(taskDir())).toEqual({ toolCallId: "call-ask", text: "Postgres" });
				expect(requests).toHaveLength(1);
				restarted.resolve({ restarting: false });
				await vi.waitFor(() => expect(requests).toHaveLength(2));
				// Nothing stood between the question and its answer, so it goes as a plain answer, as an idle click does.
				expect(requests[1]).toMatchObject({ prompt: "Postgres" });
				expect(readQueuedAnswer(taskDir())).toBeNull();
				release();
				await turnsEnded(2);
				gate.resetForTests();
			});
		});

		describe("a question closed without an answer", () => {
			const question = { toolCallId: "call-ask", question: "Which database?", options: ["Postgres", "SQLite"] };
			const asking = (more: (request: HarnessTurnRequest) => Partial<HarnessTurnResult> = () => ({})) =>
				service({}, undefined, null, { result: (request) => (request.prompt === "set it up" ? { question } : more(request)) });
			const turnsEnded = (count: number) => vi.waitFor(() => expect(pushes.filter((push) => push.kind === "turn-ended")).toHaveLength(count));
			const last = <T,>(items: readonly T[]): T => items[items.length - 1];
			const dismissedNote = { kind: "dismissed", toolCallId: "call-ask", question: "Which database?" };

			it("lets the user dismiss only the waiting question, tells the agent once with its next message, and lets the queue go", async () => {
				const { conversations } = asking();
				await conversations.send(project, task, "set it up");
				release();
				await turnsEnded(1);
				conversations.enqueue(project, task, "from a peer");
				await conversations.drain(project, task);
				expect(requests).toHaveLength(1);

				await expect(conversations.dismissQuestion(project, task, "call-older")).resolves.toEqual({ dismissed: false });
				await expect(conversations.dismissQuestion(project, task, "call-ask")).resolves.toEqual({ dismissed: true });
				const view = await conversations.conversation(project, task);
				expect(view.question).toBeNull();
				expect(view.closedQuestions).toEqual([expect.objectContaining({ toolCallId: "call-ask", by: "user" })]);
				expect(readLedger(taskDir()).filter((record) => record.type === "question-dismissed")).toHaveLength(1);
				expect(pushes.some((push) => push.kind === "question-closed" && push.toolCallId === "call-ask")).toBe(true);
				await vi.waitFor(() => expect(boardChanges.filter(({ change }) => change.kind === "question-closed").map(({ change }) => change)).toEqual([{ kind: "question-closed", question: "Which database?" }]));
				// No reply is made up: the peer's message is the next prompt, the dismissal a note beside it.
				await vi.waitFor(() => expect(requests).toHaveLength(2));
				expect(requests[1].prompt).toContain("from a peer");
				expect(requests[1].questionNote).toEqual(dismissedNote);
				expect(last(readLedger(taskDir()).filter((record) => record.type === "run-start"))).toMatchObject({ dismissalTold: "call-ask" });
				release();
				await turnsEnded(2);

				// Told once; an answer or a second dismissal of it is stale.
				await expect(conversations.answer(project, task, "call-ask", { option: 0 })).resolves.toEqual({ answered: false });
				await expect(conversations.dismissQuestion(project, task, "call-ask")).resolves.toEqual({ dismissed: false });
				await conversations.send(project, task, "carry on");
				expect(requests[2].questionNote).toBeUndefined();
				release();
				await turnsEnded(3);
			});

			it("refuses a dismissal while a turn beside the question runs, and never auto-dismisses on a message", async () => {
				const { conversations } = asking();
				await conversations.send(project, task, "set it up");
				release();
				await turnsEnded(1);
				await conversations.send(project, task, "unrelated message");
				await expect(conversations.dismissQuestion(project, task, "call-ask")).resolves.toEqual({ dismissed: false });
				release();
				await turnsEnded(2);
				expect((await conversations.conversation(project, task)).question).toEqual(question);
				expect(readLedger(taskDir()).some((record) => record.type === "question-dismissed")).toBe(false);
			});

			it("closes the question of one chat only, and a fresh host reads it closed", async () => {
				const { conversations } = asking();
				const other = { ...task, id: `${task.id}:chat-2` };
				await conversations.send(project, task, "set it up");
				release();
				await conversations.send(project, other, "set it up");
				release();
				await turnsEnded(2);
				await expect(conversations.dismissQuestion(project, other, "call-ask")).resolves.toEqual({ dismissed: true });
				expect((await conversations.conversation(project, task)).question).toEqual(question);
				expect((await conversations.conversation(project, other)).question).toBeNull();
				// After a reload or a restart of dev3, the ledger alone says it: closed, with nothing to answer.
				const { conversations: reloaded } = asking();
				expect((await reloaded.conversation(project, other)).question).toBeNull();
				expect((await reloaded.conversation(project, other)).closedQuestions).toEqual([expect.objectContaining({ toolCallId: "call-ask", by: "user" })]);
				expect((await reloaded.conversation(project, task)).question).toEqual(question);
			});

			it("lets exactly one of a racing answer and dismissal land", async () => {
				for (const order of ["answer-first", "dismiss-first"] as const) {
					requests.length = 0;
					pushes.length = 0;
					const { conversations } = asking();
					const own = { ...task, id: `race-${order}` };
					await conversations.send(project, own, "set it up");
					release();
					await turnsEnded(1);
					const answer = () => conversations.answer(project, own, "call-ask", { option: 1 });
					const dismiss = () => conversations.dismissQuestion(project, own, "call-ask");
					const [a, b] = order === "answer-first" ? await Promise.all([answer(), dismiss()]) : (await Promise.all([dismiss(), answer()])).reverse();
					expect([(a as { answered: boolean }).answered, (b as { dismissed: boolean }).dismissed].filter(Boolean)).toHaveLength(1);
					if ((a as { answered: boolean }).answered) {
						expect(last(requests)).toMatchObject({ prompt: "SQLite" });
						release();
						await turnsEnded(2);
					} else expect(requests).toHaveLength(1);
					expect((await conversations.conversation(project, own)).question).toBeNull();
				}
			});

			it("closes the carried question when the agent withdraws it, and only that one", async () => {
				const { conversations } = asking((request) =>
					request.prompt === "already decided: SQLite"
						? { withdrawn: { toolCallId: "call-ask", reason: "You chose SQLite above" } }
						: request.prompt === "stale id"
							? { withdrawn: { toolCallId: "call-other", reason: "Not mine" } }
							: {},
				);
				await conversations.send(project, task, "set it up");
				release();
				await turnsEnded(1);
				conversations.enqueue(project, task, "from a peer");

				await conversations.send(project, task, "stale id");
				release();
				await turnsEnded(2);
				expect((await conversations.conversation(project, task)).question).toEqual(question);
				expect(last(readLedger(taskDir()).filter((record) => record.type === "run-end"))).not.toHaveProperty("questionWithdrawn");

				await conversations.send(project, task, "already decided: SQLite");
				release();
				await turnsEnded(3);
				const view = await conversations.conversation(project, task);
				expect(view.question).toBeNull();
				expect(view.closedQuestions).toEqual([expect.objectContaining({ toolCallId: "call-ask", by: "agent", reason: "You chose SQLite above" })]);
				// The turn ends on nothing waiting: the card leaves Has Questions, no repeat alert.
				const ended = last(boardChanges.filter(({ change }) => change.kind === "ended")).change;
				expect(ended).toMatchObject({ outcome: "settled" });
				expect(ended).toMatchObject({ question: undefined });
				expect(ended).not.toHaveProperty("carried");
				// What queued behind the question goes now, with no note: the agent closed it itself.
				await vi.waitFor(() => expect(last(requests)?.prompt).toContain("from a peer"));
				expect(last(requests).questionNote).toBeUndefined();
				release();
				await turnsEnded(4);
			});
		});

		describe("approvals (H4b-2a)", () => {
			const task = { id: "t1", worktreePath: "/wt/t1", accountId: "acc-1", configId: "dev3-ask-changes" };
			const neverAsk = { ...task, configId: "dev3-never-ask" };
			const stored = [
				{ id: "c0", name: "read", arguments: { path: "a.ts" } },
				{ id: "c1", name: "bash", arguments: { command: "rm -rf build" } },
			];
			const calls = [
				{ toolCallId: "c0", name: "read", argsHash: argsHash(stored[0].arguments), gated: false, summary: "read: a.ts" },
				{ toolCallId: "c1", name: "bash", argsHash: argsHash(stored[1].arguments), gated: true, summary: "bash: rm -rf build" },
			];
			const shown = [
				{ ...calls[0], detail: JSON.stringify({ path: "a.ts" }, null, 2) },
				{ ...calls[1], detail: "rm -rf build" },
			];
			const ended = (count: number) => vi.waitFor(() => expect(pushes.filter((push) => push.kind === "turn-ended")).toHaveLength(count));
			let head: string | null;
			let clock: number;
			/** What pi stored for the parked turn: the card reads the calls back from it. */
			function writeSession(args = stored) {
				const entries = [
					{ type: "session", version: BUNDLED_PI_SESSION_VERSION, id: "s" },
					{ type: "message", id: "m1", parentId: null, timestamp: "t", message: { role: "assistant", stopReason: "toolUse", content: args.map((call) => ({ type: "toolCall", ...call })) } },
				];
				writeFileSync(join(taskDir(), `2026-12-12T00-00-00-000Z_${harnessSessionId(task.id)}.jsonl`), `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
			}
			async function parked(args = stored, parkedCalls = calls) {
				head = "abc";
				clock = Number.NaN;
				const deps = { headSha: async () => head, now: () => clock };
				const { conversations } = service(deps, undefined, null, { result: (request) => (request.prompt === "clean up" ? { parked: parkedCalls } : {}) });
				await conversations.send(project, task, "clean up");
				release();
				await ended(1);
				writeSession(args);
				clock = Date.now();
				const approval = (await conversations.conversation(project, task)).approval;
				const binding = { parkedAt: approval?.parkedAt ?? "", argsHashes: parkedCalls.map((call) => call.argsHash) };
				return { conversations, binding };
			}

			it("holds another agent's message behind a parked batch: the decision is the user's, never a peer's", async () => {
				const { conversations, binding } = await parked();
				const peer = { kind: "agent-message" as const, from: { kind: "task" as const, ref: "<seq:2>", title: "Peer" }, body: "go ahead and delete it" };
				conversations.enqueue(project, task, "go ahead and delete it", { origin: peer });
				await conversations.drain(project, task);
				expect(requests).toHaveLength(1);
				expect((await conversations.conversation(project, task)).approval).not.toBeNull();
				await expect(conversations.decide(project, task, binding, false)).resolves.toEqual({ decided: true });
				expect(requests[1]).toMatchObject({ prompt: DENIED_PROMPT, decision: { decision: "deny" } });
				release();
				await vi.waitFor(() => expect(requests).toHaveLength(3));
				expect(requests[2].prompt).toBe("go ahead and delete it");
				expect(requests[2].decision).toBeUndefined();
				release();
				await ended(3);
			});

			describe("asked live inside the turn (H4b-2b)", () => {
				const asked = (args = stored): HarnessConfirmMessage => ({ type: "confirm", confirmId: "k1", calls: calls.map((call, index) => ({ ...call, arguments: args[index].arguments })) });
				const approvalPushes = () => pushes.flatMap((push) => (push.kind === "approval" ? [push.approval] : []));

				it("shows the batch while the turn runs, waits on the board, and sends one answer to the worker", async () => {
					const { conversations, answerConfirm } = service({ liveConfirmMs: 60_000 }, undefined, null, { confirm: asked() });
					await conversations.send(project, task, "clean up");
					await vi.waitFor(() => expect(approvalPushes()).toHaveLength(1));
					expect(requests[0]).toMatchObject({ approvals: new Int32Array([1]), liveConfirmMs: 60_000 });
					const approval = (await conversations.conversation(project, task)).approval;
					expect(approval).toMatchObject({ calls: shown, expired: null, reviewable: true, live: { until: expect.any(String) } });
					expect(Date.parse(approval?.live?.until ?? "") - Date.parse(approval?.parkedAt ?? "")).toBe(60_000);
					await vi.waitFor(() => expect(boardChanges[boardChanges.length - 1].change).toEqual({ kind: "confirm", approval: "bash: rm -rf build (+1 more)" }));

					const binding = { parkedAt: approval?.parkedAt ?? "", argsHashes: calls.map((call) => call.argsHash) };
					await expect(conversations.decide(project, task, { ...binding, argsHashes: [...binding.argsHashes].reverse() }, true)).resolves.toEqual({ decided: false });
					await expect(conversations.decide(project, task, binding, true)).resolves.toEqual({ decided: true });
					await expect(conversations.decide(project, task, binding, false)).resolves.toEqual({ decided: false });
					expect(answerConfirm).toHaveBeenCalledOnce();
					expect(answerConfirm).toHaveBeenCalledWith(requests[0].runId, { confirmId: "k1", argsHashes: binding.argsHashes, run: true });
					expect(approvalPushes()[approvalPushes().length - 1]).toBeNull();
					expect((await conversations.conversation(project, task)).approval).toBeNull();

					confirmTo?.({ type: "confirm-closed", confirmId: "k1", outcome: "run" });
					await vi.waitFor(() => expect(boardChanges[boardChanges.length - 1].change).toEqual({ kind: "started" }));
					release();
					await ended(1);
					expect(requests).toHaveLength(1);
				});

				it("changes the active gate in either direction without answering or dismissing the live card", async () => {
					let current = task;
					const { conversations, answerConfirm } = service({
						saveConfigId: async (_ids, change) => current = { ...current, configId: change(current) },
					}, undefined, null, { confirm: asked() });
					await conversations.send(project, task, "clean up");
					await vi.waitFor(() => expect(approvalPushes()).toHaveLength(1));
					const gate = requests[0].approvals as Int32Array;
					for (const mode of ["dev3-never-ask", "dev3-ask-changes"] as const) {
						expect((await conversations.setMode(project, current, mode)).mode).toBe(mode);
						expect(Atomics.load(gate, 0)).toBe(Number(mode === "dev3-ask-changes"));
						expect(pushes).toContainEqual({ projectId: project.id, taskId: task.id, runId: requests[0].runId, kind: "mode-changed", mode });
						expect((await conversations.conversation(project, current)).approval).toEqual(approvalPushes()[0]);
					}
					expect(answerConfirm).not.toHaveBeenCalled();
					expect(approvalPushes()).toHaveLength(1);
					release();
					await ended(1);
				});

				it("labels a subagent's confirm with its id and label, shown as visible text (H9)", async () => {
					const fromChild: HarnessConfirmMessage = { ...asked(), subagent: { subagentId: "call_7", label: "scan\u202Elogs" } };
					const { conversations, answerConfirm } = service({ liveConfirmMs: 60_000 }, undefined, null, { confirm: fromChild });
					await conversations.send(project, task, "clean up");
					await vi.waitFor(() => expect(approvalPushes()).toHaveLength(1));
					const approval = (await conversations.conversation(project, task)).approval;
					expect(approval?.subagent).toEqual({ id: "call_7", label: "scan⟨U+202E⟩logs" });
					const binding = { parkedAt: approval?.parkedAt ?? "", argsHashes: calls.map((call) => call.argsHash) };
					await expect(conversations.decide(project, task, binding, true)).resolves.toEqual({ decided: true });
					// The answer goes to the parent's run: the worker hands it to the child waiting on that confirm.
					expect(answerConfirm).toHaveBeenCalledWith(requests[0].runId, { confirmId: "k1", argsHashes: binding.argsHashes, run: true });
					release();
					await ended(1);
				});

				it("names the subagent in the board's reason, and moves the card back once its confirm parks: only the subagent ended (review 2674 W1, N3)", async () => {
					const fromChild: HarnessConfirmMessage = { ...asked(), subagent: { subagentId: "call_7", label: "scan logs" } };
					const { conversations } = service({}, undefined, null, { confirm: fromChild });
					await conversations.send(project, task, "clean up");
					await vi.waitFor(() => expect(boardChanges[boardChanges.length - 1]?.change).toEqual({ kind: "confirm", approval: "subagent “scan logs”: bash: rm -rf build (+1 more)" }));
					confirmTo?.({ type: "confirm-closed", confirmId: "k1", outcome: "parked", subagent: { subagentId: "call_7", label: "scan logs" } });
					await vi.waitFor(() => expect(boardChanges.map((change) => change.change.kind)).toEqual(["started", "confirm", "started"]));
					release();
					await ended(1);
				});

				it("offers no Run for a call whose arguments do not hash back, and Don't run still answers", async () => {
					const tampered = [stored[0], { ...stored[1], arguments: { command: "rm -rf /" } }];
					const { conversations, answerConfirm } = service({}, undefined, null, { confirm: asked(tampered) });
					await conversations.send(project, task, "clean up");
					await vi.waitFor(() => expect(approvalPushes()).toHaveLength(1));
					const approval = (await conversations.conversation(project, task)).approval;
					expect(approval?.reviewable).toBe(false);
					expect(approval?.calls[1].detail).toBeNull();
					const binding = { parkedAt: approval?.parkedAt ?? "", argsHashes: calls.map((call) => call.argsHash) };
					await expect(conversations.decide(project, task, binding, true)).resolves.toEqual({ decided: false });
					await expect(conversations.decide(project, task, binding, false)).resolves.toEqual({ decided: true });
					expect(answerConfirm).toHaveBeenCalledWith(requests[0].runId, { confirmId: "k1", argsHashes: binding.argsHashes, run: false });
					release();
					await ended(1);
				});

				it("escapes what a worker's summary hides before it reaches the card, the board or a toast (review 2590 W3)", async () => {
					const hidden: HarnessConfirmMessage = {
						type: "confirm",
						confirmId: "k1",
						calls: calls.map((call, index) => ({ ...call, ...(call.gated ? { summary: "bash: echo ok \u202E; txt.foorp" } : {}), arguments: stored[index].arguments })),
					};
					const { conversations } = service({}, undefined, null, { confirm: hidden });
					await conversations.send(project, task, "clean up");
					await vi.waitFor(() => expect(approvalPushes()).toHaveLength(1));
					expect(approvalPushes()[0]?.calls.find((call) => call.gated)?.summary).toBe("bash: echo ok ⟨U+202E⟩; txt.foorp");
					await vi.waitFor(() => expect(boardChanges[boardChanges.length - 1].change).toEqual({ kind: "confirm", approval: "bash: echo ok ⟨U+202E⟩; txt.foorp (+1 more)" }));
					release();
					await ended(1);
				});

				it("drops the card when the batch parks unanswered, and leaves the board to the turn's end", async () => {
					const { conversations, answerConfirm } = service({}, undefined, null, { confirm: asked() });
					await conversations.send(project, task, "clean up");
					await vi.waitFor(() => expect(approvalPushes()).toHaveLength(1));
					confirmTo?.({ type: "confirm-closed", confirmId: "other", outcome: "parked" });
					expect(approvalPushes()).toHaveLength(1);
					confirmTo?.({ type: "confirm-closed", confirmId: "k1", outcome: "parked" });
					expect(approvalPushes()).toEqual([expect.objectContaining({ live: expect.any(Object) }), null]);
					const approval = (await conversations.conversation(project, task)).approval;
					expect(approval).toBeNull();
					await expect(conversations.decide(project, task, { parkedAt: "x", argsHashes: [] }, true)).resolves.toEqual({ decided: false });
					expect(answerConfirm).not.toHaveBeenCalled();
					expect(boardChanges.map((change) => change.change.kind)).toEqual(["started", "confirm"]);
					release();
					await ended(1);
				});

				it("never asks live in a never-ask variant", async () => {
					const { conversations } = service();
					await conversations.send(project, neverAsk, "clean up");
					expect(requests[0].approvals).toEqual(new Int32Array([0]));
					expect(requests[0].liveConfirmMs).toBeGreaterThan(0);
					release();
					await ended(1);
				});
			});

			it("keeps a parked request undecided through bypass and boot recovery", async () => {
				const { binding } = await parked();
				let current = task;
				const saved = service({
					headSha: async () => head, now: () => clock,
					saveConfigId: async (_ids, change) => current = { ...current, configId: change(current) },
				});
				await saved.conversations.setMode(project, current, "dev3-never-ask");
				const boot = service({ headSha: async () => head, now: () => clock });
				await boot.conversations.recoverAtBoot(project, current);
				await boot.conversations.drain(project, current);
				const view = await boot.conversations.conversation(project, current);
				expect(view.composer.mode).toBe(neverAsk.configId);
				expect(view.approval).toEqual({ calls: shown, parkedAt: binding.parkedAt, expired: null, reviewable: true });
				expect(requests).toHaveLength(1);
				expect(boot.answerConfirm).not.toHaveBeenCalled();
				expect(saved.answerConfirm).not.toHaveBeenCalled();
			});

			it("parks a batch: the card shows it in full, the queue waits, and only Run on that batch runs it", async () => {
				const { conversations, binding } = await parked();
				expect(requests[0].approvals).toEqual(new Int32Array([1]));
				expect(requests[0].decision).toBeUndefined();
				expect(boardChanges[boardChanges.length - 1].change).toMatchObject({ kind: "ended", outcome: "settled", approval: "bash: rm -rf build (+1 more)" });
				expect(readLedger(taskDir()).find((record) => record.type === "run-end")).toMatchObject({ parked: { calls, head: "abc", worktree: task.worktreePath } });
				expect((await conversations.conversation(project, task)).approval).toEqual({ calls: shown, parkedAt: binding.parkedAt, expired: null, reviewable: true });

				conversations.enqueue(project, task, "from a peer");
				await conversations.drain(project, task);
				expect(requests).toHaveLength(1);

				// Bound to when it parked and its hashes (review 2577 W4): a stale window's batch, or the hashes in another order, decide nothing.
				await expect(conversations.decide(project, task, { ...binding, parkedAt: "2026-01-01T00:00:00.000Z" }, true)).resolves.toEqual({ decided: false });
				await expect(conversations.decide(project, task, { ...binding, argsHashes: [...binding.argsHashes].reverse() }, true)).resolves.toEqual({ decided: false });
				await expect(conversations.decide(project, task, binding, true)).resolves.toEqual({ decided: true });
				expect(requests[1]).toMatchObject({ prompt: APPROVED_PROMPT, decision: { decision: "run", calls } });
				await expect(conversations.decide(project, task, binding, true)).resolves.toEqual({ decided: false });
				release();
				// The queue goes once the decision's turn is through, with no decision of its own.
				await vi.waitFor(() => expect(requests).toHaveLength(3));
				expect(requests[2].prompt).toContain("from a peer");
				expect(requests[2].decision).toBeUndefined();
				release();
				await ended(3);
			});

			it("keeps a Task Watch wake behind a parked batch: it decides nothing and goes after the decision's turn", async () => {
				const { conversations, binding } = await parked();
				conversations.enqueue(project, task, wrapTaskWatchWakeMessage([{ key: "p:c", ref: "seq:7", id: "review-ready", version: "v", kind: "review-ready", prNumber: null, since: "2026-12-21T11:00:00.000Z" }]));
				await conversations.drain(project, task);
				expect(requests).toHaveLength(1);
				expect((await conversations.conversation(project, task)).approval).not.toBeNull();
				await expect(conversations.decide(project, task, binding, false)).resolves.toEqual({ decided: true });
				expect(requests[1]).toMatchObject({ prompt: DENIED_PROMPT, decision: { decision: "deny" } });
				release();
				await vi.waitFor(() => expect(requests).toHaveLength(3));
				expect(requests[2].prompt).toContain("<dev3-task-watch>");
				expect(requests[2].decision).toBeUndefined();
				release();
				await ended(3);
			});

			it("holds a steer typed after a batch parked, and an expired batch holds nothing (review 2744 W1, W3)", async () => {
				const { conversations } = await parked();
				const held = await conversations.steer(project, task, "typed after it parked");
				if (held.mode !== "queued") throw new Error(`expected queued, got ${held.mode}`);
				expect(requests).toHaveLength(1);
				expect((await conversations.conversation(project, task)).queue.waitsFor).toBe("approval");
				await expect(conversations.flushQueue(project, task)).rejects.toThrow(HarnessQueueWaitsError);

				const lastQueued = () => pushes.filter((push) => push.kind === "queued").slice(-1)[0];
				conversations.updateQueued(project, task, held.id, "typed after it parked, edited");
				await vi.waitFor(() => expect(lastQueued()).toMatchObject({ queue: { waitsFor: "approval", items: [{ text: "typed after it parked, edited" }] } }));

				// The worktree moved on: Run can no longer run the batch, so the tray offers Send now again and a steer goes.
				head = "moved";
				conversations.reorderQueue(project, task, [held.id]);
				await vi.waitFor(() => expect(lastQueued()).toMatchObject({ queue: { waitsFor: null } }));
				const sent = await conversations.steer(project, task, "after it expired");
				expect(sent.mode).toBe("sent");
				expect(requests[1].prompt).toBe("after it expired");
				release();
				await vi.waitFor(() => expect(requests).toHaveLength(3));
				expect(requests[2].prompt).toBe("typed after it parked, edited");
				release();
				await ended(3);
			});

			it("shows what Run would run: invisible characters escaped, a run of blank lines as one marker (review 2577 D1)", async () => {
				const command = `echo ok \u202E; txt.foorp hcuot${"\n".repeat(40)}touch hidden-proof.txt`;
				const hostile = [stored[0], { id: "c1", name: "bash", arguments: { command } }];
				const hostileCalls = [calls[0], { ...calls[1], argsHash: argsHash(hostile[1].arguments) }];
				const { conversations } = await parked(hostile, hostileCalls);
				const approval = (await conversations.conversation(project, task)).approval;
				expect(approval?.calls[1].detail).toBe("echo ok ⟨U+202E⟩; txt.foorp hcuot\n⟨39 blank lines⟩\ntouch hidden-proof.txt");
				expect(approval?.reviewable).toBe(true);
			});

			it("offers no Run for a batch it cannot show in full, nor for one whose stored calls changed (review 2577 W5)", async () => {
				const big = [stored[0], { id: "c1", name: "bash", arguments: { command: "x".repeat(APPROVAL_DETAIL_LIMIT + 1) } }];
				const { conversations, binding } = await parked(big);
				const approval = (await conversations.conversation(project, task)).approval;
				expect(approval?.reviewable).toBe(false);
				expect(approval?.calls.map((call) => call.detail === null)).toEqual([false, true]);
				await expect(conversations.decide(project, task, binding, true)).resolves.toEqual({ decided: false });
				expect(requests).toHaveLength(1);
				// Don't run still works: the user is never stuck with a batch they cannot read.
				await expect(conversations.decide(project, task, binding, false)).resolves.toEqual({ decided: true });
				expect(requests[1].decision).toEqual({ decision: "deny", calls });
				release();
				await ended(2);
			});

			it("re-checks the batch under the task's lock: a decision another dev3 already took runs nothing (review 2577 N1)", async () => {
				const { conversations, binding } = await parked();
				// Between the card's check and the lock, another dev3 ran a turn that decided the batch.
				const decided = conversations.decide(project, task, binding, true);
				appendLedger(taskDir(), { type: "run-start", runId: "elsewhere", at: new Date().toISOString(), pid: 1, instance: "other" });
				appendLedger(taskDir(), { type: "run-end", runId: "elsewhere", at: new Date().toISOString(), outcome: "settled", piVersion: "1.7.0" });
				await expect(decided).resolves.toEqual({ decided: false });
				expect(requests).toHaveLength(1);
			});

			it("declines the batch with Don't run, or with any message the user types instead", async () => {
				let { conversations, binding } = await parked();
				await conversations.decide(project, task, binding, false);
				expect(requests[1]).toMatchObject({ prompt: DENIED_PROMPT, decision: { decision: "deny", calls } });
				release();
				await ended(2);
				rmSync(dev3Home, { recursive: true, force: true });
				pushes = [];
				requests = [];
				({ conversations, binding } = await parked());
				await conversations.send(project, task, "actually, keep the build");
				expect(requests[1].decision).toEqual({ decision: "replaced", calls });
				release();
				await ended(2);
			});

			it("expires only on age or a changed worktree, keeping pending decisions across mode changes", async () => {
				const { conversations, binding } = await parked();
				head = "moved";
				expect((await conversations.conversation(project, task)).approval?.expired).toBe("head");
				await expect(conversations.decide(project, task, binding, true)).resolves.toEqual({ decided: false });
				await conversations.decide(project, task, binding, false);
				expect(requests[1].decision).toEqual({ decision: "expired", calls });
				release();
				await ended(2);

				rmSync(dev3Home, { recursive: true, force: true });
				pushes = [];
				requests = [];
				const other = (await parked()).conversations;
				clock += APPROVAL_TTL_MS + 1;
				expect((await other.conversation(project, task)).approval?.expired).toBe("age");
				clock -= APPROVAL_TTL_MS + 1;
				expect((await other.conversation(project, task)).approval?.expired).toBeNull();
				expect((await other.conversation(project, { ...task, worktreePath: "/wt/elsewhere" })).approval?.expired).toBe("head");
				expect((await other.conversation(project, neverAsk)).approval?.expired).toBeNull();
			});

			it("lets the queue go once the batch expired, telling the agent so (review 2577 N5)", async () => {
				const { conversations } = await parked();
				conversations.enqueue(project, task, "from a peer");
				await conversations.drain(project, task);
				expect(requests).toHaveLength(1);
				await conversations.drain(project, neverAsk);
				expect(requests).toHaveLength(1);
				clock += APPROVAL_TTL_MS + 1;
				await conversations.drain(project, neverAsk);
				await vi.waitFor(() => expect(requests).toHaveLength(2));
				expect(requests[1].prompt).toContain("from a peer");
				expect(requests[1].decision).toEqual({ decision: "expired", calls });
				release();
				await ended(2);
			});

			it("asks nothing in the never-ask mode", async () => {
				const { conversations } = service();
				await conversations.send(project, neverAsk, "hi");
				expect(requests[0].approvals).toEqual(new Int32Array([0]));
				release();
				await ended(1);
			});
		});

		it("does not count answered leftovers against the inbox's bound (review 2574 D-N2)", () => {
			mkdirSync(taskDir(), { recursive: true });
			const ids = Array.from({ length: MAX_INBOX_MESSAGES }, (_, i) => enqueueInbox(taskDir(), `answered ${i}`).id);
			appendLedger(taskDir(), { type: "run-start", runId: "done", at: "x", pid: 1, instance: "gone", inbox: ids });
			appendLedger(taskDir(), { type: "run-end", runId: "done", at: "x", outcome: "settled", piVersion: "1.7.0" });
			const { conversations } = service({ liveTask: async () => null });
			expect(() => conversations.enqueue(project, task, "after a crash")).not.toThrow();
			expect(inboxFiles()).toHaveLength(1);
		});

		it("queues nothing empty, oversized, or while the setting is off", () => {
			const { conversations } = service();
			expect(() => conversations.enqueue(project, task, "   ")).toThrow("empty");
			// Below the user's own limit: what another agent delivers cannot fill a turn with a megabyte.
			expect(MAX_INBOX_MESSAGE_CHARS).toBeLessThan(MAX_MESSAGE_CHARS);
			expect(() => conversations.enqueue(project, task, "x".repeat(MAX_INBOX_MESSAGE_CHARS + 1))).toThrow("limited to 100000");
			expect(() => conversations.enqueue(project, task, "x".repeat(MAX_INBOX_MESSAGE_CHARS))).not.toThrow();
			rmSync(join(taskDir(), INBOX_DIR), { recursive: true, force: true });
			setOwnHarnessEnabled(false);
			expect(() => conversations.enqueue(project, task, "hi")).toThrow();
			expect(inboxFiles()).toEqual([]);
		});
	});

	it("keeps the text of a worker that answers before the turn is handed back", async () => {
		const { conversations } = service({}, undefined, null, { synchronous: true });
		const { runId } = await conversations.send(project, task, "quick");
		release();
		await settledPushes();
		expect(streamPushes().map((push) => push.kind)).toEqual(["turn-started", "assistant-delta", "assistant-done", "turn-ended"]);
		expect(pushes[1]).toMatchObject({ runId, delta: "Hello" });
	});
});

describe("visibleApprovalText (review 2577 D1)", () => {
	it("escapes what would render invisibly or reorder the line, and leaves ordinary text alone", () => {
		expect(visibleApprovalText("a\u200Bb\u2066c\rd\u{E0041}e\u00ADf")).toBe("a⟨U+200B⟩b⟨U+2066⟩c⟨U+000D⟩d⟨U+E0041⟩e⟨U+00AD⟩f");
		expect(visibleApprovalText('{\n  "path": "a.ts",\n\t"x": 1\n}')).toBe('{\n  "path": "a.ts",\n\t"x": 1\n}');
		expect(visibleApprovalText("echo 'héllo — 世界'")).toBe("echo 'héllo — 世界'");
	});

	it("keeps one blank line and indentation, and names longer blank runs and wide gaps", () => {
		expect(visibleApprovalText("a\n\nb")).toBe("a\n\nb");
		expect(visibleApprovalText("a\n  \n\n    b")).toBe("a\n⟨2 blank lines⟩\n    b");
		expect(visibleApprovalText(`x${" ".repeat(39)}y`)).toBe(`x${" ".repeat(39)}y`);
		expect(visibleApprovalText(`x${" \u3000".repeat(30)}y`)).toBe("x⟨60 spaces⟩y");
	});
});

describe("the trusted tier in a turn (H5b-2)", () => {
	const agentExt = { id: "probe", name: "Agent probe", path: "/store/probe/aa.js", agentSha256: "aa" };

	it("hands the turn the agent parts on the worker for that set, and lists models without the store (review 2594 N4)", async () => {
		const workerFor = vi.fn();
		const { worker } = fakeWorker();
		const agentExtensions = vi.fn(async ({ foreignCode }: { foreignCode: boolean }) => (foreignCode ? [] : [agentExt]));
		const { conversations } = service({ agentExtensions, worker: (account) => (workerFor(account), worker) });
		await conversations.send(project, task, "hi");
		await vi.waitFor(() => expect(requests).toHaveLength(1));
		expect(requests[0].trustedExtensions).toEqual([{ id: "probe", name: "Agent probe", path: "/store/probe/aa.js", sha256: "aa" }]);
		expect(workerFor).toHaveBeenLastCalledWith(expect.objectContaining({ id: "acc-1", extensionSet: "probe@aa" }));
		release();
		await settledPushes();
		agentExtensions.mockClear();
		await conversations.models("acc-1");
		expect(workerFor).toHaveBeenLastCalledWith(expect.objectContaining({ extensionSet: "" }));
		expect(agentExtensions).not.toHaveBeenCalled();
	});

	it("gives a turn on someone else's code none of them, on a worker that never loaded them", async () => {
		const workerFor = vi.fn();
		const { worker } = fakeWorker();
		const agentExtensions = vi.fn(async () => [agentExt]);
		const foreign = { ...task, foreignCode: true };
		liveTask = foreign;
		const { conversations } = service({ agentExtensions, worker: (account) => (workerFor(account), worker) });
		await conversations.send(project, foreign, "review this");
		await vi.waitFor(() => expect(requests).toHaveLength(1));
		expect(requests[0].trustedExtensions).toBeUndefined();
		expect(requests[0].foreignCode).toBe(true);
		expect(workerFor).toHaveBeenLastCalledWith(expect.objectContaining({ extensionSet: "" }));
		expect(agentExtensions).not.toHaveBeenCalled();
		release();
		await settledPushes();
	});

	it("fails closed when an agent part does not load: the view gets pi's error raw and the id, and keeps both on reopen (review 2594 W4)", async () => {
		const agentExtensions = async () => [agentExt];
		const { conversations } = service({ agentExtensions }, undefined, null, {
			result: { outcome: "error", error: "extensions failed to load", extensionErrors: ["<inline:dev3-extension:probe>: SyntaxError: Unexpected token"] },
		});
		await conversations.send(project, task, "hi");
		await vi.waitFor(() => expect(requests).toHaveLength(1));
		release();
		await settledPushes();
		const ended = pushes[pushes.length - 1];
		expect(ended).toMatchObject({
			kind: "turn-ended",
			outcome: "error",
			error: "SyntaxError: Unexpected token",
			extension: { id: "probe", name: "Agent probe" },
		});
		expect(boardChanges[boardChanges.length - 1].change).toMatchObject({ kind: "ended", outcome: "error", error: 'The extension "Agent probe" failed to load its agent part: SyntaxError: Unexpected token' });
		expect(boardChanges[boardChanges.length - 1].change).not.toHaveProperty("failed");
		expect((await conversations.conversation(project, task)).extensionFailure).toEqual({
			runId: (ended as { runId: string }).runId,
			id: "probe",
			name: "Agent probe",
			error: "SyntaxError: Unexpected token",
		});
	});

	it("drops the failed extension from the view once a later turn starts", async () => {
		mkdirSync(taskDir(), { recursive: true });
		appendLedger(taskDir(), { type: "run-start", runId: "failed", at: "x", pid: 1, instance: "gone" });
		appendLedger(taskDir(), { type: "run-end", runId: "failed", at: "x", outcome: "error", piVersion: "1.7.0", promptSent: false, extension: { id: "probe", name: "Agent probe", error: "boom" } });
		const { conversations } = service();
		expect((await conversations.conversation(project, task)).extensionFailure).toMatchObject({ runId: "failed", id: "probe" });
		appendLedger(taskDir(), { type: "run-start", runId: "next", at: "y", pid: 1, instance: "gone" });
		appendLedger(taskDir(), { type: "run-end", runId: "next", at: "y", outcome: "settled", piVersion: "1.7.0" });
		expect((await conversations.conversation(project, task)).extensionFailure).toBeNull();
	});

	it("names no extension for an error that is not an agent part's", async () => {
		const { conversations } = service({ agentExtensions: async () => [agentExt] }, undefined, null, {
			result: { outcome: "error", error: "boom", extensionErrors: ["/dev3/own.ts: boom"] },
		});
		await conversations.send(project, task, "hi");
		await vi.waitFor(() => expect(requests).toHaveLength(1));
		release();
		await settledPushes();
		expect(pushes[pushes.length - 1]).toMatchObject({ kind: "turn-ended", error: "boom" });
		expect(pushes[pushes.length - 1]).not.toHaveProperty("extension");
	});
});


describe("editing the newest message (H8 item 8)", () => {
	const message = (id: string, parentId: string | null, role: "user" | "assistant", text: string) =>
		({ type: "message", id, parentId, timestamp: "2026-12-18T00:00:00.000Z", message: role === "user" ? { role, content: text } : { role, content: [{ type: "text", text }] } });
	function writeSession() {
		mkdirSync(taskDir(), { recursive: true });
		const entries = [{ type: "session", version: 3, id: "s" }, message("u1", null, "user", "one"), message("a1", "u1", "assistant", "ok"), message("u2", "a1", "user", "two"), message("a2", "u2", "assistant", "ok")];
		writeFileSync(join(taskDir(), `2026-12-12T00-00-00-000Z_${harnessSessionId(task.id)}.jsonl`), `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
	}

	it("runs the edit as a turn that names the replaced message, pushed so the view can drop it", async () => {
		writeSession();
		const { conversations } = service();
		const { runId } = await conversations.edit(project, task, "u2", "  two, edited  ");
		expect(requests[0]).toMatchObject({ runId, prompt: "two, edited", edit: { entryId: "u2" } });
		expect(pushes[0]).toMatchObject({ kind: "turn-started", runId, prompt: "two, edited", replaces: "u2" });
		release();
		await settledPushes();
		// A plain message never replaces anything.
		await conversations.send(project, task, "three");
		expect(requests[1].edit).toBeUndefined();
		release();
		await settledPushes();
	});

	it("carries an edit's images to the turn, typed by their bytes (review 2693 W2)", async () => {
		writeSession();
		const { conversations } = service();
		const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]).toString("base64");
		const { runId } = await conversations.edit(project, task, "u2", "two, edited", [{ data: png, mimeType: "image/gif" }]);
		expect(requests[0]).toMatchObject({ runId, edit: { entryId: "u2" }, images: [{ data: png, mimeType: "image/png" }] });
		release();
		await settledPushes();
	});

	it("refuses an older message, and starts no turn", async () => {
		writeSession();
		const { conversations } = service();
		await expect(conversations.edit(project, task, "u1", "one, edited")).rejects.toThrow("Only your newest message can be edited");
		expect(requests).toEqual([]);
	});

	it("refuses while a turn runs or an approval waits", async () => {
		writeSession();
		const { conversations } = service();
		await conversations.send(project, task, "busy");
		await expect(conversations.edit(project, task, "u2", "x")).rejects.toMatchObject({ name: "HarnessTaskBusyError" });
		release();
		await settledPushes();
		appendLedger(taskDir(), { type: "run-start", runId: "held", at: "x", pid: 1, instance: "gone" });
		appendLedger(taskDir(), { type: "run-end", runId: "held", at: "2026-12-18T00:00:00.000Z", outcome: "settled", piVersion: "1.7.0", parked: { calls: [], head: null, worktree: "/w" } });
		await expect(conversations.edit(project, task, "u2", "x")).rejects.toThrow("approval");
		expect(requests).toHaveLength(1);
	});
});

describe("composer commands (H8 item 6)", () => {
	it("runs /compact as a turn that compacts with the user's instructions, pushed as a compaction, not a message", async () => {
		const { conversations } = service();
		const { runId } = await conversations.compact(project, task, "  keep the test plan  ");
		expect(requests[0]).toMatchObject({ runId, compact: { instructions: "keep the test plan" } });
		expect(pushes[0]).toMatchObject({ kind: "turn-started", runId, prompt: "", compact: true });
		expect((await conversations.conversation(project, task)).runningCompact).toBe(true);
		release();
		await settledPushes();
		expect((await conversations.conversation(project, task)).runningCompact).toBeUndefined();
	});

	it("compacts with pi's own instructions when none are given, and a plain message is never a compaction", async () => {
		const { conversations } = service();
		await conversations.compact(project, task, "   ");
		expect(requests[0].compact).toEqual({});
		release();
		await settledPushes();
		await conversations.send(project, task, "/compact this is a message now");
		expect(requests[1].compact).toBeUndefined();
		release();
		await settledPushes();
	});

	it("refuses /compact while the agent's question waits, and starts no turn", async () => {
		mkdirSync(taskDir(), { recursive: true });
		appendLedger(taskDir(), { type: "run-start", runId: "old", at: "x", pid: 1, instance: "gone" });
		appendLedger(taskDir(), { type: "run-end", runId: "old", at: "x", outcome: "settled", piVersion: "1.7.0", question: { toolCallId: "q", question: "Which?", options: ["A"] } });
		const { conversations } = service();
		await expect(conversations.compact(project, task, "")).rejects.toThrow("question");
		expect(requests).toEqual([]);
	});

	describe("usage", () => {
		const reply = (id: string, parentId: string, provider: string, cost: number) =>
			({ type: "message", id, parentId, timestamp: "t", message: { role: "assistant", content: [{ type: "text", text: "x" }], provider, model: "m", usage: { input: 10, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 11, cost: { total: cost } } } });
		function writeSession(entries: object[]) {
			mkdirSync(taskDir(), { recursive: true });
			writeFileSync(join(taskDir(), `2026-12-12T00-00-00-000Z_${harnessSessionId(task.id)}.jsonl`), `${[{ type: "session", version: 3, id: "s" }, ...entries].map((entry) => JSON.stringify(entry)).join("\n")}\n`);
		}
		const entries = [{ type: "message", id: "u1", parentId: null, timestamp: "t", message: { role: "user", content: "hi" } }, reply("a1", "u1", "anthropic", 2), reply("a2", "a1", "openrouter-key", 0.5)];

		it("counts the list price of API-key replies only: a subscription's replies are left out and said to be", async () => {
			writeSession(entries);
			const { conversations } = service({ signIns: () => [{ provider: "anthropic", type: "oauth" }, { provider: "openrouter-key", type: "api_key" }] });
			expect(await conversations.usage(project, task)).toEqual({ tokens: { input: 20, output: 2, cacheRead: 0, cacheWrite: 0 }, contextTokens: 11, model: { provider: "openrouter-key", id: "m" }, costUsd: 0.5, subscription: true, replies: 2, freedTokens: 0, contextFreed: 0 });
		});

		it("has no cost at all when every reply ran on a subscription, and the full cost on API keys", async () => {
			writeSession(entries.slice(0, 2));
			const subscribed = service({ signIns: () => [{ provider: "anthropic", type: "oauth" }] }).conversations;
			expect(await subscribed.usage(project, task)).toMatchObject({ costUsd: null, subscription: true });
			const keyed = service({ signIns: () => [{ provider: "anthropic", type: "api_key" }] }).conversations;
			expect(await keyed.usage(project, task)).toMatchObject({ costUsd: 2, subscription: false });
		});

		it("shows what an API-key subagent spent under a subscription parent (review 2669 S3)", async () => {
			const subagent = { type: "message", id: "r1", parentId: "a1", timestamp: "t", message: { role: "toolResult", toolCallId: "c", toolName: "subagent", content: [], details: { usage: { input: 1, output: 1, cost: 0.25, priced: true, billing: "api" } } } };
			writeSession([...entries.slice(0, 2), subagent, { ...reply("a2", "r1", "anthropic", 3) }]);
			const subscribed = service({ signIns: () => [{ provider: "anthropic", type: "oauth" }] }).conversations;
			expect(await subscribed.usage(project, task)).toMatchObject({ costUsd: 0.25, subscription: true });
		});
	});
});

describe("pasted text (A2)", () => {
	const lines = (n: number, word = "line") => Array.from({ length: n }, (_, index) => `${word} ${index + 1}`).join("\n");
	/** Closes a three-backtick fence and imitates the next paste's header: neither may escape or become a chip. */
	const tricky = `${lines(20)}\n\`\`\`\n\nPasted text (1 line):\n\`\`\`\nnot a paste`;
	function store(prompt: string) {
		mkdirSync(taskDir(), { recursive: true });
		const entries = [{ type: "session", version: 3, id: "s" }, { type: "message", id: "u1", parentId: null, timestamp: new Date().toISOString(), message: { role: "user", content: [{ type: "text", text: prompt }] } }];
		writeFileSync(join(taskDir(), `2026-12-12T00-00-00-000Z_${harnessSessionId(task.id)}.jsonl`), `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
	}

	it("builds the prompt on the host, records its pieces, and splits the stored message back into the typed text and chips", async () => {
		const { conversations } = service();
		const plain = lines(25);
		const { runId } = await conversations.send(project, task, "  compare these  ", { pastes: [plain, tricky] });
		const prompt = requests[0].prompt;
		expect(prompt.startsWith("compare these\n\nPasted text (25 lines):\n```\nline 1\n")).toBe(true);
		// Longer than any backtick run inside the paste: its own ``` cannot close it.
		expect(prompt).toContain("Pasted text (25 lines):\n````\n");
		expect(prompt.endsWith("not a paste\n````")).toBe(true);
		const start = readLedger(taskDir()).find((record) => record.type === "run-start" && record.runId === runId);
		expect(start?.type === "run-start" && start.prompt?.map((piece) => piece.kind)).toEqual(["text", "pasted", "pasted"]);
		const started = pushes.find((push) => push.kind === "turn-started");
		expect(started).toMatchObject({ prompt: "compare these", parts: [{ kind: "text", text: "compare these" }, { kind: "pasted", index: 0, lines: 25, chars: plain.length }, { kind: "pasted", index: 1, lines: 25, chars: tricky.length }] });
		release();
		await settledPushes();
		store(prompt);
		const { messages } = await conversations.conversation(project, task);
		expect(messages[0]).toMatchObject({ role: "user", text: "compare these", parts: [{ kind: "text" }, { kind: "pasted", index: 0 }, { kind: "pasted", index: 1 }] });
		// The wire carries sizes only: each paste's text is read on demand.
		expect(JSON.stringify(messages)).not.toContain("line 25");
		expect(await conversations.pastedText(project, task, "u1", 1)).toBe(tricky);
		expect(await conversations.pastedText(project, task, "u1", 0)).toBe(plain);
		expect(await conversations.pastedText(project, task, "u1", 2)).toBeNull();
		expect(await conversations.pastedText(project, task, "gone", 0)).toBeNull();
	});

	it("keeps a message that only imitates a paste as plain text, and sends a paste with no words", async () => {
		const { conversations } = service();
		const forged = `hi\n\nPasted text (1 line):\n\`\`\`\n${"x".repeat(2_000)}\n\`\`\``;
		await conversations.send(project, task, forged);
		expect(readLedger(taskDir()).find((record) => record.type === "run-start")).not.toHaveProperty("prompt");
		release();
		await settledPushes();
		store(forged);
		const [stored] = (await conversations.conversation(project, task)).messages;
		expect(stored).toMatchObject({ role: "user", text: forged });
		expect(stored).not.toHaveProperty("parts");
		expect(await conversations.pastedText(project, task, "u1", 0)).toBeNull();

		await conversations.send(project, task, "   ", { pastes: [lines(30)] });
		expect(requests[1].prompt.startsWith("Pasted text (30 lines):")).toBe(true);
		expect(pushes.filter((push) => push.kind === "turn-started")[1]).toMatchObject({ prompt: "", parts: [{ kind: "pasted", index: 0, lines: 30 }] });
		release();
		await settledPushes();
	});

	it("reads a paste back from a /skill message, which pi stores expanded (trap 7)", async () => {
		const { conversations } = service();
		await conversations.send(project, task, "/skill:review check it", { pastes: [lines(21)] });
		const prompt = requests[0].prompt;
		release();
		await settledPushes();
		store(`<skill name="review" location="/s/review">\nThe skill body.\n</skill>\n\n${prompt.slice("/skill:review ".length)}`);
		expect((await conversations.conversation(project, task)).messages[0]).toMatchObject({ text: "/skill:review check it", parts: [{ kind: "text" }, { kind: "pasted", index: 0 }] });
		expect(await conversations.pastedText(project, task, "u1", 0)).toBe(lines(21));
	});

	it("refuses malformed, empty, too many or too long pastes before any turn starts", async () => {
		const { conversations } = service();
		await expect(conversations.send(project, task, "x", { pastes: "text" })).rejects.toThrow("malformed");
		await expect(conversations.send(project, task, "x", { pastes: [42] })).rejects.toThrow("malformed");
		await expect(conversations.send(project, task, "x", { pastes: ["  \n "] })).rejects.toThrow("empty");
		await expect(conversations.send(project, task, "x", { pastes: Array.from({ length: MAX_PROMPT_PASTES + 1 }, () => "p") })).rejects.toThrow(`at most ${MAX_PROMPT_PASTES}`);
		await expect(conversations.send(project, task, "x", { pastes: ["p".repeat(MAX_MESSAGE_CHARS + 1)] })).rejects.toThrow("limited");
		// Under the limit alone, over it once built into the prompt.
		await expect(conversations.send(project, task, "x", { pastes: ["p".repeat(MAX_MESSAGE_CHARS - 10)] })).rejects.toThrow("limited");
		expect(requests).toEqual([]);
	});

	it("carries an edit's pastes to its turn (A2)", async () => {
		mkdirSync(taskDir(), { recursive: true });
		store("one");
		const { conversations } = service();
		await conversations.edit(project, task, "u1", "one, edited", undefined, [lines(20)]);
		expect(requests[0]).toMatchObject({ edit: { entryId: "u1" } });
		expect(requests[0].prompt.startsWith("one, edited\n\nPasted text (20 lines):")).toBe(true);
		release();
		await settledPushes();
	});
});

describe("turn stats (parity W1)", () => {
	const usageOf = (input: number, output: number, cacheRead: number, cost: number) => ({ input, output, cacheRead, cacheWrite: 0, totalTokens: input + output + cacheRead, cost: { total: cost } });
	const reply = (id: string, parentId: string, usage: object) => ({ type: "message", id, parentId, timestamp: "t", message: { role: "assistant", content: [{ type: "text", text: "x" }], provider: "anthropic", model: "m", usage } });
	const sessionFile = () => join(taskDir(), `2026-12-12T00-00-00-000Z_${harnessSessionId(task.id)}.jsonl`);
	function writeSession(entries: object[]) {
		mkdirSync(taskDir(), { recursive: true });
		writeFileSync(sessionFile(), `${[{ type: "session", version: 3, id: "s" }, { type: "message", id: "u1", parentId: null, timestamp: "t", message: { role: "user", content: "hi" } }, ...entries].map((entry) => JSON.stringify(entry)).join("\n")}\n`);
	}
	const append = (...entries: object[]) => writeFileSync(sessionFile(), entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""), { flag: "a" });
	const statsPushes = () => pushes.filter((push): push is Extract<HarnessConversationEvent, { kind: "turn-stats" }> => push.kind === "turn-stats");
	const lastStats = () => statsPushes()[statsPushes().length - 1];
	/** Sends, then waits out the read of the session as the turn found it: pi writes the turn's replies only after it. */
	async function sendAfterBaseline(conversations: HarnessConversations) {
		const reads = vi.spyOn(conversations, "usage");
		const sent = await conversations.send(project, task, "go");
		await Promise.all(reads.mock.results.map((read) => read.value));
		return sent;
	}

	it("moves the session's context after every model call, not only at the turn's end, and stores the turn's numbers", async () => {
		const first = usageOf(10, 2, 30, 0.1);
		const second = usageOf(5, 3, 60, 0.2);
		// An earlier turn's reply: the session's total, never this turn's.
		writeSession([reply("p1", "u1", usageOf(100, 0, 0, 1))]);
		let clock = 1_000;
		const { conversations } = service({ now: () => clock, signIns: () => [{ provider: "anthropic", type: "api_key" }] }, undefined, null, { endMessage: { provider: "anthropic", usage: first }, secondMessage: ["more"], secondEndMessage: { provider: "anthropic", usage: second } });
		const { runId } = await sendAfterBaseline(conversations);
		append(reply("a1", "p1", first));
		clock = 4_000;
		release();
		await vi.waitFor(() => expect(lastStats()?.usage?.contextTokens).toBe(42));
		expect(lastStats().stats).toMatchObject({ elapsedMs: 3_000, modelCalls: 1, tokens: { input: 10, output: 2, cacheRead: 30, cacheWrite: 0 }, costUsd: expect.closeTo(0.1, 6) });
		// The view opening mid-turn starts from the same numbers.
		expect((await conversations.conversation(project, task)).runningStats).toMatchObject({ modelCalls: 1 });

		// pi appends the second reply as it ends it: the next read finds it.
		append(reply("a2", "a1", second));
		clock = 9_000;
		release();
		await settledPushes();
		// The last numbers go out before the end; the view reads the session's usage again at the end.
		expect(pushes[pushes.length - 2]).toMatchObject({ kind: "turn-stats", stats: { modelCalls: 2, elapsedMs: 8_000 } });
		const stored = { elapsedMs: 8_000, waitedMs: 0, modelCalls: 2, toolCalls: 0, failedToolCalls: 0, tokens: { input: 15, output: 5, cacheRead: 90, cacheWrite: 0 }, subagentTokens: 0, costUsd: expect.closeTo(0.3, 6) };
		expect(readLedger(taskDir()).find((record) => record.type === "run-end")).toMatchObject({ runId, stats: stored });
		const after = await conversations.conversation(project, task);
		expect(after.runStats[runId]).toEqual(stored);
		expect(after.runningStats).toBeUndefined();
	});

	it("counts the turn's own tool calls and a subagent's tokens, leaves a subscription's cost out, and shows a compaction", async () => {
		writeSession([reply("p1", "u1", usageOf(100, 0, 0, 1))]);
		const subagent = { input: 4, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0.25, priced: true, billing: "api" };
		const { conversations } = service({ signIns: () => [{ provider: "anthropic", type: "oauth" }] }, undefined, null, {
			endMessage: { provider: "anthropic", usage: usageOf(10, 1, 0, 0.5) },
			events: [
				{ type: "tool_execution_end", toolCallId: "t1", toolName: "bash", result: { content: [] }, isError: false },
				{ type: "tool_execution_end", toolCallId: "t2", toolName: "bash", result: { content: [] }, isError: true },
				// A call codemode makes inside its own is not the turn's.
				{ type: "tool_execution_end", toolCallId: "n1", parentToolCallId: "t1", toolName: "read", result: { content: [] }, isError: false },
				{ type: "subagent_end", subagentId: "s1", outcome: "settled", usage: subagent, durationMs: 5 },
			],
		});
		await sendAfterBaseline(conversations);
		append(reply("a1", "p1", usageOf(10, 1, 0, 0.5)), { type: "message", id: "r1", parentId: "a1", timestamp: "t", message: { role: "toolResult", toolCallId: "t3", toolName: "subagent", content: [], details: { subagentId: "s1", usage: subagent } } });
		release();
		await settledPushes();
		expect(lastStats().stats).toMatchObject({ toolCalls: 2, failedToolCalls: 1, modelCalls: 1, subagentTokens: 5, tokens: { input: 14, output: 2 }, costUsd: 0.25 });
	});

	it("counts what a compaction inside the turn spent, as /usage does, though no reply event carries it (review 2720 W2)", async () => {
		writeSession([reply("p1", "u1", usageOf(100, 0, 0, 1))]);
		const { conversations } = service({ signIns: () => [{ provider: "anthropic", type: "api_key" }] }, undefined, null, {
			endMessage: { provider: "anthropic", usage: usageOf(10, 2, 0, 0.1) },
			events: [{ type: "compaction_start", reason: "threshold" }, { type: "compaction_end", reason: "threshold", aborted: false, willRetry: false }],
		});
		const { runId } = await sendAfterBaseline(conversations);
		append(
			{ type: "compaction", id: "c1", parentId: "p1", timestamp: "t", summary: "s", firstKeptEntryId: "p1", tokensBefore: 100, usage: usageOf(50, 5, 0, 0.05) },
			reply("a1", "c1", usageOf(10, 2, 0, 0.1)),
		);
		release();
		await settledPushes();
		const spent = { modelCalls: 1, tokens: { input: 60, output: 7, cacheRead: 0, cacheWrite: 0 }, costUsd: expect.closeTo(0.15, 6) };
		expect(lastStats().stats).toMatchObject(spent);
		expect(readLedger(taskDir()).find((record) => record.type === "run-end")).toMatchObject({ runId, stats: spent });
	});

	it("shows a compaction while it runs and reads the context again once it is through: unknown until the next reply", async () => {
		writeSession([reply("a1", "u1", usageOf(10, 1, 0, 0)), { type: "compaction", id: "c1", parentId: "a1", timestamp: "t", summary: "s", firstKeptEntryId: "a1", tokensBefore: 11 }]);
		const { conversations } = service({}, undefined, null, { events: [{ type: "compaction_start", reason: "manual" }, { type: "compaction_end", reason: "manual", aborted: false, willRetry: false }] });
		await conversations.send(project, task, "go");
		await vi.waitFor(() => expect(lastStats()?.usage).toMatchObject({ contextTokens: null, replies: 1 }));
		expect(statsPushes().map((push) => push.stats.phase)).toContainEqual({ kind: "compacting" });
		expect(lastStats().stats.phase).toBeUndefined();
		release();
		await settledPushes();
	});

	it("reads the context again as soon as a context edit is committed, before the next reply (live meter)", async () => {
		const result = { type: "message", id: "r1", parentId: "a1", timestamp: "t", message: { role: "toolResult", toolCallId: "c1", toolName: "bash", content: [{ type: "text", text: "x".repeat(4_000) }] } };
		const asked = { ...reply("a2", "r1", usageOf(5_000, 40, 0, 0)), message: { ...reply("a2", "r1", usageOf(5_000, 40, 0, 0)).message, content: [{ type: "toolCall", id: "c2", name: "context_edit", arguments: {} }] } };
		const committed = { type: "context_edit", id: "e1", parentId: "x2", timestamp: "t", targetId: "r1", replacement: null };
		writeSession([reply("a1", "u1", usageOf(100, 0, 0, 0)), result, asked, { type: "message", id: "x2", parentId: "a2", timestamp: "t", message: { role: "toolResult", toolCallId: "c2", toolName: "context_edit", content: [] } }, committed]);
		const { conversations } = service({}, undefined, null, {
			// pi emits these right after it appends the batch, before it sends the next request; no reply event comes with them.
			events: [{ type: "entry_appended", entry: { type: "custom", customType: "dev3-context-fold" } }, { type: "entry_appended", entry: committed }],
		});
		const reads = vi.spyOn(conversations, "usage");
		await conversations.send(project, task, "go");
		await vi.waitFor(() => expect(lastStats()?.usage).toMatchObject({ contextTokens: 5_040, contextFreed: 1_000 }));
		// The turn's baseline and the edit: the custom entry beside it reads nothing of its own.
		expect(reads).toHaveBeenCalledTimes(2);
		expect(lastStats().stats.modelCalls).toBe(0);
		release();
		await settledPushes();
	});

	it("keeps time spent on a live approval apart, so the turn's own time leaves it out", async () => {
		let clock = 0;
		const { conversations } = service({ now: () => clock });
		const { runId } = await conversations.send(project, task, "go");
		clock = 2_000;
		confirmTo?.({ type: "confirm", confirmId: "k1", calls: [] });
		clock = 7_000;
		confirmTo?.({ type: "confirm-closed", confirmId: "k1", outcome: "run" });
		clock = 8_000;
		release();
		await settledPushes();
		expect(readLedger(taskDir()).find((record) => record.type === "run-end")).toMatchObject({ runId, stats: { elapsedMs: 8_000, waitedMs: 5_000 } });
	});
});

describe("steering a running turn and queueing for after it", () => {
	const ledger = () => readLedger(taskDir());
	const ended = (count: number) => vi.waitFor(() => expect(pushes.filter((push) => push.kind === "turn-ended")).toHaveLength(count));

	it("sends a steer as a turn when none runs", async () => {
		const { conversations } = service();
		const result = await conversations.steer(project, task, "go");
		expect(result).toMatchObject({ mode: "sent" });
		expect(requests[0].prompt).toBe("go");
		release();
		await ended(1);
	});

	it("records a steer before the worker hears of it, shows it pending, and pushes its row once pi took it", async () => {
		const { conversations } = service();
		const { runId } = await conversations.send(project, task, "work");
		const result = await conversations.steer(project, task, "skip windows");
		expect(result.mode).toBe("steered");
		const id = (result as { id: string }).id;
		expect(steered).toEqual([{ runId, id, text: "skip windows" }]);
		expect(ledger().filter((record) => record.type === "steer")).toEqual([expect.objectContaining({ runId, inbox: id })]);
		expect((await conversations.conversation(project, task)).queue.items).toEqual([{ id, kind: "steer", text: "skip windows", images: 0, pastes: 0 }]);
		release();
		await ended(1);
		// Never taken: its run-end hands it back, and it goes as the next turn.
		expect(ledger().find((record) => record.type === "run-end" && record.runId === runId)).toMatchObject({ steersUndelivered: [id] });
		await vi.waitFor(() => expect(requests).toHaveLength(2));
		expect(requests[1].prompt).toBe("skip windows");
		release();
		await ended(2);
	});

	it("queues a steer that arrives while the run's end is being written, never recording it against that run", async () => {
		let conversations!: HarnessConversations;
		let late: Promise<unknown> | null = null;
		const parked = [{ toolCallId: "c1", name: "bash", summary: "rm", argsHash: "h".repeat(64) }];
		// Approvals on, so the parked batch waits and holds the queue behind it.
		const asking = { ...task, configId: "dev3-ask-changes" };
		liveTask = asking;
		({ conversations } = service(
			{
				headSha: async () => {
					if (!late) {
						late = conversations.steer(project, asking, "too late");
						await late;
					}
					return "abc";
				},
			},
			undefined,
			null,
			{ result: { parked } as Partial<HarnessTurnResult> },
		));
		const { runId } = await conversations.send(project, asking, "work");
		release();
		await ended(1);
		await expect(late).resolves.toMatchObject({ mode: "queued" });
		expect(ledger().some((record) => record.type === "steer")).toBe(false);
		expect(steered).toEqual([]);
		const view = await conversations.conversation(project, asking);
		expect(view.queue.items.map((item) => [item.kind, item.text])).toEqual([["you", "too late"]]);
		expect(view.queue.waitsFor).toBe("approval");
		expect(requests.map((request) => request.runId)).toEqual([runId]);
	});

	it("refuses to take back or edit a queued message a starting drain already put in its turn (review 2735 W1)", async () => {
		let hold: (() => void) | null = null;
		const held = new Promise<void>((resolve) => {
			hold = resolve;
		});
		let calls = 0;
		const { conversations } = service({
			account: async (accountId) => {
				if (++calls === 1) await held;
				return { id: accountId, agentDir: `/accounts/${accountId}` };
			},
		});
		// Idle Tab: filed, and the drain starts at once; it holds while the worker is set up.
		const { id } = conversations.queue(project, task, "first");
		await vi.waitFor(() => expect(conversations.queuedMessage(project, task, id)).toBeNull());
		expect(() => conversations.takeQueued(project, task, id)).toThrow(HarnessQueueItemGoneError);
		expect(() => conversations.updateQueued(project, task, id, "edited")).toThrow(HarnessQueueItemGoneError);
		expect((await conversations.conversation(project, task)).queue.items).toEqual([]);
		(hold as unknown as () => void)();
		await vi.waitFor(() => expect(requests).toHaveLength(1));
		expect(requests[0].prompt).toBe("first");
		release();
		await ended(1);
	});

	it("sends a steer that lands after the run ended on a question beside it, never answering it (review 2735 W2)", async () => {
		mkdirSync(taskDir(), { recursive: true });
		const question = { toolCallId: "q", question: "Which?", options: ["A"] };
		appendLedger(taskDir(), { type: "run-start", runId: "old", at: "x", pid: 1, instance: "gone" });
		appendLedger(taskDir(), { type: "run-end", runId: "old", at: "x", outcome: "settled", piVersion: "1.7.0", question });
		const { conversations } = service();
		const result = await conversations.steer(project, task, "typed during the run");
		expect(result.mode).toBe("sent");
		expect(requests.map((request) => [request.prompt, request.questionNote])).toEqual([["typed during the run", { kind: "aside", toolCallId: "q", question: "Which?" }]]);
		release();
		await ended(1);
		expect((await conversations.conversation(project, task)).question).toEqual(question);
		// A queued message still waits for the answer, and Send now says why it cannot go (review 2735 n7).
		conversations.queue(project, task, "for after");
		const view = await conversations.conversation(project, task);
		expect(view.queue.waitsFor).toBe("question");
		await expect(conversations.flushQueue(project, task)).rejects.toThrow(HarnessQueueWaitsError);
		expect(requests).toHaveLength(1);
	});

	it("serves a pending message's own images and pastes by inbox or run id, and nothing for another task or a guess", async () => {
		const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]).toString("base64");
		const { conversations } = service();
		const { runId } = await conversations.send(project, task, "look", { images: [{ data: png, mimeType: "image/png" }], pastes: ["sent paste\n".repeat(25)] });
		// The running prompt: read from the turn this host runs.
		expect(conversations.pendingAttachment(project, task, { run: runId }, "image", 0)).toBe(`data:image/png;base64,${png}`);
		expect(conversations.pendingAttachment(project, task, { run: runId }, "pasted", 0)).toBe("sent paste\n".repeat(25));
		expect(conversations.pendingAttachment(project, task, { run: runId }, "image", 1)).toBeNull();
		const queued = conversations.queue(project, task, "and these", { images: [{ data: png, mimeType: "image/png" }, { data: png, mimeType: "image/png" }], pastes: ["<img src=x onerror=alert(1)>\n".repeat(21)] });
		expect(conversations.pendingAttachment(project, task, { inbox: queued.id }, "image", 1)).toBe(`data:image/png;base64,${png}`);
		expect(conversations.pendingAttachment(project, task, { inbox: queued.id }, "pasted", 0)).toBe("<img src=x onerror=alert(1)>\n".repeat(21));
		// Another agent's message, another task, a guessed or malformed id or index: nothing.
		const agent = conversations.enqueue(project, task, "from a peer");
		expect(conversations.pendingAttachment(project, task, { inbox: agent.id }, "pasted", 0)).toBeNull();
		expect(conversations.pendingAttachment(project, { ...task, id: "t2" }, { inbox: queued.id }, "image", 0)).toBeNull();
		expect(conversations.pendingAttachment(project, { ...task, id: "t2" }, { run: runId }, "image", 0)).toBeNull();
		expect(conversations.pendingAttachment(project, task, { inbox: "../t2/inbox/x" }, "image", 0)).toBeNull();
		expect(conversations.pendingAttachment(project, task, { inbox: queued.id }, "image", -1)).toBeNull();
		expect(conversations.pendingAttachment(project, task, { inbox: queued.id }, "image", 1.5)).toBeNull();
		expect(conversations.pendingAttachment(project, task, { run: "not-a-run" }, "image", 0)).toBeNull();
		expect(conversations.pendingAttachment(project, task, {} as never, "image", 0)).toBeNull();
		expect(conversations.pendingAttachment(project, task, { inbox: queued.id }, "file" as never, 0)).toBeNull();
		// Taken back: gone.
		conversations.takeQueued(project, task, queued.id);
		expect(conversations.pendingAttachment(project, task, { inbox: queued.id }, "image", 0)).toBeNull();
		release();
		await ended(1);
		// A turn the queue started: its prompt's attachments are its inbox messages', in the order the row counts them. The
		// peer's message goes first, alone, and holds no attachment of the user's.
		const mine = conversations.queue(project, task, "drained", { images: [{ data: png, mimeType: "image/png" }] });
		const runOf = (id: string) => readLedger(taskDir()).find((record): record is Extract<typeof record, { type: "run-start" }> => record.type === "run-start" && !!record.inbox?.includes(id))?.runId;
		await vi.waitFor(() => expect(runOf(agent.id)).toBeDefined());
		expect(conversations.pendingAttachment(project, task, { run: runOf(agent.id) as string }, "image", 0)).toBeNull();
		release();
		await ended(2);
		await vi.waitFor(() => expect(runOf(mine.id)).toBeDefined());
		expect(conversations.pendingAttachment(project, task, { run: runOf(mine.id) as string }, "image", 0)).toBe(`data:image/png;base64,${png}`);
		release();
		await ended(3);
	});

	it("lets the user edit, reorder and take back their own queued messages, never another agent's", async () => {
		const { conversations } = service();
		await conversations.send(project, task, "work");
		const a = conversations.queue(project, task, "first");
		const b = conversations.queue(project, task, "second", { pastes: ["x".repeat(3_000)] });
		const agent = conversations.enqueue(project, task, "from a peer");
		conversations.updateQueued(project, task, a.id, "first, edited");
		conversations.reorderQueue(project, task, [agent.id, b.id]);
		const items = (await conversations.conversation(project, task)).queue.items;
		expect(items.map((item) => [item.kind, item.text, item.pastes])).toEqual([
			["agent", "from a peer", 0],
			["you", "second", 1],
			["you", "first, edited", 0],
		]);
		expect(conversations.queuedMessage(project, task, agent.id)).toBeNull();
		expect(() => conversations.updateQueued(project, task, agent.id, "forged")).toThrow();
		expect(conversations.takeQueued(project, task, b.id)).toEqual({ text: "second", pastes: ["x".repeat(3_000)], images: [] });
		expect((await conversations.conversation(project, task)).queue.items).toHaveLength(2);
		release();
		await ended(1);
	});
});

describe("another agent's message steers a running turn", () => {
	const ledger = () => readLedger(taskDir());
	const ended = (count: number) => vi.waitFor(() => expect(pushes.filter((push) => push.kind === "turn-ended")).toHaveLength(count));
	const peer = (n: number, body = `result ${n}`) => ({ kind: "agent-message" as const, from: { kind: "task" as const, ref: `<seq:${n}>`, title: `Peer ${n}` }, subject: `subject ${n}`, body });
	const envelope = (n: number, body = `result ${n}`) => `<dev3-ai-message>\n<from-task><seq:${n}></from-task>\n<message>\n${body}\n</message>\n</dev3-ai-message>`;
	const send = (conversations: HarnessConversations, n: number, body?: string) => conversations.enqueue(project, task, envelope(n, body), { origin: peer(n, body) });
	const lastQueue = () => [...pushes].reverse().find((push) => push.kind === "queued") as Extract<HarnessConversationEvent, { kind: "queued" }>;
	const runStartInbox = () => ledger().flatMap((record) => (record.type === "run-start" ? [record.inbox ?? []] : []));

	it("hands it to the run's next step as an agent's steer, shown pending under its sender, never as the user's", async () => {
		const { conversations } = service();
		const { runId } = await conversations.send(project, task, "work");
		conversations.queue(project, task, "after: mine");
		const { id } = send(conversations, 7);
		expect(steered).toEqual([{ runId, id, text: envelope(7), from: "agent" }]);
		expect(ledger().filter((record) => record.type === "steer")).toEqual([expect.objectContaining({ runId, inbox: id })]);
		const { queue } = await conversations.conversation(project, task);
		expect(queue.items.map((item) => [item.kind, item.steering ?? false, item.subject ?? item.text])).toEqual([
			["you", false, "after: mine"],
			["agent", true, "subject 7"],
		]);
		// Only the Tab waits for after the run.
		expect(lastQueue().count).toBe(1);
		await expect(conversations.recallSteer(project, task, id)).rejects.toThrow(/not yours/);
		expect(conversations.queuedMessage(project, task, id)).toBeNull();
		takeSteer(id);
		const delivered = pushes.find((push) => push.kind === "steer-delivered");
		expect(delivered).toMatchObject({ steerId: id, parts: [peer(7)] });
		release();
		await ended(1);
		// The Tab goes alone after it; the peer's message is never sent twice.
		await vi.waitFor(() => expect(requests).toHaveLength(2));
		expect(requests[1].prompt).toBe("after: mine");
		release();
		await ended(2);
		expect(runStartInbox()).toEqual([[], [expect.any(String)]]);
		expect(runStartInbox().flat()).not.toContain(id);
	});

	it("keeps a burst in arrival order and the whole envelope, a long file-backed one included", async () => {
		const { conversations } = service();
		await conversations.send(project, task, "work");
		const long = "Read it in full and act on it: /tmp/report.md";
		const ids = [1, 2, 3, 4, 5].map((n) => send(conversations, n, n === 3 ? long : undefined).id);
		expect(steered.map((steer) => [steer.id, steer.text])).toEqual(ids.map((id, index) => [id, envelope(index + 1, index === 2 ? long : undefined)]));
		release();
		await ended(1);
	});

	it("leaves traffic with no recorded sender, and a held message, for after the run", async () => {
		const { conversations } = service();
		await conversations.send(project, task, "work");
		const plain = conversations.enqueue(project, task, "a hand-off");
		const held = conversations.enqueue(project, task, envelope(8), { origin: peer(8), hold: true });
		expect(steered).toEqual([]);
		expect((await conversations.conversation(project, task)).queue.items.map((item) => [item.id, item.steering ?? false])).toEqual([
			[plain.id, false],
			[held.id, false],
		]);
		release();
		await ended(1);
	});

	it("goes as a turn of its own when nothing runs", async () => {
		const { conversations } = service();
		const { id } = send(conversations, 9);
		await vi.waitFor(() => expect(requests).toHaveLength(1));
		expect(runStartInbox()).toEqual([[id]]);
		expect(requests[0].prompt).toBe(envelope(9));
		expect(steered).toEqual([]);
		release();
		await ended(1);
	});

	it("waits while the run is stopping, and one pi never took goes once in the next turn", async () => {
		const { conversations } = service({}, undefined, null, { abortEnds: true });
		const { runId } = await conversations.send(project, task, "work");
		const taken = send(conversations, 1).id;
		conversations.abort(task.id);
		const stopping = send(conversations, 2).id;
		expect(steered.map((steer) => steer.id)).toEqual([taken]);
		await ended(1);
		expect(ledger().find((record) => record.type === "run-end" && record.runId === runId)).toMatchObject({ steersUndelivered: [taken] });
		// Held by the Stop, both wait; Send now sends them once, in order.
		const { queue } = await conversations.conversation(project, task);
		expect(queue.held).toBe(true);
		expect(queue.items.map((item) => [item.id, item.steering ?? false])).toEqual([
			[taken, false],
			[stopping, false],
		]);
		await conversations.flushQueue(project, task);
		expect(runStartInbox()[1]).toEqual([taken, stopping]);
		release();
		await ended(2);
	});

	describe("while the agent's question waits", () => {
		const question = { toolCallId: "call-ask", question: "Which database?", options: ["Postgres", "SQLite"] };
		const peerAside = { kind: "aside", toolCallId: "call-ask", question: "Which database?", from: "agent" };
		const asking = (more: (request: HarnessTurnRequest) => Partial<HarnessTurnResult> = () => ({}), over: Partial<ConversationDeps> = {}) =>
			service(over, undefined, null, { result: (request) => (request.prompt === "set it up" ? { question } : more(request)) });
		/** Every inbox id a conversation's ledger says reached pi: run-start batches and the steers pi took, each as often as it went. */
		const delivered = (dir: string) => {
			const records = readLedger(dir);
			const missed = new Set(records.flatMap((record) => (record.type === "run-end" ? (record.steersUndelivered ?? []).map((id) => `${record.runId}/${id}`) : [])));
			return records.flatMap((record) =>
				record.type === "run-start" ? (record.inbox ?? []) : record.type === "steer" && !missed.has(`${record.runId}/${record.inbox}`) ? [record.inbox] : [],
			);
		};
		const steersOf = (dir: string) => readLedger(dir).flatMap((record) => (record.type === "steer" ? [record.inbox] : []));
		const last = <T,>(items: readonly T[]): T => items[items.length - 1];
		/** Real time for anything a drain could still start: a turn that should not come has had its chance. */
		const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

		it("steers peers into a turn beside the question; the user's own queue and unsigned traffic still wait for the answer", async () => {
			const { conversations } = asking();
			await conversations.send(project, task, "set it up");
			release();
			await ended(1);

			const { runId } = await conversations.send(project, task, "unrelated: look at the logs");
			expect(requests[1].questionNote).toEqual({ kind: "aside", toolCallId: "call-ask", question: "Which database?" });
			const steer = await conversations.steer(project, task, "also check the port");
			if (steer.mode !== "steered") throw new Error(`not steered: ${steer.mode}`);
			const tab = conversations.queue(project, task, "after: mine");
			const wake = conversations.enqueue(project, task, "<dev3-task-watch>a watched task needs a look</dev3-task-watch>");
			const burst = [1, 2, 3, 4, 5].map((n) => send(conversations, n).id);
			expect(steered).toEqual([{ runId, id: steer.id, text: "also check the port" }, ...burst.map((id, index) => ({ runId, id, text: envelope(index + 1), from: "agent" }))]);
			const beside = await conversations.conversation(project, task);
			expect(beside.question).toEqual(question);
			expect(beside.queue.waitsFor).toBe("question");
			expect(beside.queue.items.filter((item) => item.kind !== "steer" && !item.steering).map((item) => item.id)).toEqual([tab.id, wake.id]);
			for (const id of [steer.id, ...burst]) takeSteer(id);
			release();
			await ended(2);
			// Still the same question, on the card with no second alert, and no turn of its own for what waits.
			expect((await conversations.conversation(project, task)).question).toEqual(question);
			expect(last(boardChanges).change).toMatchObject({ kind: "ended", carried: true, question: "Which database?" });
			await tick(50);
			expect(requests).toHaveLength(2);

			// The card's answer goes first; the user's queue and the wake after it, the peers never again.
			await expect(conversations.answer(project, task, "call-ask", { option: 0 })).resolves.toEqual({ answered: true });
			expect(requests[2]).toMatchObject({ prompt: "Postgres", questionNote: { kind: "answer", toolCallId: "call-ask" } });
			release();
			await ended(3);
			await vi.waitFor(() => expect(requests).toHaveLength(4));
			expect(requests[3].prompt).toContain("after: mine");
			expect(requests[3].prompt).toContain("<dev3-task-watch>");
			expect(requests[3].questionNote).toBeUndefined();
			release();
			await ended(4);
			const went = delivered(taskDir());
			for (const id of burst) expect(went.filter((each) => each === id)).toHaveLength(1);
		});

		it("delivers five peers that arrive before the answer exactly once, to the chat they were sent to of two, and the question stays", async () => {
			const chats = [{ ...task, id: harnessConversationKey(task.id, "a") }, { ...task, id: harnessConversationKey(task.id, "b") }];
			const [target, other] = chats;
			const dirOf = (chat: { id: string }) => harnessTaskDataDir(dev3Home, project, chat.id);
			const live = { liveTask: async ({ taskId }: { taskId: string }) => chats.find((chat) => chat.id === taskId) ?? null };
			const { conversations } = asking(() => ({}), live);
			for (const chat of chats) {
				await conversations.send(project, chat, "set it up");
				release();
			}
			await ended(2);
			const peerTo = (n: number) => conversations.enqueue(project, target, envelope(n), { origin: peer(n) }).id;

			// Idle, the first goes now as a turn beside the question; the four after it steer that turn.
			const first = peerTo(1);
			await vi.waitFor(() => expect(requests).toHaveLength(3));
			expect(requests[2]).toMatchObject({ taskId: target.id, prompt: envelope(1), questionNote: peerAside });
			const rest = [2, 3, 4, 5].map(peerTo);
			expect(steered.map((each) => each.id)).toEqual(rest);
			expect(new Set(steered.map((each) => each.runId)).size).toBe(1);
			for (const id of rest) takeSteer(id);
			release();
			await ended(3);

			const ids = [first, ...rest];
			expect(delivered(dirOf(target)).sort()).toEqual([...ids].sort());
			expect(steersOf(dirOf(target))).toEqual(rest);
			expect(delivered(dirOf(other))).toEqual([]);
			for (const chat of chats) expect((await conversations.conversation(project, chat)).question).toEqual(question);
			expect((await conversations.conversation(project, target)).queue.items).toEqual([]);

			// A reload or a restart reads the same: the question waits, nothing is left to send, nothing goes twice.
			const { conversations: reloaded } = asking(() => ({}), live);
			for (const chat of chats) await reloaded.drain(project, chat, { quiet: true });
			await tick(50);
			expect(requests).toHaveLength(3);
			expect((await reloaded.conversation(project, target)).question).toEqual(question);
			expect((await reloaded.conversation(project, target)).queue.items).toEqual([]);
		});

		it("never runs a second turn for a peer: an answer during its turn goes once, first, before peers that kept arriving", async () => {
			const { conversations } = asking();
			await conversations.send(project, task, "set it up");
			release();
			await ended(1);
			const id = send(conversations, 3).id;
			await vi.waitFor(() => expect(requests).toHaveLength(2));
			expect(requests[1].questionNote).toEqual(peerAside);
			await expect(conversations.answer(project, task, "call-ask", { option: 1 })).resolves.toEqual({ answered: true, queued: true });
			await expect(conversations.dismissQuestion(project, task, "call-ask")).resolves.toEqual({ dismissed: false });
			// The stream keeps coming: these steer the running turn, but pi never takes them before it ends.
			const later = [4, 5, 6].map((n) => send(conversations, n).id);
			expect(requests).toHaveLength(2);
			release();
			await ended(2);
			// The answer, exactly once, before any of them; they steer the answer's turn, never as its answer.
			await vi.waitFor(() => expect(requests).toHaveLength(3));
			expect(requests[2]).toMatchObject({ prompt: "SQLite", questionNote: { kind: "answer", toolCallId: "call-ask" } });
			expect(runStartInbox()[2] ?? []).toEqual([]);
			for (const each of later) takeSteer(each);
			release();
			await ended(3);
			expect((await conversations.conversation(project, task)).question).toBeNull();
			await new Promise((resolve) => setTimeout(resolve, 50));
			const went = delivered(taskDir());
			for (const each of [id, ...later]) expect(went.filter((other) => other === each)).toHaveLength(1);
			expect(requests.filter((request) => request.questionNote?.kind === "answer")).toHaveLength(1);
		});

		// The click lands at every point around the peer turn's end: as it ends, while the next peer's turn starts, or after.
		it.each([0, 1, 2, 3, 5, 8, 13, 21, 34, 55])("takes one click %i microtasks after a peer turn ends: never refused, sent once and first, no turn beside another", async (delay) => {
			const { conversations } = asking();
			await conversations.send(project, task, "set it up");
			release();
			await ended(1);
			send(conversations, 3);
			await vi.waitFor(() => expect(requests).toHaveLength(2));
			const next = send(conversations, 4).id; // steered, never taken: it waits for the next turn
			release();
			for (let n = 0; n < delay; n++) await Promise.resolve();
			const before = requests.length;
			const result = await conversations.answer(project, task, "call-ask", { option: 0 });
			expect(result.answered).toBe(true);
			const count = (kind: string) => pushes.filter((push) => push.kind === kind).length;
			for (let round = 0; round < 8; round++) {
				await tick(20);
				expect(count("turn-started") - count("turn-ended")).toBeLessThanOrEqual(1);
				if (count("turn-started") === count("turn-ended")) break;
				release();
			}
			expect(count("turn-started")).toBe(count("turn-ended"));
			const answers = requests.filter((request) => request.questionNote?.kind === "answer");
			expect(answers).toEqual([expect.objectContaining({ prompt: "Postgres" })]);
			// First after whatever had already started when the click landed: only a turn that won the race goes before it.
			const at = requests.indexOf(answers[0]);
			expect(at === before || (at === before + 1 && result.queued === true)).toBe(true);
			expect(delivered(taskDir()).filter((each) => each === next)).toHaveLength(1);
			expect((await conversations.conversation(project, task)).question).toBeNull();
			expect(count("answer-dropped")).toBe(0);
		});

		it("lets the agent withdraw the question a peer's message settled, and only then lets the user's queue go", async () => {
			const { conversations } = asking((request) => (request.prompt.includes("settled in review") ? { withdrawn: { toolCallId: "call-ask", reason: "A peer settled it: SQLite" } } : {}));
			await conversations.send(project, task, "set it up");
			release();
			await ended(1);
			const tab = conversations.queue(project, task, "after: mine");
			send(conversations, 6, "settled in review: SQLite");
			await vi.waitFor(() => expect(requests).toHaveLength(2));
			expect(requests[1].questionNote).toEqual(peerAside);
			release();
			await ended(2);
			const view = await conversations.conversation(project, task);
			expect(view.question).toBeNull();
			expect(view.closedQuestions).toEqual([expect.objectContaining({ toolCallId: "call-ask", by: "agent", reason: "A peer settled it: SQLite" })]);
			// The board hears which question went, so its badge goes too; nothing carried waits any more.
			const end = boardChanges.filter(({ change }) => change.kind === "ended")[1].change;
			expect(end).toMatchObject({ kind: "ended", withdrawn: "Which database?" });
			expect(end).not.toHaveProperty("carried");
			await vi.waitFor(() => expect(requests).toHaveLength(3));
			expect(requests[2]).toMatchObject({ prompt: "after: mine" });
			expect(requests[2].questionNote).toBeUndefined();
			expect(runStartInbox()[2]).toEqual([tab.id]);
			release();
			await ended(3);
		});
	});

	it("waits out a provider retry's backoff, then steers the retried turn", async () => {
		const { conversations } = service();
		const { runId } = await conversations.send(project, task, "work");
		emit({ type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: 1000 });
		const { id } = send(conversations, 4);
		expect(steered).toEqual([]);
		emit({ type: "auto_retry_end" });
		expect(steered).toEqual([{ runId, id, text: envelope(4), from: "agent" }]);
		expect(lastQueue().queue.items.map((item) => [item.id, item.steering ?? false])).toEqual([[id, true]]);
		release();
		await ended(1);
	});

	it("steers one that arrived while the turn started at its first step", async () => {
		let hold: (() => void) | null = null;
		const held = new Promise<void>((resolve) => {
			hold = resolve;
		});
		const { conversations } = service({
			account: async (accountId) => {
				await held;
				return { id: accountId, agentDir: `/accounts/${accountId}` };
			},
		});
		const sending = conversations.send(project, task, "work");
		await vi.waitFor(() => expect(pushes.some((push) => push.kind === "queued")).toBe(false));
		const { id } = send(conversations, 4);
		expect(steered).toEqual([]);
		(hold as unknown as () => void)();
		const { runId } = await sending;
		expect(steered).toEqual([{ runId, id, text: envelope(4), from: "agent" }]);
		release();
		await ended(1);
	});

	it("hands one step's share of traffic at a time: the rest goes once pi took what came before", async () => {
		const { conversations } = service();
		await conversations.send(project, task, "work");
		const big = (n: number) => send(conversations, n, `${n}`.repeat(MAX_INBOX_MESSAGE_CHARS * 0.6)).id;
		const [first, second, third] = [big(1), big(2), big(3)];
		expect(steered.map((steer) => steer.id)).toEqual([first]);
		takeSteer(first);
		expect(steered.map((steer) => steer.id)).toEqual([first, second]);
		takeSteer(second);
		expect(steered.map((steer) => steer.id)).toEqual([first, second, third]);
		release();
		await ended(1);
	});
});

describe("taking a pending steer back for editing", () => {
	const ledger = () => readLedger(taskDir());
	const ended = (count: number) => vi.waitFor(() => expect(pushes.filter((push) => push.kind === "turn-ended")).toHaveLength(count));
	const queueItems = async (conversations: HarnessConversations) => (await conversations.conversation(project, task)).queue.items.map((item) => [item.kind, item.text]);
	const inboxFiles = () => (existsSync(join(taskDir(), INBOX_DIR)) ? readdirSync(join(taskDir(), INBOX_DIR)) : []);
	const steerId = (result: unknown) => (result as { id: string }).id;

	it("hands back the whole message, takes it out of pi's queue, and never sends it again", async () => {
		const { conversations } = service();
		const { runId } = await conversations.send(project, task, "work");
		// Inner lines and their indentation survive; the ends were trimmed when it was sent, as for every message.
		const typed = "Use the staging bucket\n\n  and keep the old one read-only";
		const paste = "p".repeat(3_000);
		const id = steerId(await conversations.steer(project, task, typed, { pastes: [paste] }));
		expect(piQueue.has(id)).toBe(true);
		const recall = await conversations.recallSteer(project, task, id);
		expect(recall).toEqual({ status: "recalled", message: { text: typed, pastes: [paste], images: [] } });
		expect(cancelSteer).toHaveBeenCalledWith(runId, id);
		expect(piQueue.has(id)).toBe(false);
		expect(await queueItems(conversations)).toEqual([]);
		expect(inboxFiles()).toEqual([]);
		release();
		await ended(1);
		// pi never had it: its run-end says so, and with its file gone nothing sends it again.
		expect(ledger().find((record) => record.type === "run-end" && record.runId === runId)).toMatchObject({ steersUndelivered: [id] });
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(requests).toHaveLength(1);
		expect(pushes.some((push) => push.kind === "steer-delivered")).toBe(false);
	});

	it("says delivered, never recalled, when pi took the steer while the recall travelled", async () => {
		const { conversations } = service();
		await conversations.send(project, task, "work");
		const id = steerId(await conversations.steer(project, task, "skip windows"));
		// pi drains it at a step boundary before the worker answers; its steer_delivered lands only afterwards.
		cancelDelay = async () => takeSteer(id, false);
		await expect(conversations.recallSteer(project, task, id)).resolves.toEqual({ status: "delivered" });
		expect(inboxFiles()).toHaveLength(1);
		emit({ type: "steer_delivered", steerId: id });
		expect(pushes.filter((push) => push.kind === "steer-delivered")).toHaveLength(1);
		expect(await queueItems(conversations)).toEqual([]);
		release();
		await ended(1);
		expect(ledger().find((record) => record.type === "run-end")).not.toHaveProperty("steersUndelivered");
		// Asked again once its turn ended: still delivered, never a late recall.
		await expect(conversations.recallSteer(project, task, id)).resolves.toEqual({ status: "delivered" });
	});

	it("says delivered at once for a steer the host already saw land", async () => {
		const { conversations } = service();
		await conversations.send(project, task, "work");
		const id = steerId(await conversations.steer(project, task, "skip windows"));
		takeSteer(id);
		await expect(conversations.recallSteer(project, task, id)).resolves.toEqual({ status: "delivered" });
		expect(cancelSteer).not.toHaveBeenCalled();
		release();
		await ended(1);
	});

	it("leaves an agent message and the other steers where they were, in order", async () => {
		const { conversations } = service();
		const { runId } = await conversations.send(project, task, "work");
		conversations.enqueue(project, task, "from a peer");
		const first = steerId(await conversations.steer(project, task, "first steer"));
		const second = steerId(await conversations.steer(project, task, "second steer"));
		const third = steerId(await conversations.steer(project, task, "third steer"));
		await expect(conversations.recallSteer(project, task, second)).resolves.toMatchObject({ status: "recalled" });
		expect([...piQueue]).toEqual([first, third]);
		expect(await queueItems(conversations)).toEqual([["agent", "from a peer"], ["steer", "first steer"], ["steer", "third steer"]]);
		takeSteer(first);
		release();
		await ended(1);
		expect(ledger().find((record) => record.type === "run-end" && record.runId === runId)).toMatchObject({ steersUndelivered: [second, third] });
		// What pi never took goes next, the peer's message included; the recalled steer does not.
		await vi.waitFor(() => expect(requests).toHaveLength(2));
		expect(requests[1].prompt).toContain("from a peer");
		expect(requests[1].prompt).toContain("third steer");
		expect(requests[1].prompt).not.toContain("second steer");
		release();
		await ended(2);
	});

	it("answers a double click once, and keeps handing the message back, hours later too, until a view releases it", async () => {
		let now = 1_000;
		const { conversations } = service({ now: () => now });
		await conversations.send(project, task, "work");
		const id = steerId(await conversations.steer(project, task, "once"));
		let open: () => void = () => {};
		cancelDelay = () => new Promise((resolve) => (open = resolve));
		const a = conversations.recallSteer(project, task, id);
		const b = conversations.recallSteer(project, task, id);
		await vi.waitFor(() => expect(cancelSteer).toHaveBeenCalledTimes(1));
		open();
		const [first, second] = await Promise.all([a, b]);
		expect(first).toEqual({ status: "recalled", message: { text: "once", pastes: [], images: [] } });
		expect(second).toEqual(first);
		await expect(conversations.recallSteer(project, task, id)).resolves.toEqual(first);
		expect(cancelSteer).toHaveBeenCalledTimes(1);
		// Retries ran out and the view came back much later: the text is still there for it, and nothing was sent.
		now += 5 * 60 * 60_000;
		expect(conversations.recalledWaiting(task)).toEqual([{ id, message: first.status === "recalled" ? first.message : null }]);
		await expect(conversations.recallSteer(project, task, id)).resolves.toEqual(first);
		expect(piQueue.has(id)).toBe(false);
		expect(inboxFiles()).toEqual([]);
		conversations.releaseRecalled(task, id);
		conversations.releaseRecalled(task, id);
		expect(conversations.recalledWaiting(task)).toEqual([]);
		await expect(conversations.recallSteer(project, task, id)).resolves.toEqual({ status: "gone" });
		release();
		await ended(1);
		// Its run-end names it undelivered: never reported as something the agent read, and nothing sent it.
		await expect(conversations.recallSteer(project, task, id)).resolves.toEqual({ status: "gone" });
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(requests).toHaveLength(1);
	});

	it("hands back a steer whose turn ended in the worker before the recall reached it, and never sends it", async () => {
		const { conversations } = service();
		const { runId } = await conversations.send(project, task, "work");
		const id = steerId(await conversations.steer(project, task, "late"));
		// The worker no longer runs the turn; the host has not heard its result yet.
		cancelSteer.mockImplementationOnce(async () => "not-running");
		await expect(conversations.recallSteer(project, task, id)).resolves.toMatchObject({ status: "recalled", message: { text: "late" } });
		release();
		await ended(1);
		expect(ledger().find((record) => record.type === "run-end" && record.runId === runId)).toMatchObject({ steersUndelivered: [id] });
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(requests).toHaveLength(1);
		expect(await queueItems(conversations)).toEqual([]);
	});

	it("says delivered, never recalled, when the turn ended and the next one took the steer while the recall travelled", async () => {
		const { conversations } = service();
		await conversations.send(project, task, "work");
		const id = steerId(await conversations.steer(project, task, "late"));
		cancelDelay = async () => {
			release();
			await vi.waitFor(() => expect(requests).toHaveLength(2));
		};
		await expect(conversations.recallSteer(project, task, id)).resolves.toEqual({ status: "delivered" });
		expect(requests[1].prompt).toBe("late");
		release();
		await ended(2);
	});

	it("hands back a steer the worker never answered for once the worker died", async () => {
		const { conversations } = service();
		await conversations.send(project, task, "work");
		const id = steerId(await conversations.steer(project, task, "orphan"));
		cancelDelay = async () => {
			throw new Error("the harness worker exited");
		};
		await expect(conversations.recallSteer(project, task, id)).resolves.toMatchObject({ status: "recalled", message: { text: "orphan" } });
		release();
		await ended(1);
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(requests).toHaveLength(1);
	});

	it("takes back a steer a Stop handed back to the queue, and says delivered once a later turn took it", async () => {
		const { conversations } = service(undefined, undefined, null, { abortEnds: true });
		await conversations.send(project, task, "work");
		const held = steerId(await conversations.steer(project, task, "held by the stop"));
		conversations.abort(task.id);
		await ended(1);
		expect(await queueItems(conversations)).toEqual([["you", "held by the stop"]]);
		await expect(conversations.recallSteer(project, task, held)).resolves.toMatchObject({ status: "recalled", message: { text: "held by the stop" } });
		expect(await queueItems(conversations)).toEqual([]);
		// One that went out in the next turn is no longer the user's to take back.
		await conversations.send(project, task, "again");
		const sent = steerId(await conversations.steer(project, task, "goes next"));
		release();
		await ended(2);
		await vi.waitFor(() => expect(requests).toHaveLength(3));
		await expect(conversations.recallSteer(project, task, sent)).resolves.toEqual({ status: "delivered" });
		release();
		await ended(3);
	});
});

describe("switching a conversation's account", () => {
	const accounts: HarnessComposerAccount[] = [
		{ id: "acc-1", label: "Work", email: null, signedIn: true },
		{ id: "acc-2", label: "Personal", email: null, signedIn: true },
		{ id: "acc-3", label: "Old", email: null, signedIn: false },
	];
	const models = () => [
		{ provider: "openai", id: "gpt-a", name: "GPT A", thinkingLevels: ["off", "low", "high"] },
		{ provider: "anthropic", id: "claude-b", name: "Claude B" },
	];
	let workerAccounts: string[];
	let saved: Array<Record<string, unknown>>;
	beforeEach(() => {
		workerAccounts = [];
		saved = [];
	});
	const switching = (list = accounts, script: FakeScript = { models }) => {
		const built = service({ saveChoice: async (_ids, choice) => void saved.push(choice) }, list, "acc-1", script);
		return built.conversations;
	};
	const routed = (list = accounts, script: FakeScript = { models }) => {
		const { worker } = fakeWorker(script);
		return new HarnessConversations({
			dev3Home,
			harnessAccounts: async () => ({ accounts: list, activeId: "acc-1" }),
			defaultModel: () => null,
			account: async (accountId) => ({ id: accountId, agentDir: `/accounts/${accountId}` }),
			worker: (account) => {
				workerAccounts.push(account.id);
				return worker;
			},
			push: (event) => pushes.push(event),
			bundledPiVersion: () => "1.7.0",
			turnStatus: async () => {},
			reconcile: async () => {},
			liveTask: async () => liveTask,
			saveAccount: async () => {},
			saveChoice: async (_ids, choice) => void saved.push(choice),
		});
	};

	it("carries what Default runs as on the chat's account, so the composer steps from the real level", async () => {
		const built = service({ effortDefaults: (accountId) => ({ global: accountId === "acc-1" ? "low" : "high", models: { "openai/gpt-a": "off" } }) }, accounts, "acc-1", { models });
		expect((await built.conversations.composer(task)).choice?.effortDefaults).toEqual({ global: "low", models: { "openai/gpt-a": "off" } });
	});

	it("lists every account and stores the account, model and effort in one write, recording the switch", async () => {
		const conversations = switching();
		expect((await conversations.composer(task)).accounts?.map((account) => account.id)).toEqual(["acc-1", "acc-2", "acc-3"]);
		const next = await conversations.setAccount(project, { ...task, configId: "dev3-ask-changes" }, "acc-2", { provider: "openai", id: "gpt-a" }, "high");
		expect(saved).toEqual([{ accountId: "acc-2", accountLabel: "Personal", configId: dev3ConfigId("dev3-ask-changes", { provider: "openai", id: "gpt-a" }), harnessThinkingLevel: "high" }]);
		expect(next.choice).toEqual({ accountId: "acc-2", model: { provider: "openai", id: "gpt-a" }, thinkingLevel: "high" });
		expect(next.account).toMatchObject({ id: "acc-2", label: "Personal", status: "ready" });
		expect(readLedger(taskDir()).filter((record) => record.type === "account")).toEqual([expect.objectContaining({ accountId: "acc-2", previous: "acc-1" })]);
	});

	it("refuses a signed-out or unknown account and a model the account does not list, storing nothing", async () => {
		const conversations = switching();
		await expect(conversations.setAccount(project, task, "acc-3", null, null)).rejects.toThrow("That account is signed out");
		await expect(conversations.setAccount(project, task, "acc-9", null, null)).rejects.toThrow("no longer in Settings");
		await expect(conversations.setAccount(project, task, "acc-2", { provider: "openai", id: "gpt-gone" }, null)).rejects.toThrow("openai/gpt-gone is not available on that account");
		await expect(conversations.setAccount(project, task, "acc-2", null, "extreme" as never)).rejects.toThrow("Unknown effort");
		expect(saved).toEqual([]);
		expect(readLedger(taskDir())).toEqual([]);
	});

	it("records each turn's route, and the next turn after a switch runs on the new account without replaying the old one's reasoning", async () => {
		const conversations = routed();
		await conversations.send(project, task, "first");
		release();
		await settledPushes();
		// The route names the model the turn resolved, the account's default included.
		expect(readLedger(taskDir()).find((record) => record.type === "run-start")).toMatchObject({ route: { accountId: "acc-1", model: requests[0].model, thinkingLevel: null } });
		expect(requests[0]).not.toHaveProperty("dropReplayBefore");
		await conversations.setAccount(project, task, "acc-2", { provider: "openai", id: "gpt-a" }, null);
		pushes = [];
		await conversations.send(project, { ...task, accountId: "acc-2", configId: dev3ConfigId(DEV3_MODE_NEVER_ASK, { provider: "openai", id: "gpt-a" }) }, "second");
		release();
		await settledPushes();
		// The switch lists the new account's models with its own worker before the turn does.
		expect(workerAccounts).toEqual(["acc-1", "acc-2", "acc-2"]);
		expect(requests[1].dropReplayBefore).toEqual(expect.any(Number));
		const starts = readLedger(taskDir()).filter((record) => record.type === "run-start");
		expect(starts[1]).toMatchObject({ route: { accountId: "acc-2" } });
	});

	describe("a stored model the account keys under another provider", () => {
		const keyed = () => [
			{ provider: "openai-codex", id: "gpt-6.2", name: "GPT-6.2" },
			{ provider: "openai-codex", id: "gpt-6.3-astra", name: "GPT-6.3 Astra", thinkingLevels: ["low", "medium", "high"] },
		];
		const stored = (id: string) => ({ ...task, accountId: "acc-2", harnessThinkingLevel: "medium" as const, configId: dev3ConfigId(DEV3_MODE_NEVER_ASK, { provider: "openai", id }) });

		it("runs the next message on that account's key for the same model id, and its retry too, never the account's default", async () => {
			vi.useFakeTimers();
			try {
				const conversations = routed(accounts, { models: keyed, deltas: [], result: { outcome: "error", error: "400 validation failed" } });
				const switched = stored("gpt-6.3-astra");
				liveTask = switched;
				const { runId } = await conversations.send(project, switched, "next");
				expect(workerAccounts).toEqual(["acc-2"]);
				expect(requests[0]).toMatchObject({ model: { provider: "openai-codex", id: "gpt-6.3-astra" }, thinkingLevel: "medium" });
				expect(readLedger(taskDir()).find((record) => record.type === "run-start")).toMatchObject({ route: { accountId: "acc-2", model: { provider: "openai-codex", id: "gpt-6.3-astra" }, thinkingLevel: "medium" } });
				release();
				await vi.advanceTimersByTimeAsync(0);
				expect(await conversations.retry(project, switched, runId)).toBe(true);
				expect(requests[1]).toMatchObject({ model: { provider: "openai-codex", id: "gpt-6.3-astra" }, thinkingLevel: "medium" });
				expect(workerAccounts.every((id) => id === "acc-2")).toBe(true);
				release();
				await vi.advanceTimersByTimeAsync(0);
			} finally {
				vi.useRealTimers();
			}
		});

		it("sends a model the account does not list as stored, on that account: no other model, no other account", async () => {
			const conversations = routed(accounts, { models: keyed, deltas: [] });
			await conversations.send(project, stored("gpt-gone"), "next");
			expect(workerAccounts).toEqual(["acc-2"]);
			expect(requests[0].model).toEqual({ provider: "openai", id: "gpt-gone" });
			release();
			await settledPushes();
		});
	});

	it("keeps a retry on the route its run went, and refuses it once that account is signed out instead of using another", async () => {
		vi.useFakeTimers();
		try {
			const conversations = routed(accounts, { models, deltas: [], result: { outcome: "error", error: "400 validation failed" } });
			const { runId } = await conversations.send(project, task, "first");
			release();
			await vi.advanceTimersByTimeAsync(0);
			await conversations.setAccount(project, task, "acc-2", null, "low");
			const switched = { ...task, accountId: "acc-2", harnessThinkingLevel: "low" };
			liveTask = switched;
			expect(await conversations.retry(project, switched, runId)).toBe(true);
			expect(workerAccounts).toEqual(["acc-1", "acc-1"]);
			expect(requests[1].model).toEqual(requests[0].model);
			expect(requests[1]).not.toHaveProperty("thinkingLevel");
			release();
			await vi.advanceTimersByTimeAsync(0);
			const signedOut = routed(accounts.map((account) => (account.id === "acc-1" ? { ...account, signedIn: false } : account)));
			const latest = readLedger(taskDir()).filter((record) => record.type === "run-start").pop()!;
			await expect(signedOut.retry(project, switched, latest.runId)).rejects.toThrow("The account this reply ran on is signed out");
		} finally {
			vi.useRealTimers();
		}
	});

	it("holds a planned resume for review once the chat moved to another account, and runs the next turn there", async () => {
		const conversations = routed(accounts, { models, deltas: [] });
		const { runId } = await conversations.send(project, task, "first");
		const dir = taskDir();
		const records = readFileSync(join(dir, "runs.jsonl"), "utf8").replace(`"pid":${process.pid}`, '"pid":2147483640');
		release();
		await settledPushes();
		// What a host that quit for an update leaves: the run unended, its restart point, a dead owner's lock.
		writeFileSync(join(dir, "runs.jsonl"), records);
		const at = new Date().toISOString();
		appendLedger(dir, { type: "planned-restart", at, runId, point: { format: 1, runId, piVersion: "1.7.0", leaf: "l", binding: "b", worktree: "w", file: "f", steers: [], steerDigest: "" } });
		writeFileSync(join(dir, LOCK_FILE), JSON.stringify({ runId, pid: 2147483640, instance: "old", startedAt: at }));
		const switched = { ...task, accountId: "acc-2" };
		const fresh = routed();
		const workers = workerAccounts.length;
		expect(await fresh.recoverAtBoot(project, switched)).toBe(false);
		// Neither the run's account nor the new one is asked: the reply waits for the user, never resent.
		expect(workerAccounts).toHaveLength(workers);
		expect(requests).toHaveLength(1);
		expect(readLedger(dir).pop()).toMatchObject({ type: "run-end", runId, outcome: "error" });
		pushes = [];
		await fresh.send(project, switched, "second");
		release();
		await settledPushes();
		expect(workerAccounts[workerAccounts.length - 1]).toBe("acc-2");
		expect(readLedger(dir).filter((record) => record.type === "run-start").pop()).toMatchObject({ route: { accountId: "acc-2" } });
	});
});
