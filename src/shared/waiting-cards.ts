/**
 * The cards in a dev3 chat that wait for the user's click: other tasks' permission requests and unsent messages to
 * other tasks. The bar above the composer and the Session panel show this one list, in this order.
 * See decisions/2026/12/25/waiting-cards-in-the-question-bar.md.
 */
import type { PermissionAsk } from "./permission-requests";

/** One reader each on the host, most urgent first. A new kind of card is added here. */
export const WAITING_CARD_KINDS = ["permission", "offer"] as const;
export type WaitingCardKind = (typeof WAITING_CARD_KINDS)[number];

interface WaitingCardBase {
	/** Names it for good: the same request on two cards is one item. */
	key: string;
	/** The stored message that shows it; null while the running turn has not stored it. */
	entryId: string | null;
	task: { projectId: string; taskId: string; seq: number; variantIndex: number | null; title: string };
	since: string;
}

export type WaitingCard = WaitingCardBase & (
	/** `until`: when it leaves for its terminal. */
	| { kind: "permission"; cardId: string; ask: PermissionAsk; until?: string }
	| { kind: "offer"; cardId: string }
);

export const permissionCardKey = (requestId: string): string => `permission:${requestId}`;
export const offerCardKey = (offerId: string): string => `offer:${offerId}`;

/** By kind, then those with a deadline, then the oldest. */
export function byUrgency(a: WaitingCard, b: WaitingCard): number {
	const until = (card: WaitingCard) => (card.kind === "permission" && card.until ? card.until : "9");
	return WAITING_CARD_KINDS.indexOf(a.kind) - WAITING_CARD_KINDS.indexOf(b.kind) || until(a).localeCompare(until(b)) || a.since.localeCompare(b.since);
}
