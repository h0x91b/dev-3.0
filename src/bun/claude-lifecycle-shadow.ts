/**
 * Compares what dev3's mod reports about a Claude session with what the hooks said, without moving anything: the hooks
 * stay the only thing that moves a card. Off unless `claudeLifecycleShadow` is set, local, bounded, and free of content.
 *
 * Both sides are reduced to working / waiting / idle. A change on one side waits `MATCH_WINDOW_MS` for the same change on
 * the other. A change only the hooks saw is a miss: it stops the rollout. One only the mod saw gets a cause from the mod's
 * own events, or counts as unexplained. See decisions/2026/12/22/claude-session-events-in-shadow-mode.md.
 */
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ClaudeLifecycleBatch, ClaudeLifecycleEvent, ClaudeTurnEnd, ClaudeWait } from "../shared/claude-lifecycle";
import type { ClaudeToolStatusEvent } from "../shared/claude-status-hook";
import type { TaskStatus } from "../shared/types";
import { ClaudeApprovalState } from "./claude-approval-state";
import { createLogger } from "./logger";
import { DEV3_HOME } from "./paths";

const log = createLogger("claude-lifecycle-shadow");

export const MATCH_WINDOW_MS = 5_000;
const MAX_SESSIONS = 200;
const MAX_SAMPLES = 2_000;
const MAX_FILE_BYTES = 256 * 1024;
const SUMMARY_EVERY_TURNS = 20;

/** The bar for a proposal to switch, not a switch: see `summary().ready`. */
export const READY_TURNS = 200;
export const READY_P95_MS = 2_000;

export type ClaudePhase = "working" | "waiting" | "idle";
type Change = ClaudePhase | "agent-end";
type Side = "hooks" | "mod";

/** `Interrupt`: dev3's own watch of Claude's session file parked the card after Esc. `Exit`: the pane's agent is gone. */
export type ClaudeShadowHookEvent = ClaudeToolStatusEvent | "UserPromptSubmit" | "Stop" | "StopFailure" | "Interrupt" | "SessionEnd" | "Exit";

export interface ClaudeShadowHook {
	taskId: string;
	sessionId: string;
	event: ClaudeShadowHookEvent;
	agentId?: string;
}

/** Why the hooks were behind the mod. These are known blind spots of the hooks; anything else is unexplained. */
export type ClaudeHookGap =
	| "interrupted" | "declined" | "refusal" | "error"
	| "answered" | "turn-without-prompt" | "unseen-wait" | "background-silent" | "agent-aborted" | "self-resumed";

interface Pending {
	change: Change;
	at: number;
	from: ClaudePhase | null;
	hookEvent?: ClaudeShadowHookEvent;
	waitingFor?: ClaudeWait;
	/** How the main turn that led here ended; filled in when it is reported after the idle state. */
	end?: { reason: ClaudeTurnEnd; stopped: boolean };
	turnStarted?: boolean;
	agentAborted?: boolean;
}

interface Session {
	alias: number;
	key: string;
	loadedAt: number | null;
	lastN: number;
	lost: number;
	/** Null until that side has said something: no change is judged against an unknown. */
	phase: Record<Side, ClaudePhase | null>;
	pending: Record<Side, Pending[]>;
	hookStatus: TaskStatus;
	lastHookAt: number;
	stopped: boolean;
	end: Pending["end"];
	/** When the main turn now running began. */
	turnSince: number | null;
	closingAt: number | null;
}

export interface ClaudeShadowSummary {
	sessions: number;
	turns: Record<ClaudeTurnEnd, number>;
	matched: number;
	/** A side reached a phase the other was already in: the end of an earlier difference. */
	caughtUp: number;
	missedByMod: number;
	missedByHooks: Partial<Record<ClaudeHookGap, number>>;
	unexplained: number;
	staleBatches: number;
	lostEvents: number;
	/** From the event inside Claude to its arrival here. */
	latencyMs: { samples: number; p50: number; p95: number; max: number };
	/** Hook arrival minus mod arrival for the same change: positive means the mod was first. */
	hookLagMs: { samples: number; p50: number; p95: number };
	ready: boolean;
}

export type ClaudeShadowLine = Record<string, string | number | boolean | null | object>;

function percentile(sorted: readonly number[], share: number): number {
	return sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * share) - 1)]! : 0;
}

export class ClaudeLifecycleShadow {
	private sessions = new Map<string, Session>();
	/** The rules the card follows, run on a copy of their own and per conversation. */
	private approvals = new ClaudeApprovalState();
	private aliases = 0;
	private compared = new Set<number>();
	private turns: Record<ClaudeTurnEnd, number> = { answer: 0, aborted: 0, refusal: 0, error: 0 };
	private counts = { matched: 0, caughtUp: 0, missedByMod: 0, unexplained: 0, staleBatches: 0, lostEvents: 0 };
	private gaps: Partial<Record<ClaudeHookGap, number>> = {};
	private latency: number[] = [];
	private hookLag: number[] = [];
	private timer: ReturnType<typeof setTimeout> | undefined;

