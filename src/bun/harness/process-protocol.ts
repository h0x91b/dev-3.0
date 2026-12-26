/**
 * What passes between dev3 and the process its harness workers run in: main thread ⇄ link thread
 * (`workers/harness-link-worker.ts`) ⇄ child (`workers/harness-process.ts`). The link owns the pipe, so the main thread
 * never decodes it. decisions/2026/12/26/harness-in-its-own-process.md
 */
import type { HarnessCommandCall } from "./background-bash";
import type { HostToWorker, WorkerToHost } from "./protocol";

/** One worker thread of the harness, wherever it runs. node's `Worker` is one. */
export interface HarnessThread {
	postMessage(message: HostToWorker): void;
	terminate(): unknown;
	on(event: "message", listener: (message: WorkerToHost) => void): unknown;
	on(event: "error", listener: (error: unknown) => void): unknown;
	on(event: "exit", listener: () => void): unknown;
}

export interface HarnessThreadOptions {
	name: string;
	workerData: unknown;
	env: Record<string, string>;
}

export type StartHarnessThread = (path: string, options: HarnessThreadOptions) => HarnessThread;

/** A `shared-flag.ts` flag where memory cannot be shared: its name for the whole process, and its value so far. */
export interface FlagRef {
	flag: string;
	value: number;
}

export type ToThread =
	| { thread: number; op: "spawn"; path: string; options: HarnessThreadOptions }
	/** A `HostToWorker` whose flags are `FlagRef`s. */
	| { thread: number; op: "post"; message: unknown }
	| { thread: number; op: "terminate" };
export type FlagChange = { op: "flag" } & FlagRef;

/** `heard`: the main thread is through with the last batch. `end`: the process and its link go. */
export type HostToLink = ToThread | FlagChange | { op: "heard" } | { op: "end" };
/** Why a harness process ended: nothing to run for a while, the one worker it was for is over, silent, or by itself. */
export type ProcessEnd = "idle" | "worker-over" | "hung" | "crash";
export type LinkToHost =
	| { type: "thread"; thread: number; event: "message" | "error" | "exit"; value?: unknown }
	/** `failed`: it ended before it ran anything. */
	| { type: "process"; pid: number; state: "started" }
	| { type: "process"; pid: number; state: "ended"; reason: string; why: ProcessEnd; failed: boolean };

/** The output of a command a call waits for: it comes from dev3's command thread, and the call reads it in the child. */
export type LinkToProcess = ToThread | FlagChange | { op: "feed"; channel: string; chunk: Uint8Array } | { op: "feed-over"; channel: string } | { op: "ping" };
export type ProcessToLink =
	| Extract<LinkToHost, { type: "thread" }>
	| { type: "ready" }
	| { type: "pong" }
	/** So many more bytes of it were read. */
	| { type: "feed-read"; channel: string; bytes: number };

type FedCall = Extract<HarnessCommandCall, { action: "run" }>;
/** The call of a worker that brings a feed along, if `value` is one. */
export function fedCall(value: unknown): { callId: string; call: FedCall } | null {
	const message = value as WorkerToHost;
	return message?.type === "background-command" && message.call.action === "run" ? { callId: message.callId, call: message.call } : null;
}
