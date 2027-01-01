/**
 * One account's harness worker: runs that account's turns with the bundled pi SDK.
 *
 * The pi chunk is imported by path on the first turn, so this bundle stays small and the main
 * thread never loads pi. Its env (PI_CODING_AGENT_DIR, privacy flags) is set by the host at
 * spawn. Design: `decisions/2026/12/09/own-harness-design.md`, D1.
 */
import { heapStats } from "bun:jsc";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { parentPort, workerData } from "node:worker_threads";
import { AccountFilesRefused, configCommandRefusal, createAccountRuntime, createExtendedRuntime, signedInModels, signOutWithoutRuntime } from "../harness/account-dir";
import { type AnthropicCatalogState, anthropicConfirmed, anthropicUnconfirmed, anthropicUnlisted, applyAnthropicCatalog, applyAnthropicFloor } from "../harness/anthropic-catalog";
import { applyBedrockFloor } from "../harness/bedrock-catalog";
import { applyChatgptCatalogs, chatgptConfirmed, chatgptUnconfirmed, catalogFailureReason, type ChatgptCatalogState, listedMaxWindow } from "../harness/chatgpt-catalog";
import {
	HEARTBEAT_INTERVAL_MS,
	type HarnessEvent,
	type HarnessModelInfo,
	type HarnessSteer,
	type HarnessTurnResult,
	type HarnessWorkerData,
	type HarnessWorkerStats,
	type HostToWorker,
	STEER_DELIVERED,
	SUBAGENT_ACTIVITY,
	SUBAGENT_CONFIRM_WAIT,
	USAGE_LIMITS_EVENT,
	type WorkerToHost,
} from "../harness/protocol";
import { cappedModel, forgetContextCaps, readContextCaps } from "../harness/context-cap";
import { subscriptionProviders } from "../harness/meter";
import { astraMost } from "../../shared/harness-context-budget";
import { isChatgptAstra } from "../../shared/harness-context-limits";
import { probeMcpServer } from "../harness/mcp-turn";
import { watchIdTokens } from "../harness/profile-store";
import { catalogAuth, guardProviderAuth, providerAuthState } from "../harness/provider-auth";
import { runSignIn, type SignInHandle, type SignInRuntime, signInProviders } from "../harness/sign-in-runner";
import { type HarnessTurnHandle, type PiModule, startHarnessTurn } from "../harness/turn";
import type { HarnessAskCall, HarnessAskReply } from "../harness/ask-user";
import { HostCalls } from "../harness/host-calls";
import type { HarnessImageGenCall, HarnessImageGenReply } from "../harness/image-gen-tool";
import { type HarnessTerminalCall, TerminalCalls } from "../harness/terminal-tool";
import { type HarnessCardCall, type HarnessOfferReply, OFFER_CALL_TIMEOUT_MS } from "../harness/offer-tool";
import { DISCUSSION_CALL_TIMEOUT_MS, type HarnessDiscussionCall, type HarnessDiscussionReply } from "../harness/discussion-tool";
import { type HarnessTopicCall, type HarnessTopicReply, TOPIC_CALL_TIMEOUT_MS } from "../harness/topic-tool";
import { ConfirmQueue } from "../harness/approvals";
import type { HarnessSubagentCall, HarnessSubagentReply } from "../harness/subagents";
import type { HarnessCommandCall, HarnessCommandReply } from "../harness/background-bash";
import { TaskWatchCalls } from "../harness/task-watch-tool";
import { inRun, watchWorkerCommands } from "../harness/worker-command-watch";
import { inheritWorkerEnvInSpawns } from "../harness/worker-spawn-env";
import { watchLoop } from "../loop-watch";
import { SAMPLE_WORKER_MS, sampleThisThread, type TakeStallFunctions } from "../stall-functions";