	constructor(private write: (line: ClaudeShadowLine) => void, private now: () => number = Date.now) {}

	/** One hook event, at the moment dev3 acts on it. */
	hook(input: ClaudeShadowHook): void {
		const now = this.now();
		this.sweep(now);
		const session = this.session(input);
		session.lastHookAt = now;
		const { event, agentId } = input;
		if (event === "SessionEnd" || event === "Exit") {
			// The mod's last batch may still be on its way.
			session.closingAt = now;
			this.arm();
			return;
		}
		session.closingAt = null;
		if (event === "SubagentStop" || event === "TeammateIdle") this.pair(session, "hooks", { change: "agent-end", at: now, from: session.phase.hooks, hookEvent: event });
		const phase = this.hookPhase(session, event, input.sessionId, agentId, now);
		if (phase) this.enter(session, "hooks", phase, now, { hookEvent: event });
		this.arm();
	}

	/** One report of the mod. False when it comes from a copy of the mod the session has since replaced. */
	report(taskId: string, batch: ClaudeLifecycleBatch): boolean {
		const now = this.now();
		this.sweep(now);
		// The last words of a conversation already dropped.
		if (!this.sessions.has(`${taskId}:${batch.sessionId}`) && batch.events.every((event) => event.kind === "close")) return true;
		const session = this.session({ taskId, sessionId: batch.sessionId });
		if (session.loadedAt !== null && batch.loadedAt < session.loadedAt) {
			this.counts.staleBatches++;
			return false;
		}
		if (session.loadedAt === null || batch.loadedAt > session.loadedAt) this.newProcess(session, batch.loadedAt, batch.events.some((event) => event.kind === "open"));
		if (batch.lost > session.lost) {
			this.counts.lostEvents += batch.lost - session.lost;
			session.lost = batch.lost;
		}
		for (const event of batch.events) {
			// A report whose answer was lost comes again.
			if (event.n <= session.lastN) continue;
			session.lastN = event.n;
			this.sample(this.latency, Math.max(0, now - event.at));
			this.modEvent(session, event, now);
		}
		this.arm();
		return true;
	}

	/** Judges every change whose other half did not come in time. */
	sweep(now = this.now()): void {
		for (const session of [...this.sessions.values()]) {
			const expired = this.approvals.expireStale(session.key, session.hookStatus, now);
			if (expired) {
				session.hookStatus = expired;
				this.enter(session, "hooks", "idle", now, { hookEvent: "SubagentStop" });
			}
			for (const side of ["hooks", "mod"] as const) {
				const late = session.pending[side].filter((change) => now - change.at >= MATCH_WINDOW_MS);
				if (!late.length) continue;
				session.pending[side] = session.pending[side].filter((change) => !late.includes(change));
				for (const change of late) this.judge(session, side, change);
			}
			if (session.closingAt !== null && now - session.closingAt >= MATCH_WINDOW_MS) this.drop(session);
		}
	}

	summary(): ClaudeShadowSummary {
		const latency = [...this.latency].sort((a, b) => a - b);
		const lag = [...this.hookLag].sort((a, b) => a - b);
		const p95 = percentile(latency, 0.95);
		const turns = Object.values(this.turns).reduce((sum, n) => sum + n, 0);
		return {
			sessions: this.compared.size,
			turns: { ...this.turns },
			...this.counts,
			missedByHooks: { ...this.gaps },
			latencyMs: { samples: latency.length, p50: percentile(latency, 0.5), p95, max: percentile(latency, 1) },
			hookLagMs: { samples: lag.length, p50: percentile(lag, 0.5), p95: percentile(lag, 0.95) },
			ready: turns >= READY_TURNS && p95 <= READY_P95_MS && this.counts.missedByMod === 0 && this.counts.unexplained === 0 && this.counts.lostEvents === 0,
		};
	}

	/** What each side says this conversation is doing, for tests and the acceptance run. */
	phases(taskId: string, sessionId: string): Record<Side, ClaudePhase | null> | null {
		const session = this.sessions.get(`${taskId}:${sessionId}`);
		return session ? { ...session.phase } : null;
	}

	forgetTask(taskId: string): void {
		for (const session of [...this.sessions.values()]) if (session.key.startsWith(`${taskId}:`)) this.drop(session);
	}

	close(): void {
		clearTimeout(this.timer);
		this.timer = undefined;
		this.sessions.clear();
	}

