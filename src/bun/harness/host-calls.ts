/** Calls a turn's own tool makes to the host, worker side: each is posted with an id and settled exactly once. */
export interface HostCall<Call> {
	runId: string;
	callId: string;
	call: Call;
}

export class HostCalls<Call, Reply> {
	private next = 0;
	private readonly pending = new Map<string, { runId: string; resolve: (reply: Reply) => void; timer?: ReturnType<typeof setTimeout> }>();

	constructor(
		private readonly prefix: string,
		private readonly post: (message: HostCall<Call>) => void,
		/** The reply of a call the host never answered. */
		private readonly lost: (error: string) => Reply,
		/** Absent: the host decides how long a call may take. */
		private readonly timeoutMs?: number,
		private readonly cancel?: (call: Omit<HostCall<Call>, "call">) => void,
	) {}

	/** `signal`: once it aborts, `cancel` tells the host, whose reply still settles the call. */
	call(runId: string, call: Call, signal?: AbortSignal): Promise<Reply> {
		const callId = `${runId}:${this.prefix}:${++this.next}`;
		return new Promise((resolve) => {
			const timer = this.timeoutMs === undefined ? undefined : setTimeout(() => this.settle(callId, this.lost("dev3 did not answer in time")), this.timeoutMs);
			this.pending.set(callId, { runId, resolve, timer });
			this.post({ runId, callId, call });
			if (!signal || !this.cancel) return;
			const stop = () => this.pending.has(callId) && this.cancel?.({ runId, callId });
			if (signal.aborted) stop();
			else signal.addEventListener("abort", stop, { once: true });
		});
	}

	reply(callId: string, reply: Reply): void {
		this.settle(callId, reply);
	}

	endRun(runId: string): void {
		for (const [callId, entry] of this.pending) if (entry.runId === runId) this.settle(callId, this.lost("the turn ended"));
	}

	get open(): number {
		return this.pending.size;
	}

	private settle(callId: string, reply: Reply): void {
		const entry = this.pending.get(callId);
		if (!entry) return;
		this.pending.delete(callId);
		clearTimeout(entry.timer);
		entry.resolve(reply);
	}
}
