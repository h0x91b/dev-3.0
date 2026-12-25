/**
 * The host's side of a chat's subagents: each runs as a run of its own in an account's worker, beside the parent's turns,
 * so a launch never waits and one child's end never waits for another. The ledger holds what must survive this process
 * (`subagent-state.ts`); this holds the children at work. `HarnessConversations` brings the results to the agent.
 * decisions/2026/12/23/async-subagents.md
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { HarnessActiveSubagent, HarnessApproval, HarnessApprovalBinding, HarnessConversationEvent, HarnessSubagentState, HarnessThinkingLevel, HarnessToolAbortOutcome } from "../../shared/harness-conversation";
import { ABORTABLE_TOOLS } from "../../shared/harness-conversation";
import { visibleApprovalText } from "../../shared/visible-text";
import { createLogger } from "../logger";
import type { Lease } from "../restart-gate";
import type { HarnessAccountWorker } from "./account-worker";
import { answers, type LiveApproval, liveApproval } from "./approval-view";
import { visibleSummary } from "./approvals";
import type { HarnessImageGenCall, HarnessImageGenHost } from "./image-gen-tool";
import type { HarnessTerminalHost } from "./terminal-tool";
import { appendLedger, readLedger } from "./ledger";
import { DEV3_INSTANCE } from "./lock";
import { type HarnessConfirmMessage, type HarnessEvent, type HarnessTurnRequest, type HarnessTurnResult, SUBAGENT_CONFIRM_WAIT, SUBAGENT_DIR, SUBAGENT_EVENT_TASK_CHARS, USAGE_LIMITS_EVENT } from "./protocol";
import { keepStartedKind, kindInstructions, readStartedKind } from "./subagent-kind-launch";
import { dropHeldSubagent, type HeldSubagent, holdSubagent, isSubagentHeld, readHeldSubagent } from "./subagent-held";
import { lostSubagentResults, subagentAlive, subagentAnswerFile, type SubagentRecord, subagentState } from "./subagent-state";
import type { SubagentKind } from "../../shared/harness-subagent-kinds";
import type { HarnessSubagentRole, OwnSubagentRef, RouteProblem, SubagentCallChoice, SubagentRoute } from "../../shared/harness-subagent-roles";
import type { OpenedRoute, PreparedSubagent, SubagentFailedEnd, SubagentSpawn } from "./subagent-routing";
import { DEFAULT_SUBAGENT_LIMITS, type HarnessSubagentCall, type HarnessSubagentReply, MAX_OUTSTANDING_SUBAGENTS, MAX_RUNNING_SUBAGENTS, NO_USAGE, type SubagentDetails, routedRequest, subagentHandle, subagentLabel, type SubagentLimits, type SubagentParams, subagentRequest, subagentRoleName, subagentSessionId, subagentWallMs } from "./subagents";
import { clipToolArgs, subagentUsage, toolProgressTail, toolResultView } from "./tool-view";
import { ToolProgress } from "./tool-progress";
import { readHarnessUsage } from "./session-usage";
import { findHarnessSessionFile } from "./transcript";

const log = createLogger("harness-subagents");

export interface SubagentDeskLimits extends SubagentLimits {
	running: number;
	outstanding: number;
}

export interface SubagentDeskDeps {
	push: (event: HarnessConversationEvent) => void;
	now: () => number;
	liveConfirmMs: () => number;
	/** Takes what a child's provider says of the limits of the account it runs on. */
	usageSink?: (accountId: string) => (event: HarnessEvent) => void;
	limits?: Partial<SubagentDeskLimits>;
}

/** Who runs one chat's children (`subagent-routing.ts`), with the extensions of the turn that started them. */
export interface SubagentRoutes {
	/** Checks the model and effort a call names; the error is for its agent, and nothing has started. */
	named: (call: { role: HarnessSubagentRole; own?: SubagentKind; model?: string; effort?: HarnessThinkingLevel }) => Promise<{ ok: true; asked?: SubagentCallChoice } | { ok: false; error: string }>;
	prepare: (spawn: SubagentSpawn, signal: AbortSignal) => Promise<PreparedSubagent>;
	open: (route: SubagentRoute, role: HarnessSubagentRole, own?: OwnSubagentRef) => Promise<OpenedRoute>;
	/** Its provider turned a child away, or its turn failed otherwise. */
	failed: (route: SubagentRoute, end: SubagentFailedEnd) => void;
	/** The user's context limits of the account a child runs on. */
	contextLimits: (accountId: string) => HarnessTurnRequest["contextLimits"];
}

