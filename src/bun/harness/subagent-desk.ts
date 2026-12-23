/**
 * The host's side of a chat's subagents: each runs as a run of its own in an account's worker, beside the parent's turns,
 * so a launch never waits and one child's end never waits for another. The ledger holds what must survive this process
 * (`subagent-state.ts`); this holds the children at work. `HarnessConversations` brings the results to the agent.
 * decisions/2026/12/23/async-subagents.md
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { HarnessActiveSubagent, HarnessApproval, HarnessApprovalBinding, HarnessConversationEvent, HarnessSubagentState, HarnessToolAbortOutcome } from "../../shared/harness-conversation";
import { ABORTABLE_TOOLS } from "../../shared/harness-conversation";
import { visibleApprovalText } from "../../shared/visible-text";
import { createLogger } from "../logger";
import type { Lease } from "../restart-gate";
import type { HarnessAccountWorker } from "./account-worker";
import { answers, type LiveApproval, liveApproval } from "./approval-view";
import { visibleSummary } from "./approvals";
import { appendLedger, readLedger } from "./ledger";
import { DEV3_INSTANCE } from "./lock";
import { type HarnessConfirmMessage, type HarnessEvent, type HarnessTurnRequest, type HarnessTurnResult, SUBAGENT_CONFIRM_WAIT, SUBAGENT_DIR, SUBAGENT_EVENT_TASK_CHARS, USAGE_LIMITS_EVENT } from "./protocol";
import { lostSubagentResults, subagentAlive, subagentAnswerFile, type SubagentRecord, subagentState } from "./subagent-state";
import { DEFAULT_SUBAGENT_LIMITS, type HarnessSubagentCall, type HarnessSubagentReply, MAX_OUTSTANDING_SUBAGENTS, MAX_RUNNING_SUBAGENTS, NO_USAGE, type SubagentDetails, subagentHandle, subagentLabel, type SubagentLimits, subagentRequest, subagentSessionId, subagentWallMs } from "./subagents";
import { clipToolArgs, subagentUsage, toolProgressTail, toolResultView } from "./tool-view";
import { ToolProgress } from "./tool-progress";
import { findHarnessSessionFile, readHarnessUsage } from "./transcript";

const log = createLogger("harness-subagents");

export interface SubagentDeskLimits extends SubagentLimits {
	running: number;
	outstanding: number;
}

export interface SubagentDeskDeps {
	push: (event: HarnessConversationEvent) => void;
	now: () => number;
	liveConfirmMs: () => number;
	limits?: Partial<SubagentDeskLimits>;
}

/** One conversation: `key` is its id, `dir` its folder. */
export interface SubagentChat {
	projectId: string;
	key: string;
	dir: string;
	/** Holds an app restart off until the child's result is with the agent; null while dev3 restarts. */
	lease: () => Lease | null;
	/** The list changed: every view hears it. */
	changed: () => void;
	/** A child asks the user, or stopped asking. */
	confirm: (approval: HarnessApproval | null) => void;
	/** A child's end is recorded. Resolves once its result is on its way to the agent, or waits for a later turn. */
	ended: () => Promise<void>;
	/** Whether the account pays for `model` by subscription, for a child no worker reported on. */
	subscription: (provider: string) => boolean;
}

type StopCause = "cancelled" | "user-aborted";

interface LiveChild {
	chat: SubagentChat;
	id: string;
	runId: string;
	toolCallId: string;
	handle: string;
	label: string;
	role: "worker" | "scout";
	model?: string;
	modelLabel?: string;
	task: string;
	taskTruncated: boolean;
	startedAt: string;
	request: HarnessTurnRequest;
	wallMs: number;
	/** The worker it runs in, asked for as its slot frees: one retired meanwhile is never used. */
	open: () => Promise<HarnessAccountWorker>;
	/** Takes what the provider says of that account's limits. */
	noteUsage?: (event: HarnessEvent) => void;
	lease: Lease;
	/** Shared with its worker: the user's change of permissions reaches a running child at once. */
	approvals: Int32Array;
	state: "queued" | "running";
	worker?: HarnessAccountWorker;
	stop?: { cause: StopCause; quiet: boolean };
	live: LiveApproval | null;
	/** Its calls running now, by id, each to its tool's name. */
	running: Map<string, string>;
	toolCalls: number;
	progress: ToolProgress;
	queuedAt: number;
	beganAt?: number;
	done: Promise<void>;
	settle: () => void;
}

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value.slice(0, 200) : null);
const clip = (value: string, max: number): string => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

