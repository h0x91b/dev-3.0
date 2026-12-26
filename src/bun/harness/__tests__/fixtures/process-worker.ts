/** A stand-in for `workers/harness-worker.ts` in the harness process: does what the test asks. */
import { parentPort } from "node:worker_threads";

type Ask =
	| { op: "ping" }
	| { op: "die" }
	| { op: "spin" }
	| { op: "turn"; request: { runId: string; ended: Int32Array } }
	| { op: "read"; id: string; command: string; slowMs: number }
	| { op: "background-command-reply"; reply: { end: { bytes: number } } };

const post = (message: unknown) => parentPort?.postMessage(message);
let total = Number.POSITIVE_INFINITY;

parentPort?.on("message", (ask: Ask) => {
	if (ask.op === "ping") post({ type: "pong", pid: process.pid });
	// As a native crash does: the whole process, at once.
	else if (ask.op === "die") process.kill(process.pid, "SIGKILL");
	else if (ask.op === "spin") while (Number.isFinite(1));
	else if (ask.op === "turn") {
		// A blocked thread hears no message, only its flag.
		post({ type: "blocked" });
		while (Atomics.load(ask.request.ended, 0) === 0);
		post({ type: "result", runId: ask.request.runId });
	} else if (ask.op === "background-command-reply") total = ask.reply.end.bytes;
	else {
		const feed = { channel: `dev3-command-${ask.id}`, unread: new Int32Array(new SharedArrayBuffer(4)) };
		const channel = new BroadcastChannel(feed.channel);
		let bytes = 0;
		let most = 0;
		channel.onmessage = ({ data }) => {
			most = Math.max(most, Atomics.load(feed.unread, 0));
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ask.slowMs);
			bytes += (data as Uint8Array).length;
			Atomics.sub(feed.unread, 0, (data as Uint8Array).length);
		};
		const over = setInterval(() => {
			if (bytes < total) return;
			clearInterval(over);
			channel.close();
			post({ type: "read", bytes, mostUnread: most });
		}, 20);
		post({ type: "background-command", runId: "r", callId: "c", call: { action: "run", id: ask.id, toolCallId: "t", command: ask.command, cwd: process.cwd(), env: {}, shell: { shell: "/bin/sh", args: ["-c"] }, feed } });
	}
});