const config = workerData as HarnessWorkerData;
const live = new Map<string, HarnessTurnHandle>();
const taskWatchCalls = new TaskWatchCalls((message) => post(message));
const terminalCalls = new TerminalCalls((message) => post(message));
const askCalls = new HostCalls<HarnessAskCall, HarnessAskReply>("ask", (message) => post({ type: "ask-user", ...message }), (error) => ({ ok: false, error }));
/** No timeout of its own: the host's one request has it, and a call given up here could still be charged there. */
const imageGenCalls = new HostCalls<HarnessImageGenCall, HarnessImageGenReply>(
	"image",
	(message) => post({ type: "image-gen", ...message }),
	(error) => ({ result: { state: "failed", reason: "unknown", sent: true }, text: `No image: ${error}. Do not call image_gen again for it: it may already have counted against the user's limit.` }),
	undefined,
	(message) => post({ type: "image-gen-cancel", ...message }),
);
const offerCalls = new HostCalls<HarnessCardCall, HarnessOfferReply>("offer", (message) => post({ type: "message-offer", ...message }), (error) => ({ ok: false, error }), OFFER_CALL_TIMEOUT_MS);
const discussionCalls = new HostCalls<HarnessDiscussionCall, HarnessDiscussionReply>("discussion", (message) => post({ type: "discussion", ...message }), (error) => ({ ok: false, error }), DISCUSSION_CALL_TIMEOUT_MS);
const topicCalls = new HostCalls<HarnessTopicCall, HarnessTopicReply>("topic", (message) => post({ type: "topic", ...message }), (error) => ({ ok: false, error }), TOPIC_CALL_TIMEOUT_MS);
const subagentCalls = new HostCalls<HarnessSubagentCall, HarnessSubagentReply>("subagent", (message) => post({ type: "subagent", ...message }), (error) => ({ ok: false, error }));
const commandCalls = new HostCalls<HarnessCommandCall, HarnessCommandReply>("command", (message) => post({ type: "background-command", ...message }), (error) => ({ ok: false, error }));
/** One live confirm open at a time across a conversation's runs here: its turn's and its subagents'. */
const confirmQueues = new Map<string, { queue: ConfirmQueue; runs: number }>();
/** Turns waiting for pi to load. An abort that arrives meanwhile is kept, not dropped. */
const loading = new Map<string, HarnessSteer[]>();
const abortedWhileLoading = new Set<string>();
let piModule: Promise<PiModule> | null = null;
let turnsServed = 0;
/** This account's ChatGPT model lists, shared by its listings and turns (`chatgpt-catalog.ts`). */
const chatgptCatalog: ChatgptCatalogState = {};
const anthropicCatalog: AnthropicCatalogState = {};
const authState = providerAuthState(config.agentDir);
const onCatalogError = (error: unknown) => post({ type: "catalog-error", reason: catalogFailureReason(error) });
let sessionsCreated = 0;
let sessionsCollected = 0;
const sessionGone = new FinalizationRegistry<undefined>(() => {
	sessionsCollected += 1;
});

let codeLoads = 0;

// Before pi loads: every spawn pi makes without an env must see this account's env, and the host must hear of it.
const spawns = {
	childProcess: createRequire(import.meta.url)("node:child_process"),
	bun: typeof Bun === "undefined" ? undefined : Bun,
};
inheritWorkerEnvInSpawns(spawns, process.env, () => config.syncCommandLimitMs?.[codeLoads > 0 ? "loading" : "usual"]);
watchIdTokens(config.agentDir);
watchWorkerCommands(spawns, (note) => post({ type: "command", ...note }));

function post(message: WorkerToHost): void {
	parentPort?.postMessage(message);
}

/** Tells the host before the thread may block on loading code, so silence then is judged by the load window. */
async function whileLoadingCode<T>(load: () => Promise<T>): Promise<T> {
	codeLoads += 1;
	post({ type: "loading-code", depth: codeLoads });
	try {
		return await load();
	} finally {
		codeLoads -= 1;
		post({ type: "loading-code", depth: codeLoads });
	}
}

function loadPi(): Promise<PiModule> {
	// A file URL, not a raw path: a Windows drive path is not a valid import specifier.
	piModule ??= import(pathToFileURL(config.chunkPath).href).then((pi: PiModule) => {
		// Without node_modules, `quickjs-wasi/quickjs.wasm` cannot be resolved; the chunk ships a copy.
		if (config.quickjsWasmPath) pi.setEmbeddedQuickJSWasmPath(config.quickjsWasmPath);
		pi.registerBunOAuthFlows();
		pi.registerLazyBedrockProvider();
		return pi;
	});
	return piModule;
}

function unstartedResult(runId: string, outcome: HarnessTurnResult["outcome"], piVersion: string, error?: string) {
	return {
		runId,
		outcome,
		error,
		extensionErrors: [],
		piVersion,
		contextMessages: 0,
		lastText: "",
		activeTools: [],
		durationMs: 0,
	} satisfies HarnessTurnResult;
}

