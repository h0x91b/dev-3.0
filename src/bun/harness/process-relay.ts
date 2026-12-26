/**
 * The link thread's work: starts the harness process with the first thread it is asked for, passes messages both ways,
 * and ends it when it hangs or has had nothing to run for a while. One process, one link; see `process-protocol.ts`.
 */
import { Outbox } from "./process-outbox";
import { newFlag } from "./shared-flag";
import { fedCall, type HostToLink, type LinkToHost, type LinkToProcess, type ProcessEnd, type ProcessToLink } from "./process-protocol";

const PING_MS = 5_000;
/** As a worker's (`account-worker.ts`): silent this long, by checks and not by the clock, it is ended. */
const MAX_SILENT_PINGS = 12;
/** With no thread left it goes, and its memory with it. */
const IDLE_MS = 60_000;
/** The call that reads a feed gives up on lost output earlier than this. */
const FEED_LINGER_MS = 10_000;

export interface ProcessHandle {
	pid: number;
	send(message: LinkToProcess): void;
	kill(): void;
}

export interface RelayDeps {
	launch(on: { message: (message: ProcessToLink) => void; exit: (reason: string) => void }): ProcessHandle;
	/** One batch at a time: the next one goes once dev3 says `heard`. */
	tell(batch: LinkToHost[]): void;
	/** The link thread's own end. */
	close(): void;
}

interface Child {
	handle: ProcessHandle;
	ready: boolean;
	threads: Set<number>;
	silentPings: number;
	watch: ReturnType<typeof setInterval>;
	idle?: ReturnType<typeof setTimeout>;
	/** Set as dev3 ends it. */
	why?: ProcessEnd;
}

interface OpenFeed {
	channel: BroadcastChannel;
	unread: Int32Array;
	callId: string;
}

export class HarnessRelay {
	private child: Child | null = null;
	private closing = false;
	private readonly feeds = new Map<string, OpenFeed>();

	private readonly out: Outbox;

	constructor(private readonly deps: RelayDeps) {
		this.out = new Outbox((batch) => deps.tell(batch));
	}

	/** From dev3's main thread. */
	down(message: HostToLink): void {
		if (message.op === "heard") return this.out.answered();
		if (message.op === "end") {
			if (!this.child) this.deps.close();
			else {
				this.closing = true;
				this.child.why = "worker-over";
				this.child.handle.kill();
			}
			return;
		}
		if (message.op === "flag") return this.child?.handle.send(message);
		if (message.op === "spawn") {
			const child = this.running();
			if (typeof child === "string") return this.lose([message.thread], `the harness process did not start: ${child}`);
			clearTimeout(child.idle);
			child.threads.add(message.thread);
			child.handle.send(message);
			return;
		}
		// The process that ran it is gone, and dev3 has been told.
		if (!this.child?.threads.has(message.thread)) return;
		this.child.handle.send(message);
		const posted = message.op === "post" ? (message.message as { op: string; callId?: string }) : null;
		if (posted?.op === "background-command-reply") this.closeFeedOf(posted.callId);
	}

	/** Or why there is none. */
	private running(): Child | string {
		if (this.child) return this.child;
		let handle: ProcessHandle;
		try {
			handle = this.deps.launch({ message: (message) => this.up(message), exit: (reason) => this.ended(child, reason) });
		} catch (error) {
			const reason = String((error as Error)?.message ?? error);
			this.out.push({ type: "process", pid: 0, state: "ended", reason, why: "crash", failed: true });
			return reason;
		}
		const child: Child = { handle, ready: false, threads: new Set(), silentPings: 0, watch: setInterval(() => this.ping(child), PING_MS) };
		this.child = child;
		this.out.push({ type: "process", pid: handle.pid, state: "started" });
		return child;
	}

	private ping(child: Child): void {
		child.silentPings += 1;
		if (child.silentPings > MAX_SILENT_PINGS) {
			child.why = "hung";
			child.handle.kill();
		} else child.handle.send({ op: "ping" });
	}

	private up(message: ProcessToLink): void {
		const { child } = this;
		if (!child) return;
		child.silentPings = 0;
		if (message.type === "ready") child.ready = true;
		else if (message.type === "feed-read") {
			const feed = this.feeds.get(message.channel);
			if (feed) Atomics.sub(feed.unread, 0, message.bytes);
		} else if (message.type === "thread") {
			if (message.event === "exit") {
				child.threads.delete(message.thread);
				if (child.threads.size === 0) child.idle = setTimeout(() => {
					child.why = "idle";
					child.handle.kill();
				}, IDLE_MS);
			}
			const fed = message.event === "message" ? fedCall(message.value) : null;
			if (fed) fed.call.feed.unread = this.openFeed(fed.call.feed.channel, fed.callId);
			this.out.push(message);
		}
	}

	/** The command thread shares this end's memory, and waits when it is too far ahead of the reader in the child. */
	private openFeed(name: string, callId: string): Int32Array {
		const channel = new BroadcastChannel(name);
		channel.onmessage = ({ data }) => this.child?.handle.send({ op: "feed", channel: name, chunk: data as Uint8Array });
		const unread = newFlag();
		this.feeds.set(name, { channel, unread, callId });
		return unread;
	}

	private closeFeedOf(callId: string | undefined): void {
		for (const [name, feed] of this.feeds) {
			if (feed.callId !== callId) continue;
			setTimeout(() => {
				feed.channel.close();
				if (this.feeds.get(name) === feed) this.feeds.delete(name);
				this.child?.handle.send({ op: "feed-over", channel: name });
			}, FEED_LINGER_MS);
		}
	}

	private lose(threads: Iterable<number>, reason: string): void {
		for (const thread of threads) {
			this.out.push({ type: "thread", thread, event: "error", value: reason });
			this.out.push({ type: "thread", thread, event: "exit" });
		}
	}

	private ended(child: Child, how: string): void {
		if (this.child !== child) return;
		this.child = null;
		if (this.closing) this.deps.close();
		clearInterval(child.watch);
		clearTimeout(child.idle);
		for (const { channel, unread } of this.feeds.values()) {
			channel.close();
			// Whoever waits for its reader waits no more.
			Atomics.store(unread, 0, 0);
		}
		this.feeds.clear();
		const reason = child.why === "hung" ? "it stopped responding" : how;
		this.out.push({ type: "process", pid: child.handle.pid, state: "ended", reason, why: child.why ?? "crash", failed: !child.ready });
		this.lose(child.threads, `the harness process ended: ${reason}`);
	}
}