	private session({ taskId, sessionId }: { taskId: string; sessionId: string }): Session {
		const key = `${taskId}:${sessionId}`;
		const known = this.sessions.get(key);
		if (known) return known;
		if (this.sessions.size >= MAX_SESSIONS) this.drop(this.sessions.values().next().value!);
		const session: Session = {
			alias: ++this.aliases, key, loadedAt: null, lastN: 0, lost: 0, phase: { hooks: null, mod: null }, pending: { hooks: [], mod: [] },
			hookStatus: "review-by-user", lastHookAt: 0, stopped: false, end: undefined, turnSince: null, closingAt: null,
		};
		this.sessions.set(key, session);
		return session;
	}

	private drop(session: Session): void {
		this.sessions.delete(session.key);
		this.approvals.forgetTask(session.key);
	}

	/**
	 * A resumed conversation starts idle in its new process, whatever the last one was doing when it went. Joined in the
	 * middle (dev3 restarted), its phase is unknown until the next event.
	 */
	private newProcess(session: Session, loadedAt: number, fromItsStart: boolean): void {
		this.compared.add(session.alias);
		session.loadedAt = loadedAt;
		session.lastN = 0;
		session.lost = 0;
		session.stopped = false;
		session.end = undefined;
		session.turnSince = null;
		session.closingAt = null;
		session.phase.mod = fromItsStart ? "idle" : null;
		session.pending.mod = [];
		// Its first prompt's hook may have overtaken the first report.
		if (!fromItsStart || session.lastHookAt >= loadedAt) return;
		this.approvals.forgetTask(session.key);
		session.hookStatus = "review-by-user";
		session.phase.hooks = "idle";
		session.pending.hooks = [];
	}

	private hookPhase(session: Session, event: Exclude<ClaudeShadowHookEvent, "SessionEnd" | "Exit">, sessionId: string, agentId: string | undefined, now: number): ClaudePhase | null {
		if (event === "StopFailure" || event === "Interrupt") {
			session.hookStatus = "user-questions";
			return "idle";
		}
		const target = event === "Stop"
			? this.approvals.stopParent(session.key, session.hookStatus, sessionId, "review-by-user")
			: this.approvals.apply(session.key, session.hookStatus, event, { sessionId, ...(agentId ? { agentId } : {}) }, now);
		if (!target) return null;
		session.hookStatus = target;
		return target === "user-questions" ? "waiting" : target === "review-by-user" ? "idle" : "working";
	}

	private modEvent(session: Session, event: ClaudeLifecycleEvent, now: number): void {
		switch (event.kind) {
			case "open":
				session.closingAt = null;
				return;
			case "close":
				return;
			case "stop":
				session.stopped = event.running;
				return;
			case "state":
				if (event.status === "busy") return this.enter(session, "mod", "working", now, {});
				if (event.status === "waiting") return this.enter(session, "mod", "waiting", now, { waitingFor: event.waitingFor });
				return this.enter(session, "mod", "idle", now, { end: session.end });
			case "turn-start":
				if (event.agent !== undefined) return;
				session.end = undefined;
				session.turnSince = now;
				session.stopped = false;
				this.enter(session, "mod", "working", now, {});
				for (const change of session.pending.mod) if (change.change === "working") change.turnStarted = true;
				return;
			case "turn-end": {
				if (event.agent !== undefined) return this.pair(session, "mod", { change: "agent-end", at: now, from: session.phase.mod, agentAborted: event.reason === "aborted" });
				this.turns[event.reason]++;
				session.turnSince = null;
				session.end = { reason: event.reason, stopped: session.stopped };
				for (const change of session.pending.mod) if (change.change === "idle") change.end ??= session.end;
				if (Object.values(this.turns).reduce((sum, n) => sum + n, 0) % SUMMARY_EVERY_TURNS === 0) this.write({ type: "summary", ...this.summary() });
			}
		}
	}

	private enter(session: Session, side: Side, phase: ClaudePhase, now: number, extra: Partial<Pending>): void {
		const from = session.phase[side];
		if (from === phase) return;
		session.phase[side] = phase;
		// The mod is not in this session, or not yet: nothing to compare with.
		if (session.loadedAt === null) return;
		this.pair(session, side, { change: phase, at: now, from, ...extra });
	}

	private pair(session: Session, side: Side, change: Pending): void {
		if (session.loadedAt === null) return;
		const other: Side = side === "hooks" ? "mod" : "hooks";
		const index = session.pending[other].findIndex((candidate) => candidate.change === change.change);
		if (index >= 0) {
			const [match] = session.pending[other].splice(index, 1);
			this.counts.matched++;
			this.sample(this.hookLag, side === "hooks" ? change.at - match!.at : match!.at - change.at);
		} else if (change.change !== "agent-end" && session.phase[other] === change.change) this.counts.caughtUp++;
		else session.pending[side].push(change);
	}