/** How far a listed model is the account's own answer: nothing to say when its live list was read. */
function listProof(model: { provider: string }): Pick<HarnessModelInfo, "unconfirmed" | "catalogOnly"> {
	if (anthropicConfirmed(anthropicCatalog, model) || chatgptConfirmed(chatgptCatalog, model)) return {};
	return anthropicUnconfirmed(anthropicCatalog, model) || chatgptUnconfirmed(chatgptCatalog, model) ? { unconfirmed: true } : { catalogOnly: true };
}

async function listModels(): Promise<{ models?: HarnessModelInfo[]; error?: string }> {
	let pi: PiModule;
	try {
		pi = await whileLoadingCode(loadPi);
	} catch (error) {
		// Only a failed load is retried from scratch; a bad models.json leaves the loaded pi alone.
		piModule = null;
		return { error: String((error as Error)?.message ?? error) };
	}
	try {
		const runtime = await createExtendedRuntime(pi.ModelRuntime, config.agentDir, async (runtime) => {
			const auth = catalogAuth(pi, runtime, authState);
			await Promise.all([
				applyChatgptCatalogs(runtime, chatgptCatalog, { refresh: true, onError: onCatalogError, auth }),
				applyAnthropicCatalog(runtime, anthropicCatalog, { onError: onCatalogError, auth }),
			]);
			applyBedrockFloor(runtime);
		});
		const available = await runtime.getAvailable();
		const subscriptions = await subscriptionProviders(() => runtime.listCredentials());
		const caps = readContextCaps(config.agentDir);
		const listed = signedInModels(available, (provider) => runtime.getProviderAuthStatus(provider)).map((model) => {
			if (!isChatgptAstra(model, subscriptions)) return { ...model, chatgptAstra: undefined, most: undefined };
			const { most, mostFrom } = astraMost(listedMaxWindow(chatgptCatalog, model.provider, model.id), caps.get(`${model.provider}/${model.id}`));
			return { ...cappedModel(model, caps), chatgptAstra: true as const, most: { tokens: most, from: mostFrom } };
		});
		return { models: listed.map((model) => ({ provider: model.provider, id: model.id, name: model.name || model.id, ...(model.contextWindow > 0 ? { contextWindow: model.contextWindow } : {}), ...(model.reasoning ? { thinkingLevels: pi.getSupportedThinkingLevels(model) } : {}), ...(model.input?.includes("image") ? { images: true as const } : {}), ...(model.chatgptAstra ? { chatgptAstra: true as const } : {}), ...(model.most ? { most: model.most } : {}), ...(anthropicUnlisted(anthropicCatalog, model) ? { unlisted: true as const } : {}), ...listProof(model) })) };
	} catch (error) {
		return { error: String((error as Error)?.message ?? error) };
	}
}

/** A runtime over the account's own auth.json, for a sign-in: no catalog refresh, no network until a flow asks. */
async function signInRuntime(): Promise<SignInRuntime> {
	const pi = await whileLoadingCode(loadPi);
	return (await createAccountRuntime(pi.ModelRuntime, config.agentDir, { refreshOnCreate: false, ownOnly: true })) as unknown as SignInRuntime;
}

const signIns = new Map<string, SignInHandle>();
/** Cancels that arrived while their sign-in was still loading the runtime. */
const cancelledEarly = new Set<string>();