/** What {@link HeldSubagent} does not keep, read fresh for the child's start. */
export interface HeldSubagentStart {
	routes: SubagentRoutes;
	request: Pick<HarnessTurnRequest, "cwd" | "taskEnv" | "claudeDir" | "extensionPaths" | "trustedExtensions">;
	approvals: boolean;
}

/** One conversation: `key` is its id, `dir` its folder. */
export interface SubagentChat {
	projectId: string;
	key: string;
	dir: string;
	/** Holds an app restart off until the child's result is with the agent; null while a restart lets no new work begin. */
	lease: () => Lease | null;
	/** A restart runs, or a person asked for one that waits: a child that has not begun does not begin now. */
	restarting: () => boolean;
	/** Runs once that is over without a restart. */
	afterRestart: (run: () => void) => void;
	/** The list changed: every view hears it. */
	changed: () => void;
	/** A child asks the user, or stopped asking. */
	confirm: (approval: HarnessApproval | null) => void;
	/** A child's end is recorded. Resolves once its result is on its way to the agent, or waits for a later turn. */
	ended: () => Promise<void>;
	/** Image generation for the chat's workers, on the user's own setting; absent: none. */
	imageGen?: HarnessImageGenHost;
	/** The task's terminal, for the chat's workers; absent: none. */
	terminal?: HarnessTerminalHost;
	/** The task's worktree, where a worker's source images are. */
	worktreePath?: string;
	/** Whether the chat's account pays the provider by subscription: for a child from before roles had accounts. */
	subscription: (provider: string) => boolean;
}

/** A live confirm that waits for the user; `show` runs or holds its time to answer. */
export interface LiveQuestion {
	live: LiveApproval;
	show: (shown: boolean) => void;
}

type StopCause = "cancelled" | "user-aborted";

interface LiveChild {
	chat: SubagentChat;
	id: string;
	runId: string;
	toolCallId: string;
	handle: string;
	label: string;
	role: HarnessSubagentRole;
	own?: OwnSubagentRef;
	/** Fixed before it waits for a slot; from then on only the user moves it, when its account fails before it begins. */
	route?: SubagentRoute;
	problem?: RouteProblem;
	task: string;
	taskTruncated: boolean;
	startedAt: string;
	request: HarnessTurnRequest;
	wallMs: number;
	routes: SubagentRoutes;
	spawn: SubagentSpawn;
	/** Its route is being settled, also while a restart waits: the user may be answering. */
	routing: boolean;
	/** Ends the wait for its route, which may be the user's to give. */
	settingUp: AbortController;
	noteUsage?: (event: HarnessEvent) => void;
	/** Epoch ms; `beganAt` is for durations. */
	turnStartedAt?: number;
	/** Null while a restart holds it back: a child that has not begun holds no restart. */
	lease: Lease | null;
	/** Shared with its worker: the user's change of permissions reaches a running child at once. */
	approvals: Int32Array;
	state: "setup" | "queued" | "running";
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

	/** The user's own subagent the child behind `handle` started as; null when it was a built-in one. */
	startedKind(chat: SubagentChat, handle: string): SubagentKind | null {
		const child = subagentState(readLedger(chat.dir)).children.find((each) => each.handle === handle);
		return child?.own ? readStartedKind(chat.dir, child.sessionId) : null;
	}

