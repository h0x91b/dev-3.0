/**
 * The process dev3's harness runs in: hosts its worker threads, so whatever one does (a native crash, all the memory,
 * thousands of messages) stays out of the app. Only passes messages on. decisions/2026/12/26/harness-in-its-own-process.md
 */
import { Worker } from "node:worker_threads";
import type { FlagRef, HarnessThreadOptions, LinkToProcess, ProcessToLink } from "../harness/process-protocol";
import { fedCall } from "../harness/process-protocol";
import { newFlag } from "../harness/shared-flag";
import { startLoopMonitor } from "../loop-monitor";
import { startMemoryLog } from "../memory-log";
import { bindThreadScheduling } from "../thread-scheduling";

const FEED_READ_MS = 20;

const threads = new Map<number, Worker>();
/** By worker thread, from its heartbeats, MB. */
const heaps = new Map<number, number>();
const flags = new Map<string, Int32Array>();
interface Feed {
	channel: BroadcastChannel;
	unread: Int32Array;
	/** Handed on, and not yet told as read. */
	open: number;
}
const feeds = new Map<string, Feed>();

const send = (message: ProcessToLink) => void process.send?.(message);

// dev3 is gone, however it went: nobody is left to run a turn for. Not `exit`, which a thread stuck in native code can hold.
process.on("disconnect", () => process.kill(process.pid, "SIGKILL"));

function flagOf(ref: FlagRef): Int32Array {
	const flag = newFlag(ref.value);
	flags.set(ref.flag, flag);
	return flag;
}

function dropFlags(prefix: string): void {
	for (const name of flags.keys()) if (name.startsWith(prefix)) flags.delete(name);
}

function withFlags(message: { op: string; request?: Record<string, unknown> }): unknown {
	const { request } = message;
	if (message.op !== "turn" || !request) return message;
	const own = Object.fromEntries(Object.entries(request).flatMap(([key, value]) => ((value as FlagRef | null)?.flag ? [[key, flagOf(value as FlagRef)]] : [])));
	return { ...message, request: { ...request, ...own } };
}

function start(thread: number, path: string, options: HarnessThreadOptions): void {
	const worker = new Worker(path, options);
	threads.set(thread, worker);
	worker.on("message", (value: { type: string; runId?: string; heapMb?: number }) => {
		if (value.type === "heartbeat") heaps.set(thread, value.heapMb ?? 0);
		if (value.type === "result") dropFlags(`${thread}/${value.runId}/`);
		const fed = fedCall(value);
		if (fed) {
			const { channel, unread } = fed.call.feed;
			feeds.set(channel, { channel: new BroadcastChannel(channel), unread, open: 0 });
			return send({ type: "thread", thread, event: "message", value: { ...value, call: { ...fed.call, feed: { channel } } } });
		}
		send({ type: "thread", thread, event: "message", value });
	});
	worker.on("error", (error) => send({ type: "thread", thread, event: "error", value: String((error as Error)?.stack ?? error) }));
	worker.on("exit", () => {
		threads.delete(thread);
		heaps.delete(thread);
		dropFlags(`${thread}/`);
		send({ type: "thread", thread, event: "exit" });
	});
}

let reading: ReturnType<typeof setInterval> | null = null;
/** The reader takes bytes off `unread` in its own thread: what is gone is told to the writer's side. */
function tellRead(): void {
	let open = 0;
	for (const [channel, feed] of feeds) {
		const left = Math.max(0, Atomics.load(feed.unread, 0));
		if (left < feed.open) send({ type: "feed-read", channel, bytes: feed.open - left });
		feed.open = left;
		open += left;
	}
	if (open === 0 && reading) {
		clearInterval(reading);
		reading = null;
	}
}

process.on("message", (message: LinkToProcess) => {
	if (message.op === "ping") return send({ type: "pong" });
	if (message.op === "flag") {
		const flag = flags.get(message.flag);
		if (flag) Atomics.store(flag, 0, message.value);
		return;
	}
	if (message.op === "feed") {
		const feed = feeds.get(message.channel);
		if (!feed) return send({ type: "feed-read", channel: message.channel, bytes: message.chunk.length });
		feed.open += message.chunk.length;
		Atomics.add(feed.unread, 0, message.chunk.length);
		feed.channel.postMessage(message.chunk);
		reading ??= setInterval(tellRead, FEED_READ_MS);
		return;
	}
	if (message.op === "feed-over") {
		feeds.get(message.channel)?.channel.close();
		feeds.delete(message.channel);
		return;
	}
	if (message.op === "spawn") return start(message.thread, message.path, message.options);
	const worker = threads.get(message.thread);
	if (message.op === "terminate") void worker?.terminate();
	else worker?.postMessage(withFlags(message.message as { op: string }));
});

send({ type: "ready" });
void bindThreadScheduling().then((scheduling) => startLoopMonitor(scheduling, "harness-loop"));
startMemoryLog(() => [...heaps.values()], "harness-memory");