export class SubagentDesk {
	private readonly chats = new Map<string, LiveChild[]>();
	private readonly reconciling = new Map<string, Promise<void>>();
	private readonly limits: SubagentDeskLimits;

	constructor(private readonly deps: SubagentDeskDeps) {
		this.limits = { ...DEFAULT_SUBAGENT_LIMITS, running: MAX_RUNNING_SUBAGENTS, outstanding: MAX_OUTSTANDING_SUBAGENTS, ...deps.limits };
	}

	private of(key: string): LiveChild[] {
		return this.chats.get(key) ?? [];
	}

	/** Children of the chat this dev3 runs or has queued. */
	count(key: string): number {
		return this.of(key).length;
	}

	/**
	 * Records the child and answers at once. The record is written first, so a child that ends before the agent reads
	 * this answer already has the id its result names.
	 */
	launch(chat: SubagentChat, parent: HarnessTurnRequest, call: HarnessSubagentCall, open: LiveChild["open"], noteUsage?: LiveChild["noteUsage"]): HarnessSubagentReply {
		const live = this.of(chat.key);
		if (live.length >= this.limits.outstanding) {
			return { ok: false, error: `not started: ${live.length} subagents already run or wait. Start more once some have ended` };
		}
		const lease = chat.lease();
		if (!lease) return { ok: false, error: "not started: dev3 is restarting" };
		try {
			const { params } = call;
			const spawn = this.nextSpawn(chat.dir, parent);
			const approvals = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
			Atomics.store(approvals, 0, parent.approvals instanceof Int32Array ? Atomics.load(parent.approvals, 0) : Number(parent.approvals === true));
			const request: HarnessTurnRequest = { ...subagentRequest(parent, spawn, params, call.model, call.parentSessionFile), approvals, liveConfirmMs: this.deps.liveConfirmMs() };
			let settle: () => void = () => {};
			const done = new Promise<void>((resolve) => (settle = resolve));
			const child: LiveChild = {
				chat, id: request.runId, runId: parent.runId, toolCallId: call.toolCallId, handle: subagentHandle(request.runId), label: subagentLabel(params), role: params.role ?? "worker",
				...(call.model ? { model: `${call.model.provider}/${call.model.id}` } : {}), ...(call.modelLabel ? { modelLabel: call.modelLabel } : {}),
				task: params.task, taskTruncated: params.taskTruncated === true, startedAt: new Date(this.deps.now()).toISOString(), request, wallMs: subagentWallMs(params.timeoutMinutes, this.limits), open, noteUsage, lease, approvals,
				state: "queued", live: null, running: new Map(), toolCalls: 0, queuedAt: performance.now(), done, settle,
				progress: new ToolProgress((toolCallId, tail) => this.push(child, { kind: "subagent-tool-progress", subagentId: child.id, toolCallId, tail })),
			};
			const { id, runId, toolCallId, handle, label, role, model, modelLabel } = child;
			appendLedger(chat.dir, { type: "subagent-started", at: child.startedAt, id, runId, toolCallId, handle, label, role, ...(model ? { model } : {}), ...(modelLabel ? { modelLabel } : {}), sessionId: request.sessionId, pid: process.pid, instance: DEV3_INSTANCE });
			this.chats.set(chat.key, [...live, child]);
			this.schedule(chat.key);
			chat.changed();
			return { ok: true, subagentId: id, handle, label, role, state: child.state };
		} catch (error) {
			lease.release();
			throw error;
		}
	}

	/** The run's next child, by number: it goes on counting after a planned restart, and never reuses a session. */
	private nextSpawn(dir: string, parent: HarnessTurnRequest): string {
		let spawn = readLedger(dir).filter((record) => record.type === "subagent-started" && record.runId === parent.runId).length + 1;
		while (findHarnessSessionFile(join(dir, SUBAGENT_DIR), subagentSessionId(parent.sessionId, parent.runId, String(spawn)))) spawn++;
		return String(spawn);
	}

	private schedule(key: string): void {
		const live = this.of(key);
		let free = this.limits.running - live.filter((child) => child.state === "running").length;
		for (const child of live) {
			if (free <= 0) return;
			if (child.state !== "queued" || child.stop) continue;
			free--;
			child.state = "running";
			child.beganAt = performance.now();
			void this.run(child).then((result) => this.finish(child, result));
		}
	}

