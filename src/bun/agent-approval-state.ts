import type { ClaudeHookOwner, ClaudeToolStatusEvent } from "../shared/claude-status-hook";
import type { TaskStatus } from "../shared/types";

/**
 * How long a background agent may stay silent after its parent stopped before it counts
 * as gone. Its stop event can be lost (an interrupt, a Claude that omits `agent_id`), and
 * nothing else would ever let the card leave Agent is Working.
 */
export const CLAUDE_BACKGROUND_STALE_MS = 5 * 60_000;

/**
 * The same for a Codex subagent, whose growing rollout counts as a sign of life too. Longer, because one poll of a
 * background command may last 5 minutes and writes nothing meanwhile.
 */
export const CODEX_BACKGROUND_STALE_MS = 10 * 60_000;

interface AgentActivity {
	waiting: Set<string>;
	/** Background owner → when it counts as gone unless it is heard from again. */
	background: Map<string, number>;
	resumeStatus: "in-progress" | "review-by-ai";
	stoppedStatus?: TaskStatus;
}

/** The wait key of a conversation's own (non-background) agent. */
function parentKey(sessionId: string): string {
	return JSON.stringify([sessionId, null]);
}

function inactive(status: TaskStatus): boolean {
	return status === "todo" || status === "completed" || status === "cancelled";
}

/** Only the conversation or background agent that raised a wait may clear it. */
export class AgentApprovalState {
	private tasks = new Map<string, AgentActivity>();
	private queues = new Map<string, Promise<unknown>>();
	private expiryTimers = new Map<string, ReturnType<typeof setTimeout>>();

	async run<T>(taskId: string, action: () => Promise<T>): Promise<T> {
		const previous = this.queues.get(taskId) ?? Promise.resolve();
		const next = previous.catch(() => {}).then(async () => {
			const activity = this.tasks.get(taskId);
			const snapshot = activity ? { ...activity, waiting: new Set(activity.waiting), background: new Map(activity.background) } : undefined;
			try { return await action(); }
			catch (error) {
				if (snapshot) this.tasks.set(taskId, snapshot);
				else this.tasks.delete(taskId);
				throw error;
			}
		});
		this.queues.set(taskId, next);
		try { return await next; }
		finally { if (this.queues.get(taskId) === next) this.queues.delete(taskId); }
	}

	apply(
		taskId: string,
		status: TaskStatus,
		event: ClaudeToolStatusEvent | "UserPromptSubmit",
		owner: ClaudeHookOwner,
		now = Date.now(),
		staleMs = CLAUDE_BACKGROUND_STALE_MS,
	): TaskStatus | null {
		if (inactive(status)) {
			this.tasks.delete(taskId);
			return null;
		}
		const key = JSON.stringify([owner.sessionId ?? "unknown", owner.agentId ?? null]);
		const waiting = event === "PermissionRequest" || event === "Notification";
		const stopped = event === "SubagentStop" || event === "TeammateIdle";
		// An interrupted parent call leaves the agent idle: it ends a wait but resumes nothing.
		const failedParent = event === "PostToolUseFailure" && !owner.agentId;
		let activity = this.tasks.get(taskId);
		if (!activity && (waiting || owner.agentId)) {
			activity = { waiting: new Set(), background: new Map(), resumeStatus: status === "review-by-ai" ? status : "in-progress" };
			this.tasks.set(taskId, activity);
		}
		if (activity) {
			if (owner.agentId) {
				if (stopped) activity.background.delete(key);
				else activity.background.set(key, now + staleMs);
				if (status === "review-by-user" && !stopped) activity.stoppedStatus = status;
			} else if (!failedParent) {
				activity.stoppedStatus = undefined;
			}
			if (waiting) {
				if (!activity.waiting.size) activity.resumeStatus = status === "review-by-ai" ? status : "in-progress";
				activity.waiting.add(key);
				return "user-questions";
			}
			const resumed = activity.waiting.delete(key);
			if (activity.waiting.size) return "user-questions";
			const stoppedStatus = activity.stoppedStatus;
			this.forgetEmpty(taskId, activity);
			if (failedParent) return null;
			if (stopped) {
				// Someone else's question put the card there: the end of this agent does not answer it.
				if (status === "user-questions" && !resumed) return null;
				if (stoppedStatus) return activity.background.size ? "in-progress" : stoppedStatus;
				return resumed && status === "user-questions" ? activity.resumeStatus : null;
			}
			if (resumed && status === "user-questions") return activity.resumeStatus;
		}
		if (failedParent) return null;
		if (owner.agentId && status === "user-questions") return null;
		return status === "review-by-ai" ? null : "in-progress";
	}