	/**
	 * Records the child and answers at once. The record is written first, so a child that ends before the agent reads
	 * this answer already has the id its result names.
	 */
	launch(chat: SubagentChat, parent: HarnessTurnRequest, call: Omit<HarnessSubagentCall, "params"> & { params: SubagentParams }, routes: SubagentRoutes, asked?: SubagentCallChoice, kind?: SubagentKind): HarnessSubagentReply {
		const live = this.of(chat.key);
		if (live.length >= this.limits.outstanding) {
			return { ok: false, error: `not started: ${live.length} subagents already run or wait. Start more once some have ended` };
		}
		const { restartOf } = call.params;
		const replaced = restartOf === undefined ? null : this.restarted(chat, restartOf, call.params.role, kind);
		if (replaced && "error" in replaced) return { ok: false, error: replaced.error };
		const lease = chat.lease();
		try {
			const { params } = call;
			const spawn = this.nextSpawn(chat.dir, parent);
			const approvals = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
			Atomics.store(approvals, 0, parent.approvals instanceof Int32Array ? Atomics.load(parent.approvals, 0) : Number(parent.approvals === true));
			const request: HarnessTurnRequest = { ...subagentRequest(parent, spawn, params, call.parentSessionFile, kind && kindInstructions(kind)), approvals, liveConfirmMs: this.deps.liveConfirmMs() };
			const label = subagentLabel(params);
			const own = kind && { id: kind.id, name: kind.name };
			const child = this.child({
				chat, id: request.runId, runId: parent.runId, toolCallId: call.toolCallId, handle: subagentHandle(request.runId), label, role: params.role, ...(own ? { own } : {}),
				task: params.task, taskTruncated: params.taskTruncated === true, startedAt: new Date(this.deps.now()).toISOString(), request, wallMs: subagentWallMs(params.timeoutMinutes, this.limits), routes, lease, approvals,
				spawn: { childId: request.runId, label, role: params.role, ...(kind ? { own: { id: kind.id, name: kind.name, choice: kind.choice } } : {}), ...(params.images?.length ? { images: params.images } : {}), ...(asked ? { asked } : {}), ...(replaced ? { replaces: replaced } : {}) },
			});
			const { id, runId, toolCallId, handle, role } = child;
			if (kind) keepStartedKind(chat.dir, request.sessionId, kind);
			appendLedger(chat.dir, { type: "subagent-started", at: child.startedAt, id, runId, toolCallId, handle, label, role, ...(own ? { own } : {}), ...(replaced ? { restartOf: replaced.id } : {}), sessionId: request.sessionId, pid: process.pid, instance: DEV3_INSTANCE });
			this.chats.set(chat.key, [...live, child]);
			this.schedule(chat.key);
			chat.changed();
			return { ok: true, subagentId: id, handle, label, role, ...(own ? { own } : {}), state: child.lease ? child.state : "held", ...(asked?.modelLabel ? { model: asked.modelLabel } : {}) };
		} catch (error) {
			lease?.release();
			throw error;
		}
	}

	private child(facts: Omit<LiveChild, "state" | "routing" | "settingUp" | "live" | "running" | "toolCalls" | "queuedAt" | "done" | "settle" | "progress">): LiveChild {
		let settle: () => void = () => {};
		const done = new Promise<void>((resolve) => (settle = resolve));
		const child: LiveChild = {
			...facts, state: facts.route ? "queued" : "setup", routing: false, settingUp: new AbortController(), live: null, running: new Map(), toolCalls: 0, queuedAt: performance.now(), done, settle,
			progress: new ToolProgress((toolCallId, tail) => this.push(child, { kind: "subagent-tool-progress", subagentId: child.id, toolCallId, tail })),
		};
		return child;
	}

	/** The failed child a `restartOf` names: only one the user pressed Restart on, and only once. */
	private restarted(chat: SubagentChat, handle: string, role: HarnessSubagentRole, kind?: SubagentKind): { id: string; route?: SubagentRoute } | { error: string } {
		const { children } = subagentState(readLedger(chat.dir));
		const child = children.find((each) => each.handle === handle);
		if (!child?.restart || !child.end) return { error: `not started: the user did not ask to restart ${handle.slice(0, 40)}` };
		// The user may have changed what their own subagent may do since: then that is what goes on.
		if (child.own?.id !== kind?.id || (!kind && child.role !== role)) return { error: `not started: ${handle} was a ${subagentRoleName(child)}, and what is left of it stays one` };
		const next = children.find((each) => each.restartOf === child.id);
		if (next) return { error: `not started: ${next.handle} already goes on with ${handle}` };
		const moved = kind && !child.route?.asked?.includes("model") && !sameChoice(readStartedKind(chat.dir, child.sessionId)?.choice, kind.choice);
		return { id: child.id, ...(child.route && !moved ? { route: child.route } : {}) };
	}