	/** The one place a child starts working. */
	private async run(child: LiveChild): Promise<HarnessTurnResult> {
		const { model, modelLabel, role, label, toolCallId } = child;
		this.push(child, { kind: "subagent-started", subagentId: child.id, toolCallId, label: visibleSummary(label), role, model: model ? visibleSummary(model) : null, modelLabel: modelLabel ? visibleSummary(modelLabel) : null, task: shownTask(child.task), startedAt: new Date(this.deps.now()).toISOString() });
		for (let attempt = 1; ; attempt++) {
			let result: HarnessTurnResult;
			try {
				const worker = await child.open();
				if (child.stop) return unstarted(child.id, "aborted");
				child.worker = worker;
				result = await worker.runTurn(child.request, (event) => this.onEvent(child, event), { wallMs: child.wallMs, idleMs: this.limits.idleMs, abortGraceMs: this.limits.abortGraceMs }, (message) => this.onConfirm(child, message));
			} catch (error) {
				return unstarted(child.id, child.stop ? "aborted" : "error", String((error as Error)?.message ?? error));
			}
			// Its worker was being recycled and never took it: a fresh one does.
			if (attempt > 1 || child.stop || result.promptSent !== false || result.stopCause !== "worker-stopped") return result;
		}
	}

	private push(child: LiveChild, event: DistributedEvent): void {
		const { chat } = child;
		this.deps.push({ projectId: chat.projectId, taskId: chat.key, runId: child.runId, ...event } as HarnessConversationEvent);
	}

	/** The child's own tool calls, each field checked before it reaches a view. */
	private onEvent(child: LiveChild, event: HarnessEvent): void {
		if (event.type === USAGE_LIMITS_EVENT) return child.noteUsage?.(event);
		// A call codemode makes inside the child's own is not stored with the child either (review 2571 W3).
		const toolCallId = typeof event.parentToolCallId === "string" ? null : text(event.toolCallId);
		if (event.type === SUBAGENT_CONFIRM_WAIT || !toolCallId) return;
		const subagentId = child.id;
		if (event.type === "tool_execution_start") {
			const name = text(event.toolName) ?? "tool";
			child.toolCalls++;
			child.running.set(toolCallId, name);
			this.push(child, { kind: "subagent-tool-started", subagentId, toolCallId, name, args: clipToolArgs(name, event.args) });
		} else if (event.type === "tool_execution_update") child.progress.update(toolCallId, toolProgressTail(event.partialResult));
		else if (event.type === "tool_execution_end") {
			child.running.delete(toolCallId);
			child.progress.end(toolCallId);
			this.push(child, { kind: "subagent-tool-ended", subagentId, toolCallId, result: toolResultView(event.result, event.isError === true, { toolName: text(event.toolName) ?? undefined, durationMs: event.durationMs }) });
		}
	}

	private onConfirm(child: LiveChild, message: HarnessConfirmMessage): void {
		const { chat } = child;
		// It waited behind another child's question, and everything was stopped meanwhile: nobody is asked.
		if (message.type === "confirm" && child.stop) return;
		if (message.type === "confirm") child.live = liveApproval(message, this.deps.now(), this.deps.liveConfirmMs(), { id: child.id, label: visibleSummary(child.label) });
		else if (child.live?.confirmId === message.confirmId) child.live = null;
		else return;
		chat.confirm(child.live?.approval ?? null);
		chat.changed();
	}

	/** The oldest question of a child the user has not answered. */
	approval(key: string): HarnessApproval | null {
		for (const { live } of this.of(key)) if (live && !live.answered) return live.approval;
		return null;
	}

	/** The user's answer to a child's live confirm; false when no child asks that. */
	decide(key: string, binding: HarnessApprovalBinding, run: boolean): boolean {
		const child = this.of(key).find((each) => each.live && answers(each.live, binding, run));
		if (!child?.live || !child.worker) return false;
		child.live.answered = true;
		child.worker.answerConfirm(child.id, { confirmId: child.live.confirmId, argsHashes: binding.argsHashes, run });
		child.chat.changed();
		return true;
	}

	/** The user's change of permissions, for every child at work or queued. */
	setApprovals(key: string, on: boolean): void {
		for (const child of this.of(key)) Atomics.store(child.approvals, 0, Number(on));
	}

	async abortTool(key: string, subagentId: string, toolCallId: string): Promise<HarnessToolAbortOutcome> {
		const child = this.of(key).find((each) => each.id === subagentId);
		if (!child?.worker || child.stop) return "stale";
		if (!toolCallId) return "unknown";
		const name = child.running.get(toolCallId);
		if (name === undefined) return "not-running";
		if (!ABORTABLE_TOOLS.has(name)) return "unsupported";
		return child.worker.abortToolCall(child.id, toolCallId).catch(() => "not-running" as const);
	}