	stopParent(taskId: string, status: TaskStatus, sessionId: string, stopTarget: TaskStatus): TaskStatus | null {
		if (inactive(status)) {
			this.tasks.delete(taskId);
			return null;
		}
		const activity = this.tasks.get(taskId);
		if (!activity) return status === "in-progress" ? stopTarget : status === "review-by-ai" ? "review-by-user" : null;
		const wasReviewing = status === "review-by-ai" || (status === "user-questions" && activity.resumeStatus === "review-by-ai");
		activity.stoppedStatus = wasReviewing ? "review-by-user" : stopTarget;
		activity.waiting.delete(parentKey(sessionId));
		this.forgetEmpty(taskId, activity);
		if (activity.waiting.size) return "user-questions";
		return activity.background.size ? "in-progress" : activity.stoppedStatus;
	}

	/**
	 * A Stop from a conversation other than the task's own agent, while that agent still works:
	 * it ends the stopping conversation's own wait, but neither ends the run nor picks its lane.
	 */
	stopBesideBusyMain(taskId: string, status: TaskStatus, sessionId: string): TaskStatus | null {
		if (inactive(status)) {
			this.tasks.delete(taskId);
			return null;
		}
		const activity = this.tasks.get(taskId);
		if (!activity) return null;
		const resumed = activity.waiting.delete(parentKey(sessionId));
		this.forgetEmpty(taskId, activity);
		if (activity.waiting.size) return null;
		return resumed && status === "user-questions" ? activity.resumeStatus : null;
	}

	/** The parent's own prompt left the screen without a Stop (Esc in Codex): only its wait ends. */
	clearParentWait(taskId: string, sessionId: string): void {
		const activity = this.tasks.get(taskId);
		if (!activity) return;
		activity.waiting.delete(parentKey(sessionId));
		this.forgetEmpty(taskId, activity);
	}

	/** A sign of life other than a hook, from a background agent already known to run. */
	backgroundHeard(taskId: string, owner: Required<ClaudeHookOwner>, staleMs: number, now = Date.now()): void {
		const background = this.tasks.get(taskId)?.background;
		const key = JSON.stringify([owner.sessionId, owner.agentId]);
		if (background?.has(key)) background.set(key, now + staleMs);
	}

	/** Whether anything of the task still waits or works in the background. */
	isQuiet(taskId: string): boolean {
		return !this.tasks.has(taskId);
	}

	/** The lane a stopped parent's card goes to once its background agents are done; undefined while the parent works. */
	stoppedLane(taskId: string): TaskStatus | undefined {
		return this.tasks.get(taskId)?.stoppedStatus;
	}

	endSession(taskId: string, sessionId: string): TaskStatus | null {
		const activity = this.tasks.get(taskId);
		if (!activity) return null;
		const waitingBefore = activity.waiting.size;
		for (const key of [...activity.waiting]) if (JSON.parse(key)[0] === sessionId) activity.waiting.delete(key);
		for (const key of [...activity.background.keys()]) if (JSON.parse(key)[0] === sessionId) activity.background.delete(key);
		this.forgetEmpty(taskId, activity);
		if (activity.waiting.size) return null;
		if (!activity.background.size && activity.stoppedStatus) return activity.stoppedStatus;
		return activity.waiting.size < waitingBefore ? activity.resumeStatus : null;
	}

	/**
	 * When the card of a stopped parent is held in Agent is Working only by background
	 * agents, the moment the quietest of them goes stale. Null when nothing can expire.
	 */
	nextExpiry(taskId: string): number | null {
		const activity = this.tasks.get(taskId);
		if (!activity?.stoppedStatus || activity.waiting.size || !activity.background.size) return null;
		return Math.min(...activity.background.values());
	}

	/** Forget background agents silent past the stale window; the stopped lane once none is left. */
	expireStale(taskId: string, status: TaskStatus, now = Date.now()): TaskStatus | null {
		const activity = this.tasks.get(taskId);
		if (!activity?.stoppedStatus || activity.waiting.size) return null;
		for (const [key, goneAt] of [...activity.background]) {
			if (now >= goneAt) activity.background.delete(key);
		}
		if (activity.background.size) return null;
		const stoppedStatus = activity.stoppedStatus;
		this.tasks.delete(taskId);
		return status === "in-progress" ? stoppedStatus : null;
	}

	/** Replace the task's one expiry timer; `fire` runs once after `delayMs`. */
	armExpiry(taskId: string, delayMs: number, fire: () => void): void {
		this.cancelExpiry(taskId);
		const timer = setTimeout(() => {
			this.expiryTimers.delete(taskId);
			fire();
		}, delayMs);
		(timer as { unref?: () => void }).unref?.();
		this.expiryTimers.set(taskId, timer);
	}

	cancelExpiry(taskId: string): void {
		const timer = this.expiryTimers.get(taskId);
		if (timer) clearTimeout(timer);
		this.expiryTimers.delete(taskId);
	}

	/** Everything the task's agents left behind: owners, waits and the pending expiry. */
	forgetTask(taskId: string): void {
		this.tasks.delete(taskId);
		this.cancelExpiry(taskId);
	}

	private forgetEmpty(taskId: string, activity: AgentActivity): void {
		if (!activity.waiting.size && !activity.background.size) this.tasks.delete(taskId);
	}
}

export const agentApprovals = new AgentApprovalState();