	/** Settles who runs the child, asking the user when nobody was chosen, and only then lets it wait for a slot. */
	private async route(child: LiveChild): Promise<void> {
		const { chat, routes, spawn } = child;
		const prepared = await routes.prepare(spawn, child.settingUp.signal);
		// Stopped meanwhile: its end is on record.
		if (child.stop) return;
		if (!prepared.ok) {
			child.problem = prepared.problem;
			return this.finish(child, unstarted(child.id, prepared.code === "cancelled" ? "aborted" : "error", prepared.message));
		}
		const { route, images } = prepared;
		child.route = route;
		child.request = routedRequest(child.request, route, images, routes.contextLimits(route.accountId));
		child.queuedAt = performance.now();
		child.state = "queued";
		// Kept with its route before the record names one: the next dev3 finds both or neither.
		if (chat.restarting()) this.keep(child);
		appendLedger(chat.dir, { type: "subagent-routed", at: new Date(this.deps.now()).toISOString(), id: child.id, route });
		this.schedule(chat.key);
		chat.changed();
	}

	/** The run's next child, by number: it goes on counting after a planned restart, and never reuses a session. */
	private nextSpawn(dir: string, parent: HarnessTurnRequest): string {
		let spawn = readLedger(dir).filter((record) => record.type === "subagent-started" && record.runId === parent.runId).length + 1;
		while (findHarnessSessionFile(join(dir, SUBAGENT_DIR), subagentSessionId(parent.sessionId, parent.runId, String(spawn)))) spawn++;
		return String(spawn);
	}

	private schedule(key: string): void {
		const live = this.of(key);
		if (live[0]?.chat.restarting()) return this.hold(live);
		for (const child of live) {
			if (child.state === "running" || child.stop) continue;
			child.lease ??= child.chat.lease();
			if (child.state !== "setup" || child.routing) continue;
			child.routing = true;
			void this.route(child).catch((error) => this.finish(child, unstarted(child.id, "error", String((error as Error)?.message ?? error))));
		}
		let free = this.limits.running - live.filter((child) => child.state === "running").length;
		for (const child of live) {
			if (free <= 0) return;
			if (child.state !== "queued" || child.stop) continue;
			free--;
			child.state = "running";
			child.beganAt = performance.now();
			try {
				// Gone before it starts: a dev3 that dies from here on never starts it again.
				dropHeldSubagent(child.chat.dir, child.request.sessionId);
			} catch (error) {
				void this.finish(child, unstarted(child.id, "error", `not started: ${String((error as Error)?.message ?? error)}`));
				continue;
			}
			void this.run(child).then((result) => (result ? this.finish(child, result) : this.schedule(key)));
		}
	}

	/** A restart a person asked for waits now: what has not begun, in any chat, stops holding it off. */
	holdWaiting(): void {
		for (const live of [...this.chats.values()]) if (live[0]?.chat.restarting()) this.hold(live);
	}

	/** Children that have not begun wait on disk for the restart to be over, and hold it off no longer. */
	private hold(live: LiveChild[]): void {
		const waiting = live.filter((child) => child.state !== "running" && !child.stop);
		if (!waiting.length) return;
		const { chat } = waiting[0];
		chat.afterRestart(() => {
			this.schedule(chat.key);
			chat.changed();
		});
		for (const child of waiting) {
			try {
				if (!isSubagentHeld(chat.dir, child.request.sessionId)) this.keep(child);
				const { lease } = child;
				child.lease = null;
				lease?.release();
			} catch (error) {
				void this.finish(child, unstarted(child.id, "error", `not started: dev3 is about to restart and could not keep it: ${String((error as Error)?.message ?? error)}`));
			}
		}
	}

	private keep({ chat, spawn, route, wallMs, taskTruncated, request }: LiveChild): void {
		holdSubagent(chat.dir, { spawn, route, wallMs, taskTruncated, request });
	}