	/**
	 * Stops one child, or every one. The first stop names the cause; `quiet` holds once anyone asked for it. A child that
	 * finished first keeps its result. Returns how many it reached.
	 */
	stop(key: string, cause: StopCause, options: { id?: string; ids?: ReadonlySet<string>; quiet?: boolean } = {}): number {
		const { id, ids, quiet = false } = options;
		const wanted = this.of(key).filter((child) => (id === undefined || child.id === id) && (!ids || ids.has(child.id)));
		// Marked first: a slot one of them frees must not start the next.
		const queued = wanted.filter((child) => child.state === "queued" && !child.stop);
		for (const child of wanted) child.stop = { cause: child.stop?.cause ?? cause, quiet: quiet || child.stop?.quiet === true };
		for (const child of queued) void this.finish(child, unstarted(child.id, "aborted"));
		for (const child of wanted) if (child.state === "running") child.worker?.abort(child.id, this.limits.abortGraceMs);
		wanted[0]?.chat.changed();
		return wanted.length;
	}

	/** Resolves once every child of the chat, or those of `ids`, has ended and its result is recorded and handed on. */
	async settled(key: string, ids?: ReadonlySet<string>): Promise<void> {
		await Promise.all(this.of(key).flatMap((child) => (!ids || ids.has(child.id) ? [child.done] : [])));
	}

	private async finish(child: LiveChild, result: HarnessTurnResult): Promise<void> {
		const { chat } = child;
		child.progress.close();
		const now = performance.now();
		const beganAt = child.beganAt ?? now;
		const deadline = result.stopCause === "wall-deadline" || result.stopCause === "idle-deadline" ? result.stopCause : undefined;
		const settled = result.outcome === "settled";
		const details: SubagentDetails = {
			subagentId: child.id, toolCallId: child.toolCallId, label: child.label, role: child.role,
			...(child.model ? { model: child.model } : {}), ...(child.modelLabel ? { modelLabel: child.modelLabel } : {}),
			...(child.taskTruncated ? { taskTruncated: true as const } : {}),
			...(result.sessionFile ? { sessionFile: relative(chat.dir, result.sessionFile) } : {}),
			outcome: result.outcome,
			// It finished before the stop reached it: that is what happened.
			...(settled ? {} : child.stop ? { stopCause: child.stop.cause } : deadline ? { stopCause: deadline } : {}),
			...(result.error && !settled ? { error: clip(result.error, 2_000) } : {}),
			usage: result.usage ?? NO_USAGE,
			durationMs: Math.round(now - beganAt),
			queuedMs: Math.round(beganAt - child.queuedAt),
			notRun: (result.parked ?? []).map((call) => ({ name: call.name, summary: call.summary, gated: call.gated })),
			toolCalls: child.toolCalls,
		};
		try {
			this.record(chat.dir, child.request.sessionId, details, result.lastText, child.stop?.quiet === true);
		} catch (error) {
			// Its start stays on record with nothing at work behind it: the next look at the chat ends it as interrupted.
			log.error("A subagent's result could not be stored", { chat: chat.key.slice(0, 8), error: String(error) });
		}
		const left = this.of(chat.key).filter((each) => each !== child);
		if (left.length) this.chats.set(chat.key, left);
		else this.chats.delete(chat.key);
		if (child.live) {
			child.live = null;
			chat.confirm(null);
		}
		this.schedule(chat.key);
		this.push(child, { kind: "subagent-ended", subagentId: child.id, outcome: details.outcome, usage: subagentUsage(details.usage), durationMs: details.durationMs });
		chat.changed();
		try {
			await chat.ended();
		} catch (error) {
			log.warn("A subagent's result was not handed on; it goes with the next turn", { chat: chat.key.slice(0, 8), error: String(error) });
		} finally {
			child.lease.release();
			child.settle();
		}
	}

	private record(dir: string, sessionId: string, details: SubagentDetails, answer: string, quiet: boolean): void {
		if (answer) {
			mkdirSync(join(dir, SUBAGENT_DIR), { recursive: true });
			writeFileSync(subagentAnswerFile(dir, sessionId), answer);
		}
		appendLedger(dir, { type: "subagent-ended", at: new Date(this.deps.now()).toISOString(), id: details.subagentId, notice: randomUUID(), details, ...(quiet ? { quiet: true as const } : {}) });
	}

