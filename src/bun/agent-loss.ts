/**
 * Notices that many agents ended at once and keeps ONE notice about it until it is dealt with.
 * Fed by the agent-exit probe; the resume behind its button is `rpc-handlers/agent-loss.ts`.
 * decisions/2026/12/24/agent-kill-guard-and-mass-death-recovery.md
 */

import type { AgentLossCause, AgentLossNotice, LostAgent } from "../shared/agent-loss";

/** Fewer agents than this ending together is an ordinary day. */
export const AGENT_LOSS_MIN = 3;
/** Deaths this far apart are one incident: two probe passes, with slack for a loaded machine. */
export const AGENT_LOSS_WINDOW_MS = 180_000;

/** Exit codes of a process ended by SIGHUP, SIGKILL or SIGTERM. */
const SIGNAL_EXITS = new Set([129, 137, 143]);

export interface ObservedAgent {
	agent: LostAgent;
	coordinator: boolean;
	/** The card said the agent was mid-turn. */
	working: boolean;
	health: "alive" | "dead" | "unknown";
	/** Read only when dead. */
	exitCode?: number | null;
	terminalGone?: boolean;
}

export interface LostAgentRecord extends LostAgent {
	coordinator: boolean;
	/** It was working when last seen alive, so its turn was cut off. */
	midTurn: boolean;
	exitCode: number | null;
	terminalGone: boolean;
	at: number;
}

export function agentLossCause(lost: readonly LostAgentRecord[], proxyDiedAt: number | null): AgentLossCause {
	const signalled = lost.some((agent) => agent.exitCode !== null && SIGNAL_EXITS.has(agent.exitCode));
	const proxyToo = proxyDiedAt !== null && lost.some((agent) => Math.abs(agent.at - proxyDiedAt) <= AGENT_LOSS_WINDOW_MS);
	if (signalled || proxyToo) return "signal";
	return lost.every((agent) => agent.terminalGone) ? "terminals" : "unknown";
}

export interface AgentLossDeps {
	now: () => number;
	proxyDiedAt: () => number | null;
	publish: (notice: AgentLossNotice | null) => void;
}

export function createAgentLossTracker(deps: AgentLossDeps) {
	const lastAlive = new Map<string, { at: number; working: boolean }>();
	const died = new Map<string, LostAgentRecord>();
	let incident: { id: string; at: number; lost: Map<string, LostAgentRecord>; resuming: boolean } | null = null;
	let published = "null";

	function notice(): AgentLossNotice | null {
		if (!incident) return null;
		const lost = [...incident.lost.values()].sort((a, b) => Number(b.coordinator) - Number(a.coordinator));
		return {
			id: incident.id,
			cause: agentLossCause(lost, deps.proxyDiedAt()),
			agents: lost.map(({ taskId, projectId, seqLabel }) => ({ taskId, projectId, seqLabel })),
			resuming: incident.resuming,
		};
	}

	function publish(): void {
		const next = notice();
		const key = JSON.stringify(next);
		if (key === published) return;
		published = key;
		deps.publish(next);
	}

	function clear(): void {
		incident = null;
		died.clear();
		publish();
	}

	return {
		notice,
		/** Seen alive by the last passes: only such a task is worth asking whether its terminal is gone. */
		wasAlive: (taskId: string): boolean => lastAlive.has(taskId),
		/** One full probe pass: every task whose agent should be running, and how it looks. */
		observe(pass: readonly ObservedAgent[]): void {
			const now = deps.now();
			const seen = new Set<string>();
			for (const { agent, coordinator, working, health, exitCode, terminalGone } of pass) {
				seen.add(agent.taskId);
				if (health === "alive") {
					lastAlive.set(agent.taskId, { at: now, working });
					died.delete(agent.taskId);
					// While a resume runs its own list decides; a task that is back must not vanish from its count.
					if (!incident?.resuming) incident?.lost.delete(agent.taskId);
					continue;
				}
				const before = lastAlive.get(agent.taskId);
				if (health !== "dead" || !before) continue;
				lastAlive.delete(agent.taskId);
				// An agent the user quit ends with 0; one last seen too long ago did not die "just now".
				if (exitCode === 0 || now - before.at > AGENT_LOSS_WINDOW_MS) continue;
				died.set(agent.taskId, { ...agent, coordinator, midTurn: before.working, exitCode: exitCode ?? null, terminalGone: terminalGone === true, at: now });
			}
			// Completed, hibernated or deleted since: nothing to resume.
			for (const taskId of [...lastAlive.keys()]) if (!seen.has(taskId)) lastAlive.delete(taskId);
			for (const [taskId, record] of died) if (!seen.has(taskId) || now - record.at > AGENT_LOSS_WINDOW_MS) died.delete(taskId);
			if (incident && !incident.resuming) {
				for (const taskId of [...incident.lost.keys()]) if (!seen.has(taskId)) incident.lost.delete(taskId);
			}

			if (incident && now - incident.at <= AGENT_LOSS_WINDOW_MS && !incident.resuming) {
				for (const [taskId, record] of died) incident.lost.set(taskId, record);
				died.clear();
			} else if (died.size >= AGENT_LOSS_MIN && !incident?.resuming) {
				// A second incident joins what the first one left open: still one notice.
				incident = { id: crypto.randomUUID(), at: now, lost: new Map([...(incident?.lost ?? []), ...died]), resuming: false };
				died.clear();
			}
			if (incident && incident.lost.size === 0) incident = null;
			publish();
		},
		/** Takes the incident for a resume; null when it is gone, another one, or already being resumed. */
		beginResume(id: string): LostAgentRecord[] | null {
			if (!incident || incident.id !== id || incident.resuming) return null;
			incident.resuming = true;
			publish();
			return [...incident.lost.values()].sort((a, b) => Number(b.coordinator) - Number(a.coordinator));
		},
		finishResume: clear,
		dismiss(id: string): void {
			if (incident?.id === id && !incident.resuming) clear();
		},
	};
}

export type AgentLossTracker = ReturnType<typeof createAgentLossTracker>;