async function handleSignIn(request: Extract<HostToWorker, { op: `sign-${string}` }>): Promise<void> {
	if (request.op === "sign-in-answer") {
		signIns.get(request.loginId)?.answer(request.promptId, request.value, request.cancel === true, request.env);
		return;
	}
	if (request.op === "sign-in-cancel") {
		const handle = signIns.get(request.loginId);
		if (handle) handle.cancel();
		else cancelledEarly.add(request.loginId);
		return;
	}
	const forgetCaps = (providerId: string) => {
		try {
			forgetContextCaps(config.agentDir, providerId);
		} catch (error) {
			post({ type: "stray-error", error: `The learnt context limits were not cleared: ${String(error)}` });
		}
	};
	if (request.op === "sign-out") forgetCaps(request.providerId);
	let runtime: SignInRuntime;
	try {
		runtime = await signInRuntime();
	} catch (error) {
		// A refused account file leaves the loaded pi alone; only a failed load is retried from scratch.
		if (!(error instanceof AccountFilesRefused)) piModule = null;
		const message = String((error as Error)?.message ?? error);
		// Signing out of a refused account is how the user clears it: it needs no runtime (review 2591 C-N2).
		if (request.op === "sign-out" && error instanceof AccountFilesRefused) {
			let outcome: string | undefined;
			try {
				signOutWithoutRuntime(config.agentDir, request.providerId);
				// The refusal may come from another entry or models.json: then signing out did not clear it (review 2599 N4).
				const still = configCommandRefusal(config.agentDir);
				if (still) outcome = `Signed out of ${request.providerId}, but the account is still refused. ${still}`;
			} catch (failure) {
				outcome = `${message} (signing out without a runtime failed: ${String((failure as Error)?.message ?? failure)})`;
			}
			post({ type: "sign-out", requestId: request.requestId, ...(outcome ? { error: outcome } : {}) });
			return;
		}
		if (request.op === "sign-in-providers") post({ type: "sign-in-providers", requestId: request.requestId, error: message });
		else if (request.op === "sign-out") post({ type: "sign-out", requestId: request.requestId, error: message });
		else {
			cancelledEarly.delete(request.loginId);
			post({ type: "sign-in-done", loginId: request.loginId, ok: false, error: message });
		}
		return;
	}
	if (request.op === "sign-in-providers") {
		post({ type: "sign-in-providers", requestId: request.requestId, providers: signInProviders(runtime) });
	} else if (request.op === "sign-out") {
		const error = await runtime.logout(request.providerId).then(
			() => undefined,
			(e: unknown) => String((e as Error)?.message ?? e),
		);
		post({ type: "sign-out", requestId: request.requestId, ...(error ? { error } : {}) });
	} else if (cancelledEarly.delete(request.loginId)) {
		post({ type: "sign-in-done", loginId: request.loginId, ok: false, cancelled: true });
	} else {
		const handle = runSignIn(runtime, request, (message) => {
			if (message.type === "sign-in-done" && message.ok) forgetCaps(request.providerId);
			post(message);
		});
		signIns.set(request.loginId, handle);
		await handle.done;
		signIns.delete(request.loginId);
	}
}

async function collectStats(): Promise<HarnessWorkerStats> {
	// Finalizers run after a collection, on a later tick: collect, let them run, collect again.
	Bun.gc(true);
	await new Promise((resolve) => setTimeout(resolve, 20));
	Bun.gc(true);
	const counts = heapStats().objectTypeCounts;
	return {
		heapUsedMb: Math.round(process.memoryUsage().heapUsed / 1_048_576),
		turnsServed,
		liveSessions: sessionsCreated - sessionsCollected,
		liveObjects: (counts.Object ?? 0) + (counts.Array ?? 0) + (counts.Function ?? 0),
	};
}

// An extension's stray timer or rejected promise must not end the worker, nor every turn in it.
process.on("uncaughtException", (error) => post({ type: "stray-error", error: String(error?.stack ?? error) }));
process.on("unhandledRejection", (reason) =>
	post({ type: "stray-error", error: String((reason as Error)?.stack ?? reason) }),
);

// The host judges liveness by these stamps (design n4): a frozen worker stops sending them.
setInterval(() => post({ type: "heartbeat", at: Date.now(), heapMb: Math.round(process.memoryUsage().heapUsed / 1_048_576) }), HEARTBEAT_INTERVAL_MS);

let functions: TakeStallFunctions | null = null;
void sampleThisThread(SAMPLE_WORKER_MS).then((take) => (functions = take));
watchLoop((report, from, to) => post({ type: "stall", report, from, to }), () => {
	// Bun has it from 1.4 on, and a source checkout may run an older one.
	const used = process.threadCpuUsage?.();
	return used ? { cpuMs: (used.user + used.system) / 1_000 } : null;
}, () => functions);

const SUBAGENT_ACTIVITY_MS = 1_000;

/** What the host gets of a subagent's run: its tool calls, its waits for the user, which messages it read, its account's limits, and now and then that it is alive. */
function subagentEvents(forward: (event: HarnessEvent) => void): (event: HarnessEvent) => void {
	let saidAt = 0;
	return (event) => {
		if (event.type.startsWith("tool_execution_") || event.type === SUBAGENT_CONFIRM_WAIT || event.type === USAGE_LIMITS_EVENT || event.type === STEER_DELIVERED) return forward(event);
		const now = Date.now();
		if (now - saidAt < SUBAGENT_ACTIVITY_MS) return;
		saidAt = now;
		forward({ type: SUBAGENT_ACTIVITY });
	};
}