	/** The children at work, in launch order: this dev3's own, then another's, which only that one can stop. */
	active(key: string, dir: string): HarnessActiveSubagent[] {
		const own = this.of(key);
		const ids = new Set(own.map((child) => child.id));
		const shown = (child: LiveChild | SubagentRecord, state: HarnessSubagentState, task: string): HarnessActiveSubagent => ({
			subagentId: child.id, handle: child.handle, label: visibleSummary(child.label), role: child.role, toolCallId: child.toolCallId, state,
			model: child.model ? visibleSummary(child.model) : null, modelLabel: child.modelLabel ? visibleSummary(child.modelLabel) : null, task, startedAt: child.startedAt,
		});
		const elsewhere = subagentState(readLedger(dir)).children.filter((child) => !ids.has(child.id) && child.pid !== process.pid && subagentAlive(child));
		return [
			...own.map((child) => shown(child, child.stop ? "stopping" : child.live && !child.live.answered ? "approval" : child.state, shownTask(child.task))),
			...elsewhere.map((child) => ({ ...shown(child, "running", ""), elsewhere: true as const })),
		];
	}

	/** Whether another dev3 runs children of the chat: only that one can stop them or change their permissions. */
	elsewhere(dir: string): boolean {
		return subagentState(readLedger(dir)).children.some((child) => child.pid !== process.pid && subagentAlive(child));
	}

	/**
	 * Ends, as interrupted, the children whose dev3 is gone. They are never started again by dev3: nobody knows what they
	 * already did. Safe at any time and from any dev3, as the first record that ends a child wins.
	 */
	reconcile(chat: SubagentChat): Promise<void> {
		const running = this.reconciling.get(chat.key);
		if (running) return running;
		const run = this.endDead(chat).finally(() => this.reconciling.delete(chat.key));
		this.reconciling.set(chat.key, run);
		return run;
	}

	/** Children on record whose dev3 is gone: what {@link reconcile} would end. */
	dead(chat: SubagentChat): SubagentRecord[] {
		const own = new Set(this.of(chat.key).map((child) => child.id));
		return subagentState(readLedger(chat.dir)).children.filter((child) => !child.end && !own.has(child.id) && (child.pid === process.pid || !subagentAlive(child)));
	}

	private async endDead(chat: SubagentChat): Promise<void> {
		const found = this.dead(chat);
		for (const child of found) {
			const usage = await this.storedUsage(chat, child);
			// Another dev3 may have ended it while its session was read.
			if (!this.dead(chat).some((each) => each.id === child.id)) continue;
			const { id, toolCallId, label, role, model, modelLabel, sessionId } = child;
			const file = findHarnessSessionFile(join(chat.dir, SUBAGENT_DIR), sessionId);
			this.record(chat.dir, sessionId, {
				subagentId: id, toolCallId, label, role, ...(model ? { model } : {}), ...(modelLabel ? { modelLabel } : {}), ...(file ? { sessionFile: relative(chat.dir, file) } : {}),
				outcome: "interrupted", error: "dev3 exited while it worked, and did not start it again", usage, durationMs: 0, queuedMs: 0, notRun: [],
			}, "", false);
		}
		if (found.length) chat.changed();
	}

	private async storedUsage(chat: SubagentChat, child: SubagentRecord): Promise<SubagentDetails["usage"]> {
		try {
			const read = await readHarnessUsage(join(chat.dir, SUBAGENT_DIR), child.sessionId);
			const cost = Object.values(read.costByProvider).reduce((sum, each) => sum + each, 0);
			return { ...read.tokens, cost, priced: cost > 0, billing: read.model && chat.subscription(read.model.provider) ? "subscription" : "api" };
		} catch {
			return NO_USAGE;
		}
	}

	/** Sends again, once, what a failed turn took and pi never stored. Only under the chat's lock, or with no turn anywhere. */
	returnLost(dir: string, sessionFile: string | null): boolean {
		const { again, told } = lostSubagentResults(readLedger(dir), sessionFile);
		const at = () => new Date(this.deps.now()).toISOString();
		for (const id of told) appendLedger(dir, { type: "subagent-told", at: at(), id });
		for (const id of again) appendLedger(dir, { type: "subagent-notice", at: at(), id, notice: randomUUID() });
		return again.length + told.length > 0;
	}
}

type DistributedEvent = HarnessConversationEvent extends infer Event ? (Event extends HarnessConversationEvent ? Omit<Event, "projectId" | "taskId" | "runId"> : never) : never;

/** Clipped again once visible: each invisible character grows about tenfold (review 2676 R3). */
const shownTask = (task: string): string => clip(visibleApprovalText(clip(task, SUBAGENT_EVENT_TASK_CHARS)), SUBAGENT_EVENT_TASK_CHARS);

function unstarted(runId: string, outcome: HarnessTurnResult["outcome"], error?: string): HarnessTurnResult {
	return { runId, outcome, ...(error ? { error } : {}), extensionErrors: [], piVersion: "", contextMessages: 0, lastText: "", activeTools: [], durationMs: 0, promptSent: false };
}
