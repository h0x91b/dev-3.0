/**
 * The permission requests whose hooks wait in dev3 right now. One request is one open connection: an answer goes down
 * that connection and nowhere else, so a late click cannot reach another prompt. In memory; after a restart the hooks
 * that still wait register again under the same id.
 */
import type { PermissionHarness, PermissionOutcome, PermissionReply } from "../../shared/permission-requests";

/** What the hook reports. The id is the hook's own and survives a reconnect. */
export interface PermissionRequestInput {
	id: string;
	projectId: string;
	taskId: string;
	sessionId: string;
	/** Set for a subagent's request. */
	agentId: string | null;
	harness: PermissionHarness;
	toolName: string;
	toolInput: Record<string, unknown>;
	/** The same digest the hook of the finished call sends. */
	inputDigest: string;
	paneId: string | null;
	since: string;
	/** Its terminal shows no menu while the hook waits. */
	menuHidden: boolean;
	/** When the hook leaves by itself. */
	until: number;
}

export interface PermissionRequest extends PermissionRequestInput {
	outcome: PermissionOutcome | null;
	/** A menu was read from its screen once: its absence later means something. */
	menuSeen: boolean;
}

interface Entry {
	request: PermissionRequest;
	reply: ((reply: PermissionReply) => void) | null;
}

export type PermissionListener = (request: PermissionRequest) => void;

const MAX_SETTLED = 200;
/** A hook that leaves this close to its own deadline left because of it. */
const DEADLINE_SLACK_MS = 2_000;

export class PermissionRegistry {
	private entries = new Map<string, Entry>();
	private listeners = new Set<PermissionListener>();

	constructor(private now: () => number = Date.now) {}

	onChange(listener: PermissionListener): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	/** Resolves with what the hook must say. The connection closing settles the request. */
	wait(input: PermissionRequestInput, signal?: AbortSignal): Promise<PermissionReply> {
		const known = this.entries.get(input.id);
		// An answer given as the connection broke still belongs to this same request.
		if (known?.request.outcome?.kind === "allowed" || known?.request.outcome?.kind === "denied") {
			return Promise.resolve({ decision: known.request.outcome.kind === "allowed" ? "allow" : "deny" });
		}
		known?.reply?.({ released: true });
		return new Promise((resolve) => {
			const entry: Entry = { request: { ...input, outcome: null, menuSeen: known?.request.menuSeen ?? false }, reply: resolve };
			this.entries.set(input.id, entry);
			signal?.addEventListener("abort", () => {
				if (this.entries.get(input.id) !== entry || !entry.reply) return;
				this.settle(entry, this.now() >= input.until - DEADLINE_SLACK_MS ? { kind: "moved", reason: "timeout" } : { kind: "gone" }, { released: true });
			}, { once: true });
			this.changed(entry);
			this.prune();
		});
	}

	/** A terminal-only explanation is never an open request, not even for the duration of a push. */
	otherHook(input: PermissionRequestInput): void {
		if (this.entries.has(input.id)) return;
		const request: PermissionRequest = { ...input, outcome: { kind: "moved", reason: "other-hook" }, menuSeen: false };
		this.entries.set(input.id, { request, reply: null });
		this.prune();
	}

	terminalOnly(taskId: string): PermissionRequest[] {
		return [...this.entries.values()].map(({ request }) => request).filter(({ taskId: id, outcome }) =>
			id === taskId && outcome?.kind === "moved" && outcome.reason === "other-hook");
	}

	get(id: string): PermissionRequest | null {
		return this.entries.get(id)?.request ?? null;
	}

	/** Requests that can be answered now, longest waiting first. */
	open(taskId?: string): PermissionRequest[] {
		return [...this.entries.values()]
			.filter(({ request }) => !request.outcome && (taskId === undefined || request.taskId === taskId))
			.map(({ request }) => request)
			.sort((a, b) => a.since.localeCompare(b.since));
	}

	/** The user's answer. False when the request can no longer take one. */
	answer(id: string, decision: "allow" | "deny"): boolean {
		return this.settleOpen(id, { kind: decision === "allow" ? "allowed" : "denied" }, { decision });
	}

	/** Lets the terminal menu decide. False when there was nothing left to release. */
	release(id: string, outcome: PermissionOutcome): boolean {
		return this.settleOpen(id, outcome, { released: true });
	}

	noteMenuSeen(id: string): void {
		const entry = this.entries.get(id);
		if (entry) entry.request.menuSeen = true;
	}

	/** The user looks at this task: a request its terminal hides must show up there. */
	taskInView(taskId: string): void {
		for (const request of this.open(taskId)) if (request.menuHidden) this.release(request.id, { kind: "moved", reason: "opened" });
	}

	/** A call finished: the request for it was allowed, here or in the terminal. */
	callFinished(call: { taskId: string; sessionId: string; agentId: string | null; toolName: string; inputDigest: string }): void {
		const same = ({ request }: Entry) => request.taskId === call.taskId && request.sessionId === call.sessionId && request.agentId === call.agentId && request.toolName === call.toolName && request.inputDigest === call.inputDigest;
		const matching = [...this.entries.values()].filter(same).sort((a, b) => a.request.since.localeCompare(b.request.since));
		const entry = matching.find(({ request }) => !request.outcome || (request.outcome.kind === "allowed" && !request.outcome.ran) || request.outcome.kind === "moved");
		if (!entry) return;
		if (entry.request.outcome?.kind === "allowed") {
			entry.request.outcome = { kind: "allowed", ran: true };
			this.changed(entry);
		} else this.settle(entry, { kind: "answered-elsewhere" }, { released: true });
	}

	/** This agent's turn is over, so nothing it asked still waits. `agentId` null is the session's main agent; undefined is everyone. */
	agentStopped(taskId: string, sessionId: string, agentId: string | null | undefined): void {
		for (const entry of this.entries.values()) {
			const { request } = entry;
			if (request.taskId !== taskId || request.sessionId !== sessionId || (agentId !== undefined && request.agentId !== agentId)) continue;
			if (!request.outcome || request.outcome.kind === "moved") this.settle(entry, { kind: "gone" }, { released: true });
		}
	}

	/** Whether this subagent still waits for an answer, here or on a menu the request moved to. */
	awaitsAnswer(taskId: string, sessionId: string, agentId: string): boolean {
		return [...this.entries.values()].some(({ request }) => {
			if (request.taskId !== taskId || request.sessionId !== sessionId || request.agentId !== agentId) return false;
			const { outcome } = request;
			return !outcome || (outcome.kind === "moved" && outcome.reason !== "other-hook");
		});
	}

	reset(): void {
		for (const entry of this.entries.values()) entry.reply?.({ released: true });
		this.entries.clear();
	}

	private settleOpen(id: string, outcome: PermissionOutcome, reply: PermissionReply): boolean {
		const entry = this.entries.get(id);
		if (!entry?.reply || entry.request.outcome) return false;
		this.settle(entry, outcome, reply);
		return true;
	}

	private settle(entry: Entry, outcome: PermissionOutcome, reply: PermissionReply): void {
		entry.request.outcome = outcome;
		entry.reply?.(reply);
		entry.reply = null;
		this.changed(entry);
	}

	private changed(entry: Entry): void {
		for (const listener of this.listeners) listener(entry.request);
	}

	private prune(): void {
		const settled = [...this.entries].filter(([, entry]) => entry.request.outcome);
		for (const [id] of settled.slice(0, Math.max(0, settled.length - MAX_SETTLED))) this.entries.delete(id);
	}
}

export const permissionRegistry = new PermissionRegistry();
