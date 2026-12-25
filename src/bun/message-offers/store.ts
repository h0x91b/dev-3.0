/**
 * Inline task buttons on disk, beside the conversation that made them: `<id>.json` is written once, and every click
 * is one numbered attempt: `<id>.<n>.claim`, created exclusively before anything is sent, then `<id>.<n>.result.json`.
 * A claim with no result means nobody knows whether the text went, so it is never sent again.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { OfferNotSentReason, OfferSentMode } from "../../shared/message-offers";
import type { ScheduledMessageAuthor, TaskStatus } from "../../shared/types";
import { atomicWriteFile } from "../atomic-write";
import type { ChatOfferContext } from "../harness/offer-context";
import { pidAlive } from "../harness/lock";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The task as it was when its message was offered for its terminal. */
export interface TerminalOfferContext {
	status: TaskStatus;
	since: string | null;
	agentId: string | null;
	/** The main agent's own session: a message for one conversation never reaches the next one. */
	sessionId?: string | null;
	/** The exact agent process, when dev3 could prove one: keys go to it and to no successor. */
	agent?: ScheduledMessageAuthor;
}

/** What the offer is bound to. `pinned`: the agent was named, so the task's main one may change. */
export type OfferTarget = { projectId: string; taskId: string; pinned: boolean } & (
	| { kind: "chat"; conversationId: string; context: ChatOfferContext }
	/** Typed; where dev3 cannot type (Windows), sent through dev3's mod when the session has it. */
	| { kind: "terminal"; agent: string | null; context: TerminalOfferContext }
);

export interface StoredOffer {
	version: 1;
	id: string;
	at: string;
	/** The conversation that made it: a card in any other one is refused. */
	source: { projectId: string; conversationId: string };
	text: string;
	/** The one waiting question it answers. */
	answers?: string;
	target: OfferTarget;
}

export type AttemptResult =
	| { kind: "sent"; mode: OfferSentMode; at: string; read?: true }
	| { kind: "queued"; at: string; after?: "step" }
	| { kind: "typed"; at: string }
	| { kind: "not-sent"; reason: OfferNotSentReason; detail?: string }
	| { kind: "unknown"; unsubmitted?: true };

export interface Attempt {
	n: number;
	result: AttemptResult | { kind: "sending" };
}

/** This process: an unfinished send lives in its memory only. */
const INSTANCE = randomUUID();

const base = (dir: string, id: string) => join(dir, "message-offers", id);
const claimPath = (dir: string, id: string, n: number) => `${base(dir, id)}.${n}.claim`;
const resultPath = (dir: string, id: string, n: number) => `${base(dir, id)}.${n}.result.json`;

export function isOfferId(id: unknown): id is string {
	return typeof id === "string" && UUID.test(id);
}

export function writeOffer(dir: string, offer: StoredOffer): void {
	mkdirSync(join(dir, "message-offers"), { recursive: true });
	writeFileSync(`${base(dir, offer.id)}.json`, JSON.stringify(offer), { flag: "wx" });
}

export function readOffer(dir: string, id: string): StoredOffer | null {
	if (!isOfferId(id)) return null;
	const offer = readJson<StoredOffer>(`${base(dir, id)}.json`);
	return offer?.version === 1 && offer.id === id ? offer : null;
}

/** The offers made since `since`, by id. An offer's file is written once. */
export function recentOffers(dir: string, since: number): StoredOffer[] {
	const folder = join(dir, "message-offers");
	if (!existsSync(folder)) return [];
	return readdirSync(folder).flatMap((name) => {
		const id = name.endsWith(".json") ? name.slice(0, -".json".length) : "";
		if (!isOfferId(id) || (statSync(join(folder, name), { throwIfNoEntry: false })?.mtimeMs ?? 0) < since) return [];
		return readOffer(dir, id) ?? [];
	});
}

const awayPath = (dir: string, id: string) => `${base(dir, id)}.away`;

/** The user does not want to be reminded of it. */
export function putAway(dir: string, id: string): void {
	writeFileSync(awayPath(dir, id), "");
}

export const isPutAway = (dir: string, id: string): boolean => existsSync(awayPath(dir, id));

/** The newest click on the offer, or null. A dead process's unfinished send reads as unknown. */
export function lastAttempt(dir: string, id: string, alive: (pid: number) => boolean = pidAlive): Attempt | null {
	let n = 0;
	while (existsSync(claimPath(dir, id, n + 1))) n++;
	if (n === 0) return null;
	const result = existsSync(resultPath(dir, id, n)) ? (readJson<AttemptResult>(resultPath(dir, id, n)) ?? { kind: "unknown" as const }) : null;
	if (result) return { n, result };
	const owner = readJson<{ pid: number; instance: string }>(claimPath(dir, id, n));
	const running = !!owner && (owner.pid === process.pid ? owner.instance === INSTANCE : alive(owner.pid));
	return { n, result: { kind: running ? "sending" : "unknown" } };
}

/** Takes attempt `n` for this process; false when another click already has it. */
export function claimAttempt(dir: string, id: string, n: number): boolean {
	try {
		writeFileSync(claimPath(dir, id, n), JSON.stringify({ pid: process.pid, instance: INSTANCE, at: new Date().toISOString() }), { flag: "wx" });
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
		throw error;
	}
}

export async function writeResult(dir: string, id: string, n: number, result: AttemptResult): Promise<void> {
	await atomicWriteFile(resultPath(dir, id, n), JSON.stringify(result));
}

function readJson<T>(path: string): T | null {
	try {
		return JSON.parse(readFileSync(path, "utf8")) as T;
	} catch {
		return null;
	}
}
