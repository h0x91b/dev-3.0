/**
 * The host's side of a chat's subagents: each runs as a run of its own in an account's worker, beside the parent's turns,
 * so a launch never waits and one child's end never waits for another. The ledger holds what must survive this process
 * (`subagent-state.ts`); this holds the children at work. `HarnessConversations` brings the results to the agent.
 * decisions/2026/12/23/async-subagents.md
 */
import type { ExtensionFault } from "./extension-guard";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import type { HarnessActiveSubagent, HarnessApproval, HarnessApprovalBinding, HarnessConversationEvent, HarnessSubagentState, HarnessThinkingLevel, HarnessToolAbortOutcome } from "../../shared/harness-conversation";
import { ABORTABLE_TOOLS, agentMessages } from "../../shared/harness-conversation";
import { visibleApprovalText } from "../../shared/visible-text";
import { createLogger } from "../logger";
import { isOwnHarnessEnabled } from "../harness-visibility";
import type { Lease } from "../restart-gate";
import type { HarnessAccountWorker } from "./account-worker";
import { answers, type LiveApproval, liveApproval } from "./approval-view";
import { visibleSummary } from "./approvals";
import type { HarnessImageGenCall, HarnessImageGenHost } from "./image-gen-tool";
import type { HarnessTerminalHost } from "./terminal-tool";
import type { HarnessCommandCall, HarnessCommandReply } from "./background-bash";
import { appendLedger, readLedger } from "./ledger";
import { DEV3_INSTANCE } from "./lock";
import { type HarnessConfirmMessage, type HarnessEvent, type HarnessTurnRequest, type HarnessTurnResult, SUBAGENT_CONFIRM_WAIT, SUBAGENT_DIR, EXTENSION_FAULT, STEER_DELIVERED, SUBAGENT_EVENT_TASK_CHARS, USAGE_LIMITS_EVENT } from "./protocol";
import { keepStartedKind, readStartedKind } from "./subagent-kind-launch";
import { dropHeldSubagent, type HeldSubagent, holdSubagent, isSubagentHeld, readHeldSubagent } from "./subagent-held";
import { worktreeIdentity } from "./continuation";
import { sessionDigest, syncFile } from "./planned-restart";
import { newFlag, setFlag } from "./shared-flag";
import { subagentResume, type SubagentWork, subagentWork, workDone } from "./subagent-resume";
import { dropRunningSubagent, isSubagentKept, keepRunningSubagent, readRunningSubagent, type RunningSubagent, type SentMessage } from "./subagent-running";
import { lostSubagentResults, subagentAlive, subagentAnswerFile, type SubagentRecord, subagentState } from "./subagent-state";
import type { SubagentKind } from "../../shared/harness-subagent-kinds";
import { followsChat, type HarnessSubagentRole, type OwnSubagentRef, type RouteProblem, type SubagentCallChoice, type SubagentRoute } from "../../shared/harness-subagent-roles";
import { ACCOUNT_REFUSALS, type OpenedRoute, type PreparedSubagent, type SubagentFailedEnd, type SubagentSpawn } from "./subagent-routing";
import { countToolFailure, flushFailureCounts } from "../failure-counts";
import { DEFAULT_SUBAGENT_LIMITS, type HarnessSubagentCall, type HarnessSubagentReply, MAX_OUTSTANDING_SUBAGENTS, MAX_RUNNING_SUBAGENTS, NO_USAGE, parentMessage, type SubagentDetails, type SubagentMessage, routedRequest, subagentHandle, subagentLabel, type SubagentLimits, type SubagentParams, subagentRequest, subagentRoleName, subagentSessionId, subagentWallMs } from "./subagents";
import { clipToolArgs, subagentUsage, toolProgressTail, toolResultView } from "./tool-view";
import { ToolProgress } from "./tool-progress";
import { readHarnessUsage } from "./session-usage";
import { findHarnessSessionFile } from "./transcript";

const log = createLogger("harness-subagents");

export interface SubagentDeskLimits extends SubagentLimits {
	running: number;
	outstanding: number;
	/** How long a call waits to say whether its child starts or waits for the user. */
	firstWordMs: number;
	/** How long the user's choice may take before the parent hears again that nothing runs. */
	tellAgainMs: number;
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
	named: (call: { role: HarnessSubagentRole; own?: SubagentKind; model?: string; effort?: HarnessThinkingLevel; session?: SubagentSpawn["session"] }) => Promise<{ ok: true; asked?: SubagentCallChoice } | { ok: false; error: string }>;
	/** `asks` hears that the user must choose first, and why, in words for the agent. */
	prepare: (spawn: SubagentSpawn, signal: AbortSignal, asks: (why: string) => void) => Promise<PreparedSubagent>;
	open: (route: SubagentRoute, role: HarnessSubagentRole, own?: OwnSubagentRef) => Promise<OpenedRoute>;
	/** Whether a finished child's route still works; the error is for its agent, and nobody is asked yet. */
	check: (route: SubagentRoute, role: HarnessSubagentRole) => Promise<{ ok: true } | { ok: false; error: string }>;
	/** Its provider turned a child away, or its turn failed otherwise. */
	failed: (route: SubagentRoute, end: SubagentFailedEnd) => void;
	/** Whether its account is known to be out of its limit now. */
	spent?: (route: SubagentRoute) => boolean;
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
	/** A fault of an installed extension in a child's turn: the chat's own record keeps it. */
	extensionFault?: (fault: ExtensionFault) => void;
	projectId: string;
	key: string;
	dir: string;
	/** Holds an app restart off until the child's result is with the agent; null while a restart lets no new work begin. */
	lease: () => Lease | null;
	/** The child stands between two steps: gives `lease` up if a restart waits, as a chat's turn does. Null: it goes on. */
	pause: (lease: Lease, commit: () => void, resume: (lease: Lease) => void) => (() => void) | null;
	/** A restart runs, or waits with the agents paused: a child that has not begun does not begin now. */
	restarting: () => boolean;
	/** Runs once that is over without a restart. */
	afterRestart: (run: () => void) => void;
	/** The list changed: every view hears it. */
	changed: () => void;
	/** A child asks the user, or stopped asking. */
	confirm: (approval: HarnessApproval | null) => void;
	/** A child's end is recorded. Resolves once its result is on its way to the agent, or waits for a later turn. */
	ended: () => Promise<void>;
	awsSessionEnded?: (run: { runId: string; accountId: string; again: boolean }) => void;
	/** A sign-in to the account's AWS session succeeded just now: a request that failed left before it. */
	awsJustSignedIn?: (accountId: string) => boolean;
	forgetAwsSignIn?: (runId: string) => void;
	/** Its parent has something to hear of a child that waits for the user's choice. `again`: it still waits, so the user is called once more. */
	waits: (again: boolean) => void;
	/** Image generation for the chat's workers, on the user's own setting; absent: none. */
	imageGen?: HarnessImageGenHost;
	/** The task's terminal, for the chat's workers; absent: none. */
	terminal?: HarnessTerminalHost;
	/** Runs a child's `bash` commands, and ends those left when its run is over; absent: pi runs them. */
	commands?: SubagentCommands;
	/** The task's worktree, where a worker's source images are. */
	worktreePath?: string;
	/** Whether the chat's account pays the provider by subscription: for a child from before roles had accounts. */
	subscription: (provider: string) => boolean;
}

export interface SubagentCommands {
	call: (child: { id: string; sessionId: string; direct: (toolCallId: string) => boolean }, call: HarnessCommandCall) => Promise<HarnessCommandReply>;
	end: (childId: string) => Promise<void>;
}

/** A live confirm that waits for the user; `show` runs or holds its time to answer. */
export interface LiveQuestion {
	live: LiveApproval;
	show: (shown: boolean) => void;
}

type StopCause = "cancelled" | "user-aborted" | "agent-stopped";

/** A child that ended, as it would go on. */
export interface FinishedSubagent {
	record: SubagentRecord;
	route: SubagentRoute;
	kind?: SubagentKind;
}

