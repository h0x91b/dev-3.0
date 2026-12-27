/**
 * The empty space that stands for the messages a chat view has not loaded: above its rows, and below them. WebKit
 * scrolls on a thread of its own and drops or delays a scroll position the page writes meanwhile, so while the view
 * moves nothing is written: the space above takes up whatever the rows above the reader's line gained or lost.
 */

/** What the view holds and what lies past it, in messages. */
export interface ChatExtent {
	held: number;
	hasOlder: boolean;
	hasNewer: boolean;
	/** Null until a page said how many. */
	older: number | null;
	newer: number;
}

/** Room for older messages before their number is known. */
const UNKNOWN_OLDER = 400;
/** Browsers lay out about 33 million px and no more. */
const MAX_PX = 8_000_000;
/** With older messages left, less room than this above the rows is topped up at the next rest. */
const LOW_PX = 12_000;
/** An estimate this far off, and by a quarter, is put right: closer ones would only make the scrollbar twitch. */
const SLACK_PX = 4_000;

/** The room the messages past one end would take, at the height the loaded ones have on average. */
export const roomFor = (messages: number | null, perMessage: number): number => Math.min(MAX_PX, Math.round((messages ?? UNKNOWN_OLDER) * perMessage));

/** The height a message takes, moved a third of the way to what the loaded ones show now. */
export function perMessageNow(before: number | null, rowsHeight: number, held: number): number | null {
	if (held === 0 || rowsHeight <= 0) return before;
	const now = rowsHeight / held;
	return before === null ? now : before + (now - before) / 3;
}

/** The room above the rows once the view rests; the current one when it is near enough. */
export function restingRoom(room: number, extent: ChatExtent, perMessage: number): number {
	if (!extent.hasOlder) return 0;
	const wanted = roomFor(extent.older, perMessage);
	const near = Math.abs(wanted - room) < Math.max(SLACK_PX, wanted / 4);
	return near && room >= Math.min(LOW_PX, wanted) ? room : wanted;
}

/** The room below the rows after they changed: it gives or takes what they did, so the whole keeps its height. */
export const roomBelow = (room: number, heightBefore: number, heightNow: number): number => Math.max(0, room - (heightNow - heightBefore));

/** Rested or not, the view has come to where the room above is wrong: the chat's start, or rows out of reach above the top. */
export function roomMustGo(room: number, hasOlder: boolean, scrollTop: number, viewHeight: number): boolean {
	return room < -1 ? scrollTop < viewHeight : !hasOlder && room > 1 && scrollTop < room + viewHeight;
}