parentPort?.on("message", async (request: HostToWorker) => {
	if (request.op === "next-step") {
		live.get(request.runId)?.nextStep();
		return;
	}
	if (request.op === "abort") {
		const handle = live.get(request.runId);
		if (handle) await handle.abort(request.graceMs);
		else if (loading.has(request.runId)) abortedWhileLoading.add(request.runId);
		return;
	}
	if (request.op === "steer") {
		const queued = loading.get(request.runId);
		if (queued) queued.push(request.steer);
		else live.get(request.runId)?.steer(request.steer);
		return;
	}
	if (request.op === "cancel-steer") {
		const queued = loading.get(request.runId);
		if (queued) {
			const index = queued.findIndex(steer => steer.id === request.steerId);
			if (index >= 0) queued.splice(index, 1);
			post({ type: "steer-cancelled", requestId: request.requestId, outcome: "cancelled" });
			return;
		}
		const handle = live.get(request.runId);
		post({ type: "steer-cancelled", requestId: request.requestId, outcome: handle ? handle.cancelSteer(request.steerId) : "not-running" });
		return;
	}
	if (request.op === "interrupt-steer") {
		const handle = live.get(request.runId);
		// Still loading: the steers go with the run's first request.
		const outcome = handle ? await handle.interruptForSteer(request.steerIds) : loading.has(request.runId) ? "next" : "not-running";
		post({ type: "steer-interrupted", requestId: request.requestId, outcome });
		return;
	}
	if (request.op === "abort-tool") {
		const handle = live.get(request.runId);
		post({ type: "tool-aborted", requestId: request.requestId, outcome: handle ? handle.abortToolCall(request.toolCallId) : "not-running" });
		return;
	}
	if (request.op === "confirm-answer") {
		live.get(request.runId)?.answerConfirm(request);
		return;
	}
	if (request.op === "confirm-shown") {
		live.get(request.runId)?.showConfirm(request.confirmId, request.shown);
		return;
	}
	if (request.op === "task-watch-reply") {
		taskWatchCalls.reply(request.callId, request.reply);
		return;
	}
	if (request.op === "ask-user-reply") {
		askCalls.reply(request.callId, request.reply);
		return;
	}
	if (request.op === "message-offer-reply") {
		offerCalls.reply(request.callId, request.reply);
		return;
	}
	if (request.op === "image-gen-reply") {
		imageGenCalls.reply(request.callId, request.reply);
		return;
	}
	if (request.op === "terminal-reply") {
		terminalCalls.reply(request.callId, request.reply);
		return;
	}
	if (request.op === "discussion-reply") {
		discussionCalls.reply(request.callId, request.reply);
		return;
	}
	if (request.op === "topic-reply") {
		topicCalls.reply(request.callId, request.reply);
		return;
	}
	if (request.op === "subagent-reply") {
		subagentCalls.reply(request.callId, request.reply);
		return;
	}
	if (request.op === "background-command-reply") {
		commandCalls.reply(request.callId, request.reply);
		return;
	}
	if (request.op === "stats") {
		post({ type: "stats", stats: await collectStats() });
		return;
	}
	if (request.op === "load") {
		// The turn that needs it tries again and reports why it failed.
		await whileLoadingCode(loadPi).catch(() => (piModule = null));
		return;
	}
	if (request.op === "models") {
		post({ type: "models", requestId: request.requestId, ...(await listModels()) });
		return;
	}
	if (request.op === "mcp-probe") {
		let result: Awaited<ReturnType<typeof probeMcpServer>>;
		try {
			result = await probeMcpServer(await whileLoadingCode(loadPi), request.server, request.secrets);
		} catch (error) {
			piModule = null;
			result = { ok: false, error: `pi did not load: ${String((error as Error)?.message ?? error)}`, durationMs: 0 };
		}
		post({ type: "mcp-probe", requestId: request.requestId, result });
		return;
	}
	if (request.op === "renew-sign-in") {
		let ready = false;
		try {
			const pi = await whileLoadingCode(loadPi);
			const runtime = await createAccountRuntime(pi.ModelRuntime, config.agentDir, { refreshOnCreate: false });
			ready = await catalogAuth(pi, runtime, authState).ready(request.providerId);
		} catch (error) {
			if (!(error instanceof AccountFilesRefused)) piModule = null;
		}
		post({ type: "renew-sign-in", requestId: request.requestId, ready });
		return;
	}
	if (request.op !== "turn") {
		await handleSignIn(request);
		return;
	}
	const { runId } = request.request;
	let pi: PiModule;
	const queued: HarnessSteer[] = [];
	loading.set(runId, queued);
	try {
		pi = await whileLoadingCode(loadPi);
	} catch (error) {
		piModule = null;
		abortedWhileLoading.delete(runId);
		post({
			type: "result",
			runId,
			result: unstartedResult(runId, "error", "", `pi did not load: ${String((error as Error)?.stack ?? error)}`),
		});
		return;
	} finally {
		loading.delete(runId);
	}
	if (abortedWhileLoading.delete(runId)) {
		post({ type: "result", runId, result: unstartedResult(runId, "aborted", pi.VERSION) });
		return;
	}
	// The task's own env still wins over the shell credentials handed back to its commands.
	const taskEnv = { ...config.toolEnv, ...request.request.taskEnv };
	const { taskId, subagent, ended } = request.request;
	const shared = confirmQueues.get(taskId) ?? { queue: new ConfirmQueue(), runs: 0 };
	shared.runs += 1;
	confirmQueues.set(taskId, shared);
	const forward = (event: HarnessEvent) => post({ type: "event", runId, event });
	const handle = inRun({ runId, ended }, () => startHarnessTurn(
		pi,
		config.agentDir,
		{ ...request.request, taskEnv, taskEnvUnset: config.piOnlyEnvKeys ?? [] },
		subagent ? subagentEvents(forward) : forward,
		{
			onBatch: (leaf) => post({ type: "batch-complete", runId, leaf }),
			onSession: (session) => {
				sessionsCreated += 1;
				sessionGone.register(session, undefined);
			},
			whileLoadingCode,
			onSessionOpened: (cost) => post({ type: "session-opened", runId, ...cost }),
			listedMaxWindow: (provider, id) => listedMaxWindow(chatgptCatalog, provider, id),
			onConfirm: (message) => post({ ...message, runId }),
			confirmQueue: shared.queue,
			// Never for a subagent: a question is its answer to its parent, the threads are the conversation's, and it starts none of its own.
			...(subagent ? {} : {
				askUser: (call: HarnessAskCall) => askCalls.call(runId, call),
				replyInDiscussion: (call: HarnessDiscussionCall) => discussionCalls.call(runId, call),
				callTopic: (call: HarnessTopicCall) => topicCalls.call(runId, call),
				launchSubagent: (call: HarnessSubagentCall) => subagentCalls.call(runId, call),
			}),
			...(request.request.hostCommands ? { runCommand: (call: HarnessCommandCall) => commandCalls.call(runId, call) } : {}),
			...(request.request.taskWatch ? { callTaskWatch: (call: Parameters<TaskWatchCalls["call"]>[1]) => taskWatchCalls.call(runId, call) } : {}),
			...(request.request.messageOffers ? { callOffer: (call: HarnessCardCall) => offerCalls.call(runId, call) } : {}),
			guardAuth: (runtime) => guardProviderAuth(pi, runtime, authState),
			...(request.request.imageGen ? { generateImage: (call: HarnessImageGenCall, signal: AbortSignal | undefined) => imageGenCalls.call(runId, call, signal) } : {}),
			...(request.request.terminal ? { readTerminal: (call: HarnessTerminalCall) => terminalCalls.call(runId, call) } : {}),
			prepareRuntime: async (runtime) => {
				await applyChatgptCatalogs(runtime, chatgptCatalog, { refresh: false, onError: onCatalogError, auth: catalogAuth(pi, runtime, authState) });
				applyAnthropicFloor(runtime);
				applyBedrockFloor(runtime);
			},
		},
	));
	live.set(runId, handle);
	for (const steer of queued) handle.steer(steer);
	const result = await handle.done;
	live.delete(runId);
	taskWatchCalls.endRun(runId);
	askCalls.endRun(runId);
	offerCalls.endRun(runId);
	imageGenCalls.endRun(runId);
	terminalCalls.endRun(runId);
	discussionCalls.endRun(runId);
	topicCalls.endRun(runId);
	subagentCalls.endRun(runId);
	commandCalls.endRun(runId);
	shared.runs -= 1;
	if (shared.runs === 0) confirmQueues.delete(taskId);
	turnsServed += 1;
	post({ type: "result", runId, result });
});
