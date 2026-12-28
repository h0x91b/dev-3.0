/**
 * What the agent hears of a level the user changed under one of its answers: one short direct instruction beside the
 * user's next message, since a changed word in the profile alone hardly changes how it answers. The ledger keeps topic
 * ids only; the names come from the profile as the message goes out, so an erased topic is never named again.
 * decisions/2026/12/24/profile-level-label-under-answers.md
 */
import type { KnowledgeLevel, ProfileTopic } from "../../shared/user-profile";
import { currentConversation, type LedgerRecord, steerReturned } from "./ledger";
import type { ExtensionFactory } from "./turn";

export const LEVEL_NOTE_EXTENSION = "dev3-level-note";
export const LEVEL_NOTE_TYPE = "dev3.level-note";

type LevelSet = Extract<LedgerRecord, { type: "level-set" }>;

const HOW: Record<KnowledgeLevel, string> = {
	newcomer: "Start with one or two lines of background and explain each term at its first use.",
	working: "Answer normally: no beginner's introduction, and no recap of the basics.",
	expert: "Use terms without defining them, and skip the basics and the recap: give the mechanism, the numbers and the trade-offs.",
};

/**
 * The changes the agent has not heard of, one per topic. An undone change it never heard of leaves nothing to say.
 * `resent`: a run whose message goes again, so what stood beside it has to as well.
 */
export function untoldLevels(records: readonly LedgerRecord[], resent?: string): LevelSet[] {
	const current = currentConversation(records);
	const unreached = new Set<string>(resent ? [resent] : []);
	const undelivered = new Set<string>();
	const returned = steerReturned(current);
	for (const record of current) {
		if (record.type !== "run-end") continue;
		if (record.promptSent === false || record.outcome === "refused") unreached.add(record.runId);
		for (const id of record.steersUndelivered ?? []) undelivered.add(`${record.runId} ${id}`);
	}
	const waiting = new Map<string, LevelSet>();
	/** Topics whose changed level the agent works with. */
	const heard = new Set<string>();
	const tell = (ids: readonly string[] | undefined) => {
		for (const set of waiting.values()) {
			if (!ids?.includes(set.id)) continue;
			waiting.delete(set.topicId);
			if (set.undo) heard.delete(set.topicId);
			else heard.add(set.topicId);
		}
	};
	for (const record of current) {
		if (record.type === "level-set") {
			if (record.undo && !heard.has(record.topicId)) waiting.delete(record.topicId);
			else waiting.set(record.topicId, record);
		} else if (record.type === "run-start" && !unreached.has(record.runId)) tell(record.levels);
		else if (record.type === "steer" && !undelivered.has(`${record.runId} ${record.inbox}`) && !returned(record.runId, record.inbox)) tell(record.levels);
	}
	return [...waiting.values()];
}

export interface HarnessLevelNote {
	/** The ledger records it tells. */
	told: string[];
	text: string;
}

/** `topics`: the profile's, by which the changed ones are named. `fresh`: read just now, so a level changed again since is not told. */
export function levelNote(records: readonly LedgerRecord[], topics: readonly ProfileTopic[] = [], { fresh = false, resent }: { fresh?: boolean; resent?: string } = {}): HarnessLevelNote | undefined {
	const lines: string[] = [];
	const told: string[] = [];
	for (const set of untoldLevels(records, resent)) {
		const topic = topics.find((each) => each.id === set.topicId);
		if (!topic || (fresh && topic.level !== set.level)) continue;
		told.push(set.id);
		const was = !set.undo && set.written && set.written !== set.level ? ` (that answer was written for ${set.written})` : "";
		lines.push(`- ${topic.name}: ${set.undo ? `the change is undone, the level is ${set.level} again` : `now ${set.level}${was}`}. ${HOW[set.level]}`);
	}
	if (!lines.length) return undefined;
	return { told, text: `[dev3] Under one of your answers the user set their own level:\n${lines.join("\n")}\nIt holds from this reply on and overrides any earlier level. Say nothing about it.` };
}

export const levelNoteMessage = (text: string) => ({ customType: LEVEL_NOTE_TYPE, content: text, display: false as const });

/** Beside the message that starts the run; one for a steer goes into pi's queue right before it (`queueSteer`). */
export function levelNoteExtension(text: string): ExtensionFactory {
	return (pi) => {
		let sent = false;
		pi.on("before_agent_start", () => {
			if (sent) return undefined;
			sent = true;
			return { message: levelNoteMessage(text) };
		});
	};
}