	/** Children a restart held back in a dev3 that is gone: they never began, so they may begin here. */
	held(chat: SubagentChat): SubagentRecord[] {
		return this.gone(chat).filter((child) => isSubagentHeld(chat.dir, child.sessionId));
	}

	/**
	 * Starts what {@link held} names, each once, on the route it had, or asks for one. Only under the chat's lock: another
	 * dev3 may look at the same moment. One that cannot start ends here, and the caller hands its result on.
	 */
	adopt(chat: SubagentChat, start: (held: HeldSubagent) => HeldSubagentStart | { error: string }): void {
		for (const record of this.held(chat)) {
			const { id, runId, toolCallId, handle, label, role, own, sessionId } = record;
			const held = readHeldSubagent(chat.dir, sessionId);
			const begin = held ? start(held) : { error: "what it was to do could not be read" };
			const at = new Date(this.deps.now()).toISOString();
			if (!held || "error" in begin) {
				this.record(chat.dir, sessionId, { ...recordFacts(record), outcome: "error", error: `not started: ${"error" in begin ? begin.error : ""}`, usage: NO_USAGE, durationMs: 0, queuedMs: 0, notRun: [] }, "", false);
				dropHeldSubagent(chat.dir, sessionId);
				continue;
			}
			appendLedger(chat.dir, { type: "subagent-taken", at, id, pid: process.pid, instance: DEV3_INSTANCE });
			const { route, spawn, wallMs, taskTruncated } = held;
			if (route && !record.route) appendLedger(chat.dir, { type: "subagent-routed", at, id, route });
			const approvals = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
			Atomics.store(approvals, 0, Number(begin.approvals));
			const contextLimits = route ? begin.routes.contextLimits(route.accountId) : undefined;
			const child = this.child({
				chat, id, runId, toolCallId, handle, label, role, ...(own ? { own } : {}), ...(route ? { route } : {}), task: held.request.prompt, taskTruncated, startedAt: at, wallMs, routes: begin.routes, spawn, lease: null, approvals,
				request: { ...held.request, ...(contextLimits ? { contextLimits } : {}), ...begin.request, sessionDir: join(chat.dir, SUBAGENT_DIR), approvals, liveConfirmMs: this.deps.liveConfirmMs() },
			});
			this.chats.set(chat.key, [...this.of(chat.key), child]);
		}
		this.schedule(chat.key);
		chat.changed();
	}

	/** The one place a child starts working. Null: its account failed before it began, so it waits for another route. */
	private async run(child: LiveChild): Promise<HarnessTurnResult | null> {
		const { role, own, label, toolCallId, routes } = child;
		const route = child.route as SubagentRoute;
		const { model, modelLabel } = routeNames(route);
		const started = () => {
			child.turnStartedAt = this.deps.now();
			child.noteUsage = this.deps.usageSink?.(route.accountId);
			this.push(child, { kind: "subagent-started", subagentId: child.id, toolCallId, label: visibleSummary(label), role, ...(own ? { own } : {}), model: model ? visibleSummary(model) : null, modelLabel: modelLabel ? visibleSummary(modelLabel) : null, task: shownTask(child.task), startedAt: new Date(this.deps.now()).toISOString() });
		};
		for (let attempt = 1; ; attempt++) {
			let result: HarnessTurnResult;
			try {
				const opened = await routes.open(route, role, own);
				if (child.stop) return unstarted(child.id, "aborted");
				if (!opened.ok && opened.routeAgain && attempt === 1) {
					Object.assign(child, { state: "setup", routing: false, route: undefined, beganAt: undefined });
					child.spawn = { ...child.spawn, queued: route };
					child.chat.changed();
					return null;
				}
				if (!opened.ok) {
					child.problem = opened.problem;
					return unstarted(child.id, "error", opened.message);
				}
				const { worker } = opened;
				child.worker = worker;
				if (attempt === 1) started();
				result = await worker.runTurn(child.request, (event) => this.onEvent(child, event), { wallMs: child.wallMs, idleMs: this.limits.idleMs, abortGraceMs: this.limits.abortGraceMs }, (message) => this.onConfirm(child, message), undefined, undefined, undefined, undefined, undefined, undefined, this.imageGen(child), undefined, child.request.terminal ? child.chat.terminal?.call : undefined);
			} catch (error) {
				return unstarted(child.id, child.stop ? "aborted" : "error", String((error as Error)?.message ?? error));
			}
			// Its worker was being recycled and never took it: a fresh one does.
			if (attempt > 1 || child.stop || result.promptSent !== false || result.stopCause !== "worker-stopped") return result;
		}
	}