	private judge(session: Session, side: Side, change: Pending): void {
		// The other side has said nothing about this session yet: dev3 restarted, not a difference.
		if (session.phase[side === "hooks" ? "mod" : "hooks"] === null) return;
		const line = { type: "gap", session: session.alias, seenBy: side, from: change.from, to: change.change };
		if (side === "hooks") {
			// A finished background agent woke the main one. Hooks read its stop as the end and hear nothing of the new turn.
			if (change.change === "idle" && change.hookEvent === "SubagentStop" && session.turnSince !== null && session.phase.mod === "working") {
				this.gaps["self-resumed"] = (this.gaps["self-resumed"] ?? 0) + 1;
				this.write({ ...line, cause: "self-resumed" });
				return;
			}
			this.counts.missedByMod++;
			this.write({ ...line, hook: change.hookEvent ?? null });
			return;
		}
		const cause = this.cause(session, change);
		if (cause) this.gaps[cause] = (this.gaps[cause] ?? 0) + 1;
		else this.counts.unexplained++;
		this.write({ ...line, cause: cause ?? "unexplained", ...(change.waitingFor ? { waitingFor: change.waitingFor } : {}) });
	}

	private cause(session: Session, change: Pending): ClaudeHookGap | null {
		switch (change.change) {
			case "agent-end":
				return change.agentAborted ? "agent-aborted" : null;
			case "waiting":
				return change.waitingFor === "permission prompt" || change.waitingFor === "input needed" ? null : "unseen-wait";
			case "working":
				// Hooks hear of an answer only when the tool it allowed is done.
				return change.from === "waiting" ? "answered" : change.turnStarted ? "turn-without-prompt" : null;
			case "idle":
				if (change.end?.reason === "aborted") return change.end.stopped ? "interrupted" : "declined";
				if (change.end?.reason === "refusal" || change.end?.reason === "error") return change.end.reason;
				return this.approvals.nextExpiry(session.key) !== null ? "background-silent" : null;
		}
	}

	private sample(samples: number[], value: number): void {
		samples.push(value);
		if (samples.length > MAX_SAMPLES) samples.shift();
	}

	private arm(): void {
		clearTimeout(this.timer);
		this.timer = undefined;
		let next = Infinity;
		for (const session of this.sessions.values()) {
			for (const change of [...session.pending.hooks, ...session.pending.mod]) next = Math.min(next, change.at + MATCH_WINDOW_MS);
			if (session.closingAt !== null) next = Math.min(next, session.closingAt + MATCH_WINDOW_MS);
			next = Math.min(next, this.approvals.nextExpiry(session.key) ?? Infinity);
		}
		if (next === Infinity) return;
		this.timer = setTimeout(() => {
			this.sweep();
			this.arm();
		}, Math.max(0, next - this.now()));
		(this.timer as { unref?: () => void }).unref?.();
	}
}

/** Appends to the local file and keeps its newest half once it is full. A failure here is nobody's problem but its own. */
export function shadowFileWriter(path = `${DEV3_HOME}/data/agent-hooks/claude-lifecycle-shadow.jsonl`, limit = MAX_FILE_BYTES): (line: ClaudeShadowLine) => void {
	return (line) => {
		try {
			mkdirSync(dirname(path), { recursive: true });
			appendFileSync(path, `${JSON.stringify(line)}\n`, { mode: 0o600 });
			if (statSync(path).size <= limit) return;
			const text = readFileSync(path, "utf8");
			writeFileSync(path, text.slice(text.indexOf("\n", text.length - limit / 2) + 1), { mode: 0o600 });
		} catch (error) {
			log.warn("Could not write the lifecycle comparison", { error: String(error) });
		}
	};
}

let shadow: ClaudeLifecycleShadow | null = null;

/** The running comparison, or null while it is off: hooks then cost nothing here. */
export const claudeLifecycleShadow = (): ClaudeLifecycleShadow | null => shadow;

export function setClaudeLifecycleShadow(on: boolean): ClaudeLifecycleShadow | null {
	if (on) return (shadow ??= new ClaudeLifecycleShadow(shadowFileWriter()));
	shadow?.close();
	return (shadow = null);
}

/** What a hook handler calls. Nothing thrown here may reach a hook. */
export function noteClaudeHook(input: { taskId: string; sessionId: unknown; event: ClaudeShadowHookEvent; agentId?: unknown }): void {
	if (!shadow || typeof input.sessionId !== "string" || !input.sessionId) return;
	try {
		shadow.hook({ taskId: input.taskId, sessionId: input.sessionId, event: input.event, ...(typeof input.agentId === "string" && input.agentId ? { agentId: input.agentId } : {}) });
	} catch (error) {
		log.warn("Lifecycle comparison failed on a hook", { error: String(error) });
	}
}
