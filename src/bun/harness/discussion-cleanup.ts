/**
 * When the text of a discussion the user removed leaves the model's context and the disk: at the next compaction, before
 * its summary is asked for, or earlier when the agent's own cleanup drops it. Until then nothing in the context moves,
 * so the click costs no prompt cache.
 */
import type { SessionBeforeCompactEvent } from "@earendil-works/pi-coding-agent";
import { tokensOf } from "./context-tokens";
import { discussionSource, type ErasePlan, eraseDiscussions, erasedEntry, type OpenSession, planErase, sentNow, type StoredEntry, waitingToErase } from "./discussion-erase";
import { appendLedger, readLedger } from "./ledger";
import type { ExtensionFactory, PiModule } from "./turn";

/** What the context tools offer for a removed thread: they drop it whole and without a summary. */
export interface RemovedDiscussion {
	id: string;
	tokens: number;
	/** The entries that go or change with it. */
	entries: ReadonlySet<string>;
}

export interface RemovedDiscussions {
	list(): RemovedDiscussion[];
	/** Erases them at once; pi has to read the context again before its next request. */
	drop(ids: readonly string[]): void;
}

export function removedDiscussionsOf(dir: string, session: OpenSession): RemovedDiscussions {
	return {
		list() {
			const waiting = waitingToErase(readLedger(dir));
			if (waiting.length === 0) return [];
			const source = discussionSource(dir);
			return waiting.flatMap((id) => {
				const plan = planErase(session.fileEntries, source, new Set([id]));
				const sent = sentNow(session, plan);
				return sent.length ? [{ id, tokens: sent.reduce((sum, entry) => sum + freed(session, plan, entry), 0), entries: new Set(plan.keys()) }] : [];
			});
		},
		drop(ids) {
			appendLedger(dir, { type: "discussions-left-out", at: new Date().toISOString(), ids: [...ids], by: "cleanup" });
			eraseDiscussions(dir, session, ids);
		},
	};
}

const sizeOf = (entry: StoredEntry | undefined) => tokensOf(entry?.message?.content ?? entry?.content ?? "");

function freed(session: OpenSession, plan: ErasePlan, id: string): number {
	const entry = session.byId.get(id);
	const erasure = plan.get(id);
	return entry && erasure ? Math.max(0, sizeOf(entry) - sizeOf(erasedEntry(entry, erasure))) : 0;
}

type Preparation = SessionBeforeCompactEvent["preparation"];
type Message = Preparation["messagesToSummarize"][number];
type Projected = ReturnType<PiModule["buildSessionProjection"]>["entries"][number];

const readPaths = (messages: readonly Message[]): string[] =>
	messages.flatMap((message) => (message.role === "assistant" ? message.content.flatMap((block) => (block.type === "toolCall" && block.name === "read" && typeof block.arguments?.path === "string" ? [block.arguments.path] : [])) : []));

/** pi's own rule: what a compaction adds and the system text are not summarized. */
const summarized = (entry: Projected): Message[] => (entry.sourceEntry.type === "compaction" ? [] : entry.messages.filter((message) => message.role !== "system"));

/** Takes the planned entries out of what the summary is made of: `event` is the object every later handler and pi read. */
export function leaveOut(pi: Pick<PiModule, "buildSessionProjection">, event: Pick<SessionBeforeCompactEvent, "preparation" | "branchEntries">, plan: ErasePlan): void {
	const { preparation, branchEntries } = event;
	const before = pi.buildSessionProjection(branchEntries).entries;
	branchEntries.forEach((entry, index) => {
		const erasure = plan.get(entry.id);
		if (erasure) branchEntries[index] = erasedEntry(entry as StoredEntry, erasure) as typeof entry;
	});
	const after = new Map(pi.buildSessionProjection(branchEntries).entries.map((entry) => [entry.sourceEntry.id, entry]));
	const start = before.findIndex((entry) => entry.sourceEntry.type === "compaction" && entry.messages.length > 0) + 1;
	const kept = before.findIndex((entry) => entry.sourceEntry.id === preparation.firstKeptEntryId);
	const history = preparation.messagesToSummarize.length;
	const gone = [...preparation.messagesToSummarize, ...preparation.turnPrefixMessages];
	let seen = 0;
	const left: { messages: Message[]; prefix: Message[] } = { messages: [], prefix: [] };
	for (const entry of before.slice(start, kept)) {
		const now = after.get(entry.sourceEntry.id);
		(seen < history ? left.messages : left.prefix).push(...(now ? summarized(now) : []));
		seen += summarized(entry).length;
	}
	preparation.messagesToSummarize = left.messages;
	preparation.turnPrefixMessages = left.prefix;
	const still = new Set(readPaths([...left.messages, ...left.prefix]));
	const earlier = branchEntries.flatMap((entry) => (entry.type === "compaction" ? ((entry.details as { readFiles?: string[] } | undefined)?.readFiles ?? []) : []));
	for (const path of readPaths(gone)) if (!still.has(path) && !earlier.includes(path)) preparation.fileOps.read.delete(path);
}

/** `refresh` makes pi read the context again from its session. */
export function discussionCleanup(pi: Pick<PiModule, "buildSessionProjection">, dir: string, session: OpenSession, refresh: () => void): ExtensionFactory {
	return (ext) => {
		/** A thread removed while the summary is being written waits for the next one: this one may hold it. */
		let leaving: string[] = [];
		ext.on("session_before_compact", (event) => {
			leaving = waitingToErase(readLedger(dir));
			if (leaving.length === 0) return;
			const plan = planErase(session.fileEntries, discussionSource(dir), new Set(leaving));
			appendLedger(dir, { type: "discussions-left-out", at: new Date().toISOString(), ids: leaving });
			leaveOut(pi, event, plan);
		});
		ext.on("session_compact_failed", () => {
			leaving = [];
		});
		ext.on("session_compact", () => {
			const ids = leaving;
			leaving = [];
			if (ids.length === 0) return;
			try {
				eraseDiscussions(dir, session, ids);
			} finally {
				// A disk that refused is tried again when the chat opens next (`eraseLeftOver`); the model has them no more.
				refresh();
			}
		});
	};
}