	/** A worker's `image_gen` call goes to the chat's own host: one journal, one setting. */
	private imageGen({ chat, request, id }: LiveChild) {
		const host = request.imageGen && chat.worktreePath ? chat.imageGen : undefined;
		return host && ((call: HarnessImageGenCall, signal: AbortSignal) => host.call({ runId: id, worktreePath: chat.worktreePath as string, dir: chat.dir, attachments: [] }, call, signal));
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

	/** The questions children ask and the user has not answered. Two accounts' workers may each have one. */
	asking(key: string): LiveQuestion[] {
		return this.of(key).flatMap(({ live, worker, id }) => (live && !live.answered && worker ? [{ live, show: (shown: boolean) => worker.showConfirm(id, live.confirmId, shown) }] : []));
	}

	/** Records the user's Restart of a child that ended without its answer; false when it was asked for already, or there is none. */
	restart(chat: SubagentChat, id: string): boolean {
		const child = subagentState(readLedger(chat.dir)).children.find((each) => each.id === id);
		if (!child?.end || child.restart || child.end.details.outcome === "settled") return false;
		appendLedger(chat.dir, { type: "subagent-restart", at: new Date(this.deps.now()).toISOString(), id, notice: randomUUID() });
		chat.changed();
		return true;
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
		const queued = wanted.filter((child) => child.state !== "running" && !child.stop);
		for (const child of wanted) child.stop = { cause: child.stop?.cause ?? cause, quiet: quiet || child.stop?.quiet === true };
		for (const child of queued) {
			child.settingUp.abort();
		}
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
		if (child.route && result.outcome === "error" && !child.problem) child.routes.failed(child.route, { ...result, startedAt: child.turnStartedAt });
		const details: SubagentDetails = {
			subagentId: child.id, toolCallId: child.toolCallId, label: child.label, role: child.role, ...(child.own ? { own: child.own } : {}),
			...(child.route ? { ...routeNames(child.route), route: child.route } : {}), ...(child.problem ? { problem: child.problem } : {}),
			...(child.taskTruncated ? { taskTruncated: true as const } : {}),
			...(result.sessionFile ? { sessionFile: relative(chat.dir, result.sessionFile) } : {}),
			outcome: result.outcome,
			// It finished before the stop reached it: that is what happened.
			...(settled ? {} : child.stop ? { stopCause: child.stop.cause } : deadline ? { stopCause: deadline } : {}),
			...(result.error && !settled ? { error: clip(result.error, 2_000) } : {}), ...(result.failure && !settled ? { failure: result.failure } : {}),
			usage: result.usage ?? NO_USAGE,
			durationMs: Math.round(now - beganAt),
			queuedMs: Math.round(beganAt - child.queuedAt),
			notRun: (result.parked ?? []).map((call) => ({ name: call.name, summary: call.summary, gated: call.gated })),
			toolCalls: child.toolCalls,
		};
		try {
			this.record(chat.dir, child.request.sessionId, details, result.lastText, child.stop?.quiet === true);
			dropHeldSubagent(chat.dir, child.request.sessionId);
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
			child.lease?.release();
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
			subagentId: child.id, handle: child.handle, label: visibleSummary(child.label), role: child.role, ...(child.own ? { own: child.own } : {}), toolCallId: child.toolCallId, state,
			...shownModel("routes" in child ? (child.route ? routeNames(child.route) : {}) : child), ...(child.route ? { route: child.route } : {}), task, startedAt: child.startedAt,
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

	/** Children at work when their dev3 went: what {@link reconcile} would end. */
	dead(chat: SubagentChat): SubagentRecord[] {
		return this.gone(chat).filter((child) => !isSubagentHeld(chat.dir, child.sessionId));
	}

	/** Children on record whose dev3 is gone. */
	private gone(chat: SubagentChat): SubagentRecord[] {
		const own = new Set(this.of(chat.key).map((child) => child.id));
		return subagentState(readLedger(chat.dir)).children.filter((child) => !child.end && !own.has(child.id) && (child.pid === process.pid || !subagentAlive(child)));
	}

	private async endDead(chat: SubagentChat): Promise<void> {
		const found = this.dead(chat);
		for (const child of found) {
			const usage = await this.storedUsage(chat, child);
			// Another dev3 may have ended it while its session was read.
			if (!this.dead(chat).some((each) => each.id === child.id)) continue;
			const { sessionId } = child;
			const file = findHarnessSessionFile(join(chat.dir, SUBAGENT_DIR), sessionId);
			this.record(chat.dir, sessionId, {
				...recordFacts(child), ...(file ? { sessionFile: relative(chat.dir, file) } : {}),
				outcome: "interrupted", error: "dev3 exited while it worked, and did not start it again", usage, durationMs: 0, queuedMs: 0, notRun: [],
			}, "", false);
		}
		if (found.length) chat.changed();
	}

	private async storedUsage(chat: SubagentChat, child: SubagentRecord): Promise<SubagentDetails["usage"]> {
		try {
			const read = await readHarnessUsage(join(chat.dir, SUBAGENT_DIR), child.sessionId);
			const cost = Object.values(read.costByProvider).reduce((sum, each) => sum + each, 0);
			return { ...read.tokens, cost, priced: cost > 0, billing: child.route?.payment ?? (read.model && chat.subscription(read.model.provider) ? "subscription" : "api") };
		} catch {
			return NO_USAGE;
		}
	}

	/** Sends again, once, what a failed turn took and pi never stored. Only under the chat's lock, or with no turn anywhere. */
	returnLost(dir: string, sessionFile: string | null): boolean {
		const { again, told, restarts } = lostSubagentResults(readLedger(dir), sessionFile);
		const at = () => new Date(this.deps.now()).toISOString();
		for (const id of told) appendLedger(dir, { type: "subagent-told", at: at(), id });
		for (const id of again) appendLedger(dir, { type: "subagent-notice", at: at(), id, notice: randomUUID() });
		for (const id of restarts) appendLedger(dir, { type: "subagent-restart", at: at(), id, notice: randomUUID() });
		return again.length + told.length + restarts.length > 0;
	}
}

const sameChoice = (one: SubagentKind["choice"] = null, other: SubagentKind["choice"]) => one?.model.provider === other?.model.provider && one?.model.id === other?.model.id && one?.thinkingLevel === other?.thinkingLevel;
const recordFacts = ({ id, toolCallId, label, role, own, model, modelLabel, route }: SubagentRecord) => ({ subagentId: id, toolCallId, label, role, ...(own ? { own } : {}), ...(model ? { model } : {}), ...(modelLabel ? { modelLabel } : {}), ...(route ? { route } : {}) });
const routeNames = ({ model, modelLabel }: SubagentRoute) => ({ model: `${model.provider}/${model.id}`, ...(modelLabel ? { modelLabel } : {}) });
const shownModel = ({ model, modelLabel }: { model?: string; modelLabel?: string }) => ({ model: model ? visibleSummary(model) : null, modelLabel: modelLabel ? visibleSummary(modelLabel) : null });

type DistributedEvent = HarnessConversationEvent extends infer Event ? (Event extends HarnessConversationEvent ? Omit<Event, "projectId" | "taskId" | "runId"> : never) : never;

/** Clipped again once visible: each invisible character grows about tenfold (review 2676 R3). */
const shownTask = (task: string): string => clip(visibleApprovalText(clip(task, SUBAGENT_EVENT_TASK_CHARS)), SUBAGENT_EVENT_TASK_CHARS);

function unstarted(runId: string, outcome: HarnessTurnResult["outcome"], error?: string): HarnessTurnResult {
	return { runId, outcome, ...(error ? { error } : {}), extensionErrors: [], piVersion: "", contextMessages: 0, lastText: "", activeTools: [], durationMs: 0, promptSent: false };
}
