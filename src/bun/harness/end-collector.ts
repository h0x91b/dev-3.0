/**
 * Ends of a chat's background work (commands and subagents) that come close together wake the idle agent once. Only the
 * waking waits: each end is on record already, so a restart meanwhile loses none, and any turn that starts takes them along.
 * decisions/2026/12/29/short-background-commands-cost-no-call.md
 */

/** From the first end: no later one makes it longer. */
export const END_WINDOW_MS = 10_000;

export class EndCollector {
	private readonly windows = new Map<string, ReturnType<typeof setTimeout>>();

	constructor(private readonly windowMs = END_WINDOW_MS) {}

	/** Something ended. `more`: the agent is idle and other work still runs, so another end may follow. */
	ended(key: string, more: boolean, send: () => Promise<void>): Promise<void> {
		if (!more) {
			clearTimeout(this.windows.get(key));
			this.windows.delete(key);
			return send();
		}
		if (this.windows.has(key)) return Promise.resolve();
		const timer = setTimeout(() => {
			this.windows.delete(key);
			void send();
		}, this.windowMs);
		timer.unref?.();
		this.windows.set(key, timer);
		return Promise.resolve();
	}
}
