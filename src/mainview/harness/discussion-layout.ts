/** Where discussion cards and their leaders go, from measured boxes alone. All in the transcript's content coordinates. */

export interface Rect {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export const CARD_MIN_WIDTH = 355;
export const CARD_MAX_WIDTH = 720;
/** A card in the margin takes what the text leaves, within its bounds. */
export const cardWidth = (free: number) => Math.min(CARD_MAX_WIDTH, Math.max(CARD_MIN_WIDTH, Math.round(free)));
/** Between the text and a card in the margin: the leader's elbow turns there. */
export const CARD_GAP = 45;
/** Between two cards. */
export const CARD_STACK_GAP = 12;
/** A leader meets its card at the middle of the card's header. */
export const CARD_HEAD_CENTRE = 22;
/** Below it a card in the margin would leave the reply too narrow to read, so cards go into the text. */
export const MARGIN_MIN_WIDTH = 940;

/** The boxes of one highlight, one per line of text. */
export function lineRects(rects: readonly Rect[]): Rect[] {
	const lines: Rect[] = [];
	for (const rect of [...rects].sort((a, b) => a.top - b.top || a.left - b.left)) {
		if (rect.right - rect.left < 0.5 || rect.bottom - rect.top < 0.5) continue;
		const line = lines.find((each) => Math.min(each.bottom, rect.bottom) - Math.max(each.top, rect.top) > Math.min(each.bottom - each.top, rect.bottom - rect.top) / 2);
		if (!line) lines.push({ ...rect });
		else {
			line.left = Math.min(line.left, rect.left);
			line.right = Math.max(line.right, rect.right);
			line.top = Math.min(line.top, rect.top);
			line.bottom = Math.max(line.bottom, rect.bottom);
		}
	}
	return lines;
}

/**
 * The tops of cards that each want to sit beside their own text. None overlaps another and their order stays; the card
 * the user is in keeps its place, and the others give way.
 */
export function stackCards(cards: readonly { wanted: number; height: number }[], active: number): number[] {
	const tops = cards.map((card) => Math.max(0, card.wanted));
	const down = (from: number) => {
		for (let index = Math.max(1, from); index < cards.length; index++) tops[index] = Math.max(tops[index], tops[index - 1] + cards[index - 1].height + CARD_STACK_GAP);
	};
	if (active > 0) for (let index = active - 1; index >= 0; index--) tops[index] = Math.min(tops[index], tops[index + 1] - cards[index].height - CARD_STACK_GAP);
	if (tops[0] < 0) tops[0] = 0;
	down(1);
	return tops;
}

/** The line from the end of the highlighted text to its card, turning in the gap between them. */
export function leaderPath(from: { x: number; y: number }, to: { x: number; y: number }): string {
	const turn = to.x - 18;
	const rise = to.y - from.y;
	const corner = Math.min(6, Math.abs(rise) / 2);
	if (corner < 0.5) return `M${from.x} ${from.y}H${to.x}`;
	const way = rise > 0 ? 1 : -1;
	return `M${from.x} ${from.y}H${turn - corner}Q${turn} ${from.y} ${turn} ${from.y + way * corner}V${to.y - way * corner}Q${turn} ${to.y} ${turn + corner} ${to.y}H${to.x}`;
}
