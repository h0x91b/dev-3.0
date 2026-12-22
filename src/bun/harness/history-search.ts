/**
 * Sends chat history queries to their worker. One worker serves the app; it starts with the first query and ends once
 * nobody has searched for a while, which frees its index.
 */
import { existsSync } from "node:fs";
import { Worker } from "node:worker_threads";
import type { HarnessHistorySearchResult } from "../../shared/harness-history-search";
import { createLogger } from "../logger";
import { HistorySearchEngine, type HistorySearchJob } from "./history-search-engine";

const log = createLogger("harness-search");

export type HistorySearchRequest = { kind: "search"; id: number; job: HistorySearchJob } | { kind: "cancel"; view: string };
export type HistorySearchReply = { id: number; result: HarnessHistorySearchResult; error?: undefined } | { id: number; error: string };

const IDLE_MS = 60_000;
/** Past this a query is given up and its worker with it: a huge session on a slow disk never holds a view forever. */
const TIMEOUT_MS = 60_000;

interface Pending {
	resolve: (result: HarnessHistorySearchResult) => void;
	reject: (error: Error) => void;
	timer: ReturnType<typeof setTimeout>;
}

let workerPath: string | null = null;
let worker: Worker | null = null;
let idle: ReturnType<typeof setTimeout> | null = null;
let inline: HistorySearchEngine | null = null;
let nextId = 0;
const pending = new Map<number, Pending>();

/** Point the search at its bundled worker; unset (tests, a build without it) runs inline, in slices. */
export function configureHistorySearchWorker(path: string | null): void {
	endHistorySearch("The chat search restarted");
	workerPath = path;
	inline = null;
}

/** Ends the worker and fails what still waits on it. */
export function endHistorySearch(reason: string): void {
	const ended = worker;
	worker = null;
	if (idle) clearTimeout(idle);
	idle = null;
	void ended?.terminate().catch(() => {});
	for (const [id, waiting] of pending) {
		pending.delete(id);
		clearTimeout(waiting.timer);
		waiting.reject(new Error(reason));
	}
}

function settle(id: number, act: (waiting: Pending) => void): void {
	const waiting = pending.get(id);
	if (!waiting) return;
	pending.delete(id);
	clearTimeout(waiting.timer);
	act(waiting);
	if (pending.size > 0) return;
	if (idle) clearTimeout(idle);
	idle = setTimeout(() => pending.size === 0 && endHistorySearch("idle"), IDLE_MS);
	idle.unref?.();
}

function startWorker(path: string): Worker {
	const started = new Worker(path, { name: "dev3-chat-search" });
	started.on("message", (reply: HistorySearchReply) => {
		settle(reply.id, (waiting) => ("result" in reply ? waiting.resolve(reply.result) : waiting.reject(new Error(reply.error))));
	});
	const died = (reason: string) => {
		if (worker !== started) return;
		log.warn("The chat search worker stopped", { reason });
		endHistorySearch("The chat search stopped");
	};
	started.on("error", (error) => died(String(error)));
	started.on("exit", (code) => died(`exit ${code}`));
	started.unref?.();
	return started;
}

export function searchHistory(job: HistorySearchJob): Promise<HarnessHistorySearchResult> {
	if (!workerPath || !existsSync(workerPath)) return (inline ??= new HistorySearchEngine()).search(job);
	worker ??= startWorker(workerPath);
	const target = worker;
	return new Promise((resolve, reject) => {
		const id = ++nextId;
		const timer = setTimeout(() => endHistorySearch("The chat search took too long"), TIMEOUT_MS);
		pending.set(id, { resolve, reject, timer });
		target.postMessage({ kind: "search", id, job } satisfies HistorySearchRequest);
	});
}

export function cancelHistorySearch(view: string): void {
	inline?.cancel(view);
	worker?.postMessage({ kind: "cancel", view } satisfies HistorySearchRequest);
}