interface LiveChild {
	chat: SubagentChat;
	id: string;
	runId: string;
	toolCallId: string;
	handle: string;
	label: string;
	role: HarnessSubagentRole;
	own?: OwnSubagentRef;
	/** Fixed before it waits for a slot; from then on it moves only when its account fails before it begins. */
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
	/** The user must choose who runs it: since when, and why. Its parent was told by the call's own answer or a notice. */
	asks?: { since: number; why: string; told: boolean; toldAgain?: true };
	/** The call that started it has not been answered yet: that answer tells what it waits for. */
	unanswered: boolean;
	/** Its route is settled, the user is asked, or it ended. */
	firstWord: () => void;
	heard: Promise<void>;
	tellAgain?: ReturnType<typeof setTimeout>;
	/** Accounts, each by provider, that refused it before it had begun: it moves on from each once. */
	refusedBy: string[];
	/** Ends the wait for its route, which may be the user's to give. */
	settingUp: AbortController;
	noteUsage?: (event: HarnessEvent) => void;
	/** Epoch ms. */
	turnStartedAt?: number;
	/** Null while a restart holds it back: a child that has not begun holds no restart. */
	lease: Lease | null;
	/** Shared with its worker: the user's change of permissions reaches a running child at once. */
	approvals: Int32Array;
	state: "setup" | "queued" | "running" | "aws-sign-in";
	/** Went on after a sign-in and got no answer yet: failing the same way must not open the browser again. */
	awsRetried?: true;
	/** From 2 on: it goes on with its earlier run's session, on that run's route and no other. */
	run?: number;
	/** It was at work when its dev3, or its process, went: what it goes on from (`subagent-running.ts`). */
	resumed?: RunningSubagent;
	/** It went on once in this dev3 after its process was lost: the next loss is its end. */
	regained?: true;
	/** ISO, by the clock its session is stamped with. */
	began?: string;
	/** What it was last started again with, as a message. */
	again?: string;
	losses: number;
	/** Its time at work; `clockAt` is set while that runs. */
	workedMs: number;
	clockAt?: number;
	queuedMs?: number;
	/** It has answered, and waits for its own commands. */
	awaits: boolean;
	/** It stands still for a restart, and holds none off. */
	paused?: { waits: boolean; thaw: () => void; over: Promise<void> };
	/** Its worker has its request: from then on a message is steered in, before that it joins the prompt. */
	sent: boolean;
	/** Steered in, in the order they were sent. */
	messages: SentMessage[];
	worker?: HarnessAccountWorker;
	stop?: { cause: StopCause; quiet: boolean };
	live: LiveApproval | null;
	/** Its calls running now, by id, each to its tool's name. */
	running: Map<string, string>;
	toolCalls: number;
	progress: ToolProgress;
	queuedAt: number;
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
		this.limits = { ...DEFAULT_SUBAGENT_LIMITS, running: MAX_RUNNING_SUBAGENTS, outstanding: MAX_OUTSTANDING_SUBAGENTS, firstWordMs: 2_000, tellAgainMs: 10 * 60_000, ...deps.limits };
	}

	private of(key: string): LiveChild[] {
		return this.chats.get(key) ?? [];
	}

	/** Children of the chat this dev3 runs or has queued. */
	count(key: string): number {
		return this.of(key).length;
	}

	/** The account a child needs an AWS sign-in for; `endedAt` when the child is over and will not go on by itself. */
	awsSignInAccount(chat: SubagentChat, id: string): { accountId: string; endedAt?: number } | null {
		const child = this.of(chat.key).find((each) => each.id === id);
		if (child) return child.state === "aws-sign-in" && !child.stop && child.route ? { accountId: child.route.accountId } : null;
		// An already-ended child (including older cards) can sign in, but no result is replayed.
		const record = subagentState(readLedger(chat.dir)).children.find((each) => each.id === id);
		return record?.end?.details.failure?.session === "aws-sso" && !record.end.details.stopCause && record.route ? { accountId: record.route.accountId, endedAt: Date.parse(record.end.at) } : null;
	}

	resumeAwsSignIn(key: string, id: string, accountId: string, cwd: string, foreignCode?: boolean): boolean {
		const child = this.of(key).find((each) => each.id === id);
		if (!child || child.state !== "aws-sign-in" || child.stop || child.route?.accountId !== accountId) return false;
		if (child.request.cwd !== cwd || child.request.foreignCode !== !!foreignCode) return false;
		child.state = "queued";
		child.awsRetried = true;
		child.resumed = { ...(child.resumed as RunningSubagent), signedIn: true };
		// A restart may hold it back now: the next dev3 must not ask for the same sign-in again.
		this.keepRunning(child);
		this.schedule(key);
		child.chat.changed();
		return true;
	}

	/** The children that wait for the user to sign in to AWS, by id. */
	signingIn(key: string): Set<string> {
		return new Set(this.of(key).flatMap(({ id, state, stop }) => (state === "aws-sign-in" && !stop ? [id] : [])));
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
	launch(chat: SubagentChat, parent: HarnessTurnRequest, call: Omit<HarnessSubagentCall, "params"> & { params: SubagentParams; accountId?: string }, routes: SubagentRoutes, asked?: SubagentCallChoice, kind?: SubagentKind): HarnessSubagentReply {
		const live = this.of(chat.key);
		if (live.length >= this.limits.outstanding) {
			return { ok: false, error: `not started: ${live.length} subagents already run or wait. Start more once some have ended` };
		}
		const { restartOf, fork } = call.params;
		if (fork && (kind?.choice || call.params.role !== "worker" || asked || restartOf)) return { ok: false, error: "fork needs a worker without a fixed model: the copy must stay on this chat's model and account" };
		if (fork && (!call.session || !call.accountId || !call.snapshot)) return { ok: false, error: "No cached conversation to copy. Start without fork." };
		const replaced = restartOf === undefined ? null : this.restarted(chat, restartOf, call.params.role, kind);
		if (replaced && "error" in replaced) return { ok: false, error: replaced.error };
		const lease = chat.lease();
		try {
			const { params } = call;
			const spawn = this.nextSpawn(chat.dir, parent.runId, (spawn) => !!findHarnessSessionFile(join(chat.dir, SUBAGENT_DIR), subagentSessionId(parent.sessionId, parent.runId, spawn)));
			const approvals = approvalsOf(parent);
			const request: HarnessTurnRequest = { ...subagentRequest(parent, spawn, params, call.parentSessionFile, kind), approvals, liveConfirmMs: this.deps.liveConfirmMs() };
			if (fork && request.subagent) request.subagent.snapshot = call.snapshot;
			const label = subagentLabel(params);
			const own = kind && { id: kind.id, name: kind.name };
			const child = this.child({
				chat, id: request.runId, runId: parent.runId, toolCallId: call.toolCallId, handle: subagentHandle(request.runId), label, role: params.role, ...(own ? { own } : {}),
				task: params.task, taskTruncated: params.taskTruncated === true, startedAt: new Date(this.deps.now()).toISOString(), request, wallMs: subagentWallMs(params.timeoutMinutes, this.limits), routes, lease, approvals,
				spawn: { childId: request.runId, ...(fork ? { fork } : {}), label, role: params.role, ...(call.session && call.accountId ? { session: { ...call.session, accountId: call.accountId } } : {}), ...(kind ? { own: { id: kind.id, name: kind.name, choice: kind.choice } } : {}), ...(params.images?.length ? { images: params.images } : {}), ...(asked ? { asked } : {}), ...(replaced ? { replaces: replaced } : {}) },
			});
			const { id, runId, toolCallId, handle, role } = child;
			if (kind) keepStartedKind(chat.dir, request.sessionId, kind);
			appendLedger(chat.dir, { type: "subagent-started", ...(fork ? { fork: parent.sessionId } : {}), at: child.startedAt, id, runId, toolCallId, handle, label, role, ...(own ? { own } : {}), ...(replaced ? { restartOf: replaced.id } : {}), sessionId: request.sessionId, pid: process.pid, instance: DEV3_INSTANCE });
			child.unanswered = true;
			this.chats.set(chat.key, [...live, child]);
			this.schedule(chat.key);
			chat.changed();
			return { ok: true, subagentId: id, handle, label, role, ...(own ? { own } : {}), state: child.lease ? child.state : "held", ...(asked?.modelLabel ? { model: asked.modelLabel } : {}) };
		} catch (error) {
			lease?.release();
			throw error;
		}
	}

	/** The call's answer, once it can say whether the child starts or waits for the user; a route is found within milliseconds. */
	async answered(chat: SubagentChat, reply: HarnessSubagentReply): Promise<HarnessSubagentReply> {
		const child = reply.ok && this.of(chat.key).find((each) => each.id === reply.subagentId);
		if (!child) return reply;
		if (reply.state !== "held" && child.state === "setup") {
			let timer: ReturnType<typeof setTimeout> | undefined;
			await Promise.race([child.heard, new Promise<void>((resolve) => (timer = setTimeout(resolve, this.limits.firstWordMs)))]);
			clearTimeout(timer);
		}
		child.unanswered = false;
		if (!child.asks || child.stop) return reply.state === "held" ? reply : { ...reply, state: child.state };
		child.asks.told = true;
		return { ...reply, state: "choosing", why: child.asks.why };
	}

	/** The user must choose who runs the child: its parent hears it at once, and once more if that takes long. */
	private onAsks(child: LiveChild, why: string): void {
		if (child.stop) return;
		child.asks = { since: this.deps.now(), told: false, ...child.asks, why };
		child.firstWord();
		if (!child.unanswered && !child.asks.told) this.tellWaits([child], false);
		child.tellAgain ??= setTimeout(() => this.tellAgain(child), this.limits.tellAgainMs);
		child.tellAgain.unref?.();
		child.chat.changed();
	}

	/** Children started together wait for one choice: they are told of together, and the user is called once. */
	private tellAgain(due: LiveChild): void {
		const { chat } = due;
		if (chat.restarting()) return;
		const long = this.deps.now() - this.limits.tellAgainMs / 2;
		const waiting = this.of(chat.key).filter((each) => each.asks && !each.stop && !each.asks.toldAgain && (each === due || each.asks.since <= long));
		for (const each of waiting) if (each.asks) each.asks.toldAgain = true;
		this.tellWaits(waiting, true);
	}

	private tellWaits(children: LiveChild[], again: boolean): void {
		if (!children.length) return;
		const { chat } = children[0];
		try {
			for (const child of children) {
				if (child.asks) child.asks.told = true;
				appendLedger(chat.dir, { type: "subagent-waits", at: new Date(this.deps.now()).toISOString(), id: child.id, notice: randomUUID(), ...(again ? { again: true as const } : {}) });
			}
			chat.waits(again);
		} catch (error) {
			log.error("An agent was not told that its subagent waits for the user", { chat: chat.key.slice(0, 8), error: String(error) });
		}
	}

	/** Settled either way: nobody is told of the wait any more. */
	private asked(child: LiveChild): void {
		child.asks = undefined;
		clearTimeout(child.tellAgain);
		child.tellAgain = undefined;
		child.firstWord();
	}

	/** Why each child that waits for the user's choice does, and since when; by id. */
	choosing(key: string): Map<string, { since: number; why: string }> {
		return new Map(this.of(key).flatMap(({ id, asks, stop }) => (asks && !stop ? [[id, asks] as const] : [])));
	}

	/**
	 * The agent's message to a child that has not ended: read at its next step, or part of its first prompt. Null when no
	 * child of that name is at work here.
	 */
	tell(chat: SubagentChat, toolCallId: string, { to, task }: SubagentMessage): HarnessSubagentReply | null {
		const child = this.of(chat.key).find((each) => each.handle === to);
		if (!child) return null;
		if (child.stop) return { ok: false, error: `not sent: ${to} is being stopped. Its result comes first; write to it again after that` };
		const message: SentMessage = { id: randomUUID(), toolCallId, said: task, text: parentMessage(task), read: false };
		const joins = !child.sent && !child.resumed;
		if (joins) {
			child.request = { ...child.request, prompt: `${child.request.prompt}\n\n${message.text}` };
			if (isSubagentHeld(chat.dir, child.request.sessionId)) this.keep(child);
		}
		appendLedger(chat.dir, { type: "subagent-message", at: new Date(this.deps.now()).toISOString(), id: child.id, text: clip(task, SUBAGENT_EVENT_TASK_CHARS) });
		if (!joins) {
			child.messages.push(message);
			this.keepRunning(child);
			// It waits for its own commands only: the message is its next step.
			if (child.paused?.waits) child.paused.thaw();
		}
		if (child.sent) {
			// One that ends in this very moment takes nothing: `finish` finds the message unread.
			child.worker?.steer(child.id, { id: message.id, text: message.text, from: "agent" });
		}
		chat.changed();
		return { ok: true, ...startOf(child), state: child.state === "aws-sign-in" ? child.state : !joins ? "running" : child.asks ? "choosing" : "queued", act: "message" };
	}

	/** The agent's stop of one child. One that ended first keeps its result. */
	stopFor(chat: SubagentChat, { to }: SubagentMessage): HarnessSubagentReply {
		const child = this.of(chat.key).find((each) => each.handle === to);
		if (child) {
			this.stop(chat.key, "agent-stopped", { id: child.id });
			return { ok: true, ...startOf(child), state: "running", act: "stop" };
		}
		const found = this.finished(chat, to);
		return { ok: false, error: "record" in found || found.ended ? `not stopped: ${to} had already ended, and its result stands` : found.error };
	}

	/** The child that ended under `handle`, or why it cannot go on, in words for the agent. */
	finished(chat: SubagentChat, handle: string): FinishedSubagent | { error: string; ended?: true } {
		const shown = handle.slice(0, 40);
		const { children } = subagentState(readLedger(chat.dir));
		const record = children.filter((each) => each.handle === handle).pop();
		if (!record) return { error: `there is no subagent ${shown} in this conversation. Start a new one` };
		if (!record.end) return { error: record.pid !== process.pid && subagentAlive(record) ? `another dev3 runs ${shown}: only that one can reach it` : `${shown} is not at work now: its result comes first` };
		const cannot = (why: string) => ({ error: `${shown} cannot go on: ${why}. Start a new subagent with what it needs to know`, ended: true as const });
		if (!findHarnessSessionFile(join(chat.dir, SUBAGENT_DIR), record.sessionId)) return cannot("it never began to work, or its stored session is gone");
		const route = lastRoute(children, record);
		if (!route) return cannot("an older dev3 ran it, and its account is not on record");
		const kind = record.own ? readStartedKind(chat.dir, record.sessionId) : undefined;
		if (kind === null) return cannot("the user's instructions for it can no longer be read");
		return { record, route, ...(kind ? { kind } : {}) };
	}

	/** The agent's message to a child that ended: it goes on in its session, as a run of its own under the same name. */
	goOn(chat: SubagentChat, parent: HarnessTurnRequest, call: { toolCallId: string; parentSessionFile?: string }, message: SubagentMessage, { record, route, kind }: FinishedSubagent, routes: SubagentRoutes): HarnessSubagentReply {
		const live = this.of(chat.key).length;
		if (live >= this.limits.outstanding) return { ok: false, error: `not sent: ${live} subagents already run or wait. Write to it once some have ended` };
		const approvals = approvalsOf(parent);
		const params: SubagentParams = { task: parentMessage(message.task), role: record.role, ...(record.fork ? { fork: true } : {}) };
		const request = routedRequest(subagentRequest(parent, "", params, call.parentSessionFile, kind), route, [], routes.contextLimits(route.accountId));
		if (record.fork && request.subagent) request.subagent.fork = record.fork;
		return this.nextRun(chat, record, {
			runId: parent.runId, toolCallId: call.toolCallId, task: message.task, taskTruncated: message.taskTruncated === true, wallMs: subagentWallMs(message.timeoutMinutes, this.limits), routes, approvals,
			request: { ...request, approvals, liveConfirmMs: this.deps.liveConfirmMs() }, route, unanswered: true,
		}, record.sessionId);
	}

	/**
	 * Puts the next run of a child that ended in line. Its session is the one it has; everything else is a new child's.
	 * One that was paid by key finds its route anew: the user's answer may have been for the last run only.
	 */
	private nextRun(chat: SubagentChat, before: Pick<SubagentRecord, "handle" | "label" | "role" | "own">, facts: Pick<LiveChild, "runId" | "toolCallId" | "task" | "taskTruncated" | "wallMs" | "routes" | "approvals" | "request"> & { route: SubagentRoute; unanswered?: true }, sessionId: string): Extract<HarnessSubagentReply, { ok: true }> {
		const { handle, label, role, own } = before;
		const { route, unanswered = false, ...rest } = facts;
		const { runId, toolCallId } = rest;
		const paid = route.payment === "api";
		const id = `${runId}:sub:${this.nextSpawn(chat.dir, runId)}`;
		const run = readLedger(chat.dir).filter((record) => record.type === "subagent-started" && record.sessionId === sessionId).length + 1;
		const request: HarnessTurnRequest = { ...facts.request, runId: id, sessionId, subagent: { ...facts.request.subagent, role, continues: true } };
		const lease = chat.lease();
		try {
			const at = new Date(this.deps.now()).toISOString();
			const child = this.child({
				...rest, ...(paid ? {} : { route }), chat, id, handle, label, role, ...(own ? { own } : {}), run, startedAt: at, request, lease,
				spawn: { childId: id, ...(request.subagent?.fork ? { fork: true } : {}), label, role, ...(paid ? { goesOn: route, ...(own ? { own: { ...own, choice: null } } : {}) } : {}) },
			});
			child.unanswered = unanswered;
			appendLedger(chat.dir, { type: "subagent-started", ...(request.subagent?.fork ? { fork: request.subagent.fork } : {}), at, id, runId, toolCallId, handle, label, role, ...(own ? { own } : {}), run, sessionId, pid: process.pid, instance: DEV3_INSTANCE });
			if (!paid) appendLedger(chat.dir, { type: "subagent-routed", at, id, route });
			this.chats.set(chat.key, [...this.of(chat.key), child]);
			this.schedule(chat.key);
			chat.changed();
			return { ok: true, ...startOf(child), state: child.lease ? child.state : "held" };
		} catch (error) {
			lease?.release();
			throw error;
		}
	}

	private child(facts: Omit<LiveChild, "state" | "refusedBy" | "sent" | "messages" | "routing" | "settingUp" | "asks" | "unanswered" | "firstWord" | "heard" | "tellAgain" | "live" | "running" | "toolCalls" | "queuedAt" | "done" | "settle" | "progress" | "losses" | "workedMs" | "awaits">): LiveChild {
		let settle: () => void = () => {};
		const done = new Promise<void>((resolve) => (settle = resolve));
		let firstWord: () => void = () => {};
		const heard = new Promise<void>((resolve) => (firstWord = resolve));
		const child: LiveChild = {
			...facts, unanswered: false, firstWord, heard, state: facts.route ? "queued" : "setup", refusedBy: [], sent: false, messages: [], routing: false, settingUp: new AbortController(), live: null, running: new Map(), toolCalls: 0, queuedAt: performance.now(), losses: 0, workedMs: 0, awaits: false, done, settle,
			progress: new ToolProgress((toolCallId, tail) => this.push(child, { kind: "subagent-tool-progress", subagentId: child.id, toolCallId, tail })),
		};
		return child;
	}

	/** The failed child a `restartOf` names: only one the user pressed Restart on, and only once. */
	private restarted(chat: SubagentChat, handle: string, role: HarnessSubagentRole, kind?: SubagentKind): { id: string; route?: SubagentRoute } | { error: string } {
		const { children } = subagentState(readLedger(chat.dir));
		const child = children.filter((each) => each.handle === handle && each.restart).pop();
		if (!child?.restart || !child.end) return { error: `not started: the user did not ask to restart ${handle.slice(0, 40)}` };
		// The user may have changed what their own subagent may do since: then that is what goes on.
		if (child.own?.id !== kind?.id || (!kind && child.role !== role)) return { error: `not started: ${handle} was a ${subagentRoleName(child)}, and what is left of it stays one` };
		const next = children.find((each) => each.restartOf === child.id);
		if (next) return { error: `not started: ${next.handle} already goes on with ${handle}` };
		const route = lastRoute(children, child);
		const moved = kind && !route?.asked?.includes("model") && !sameChoice(readStartedKind(chat.dir, child.sessionId)?.choice, kind.choice);
		return { id: child.id, ...(route && !moved ? { route } : {}) };
	}

	/** Settles who runs the child, asking the user where only they can say, and only then lets it wait for a slot. */
	private async route(child: LiveChild): Promise<void> {
		const { chat, routes, spawn } = child;
		const prepared = await routes.prepare(spawn, child.settingUp.signal, (why) => this.onAsks(child, why));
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
		this.asked(child);
		// Kept with its route before the record names one: the next dev3 finds both or neither.
		if (child.resumed) {
			child.resumed = { ...child.resumed, route };
			this.keepRunning(child);
		} else if (chat.restarting()) this.keep(child);
		appendLedger(chat.dir, { type: "subagent-routed", at: new Date(this.deps.now()).toISOString(), id: child.id, route });
		this.schedule(chat.key);
		chat.changed();
	}

	/** The run's next child, by number: it goes on counting after a planned restart, and never reuses a session. */
	private nextSpawn(dir: string, runId: string, taken: (spawn: string) => boolean = () => false): string {
		let spawn = readLedger(dir).filter((record) => record.type === "subagent-started" && record.runId === runId).length + 1;
		while (taken(String(spawn))) spawn++;
		return String(spawn);
	}

	private schedule(key: string): void {
		const live = this.of(key);
		if (live[0]?.chat.restarting()) return this.hold(live);
		for (const child of live) {
			if (child.state === "running" || child.state === "aws-sign-in" || child.stop) continue;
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
			child.queuedMs ??= Math.round(performance.now() - child.queuedAt);
			try {
				// One record gives way to the other: a dev3 that dies from here on leaves a child at work, not one to start.
				if (!child.resumed) {
					child.began = new Date().toISOString();
					this.keepRunning(child, true);
				}
				dropHeldSubagent(child.chat.dir, child.request.sessionId);
			} catch (error) {
				void this.finish(child, unstarted(child.id, "error", `not started: ${String((error as Error)?.message ?? error)}`));
				continue;
			}
			void this.run(child).then(async (result) => {
				if (!result) return this.schedule(key);
				await this.endCommands(child);
				return this.finish(child, result);
			});
		}
	}

	/** A restart waits with the agents paused: what has not begun, in any chat, stops holding it off. */
	holdWaiting(): void {
		for (const live of [...this.chats.values()]) if (live[0]?.chat.restarting()) this.hold(live);
	}

	/** A restart waits, or holds off less: children that wait for their own commands stand still for it. */
	restartChanged(): void {
		for (const child of [...this.chats.values()].flat()) this.pauseWaiting(child);
	}

	/** Children that have not begun wait on disk for the restart to be over, and hold it off no longer. */
	private hold(live: LiveChild[]): void {
		const waiting = live.filter((child) => child.state !== "running" && child.state !== "aws-sign-in" && !child.stop);
		if (!waiting.length) return;
		const { chat } = waiting[0];
		chat.afterRestart(() => {
			this.schedule(chat.key);
			chat.changed();
		});
		for (const child of waiting) {
			try {
				// One that was at work before is on record as that.
				if (!child.resumed && !isSubagentHeld(chat.dir, child.request.sessionId)) this.keep(child);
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

	/** Children of a dev3 that is gone which go on here: held back before they began, or at work with a record of it. */
	held(chat: SubagentChat): SubagentRecord[] {
		return this.gone(chat).filter((child) => goesOnHere(chat.dir, child));
	}

	/**
	 * Starts what {@link held} names, each once, on the route it had, or asks for one; those at work before come first. Only under the chat's lock: another
	 * dev3 may look at the same moment. One that cannot start ends here, and the caller hands its result on.
	 */
	adopt(chat: SubagentChat, start: (held: Pick<HeldSubagent, "request">) => HeldSubagentStart | { error: string }): void {
		const all = this.held(chat).map((record) => ({ record, saved: readRunningSubagent(chat.dir, record.sessionId, record.id) }));
		for (const { record, saved } of all) if (saved) this.adoptRunning(chat, record, saved, start(saved));
		for (const { record, saved } of all) {
			if (saved) continue;
			const { id, runId, toolCallId, handle, label, role, own, run, sessionId } = record;
			const held = readHeldSubagent(chat.dir, sessionId);
			const begin = held ? start(held) : { error: "what it was to do could not be read" };
			const at = new Date(this.deps.now()).toISOString();
			if (!held || "error" in begin) {
				this.record(chat.dir, record, { ...recordFacts(record), outcome: "error", error: `not started: ${"error" in begin ? begin.error : ""}`, usage: NO_USAGE, durationMs: 0, queuedMs: 0, notRun: [] }, "", false);
				dropHeldSubagent(chat.dir, sessionId);
				continue;
			}
			appendLedger(chat.dir, { type: "subagent-taken", at, id, pid: process.pid, instance: DEV3_INSTANCE });
			const { route, spawn, wallMs, taskTruncated } = held;
			if (route && !record.route) appendLedger(chat.dir, { type: "subagent-routed", at, id, route });
			const approvals = newFlag();
			setFlag(approvals, Number(begin.approvals));
			const contextLimits = route ? begin.routes.contextLimits(route.accountId) : undefined;
			const child = this.child({
				chat, id, runId, toolCallId, handle, label, role, ...(own ? { own } : {}), ...(run ? { run } : {}), ...(route ? { route } : {}), task: run ? agentMessages(held.request.prompt).join("\n\n") : held.request.prompt, taskTruncated, startedAt: at, wallMs, routes: begin.routes, spawn, lease: null, approvals,
				request: { ...held.request, ...(contextLimits ? { contextLimits } : {}), ...begin.request, sessionDir: join(chat.dir, SUBAGENT_DIR), approvals, liveConfirmMs: this.deps.liveConfirmMs() },
			});
			this.chats.set(chat.key, [...this.of(chat.key), child]);
		}
		this.schedule(chat.key);
		chat.changed();
	}

	private adoptRunning(chat: SubagentChat, record: SubagentRecord, saved: RunningSubagent, begin: HeldSubagentStart | { error: string }): void {
		const { id, runId, toolCallId, handle, label, role, own, run, sessionId, startedAt } = record;
		if ("error" in begin) {
			const work = this.workOnDisk(chat, sessionId, saved.began);
			this.record(chat.dir, record, { ...recordFacts(record), outcome: "interrupted", error: cutOff(begin.error, work), usage: NO_USAGE, durationMs: saved.workedMs, queuedMs: saved.queuedMs, notRun: [], toolCalls: work.toolCalls }, work.said, false);
			dropRunningSubagent(chat.dir, sessionId);
			return;
		}
		appendLedger(chat.dir, { type: "subagent-taken", at: new Date(this.deps.now()).toISOString(), id, pid: process.pid, instance: DEV3_INSTANCE });
		const approvals = newFlag();
		setFlag(approvals, Number(begin.approvals));
		const contextLimits = begin.routes.contextLimits(saved.route.accountId);
		const child = this.child({
			chat, id, runId, toolCallId, handle, label, role, ...(own ? { own } : {}), ...(run ? { run } : {}), route: saved.route, task: run ? agentMessages(saved.request.prompt).join("\n\n") : saved.request.prompt, taskTruncated: saved.taskTruncated, startedAt, wallMs: saved.wallMs, routes: begin.routes, spawn: saved.spawn, lease: null, approvals,
			request: { ...saved.request, ...(contextLimits ? { contextLimits } : {}), ...begin.request, sessionDir: join(chat.dir, SUBAGENT_DIR), approvals, liveConfirmMs: this.deps.liveConfirmMs() },
		});
		Object.assign(child, { resumed: saved, messages: saved.messages, began: saved.began, workedMs: saved.workedMs, queuedMs: saved.queuedMs, toolCalls: saved.toolCalls } satisfies Partial<LiveChild>);
		const waits = saved.awsSignIn && !saved.signedIn;
		if (waits) child.state = "aws-sign-in";
		else if (saved.signedIn) child.awsRetried = true;
		this.chats.set(chat.key, [...this.of(chat.key), child]);
		if (waits) chat.awsSessionEnded?.({ runId: id, accountId: saved.route.accountId, again: true });
	}

	/** What a child ended with, read at once: only for one that does not go on. */
	private workOnDisk(chat: SubagentChat, sessionId: string, began: string): SubagentWork {
		try {
			const file = findHarnessSessionFile(join(chat.dir, SUBAGENT_DIR), sessionId);
			return subagentWork(file ? readFileSync(file, "utf8") : "", began);
		} catch {
			return subagentWork("", began);
		}
	}

	/** The child as the next dev3 would go on with it. */
	private snapshot(child: LiveChild): Omit<RunningSubagent, "format" | "request"> & { request: HarnessTurnRequest } {
		const ran = child.clockAt === undefined ? 0 : performance.now() - child.clockAt;
		const worktree = child.request.cwd ? worktreeIdentity(child.request.cwd) : undefined;
		return {
			spawn: child.spawn, route: child.route as SubagentRoute, taskTruncated: child.taskTruncated, request: child.request, began: child.began as string, since: new Date().toISOString(),
			...(worktree ? { worktree } : {}), wallMs: Math.max(0, Math.round(child.wallMs - ran)), workedMs: Math.round(child.workedMs + ran), queuedMs: child.queuedMs ?? 0, toolCalls: child.toolCalls,
			messages: child.messages.filter((message) => !message.read), losses: child.losses, ...(child.again !== undefined ? { again: child.again } : {}),
		};
	}

	/** Its record beside its session. Without a new one it goes on from the last, or is told of as interrupted; `must`: neither will do. */
	private keepRunning(child: LiveChild, must = false): void {
		try {
			// Not at work again yet: what it goes on from stays, with the messages that came since.
			keepRunningSubagent(child.chat.dir, child.resumed && !child.sent ? { ...child.resumed, request: child.request, messages: child.messages } : this.snapshot(child));
		} catch (error) {
			if (must) throw error;
			log.warn("What a subagent is at could not be kept", { chat: child.chat.key.slice(0, 8), error: String(error) });
		}
	}

	private clock(child: LiveChild, runs: boolean): void {
		const now = performance.now();
		if (child.clockAt !== undefined) {
			child.workedMs += now - child.clockAt;
			child.wallMs -= now - child.clockAt;
		}
		child.clockAt = runs ? now : undefined;
	}

	/** Its worker stands after a complete batch, and goes on with `next`. */
	private onBatch(child: LiveChild, leaf: string, next: () => void): void {
		this.clock(child, false);
		const go = () => {
			this.clock(child, true);
			next();
		};
		if (!this.pause(child, go, () => this.point(child, leaf))) go();
	}

	/** It has answered and waits for commands of its own, which a restart ends: nothing is lost by standing still here. */
	private pauseWaiting(child: LiveChild): void {
		const { worker } = child;
		if (!child.awaits || child.paused || !worker) return;
		this.clock(child, false);
		const go = () => {
			this.clock(child, true);
			worker.suspend(child.id, false);
		};
		if (!this.pause(child, go, () => ({ waits: true }), true)) this.clock(child, true);
		else if (child.paused) worker.suspend(child.id, true);
	}

	private pause(child: LiveChild, go: () => void, point: () => Pick<RunningSubagent, "planned" | "waits">, waits = false): boolean {
		const { chat, lease } = child;
		if (!lease || child.paused || child.stop) return false;
		const over = Promise.withResolvers<void>();
		let saved = false;
		child.paused = { waits, thaw: () => {}, over: over.promise };
		const thaw = chat.pause(lease, () => {
			saved = true;
			try {
				keepRunningSubagent(chat.dir, { ...this.snapshot(child), ...point() });
			} catch (error) {
				// The restart goes on: its record of being at work stands, and the next dev3 reads its session as after a crash.
				log.warn("A subagent's step could not be saved for the restart", { chat: chat.key.slice(0, 8), error: String(error) });
			}
		}, (again) => {
			child.paused = undefined;
			child.lease = again;
			if (!child.stop) {
				if (saved) this.keepRunning(child);
				go();
			}
			over.resolve();
		});
		if (!thaw) {
			child.paused = undefined;
			return false;
		}
		if (child.paused) child.paused.thaw = thaw;
		return true;
	}

	/** The exact step, as a chat's: only the worker of the next dev3 says whether the session still stands there. */
	private point({ chat, id, request, worker }: LiveChild, leaf: string): Pick<RunningSubagent, "planned"> {
		const file = findHarnessSessionFile(join(chat.dir, SUBAGENT_DIR), request.sessionId);
		const worktree = worktreeIdentity(request.cwd);
		if (!file || !worktree || !worker?.piVersion) throw new Error("no session, worktree or engine to go on from");
		syncFile(file);
		const { size } = statSync(file);
		return { planned: { format: 1, runId: id, leaf, file: sessionDigest(file, size), size, binding: "", worktree, piVersion: worker.piVersion, steers: [], steerDigest: "" } };
	}

	/** What a child that goes on starts from; or its end, when it had answered or cannot go on. */
	private async resume(child: LiveChild, saved: RunningSubagent): Promise<{ more: Partial<HarnessTurnRequest>; again?: string } | { end: HarnessTurnResult }> {
		const { chat, id, request } = child;
		const known = [...child.messages];
		const found = await subagentResume(chat.dir, { ...saved, messages: known }, {
			cwd: request.cwd, foreignCode: request.foreignCode,
			commandEnds: async () => {
				const reply = await chat.commands?.call({ id, sessionId: request.sessionId, direct: () => false }, { action: "next" });
				return reply?.ok ? reply.text : "";
			},
		});
		if (found.how === "refused") return { end: await this.notResumed(child, saved, found.why) };
		// Its parent may have written meanwhile.
		child.messages = child.messages.filter((message) => found.messages.includes(message) || !known.includes(message));
		child.toolCalls = found.toolCalls;
		if (found.how === "done") return { end: { ...unstarted(id, "settled"), lastText: found.answer } };
		child.losses = saved.planned || saved.waits || saved.quit || saved.awsSignIn || saved.limit ? 0 : saved.losses + 1;
		child.wallMs = found.wallMs;
		return found;
	}

	private async notResumed(child: LiveChild, saved: RunningSubagent, why: string): Promise<HarnessTurnResult> {
		const file = findHarnessSessionFile(join(child.chat.dir, SUBAGENT_DIR), child.request.sessionId);
		const work = subagentWork(file ? await readFile(file, "utf8").catch(() => "") : "", saved.began);
		child.toolCalls = Math.max(work.toolCalls, saved.toolCalls);
		const missing = saved.toolCalls > work.toolCalls ? `It had made ${saved.toolCalls} tool call${saved.toolCalls === 1 ? "" : "s"}, and nobody knows what came of them` : workDone(work);
		return { ...unstarted(child.id, "interrupted", saved.awsSignIn ? `the user signed in to AWS again, but it did not go on: ${why}. ${missing}` : cutOff(why, work)), lastText: work.said };
	}

	/** The end of a child that went on: its last worker knew only its own part of the run. */
	private async whole(child: LiveChild, result: HarnessTurnResult): Promise<HarnessTurnResult> {
		const { chat, request, resumed } = child;
		if (!resumed) return result;
		const file = result.sessionFile ?? findHarnessSessionFile(join(chat.dir, SUBAGENT_DIR), request.sessionId) ?? undefined;
		const said = result.outcome === "settled" || result.lastText || !file ? result.lastText : subagentWork(await readFile(file, "utf8").catch(() => ""), resumed.began).said;
		return { ...result, ...(file ? { sessionFile: file } : {}), lastText: said, usage: await this.storedUsage(chat, { sessionId: request.sessionId, run: child.run, route: child.route }) };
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
				const resume = child.resumed && (await this.resume(child, child.resumed));
				if (child.stop) return this.whole(child, unstarted(child.id, "aborted"));
				if (resume && "end" in resume) return this.whole(child, resume.end);
				// One that was at work goes on: only a start asks again, also one its dev3 did not live to make.
				const atWork = !!resume && Object.keys(resume.more).length > 0;
				const opened = await routes.open(atWork ? { ...route, always: undefined } : route, role, own);
				if (child.stop) return this.whole(child, unstarted(child.id, "aborted"));
				// One that goes on keeps its account, so there is nothing to choose.
				if (!opened.ok && (opened.code === "unasked" || ((opened.code === "moved" || opened.routeAgain) && !child.spawn.fork && attempt === 1 && !child.run && !child.resumed))) {
					this.routeAgain(child, opened.code === "unasked" ? route : { ...route, always: undefined });
					return null;
				}
				// It worked already, and its chat is on another account since, or this one is spent: it goes on where it stood.
				if (!opened.ok && (opened.code === "moved" || (opened.code === "unavailable" && (opened.problem.code === "limit" || opened.problem.code === "refused"))) && route.payment === "subscription" && this.rerouteInSession(child, route)) return null;
				if (!opened.ok && opened.code === "moved") throw new Error("its chat moved to another account, and this subagent could not follow");
				if (!opened.ok) {
					child.problem = opened.problem;
					return this.whole(child, unstarted(child.id, "error", opened.message));
				}
				const { worker } = opened;
				child.worker = worker;
				if (attempt === 1) started();
				const more = resume?.more ?? {};
				const inSession = !!(more.planned || more.continuation || more.goOn);
				// The worker that never took it took no message either.
				const missed = inSession ? [] : child.messages.splice(0);
				let request: HarnessTurnRequest = { ...child.request, ...more };
				if (missed.length) request = { ...request, prompt: [request.prompt, ...missed.map((each) => each.text)].join("\n\n") };
				if (resume?.again !== undefined) {
					child.again = request.prompt;
					child.resumed = { ...(child.resumed as RunningSubagent), again: request.prompt };
				} else if (!inSession) child.request = request;
				if (resume && Object.keys(more).length) request = { ...request, subagent: { ...request.subagent, role, continues: true } };
				child.sent = true;
				this.clock(child, true);
				if (resume || missed.length) this.keepRunning(child);
				const turn = worker.runTurn(request, (event) => this.onEvent(child, event), { wallMs: child.wallMs, idleMs: this.limits.idleMs, abortGraceMs: this.limits.abortGraceMs }, (message) => this.onConfirm(child, message), undefined, (leaf, next) => this.onBatch(child, leaf, next), undefined, undefined, undefined, undefined, this.imageGen(child), this.commands(child), child.request.terminal ? child.chat.terminal?.call : undefined);
				if (inSession) for (const { id, text } of child.messages) worker.steer(child.id, { id, text, from: "agent" });
				result = await turn;
				// Its worker went while it stood still: nothing is lost, and it goes on after the restart, or here once that is off.
				await child.paused?.over;
				this.clock(child, false);
				child.awaits = false;
				// Its commands go on beside the wait, and it hears of them once it is back.
				if (this.waitForAwsSignIn(child, route, result)) return null;
				// Stopped or out of time: what it started does not outlive it.
				await child.chat.commands?.end(child.id);
			} catch (error) {
				return this.whole(child, unstarted(child.id, child.stop ? "aborted" : "error", String((error as Error)?.message ?? error)));
			}
			if (!child.spawn.fork && this.refusedAtStart(child, route, result)) {
				routes.failed(route, { ...result, startedAt: child.turnStartedAt });
				// What refused it before the user's pick counts no more.
				child.refusedBy = [...(isPicked(route) ? [] : child.refusedBy), refusalOf(route)];
				// It holds only the request nobody answered; the next account writes it anew.
				if (result.sessionFile) rmSync(result.sessionFile, { force: true });
				this.routeAgain(child, { ...route, always: undefined });
				return null;
			}
			if (this.limitEnd(child, route, result)) {
				routes.failed(route, { ...result, startedAt: child.turnStartedAt });
				if (this.rerouteInSession(child, route)) return null;
			}
			const lost = !child.stop && result.outcome === "interrupted" && (result.stopCause === "worker-stopped" || result.stopCause === "unresponsive-worker");
			// Its worker was being recycled and never took it: a fresh one does.
			if (lost && result.promptSent === false && attempt === 1) {
				child.sent = false;
				continue;
			}
			// Its process died under it: it goes on from its session, once, as a chat's turn does.
			if (!lost || result.promptSent === false || child.regained || !isOwnHarnessEnabled()) return this.whole(child, result);
			child.regained = true;
			child.resumed = { ...this.snapshot(child), format: 1 };
			child.sent = false;
		}
	}

	private waitForAwsSignIn(child: LiveChild, route: SubagentRoute, result: HarnessTurnResult): boolean {
		const { chat } = child;
		if (!chat.awsSessionEnded || child.stop || result.stopCause || result.outcome !== "error" || result.failure?.session !== "aws-sso"
			|| result.failure.phase !== "before-reply" || child.running.size || result.parked?.length || child.wallMs <= 0) return false;
		const saved = { ...this.snapshot(child), format: 1 as const, awsSignIn: true as const };
		if (!saved.worktree) return false;
		try {
			keepRunningSubagent(chat.dir, saved);
		} catch (error) {
			log.warn("Could not keep a subagent waiting for AWS sign-in", { error: String(error) });
			return false;
		}
		if (!child.awsRetried && chat.awsJustSignedIn?.(route.accountId)) {
			// A sibling's sign-in serves it too: nobody is asked, and `run`'s caller puts it back to work.
			Object.assign(child, { state: "queued", resumed: { ...saved, signedIn: true }, sent: false, worker: undefined, awsRetried: true } satisfies Partial<LiveChild>);
			this.keepRunning(child);
			return true;
		}
		const lease = child.lease;
		Object.assign(child, { state: "aws-sign-in", resumed: saved, sent: false, worker: undefined, lease: null } satisfies Partial<LiveChild>);
		lease?.release();
		chat.changed();
		chat.awsSessionEnded({ runId: child.id, accountId: route.accountId, again: child.awsRetried === true });
		return true;
	}

	/** Its subscription is spent. What it did stands, and no call is made again. */
	private limitEnd(child: LiveChild, route: SubagentRoute, { outcome, stopCause, failure, parked }: HarnessTurnResult): boolean {
		const spent = failure?.kind === "usage-limit" || (failure?.kind === "rate-limit" && !!child.routes.spent?.(route));
		return spent && route.payment === "subscription" && outcome === "error" && !stopCause && !child.stop && !child.running.size && !parked?.length && child.wallMs > 0;
	}

	/** Back to be routed with its session kept: on its chat's next subscription it goes on where it stood. */
	private rerouteInSession(child: LiveChild, route: SubagentRoute): boolean {
		const { chat } = child;
		const saved = { ...this.snapshot(child), format: 1 as const, limit: true as const };
		if (!saved.worktree) return false;
		try {
			keepRunningSubagent(chat.dir, saved);
		} catch (error) {
			log.warn("Could not keep a subagent that waits for a subscription", { error: String(error) });
			return false;
		}
		Object.assign(child, { state: "setup", routing: false, route: undefined, resumed: saved, sent: false, worker: undefined, spawn: { ...child.spawn, queued: { ...route, always: undefined } } } satisfies Partial<LiveChild>);
		chat.changed();
		return true;
	}

	/** Its account failed before it did anything, or the "always" for its key was taken back: its route is found anew. */
	private routeAgain(child: LiveChild, route: SubagentRoute): void {
		dropRunningSubagent(child.chat.dir, child.request.sessionId);
		// Nothing answered what its parent wrote meanwhile either: it is part of the first prompt again, on disk too.
		const prompt = [child.request.prompt, ...child.messages.splice(0).map(({ text }) => text)].join("\n\n");
		Object.assign(child, { state: "setup", routing: false, route: undefined, queuedMs: undefined, sent: false, worker: undefined, resumed: undefined, request: { ...child.request, prompt } });
		child.spawn = { ...child.spawn, queued: route };
		child.chat.changed();
	}

	/**
	 * Its very first request was turned away. Auto may take another subscription from the start; a limit on its chat's account
	 * brings the card, and so does one on a subscription the user picked for this start, unless another takes over.
	 */
	private refusedAtStart(child: LiveChild, route: SubagentRoute, { outcome, failure }: HarnessTurnResult): boolean {
		const picked = isPicked(route);
		const mayTryAgain = !!failure && (route.auto ? ACCOUNT_REFUSALS.has(failure.kind) : failure.kind === "usage-limit" && (route.payment === "subscription" || followsChat(route.from)) || (route.payment === "subscription" && failure.kind === "rate-limit" && !!child.routes.spent?.(route)));
		// The user may move it back to one that refused it earlier; a wait that only ended tries its account once more.
		const before = picked ? child.refusedBy.slice(-1) : child.refusedBy;
		return outcome === "error" && mayTryAgain && !child.stop && !child.run && !child.resumed && child.toolCalls === 0 && failure?.phase === "before-reply" && failure.session !== "aws-sso" && !before.includes(refusalOf(route));
	}

	private commands(child: LiveChild) {
		const { chat, id, request, running } = child;
		const { commands } = chat;
		return commands && (async (call: HarnessCommandCall) => {
			const reply = await commands.call({ id, sessionId: request.sessionId, direct: (toolCallId) => running.has(toolCallId) }, call);
			if (call.action !== "next") return reply;
			// On record as told from here on: until its session has it, only this does.
			if (reply.ok && reply.text) {
				child.again = reply.text;
				this.keepRunning(child);
			}
			if (child.paused?.waits) await child.paused.over;
			return reply;
		});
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
		// The first tool proves the session holds its seed. Do not rewrite the whole copy at every checkpoint.
		if (event.type === "tool_execution_start" && child.request.subagent?.snapshot) delete child.request.subagent.snapshot;
		if (event.type === USAGE_LIMITS_EVENT) return child.noteUsage?.(event);
		if (event.type === EXTENSION_FAULT) return child.chat.extensionFault?.(event.fault as ExtensionFault);
		if (event.type === SUBAGENT_CONFIRM_WAIT) {
			child.awaits = event.waiting === true && event.commands === true;
			return this.pauseWaiting(child);
		}
		if (event.type === STEER_DELIVERED) {
			const message = child.messages.find((each) => each.id === event.steerId);
			if (message) message.read = true;
			return;
		}
		// A call codemode makes inside the child's own is not stored with the child either (review 2571 W3).
		const toolCallId = typeof event.parentToolCallId === "string" ? null : text(event.toolCallId);
		if (!toolCallId) return;
		const subagentId = child.id;
		if (event.type === "tool_execution_start") {
			const name = text(event.toolName) ?? "tool";
			child.awsRetried = undefined;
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
		for (const child of this.of(key)) setFlag(child.approvals, Number(on));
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
		for (const child of queued) {
			if (!child.resumed) {
				void this.finish(child, unstarted(child.id, "aborted"));
				continue;
			}
			// It worked before it waited: what it did, spent and left running counts. No restart may cut that short.
			child.lease ??= child.chat.lease();
			dropRunningSubagent(child.chat.dir, child.request.sessionId);
			void this.endCommands(child).then(() => this.whole(child, unstarted(child.id, "aborted"))).then((result) => this.finish(child, result));
		}
		for (const child of wanted) {
			if (child.state !== "running") continue;
			// Someone wanted it over: a dev3 that dies now does not go on with it.
			dropRunningSubagent(child.chat.dir, child.request.sessionId);
			child.worker?.abort(child.id, this.limits.abortGraceMs);
			child.paused?.thaw();
		}
		wanted[0]?.chat.changed();
		return wanted.length;
	}

	/** Resolves once every child of the chat, or those of `ids`, has ended and its result is recorded and handed on. */
	async settled(key: string, ids?: ReadonlySet<string>): Promise<void> {
		await Promise.all(this.of(key).flatMap((child) => (!ids || ids.has(child.id) ? [child.done] : [])));
	}

	/** One that waited for a sign-in left its commands running: its end waits for theirs, as after any run. */
	private async endCommands(child: LiveChild): Promise<void> {
		if (child.resumed) await child.chat.commands?.end(child.id).catch((error) => log.warn("A subagent's commands could not be ended", { chat: child.chat.key.slice(0, 8), error: String(error) }));
	}

	private async finish(child: LiveChild, result: HarnessTurnResult): Promise<void> {
		const { chat } = child;
		if (child.state === "aws-sign-in") chat.forgetAwsSignIn?.(child.id);
		child.progress.close();
		this.asked(child);
		this.clock(child, false);
		const deadline = result.stopCause === "wall-deadline" || result.stopCause === "idle-deadline" ? result.stopCause : undefined;
		const settled = result.outcome === "settled";
		if (deadline && !child.stop) {
			countToolFailure("subagent", deadline === "wall-deadline" ? "timed-out" : "went-silent");
			// The app's own thread has no turn's end to write it.
			flushFailureCounts();
		}
		const unread = child.messages.filter((message) => !message.read);
		// They came as it finished. One that was stopped or failed starts nothing by itself: its parent decides.
		const goesOn = settled && !child.stop && unread.length > 0 && !!child.route;
		if (child.route && result.outcome === "error" && !child.problem) child.routes.failed(child.route, { ...result, startedAt: child.turnStartedAt });
		const details: SubagentDetails = {
			subagentId: child.id, ...(child.spawn.fork ? { fork: true } : {}), toolCallId: child.toolCallId, label: child.label, role: child.role, ...(child.own ? { own: child.own } : {}), ...(child.run ? { run: child.run } : {}),
			...(goesOn ? { goesOn: true as const } : unread.length ? { unread: unread.length } : {}),
			...(child.route ? { ...routeNames(child.route), route: child.route } : {}), ...(child.problem ? { problem: child.problem } : {}),
			...(child.taskTruncated ? { taskTruncated: true as const } : {}),
			...(result.sessionFile ? { sessionFile: relative(chat.dir, result.sessionFile) } : {}),
			outcome: result.outcome,
			// It finished before the stop reached it: that is what happened.
			...(settled ? {} : child.stop ? { stopCause: child.stop.cause } : deadline ? { stopCause: deadline } : {}),
			...(result.error && !settled ? { error: clip(result.error, 2_000) } : {}), ...(result.failure && !settled ? { failure: result.failure } : {}),
			usage: result.usage ?? NO_USAGE,
			durationMs: Math.round(child.workedMs),
			queuedMs: child.queuedMs ?? Math.round(performance.now() - child.queuedAt),
			notRun: (result.parked ?? []).map((call) => ({ name: call.name, summary: call.summary, gated: call.gated })),
			toolCalls: child.toolCalls,
		};
		try {
			this.record(chat.dir, { sessionId: child.request.sessionId, run: child.run }, details, result.lastText, child.stop?.quiet === true);
			dropHeldSubagent(chat.dir, child.request.sessionId);
			dropRunningSubagent(chat.dir, child.request.sessionId);
		} catch (error) {
			// Its start stays on record with nothing at work behind it: the next look at the chat ends it as interrupted.
			log.error("A subagent's result could not be stored", { chat: chat.key.slice(0, 8), error: String(error) });
		}
		const left = this.of(chat.key).filter((each) => each !== child);
		if (left.length) this.chats.set(chat.key, left);
		else this.chats.delete(chat.key);
		if (goesOn) this.goOnUnread(child, unread);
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

	/** All that came as it finished starts one run, in the step that ended the last one: nothing gets between. */
	private goOnUnread(child: LiveChild, unread: SentMessage[]): void {
		const { chat, handle, label, role, own, runId, wallMs, routes, approvals, route, request } = child;
		const { images: _seen, ...same } = request;
		const joined = (key: "said" | "text") => unread.map((message) => message[key]).join("\n\n");
		try {
			this.nextRun(chat, { handle, label, role, ...(own ? { own } : {}) }, { runId, toolCallId: unread[unread.length - 1].toolCallId, task: joined("said"), taskTruncated: false, wallMs, routes, approvals, route: route as SubagentRoute, request: { ...same, prompt: joined("text") } }, request.sessionId);
		} catch (error) {
			log.error("A subagent did not go on with a late message", { chat: chat.key.slice(0, 8), error: String(error) });
		}
	}

	private record(dir: string, child: Pick<SubagentRecord, "sessionId" | "run">, details: SubagentDetails, answer: string, quiet: boolean): void {
		if (answer) {
			mkdirSync(join(dir, SUBAGENT_DIR), { recursive: true });
			writeFileSync(subagentAnswerFile(dir, child), answer);
		}
		appendLedger(dir, { type: "subagent-ended", at: new Date(this.deps.now()).toISOString(), id: details.subagentId, notice: randomUUID(), details, ...(quiet ? { quiet: true as const } : {}) });
	}

	/** The children at work, in launch order: this dev3's own, then another's, which only that one can stop. */
	active(key: string, dir: string): HarnessActiveSubagent[] {
		const { children } = subagentState(readLedger(dir));
		const messages = new Map(children.map((child) => [child.id, child.messages?.map(shownTask)]));
		const own = this.of(key);
		const ids = new Set(own.map((child) => child.id));
		const shown = (child: LiveChild | SubagentRecord, state: HarnessSubagentState, task: string): HarnessActiveSubagent => ({
			subagentId: child.id, ...(("routes" in child ? child.spawn.fork : child.fork) ? { fork: true } : {}), handle: child.handle, label: visibleSummary(child.label), role: child.role, ...(child.own ? { own: child.own } : {}), ...(child.run ? { run: child.run } : {}), toolCallId: child.toolCallId, state,
			...shownModel("routes" in child ? (child.route ? routeNames(child.route) : {}) : child), ...(child.route ? { route: child.route } : {}), task, startedAt: child.startedAt, ...(messages.get(child.id) ? { messages: messages.get(child.id) } : {}),
		});
		const elsewhere = children.filter((child) => !ids.has(child.id) && child.pid !== process.pid && subagentAlive(child));
		return [
			...own.map((child) => shown(child, child.stop ? "stopping" : child.live && !child.live.answered ? "approval" : child.asks ? "choosing" : child.state, shownTask(child.task))),
			...elsewhere.map((child) => ({ ...shown(child, "running", ""), elsewhere: true as const })),
		];
	}

	/** Whether another dev3 runs children of the chat: only that one can stop them or change their permissions. */
	elsewhere(dir: string): boolean {
		return subagentState(readLedger(dir)).children.some((child) => child.pid !== process.pid && subagentAlive(child));
	}

	/**
	 * Ends, as interrupted, the children whose dev3 is gone and which nothing on record lets go on: an older dev3 ran
	 * them, or someone had stopped them. Safe at any time and from any dev3, as the first record that ends a child wins.
	 */
	reconcile(chat: SubagentChat): Promise<void> {
		const running = this.reconciling.get(chat.key);
		if (running) return running;
		const run = this.endDead(chat).finally(() => this.reconciling.delete(chat.key));
		this.reconciling.set(chat.key, run);
		return run;
	}

	/** Children at work when their dev3 went, with no record to go on from: what {@link reconcile} would end. */
	dead(chat: SubagentChat): SubagentRecord[] {
		return this.gone(chat).filter((child) => !goesOnHere(chat.dir, child));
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
			const work = this.workOnDisk(chat, sessionId, child.startedAt);
			this.record(chat.dir, child, {
				...recordFacts(child), ...(file ? { sessionFile: relative(chat.dir, file) } : {}),
				outcome: "interrupted", error: cutOff("no record of its state was left", work), usage, durationMs: 0, queuedMs: 0, notRun: [], toolCalls: work.toolCalls,
			}, work.said, false);
			dropRunningSubagent(chat.dir, sessionId);
		}
		if (found.length) chat.changed();
	}

	private async storedUsage(chat: SubagentChat, child: Pick<SubagentRecord, "sessionId" | "run" | "route">): Promise<SubagentDetails["usage"]> {
		try {
			const read = await readHarnessUsage(join(chat.dir, SUBAGENT_DIR), child.sessionId);
			const earlier = readLedger(chat.dir).flatMap((record) => (child.run && record.type === "subagent-ended" && record.details.sessionFile?.includes(child.sessionId) ? [record.details.usage] : []));
			const left = (key: "input" | "output" | "cacheRead" | "cacheWrite") => Math.max(0, read.tokens[key] - earlier.reduce((sum, usage) => sum + usage[key], 0));
			const cost = Math.max(0, Object.values(read.costByProvider).reduce((sum, each) => sum + each, 0) - earlier.reduce((sum, usage) => sum + (usage.priced ? usage.cost : 0), 0));
			return { input: left("input"), output: left("output"), cacheRead: left("cacheRead"), cacheWrite: left("cacheWrite"), cost, priced: cost > 0, billing: child.route?.payment ?? (read.model && chat.subscription(read.model.provider) ? "subscription" : "api") };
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

const goesOnHere = (dir: string, { id, sessionId }: SubagentRecord) => isSubagentKept(dir, sessionId, id) || isSubagentHeld(dir, sessionId);
/** What its parent reads of one that does not go on. */
const cutOff = (why: string, work: SubagentWork) => `dev3 ended while it worked, and it did not go on: ${why}. ${workDone(work)}`;

/** What it ran on last: a run that ended while the user was asked who pays has no route of its own. */
const lastRoute = (children: readonly SubagentRecord[], { sessionId }: SubagentRecord) => children.filter((each) => each.sessionId === sessionId && each.route).pop()?.route;

const sameChoice = (one: SubagentKind["choice"] = null, other: SubagentKind["choice"]) => one?.model.provider === other?.model.provider && one?.model.id === other?.model.id && one?.thinkingLevel === other?.thinkingLevel;
/** The user's own switch, shared with the child's worker from here on. */
function approvalsOf({ approvals }: HarnessTurnRequest): Int32Array {
	return newFlag(approvals instanceof Int32Array ? Atomics.load(approvals, 0) : Number(approvals === true));
}

const startOf = ({ id, handle, label, role, own, run }: LiveChild) => ({ subagentId: id, handle, label, role, ...(own ? { own } : {}), ...(run ? { run } : {}) });
const recordFacts = ({ id, fork, toolCallId, label, role, own, run, model, modelLabel, route }: SubagentRecord) => ({ subagentId: id, ...(fork ? { fork: true } : {}), toolCallId, label, role, ...(own ? { own } : {}), ...(run ? { run } : {}), ...(model ? { model } : {}), ...(modelLabel ? { modelLabel } : {}), ...(route ? { route } : {}) });
/** A subscription it got by the user's pick for this start, not by Auto. */
const isPicked = ({ auto, from, payment }: SubagentRoute) => !auto && from === "attempt" && payment === "subscription";
const refusalOf = ({ accountId, model }: SubagentRoute) => `${accountId}\n${model.provider}`;
const routeNames = ({ model, modelLabel }: SubagentRoute) => ({ model: `${model.provider}/${model.id}`, ...(modelLabel ? { modelLabel } : {}) });
const shownModel = ({ model, modelLabel }: { model?: string; modelLabel?: string }) => ({ model: model ? visibleSummary(model) : null, modelLabel: modelLabel ? visibleSummary(modelLabel) : null });

type DistributedEvent = HarnessConversationEvent extends infer Event ? (Event extends HarnessConversationEvent ? Omit<Event, "projectId" | "taskId" | "runId"> : never) : never;

/** Clipped again once visible: each invisible character grows about tenfold (review 2676 R3). */
const shownTask = (task: string): string => clip(visibleApprovalText(clip(task, SUBAGENT_EVENT_TASK_CHARS)), SUBAGENT_EVENT_TASK_CHARS);

function unstarted(runId: string, outcome: HarnessTurnResult["outcome"], error?: string): HarnessTurnResult {
	return { runId, outcome, ...(error ? { error } : {}), extensionErrors: [], piVersion: "", contextMessages: 0, lastText: "", activeTools: [], durationMs: 0, promptSent: false };
}
