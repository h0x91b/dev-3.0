import { splitDev3Envelopes } from "./dev3-chat-envelopes";
import type { HarnessUserPart } from "./harness-conversation";

/**
 * What of a user-role turn the human wrote: their text, pasted text, images, review comments, words sent from an
 * artifact and answers to the agent's questions. Other agents' messages, reminders, notices and results are not.
 * The host counts with it and the view marks its rows with it, so both stop at the same messages.
 */
export function wroteByUser(part: HarnessUserPart): boolean {
	if (part.kind === "pasted") return !part.news;
	if (part.kind === "question") return part.event === "answered";
	if (part.kind !== "text") return false;
	if (part.images) return true;
	return splitDev3Envelopes(part.text).some((segment) => (segment.kind === "text" ? segment.text.trim() !== "" : segment.kind === "artifact-message" || segment.kind === "reviews"));
}

/** Whether a user-role message holds anything the human wrote. */
export function hasUserWords({ text, parts, images }: { text: string; parts?: readonly HarnessUserPart[]; images?: readonly unknown[] }): boolean {
	if (!parts) return wroteByUser({ kind: "text", text, ...(images?.length ? { images: images.length } : {}) });
	return parts.some(wroteByUser);
}
