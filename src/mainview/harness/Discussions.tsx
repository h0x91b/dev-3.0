import "./discussions.css";
import { type CSSProperties, memo, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import type { HarnessTranscriptMessage } from "../../shared/harness-conversation";
import { discussionNeedsRetry, type HarnessDiscussion, type HarnessDiscussionAnchor, type HarnessDiscussionPart } from "../../shared/harness-discussions";
import type { RevealResult } from "../../shared/harness-history";
import { useT } from "../i18n";
import { api } from "../rpc";
import { chatTextScaleStyle } from "./chat-text-size";
import { anchorOf, anchorRanges, replyRoots } from "./discussion-anchor";
import { CARD_GAP, CARD_HEAD_CENTRE, CARD_MIN_WIDTH, CARD_STACK_GAP, cardWidth, leaderPath, lineRects, MARGIN_MIN_WIDTH, type Rect, stackCards } from "./discussion-layout";
import { cardBusy, cardFailure, discussionOpen, discussionUnread, forgetDiscussion, isThread, keepDiscussionOpen, keepNewDiscussion, keepNewDiscussionText, keepReplyDraft, NEW_DISCUSSION, newDiscussionOf, openingKey, replyBoxKey, replyDraftOf, setCardBusy, setCardFailure, subscribeDrafts } from "./discussion-store";
import { sendingUnsent } from "../unsent-text";
import { isTouchPrimary } from "../utils/platform";
import { DiscussionCard, DiscussionForm, DiscussionFrame, focusStaysIn } from "./DiscussionCard";
import { openTopic } from "./topic-store";
import { topicName } from "./topics";
import { HarnessIcon } from "./HarnessIcon";
import { StreamRow } from "./StreamRow";
import { ROWS_MOVED_EVENT } from "./transcript-scroll";

const STREAM = '[data-testid="harness-stream"]';
type LaidStyles = Partial<Record<"marginBlockEnd" | "minHeight" | "paddingInlineEnd", string>>;
/** The id a discussion not sent yet goes by in the layout. */
const NEW = "new";
const MEASURE_REM = 48;
/** On the stream while cards stand in its margin: a reply then has one column of prose, however wide the pane (`reply-layout.css`). */
const CARDS_BESIDE_ATTR = "data-cards-beside";
/** The lane markers sit in where the text reaches the chat's edge. */
const LANE = 46;
const MARKER = 26;
const MARKER_WIDTH = 38;
const QUOTE_SHOWN = 80;

interface Placed {
	lines: Rect[];
	/** Its card's box; absent while folded. */
	card?: { left: number; top: number; width: number };
	leader?: string;
	/** Where its marker sits while folded. */
	marker?: { left: number; top: number };
}

interface Layout {
	margin: boolean;
	/** The height of the transcript's window: cards and their fields are capped by a share of it. */
	view: number;
	items: Record<string, Placed>;
}

const NOWHERE: Layout = { margin: false, view: 0, items: {} };
/** A thread that hangs on a reply's text; a coordinator's topic without one is never a margin card. */
type Anchored = HarnessDiscussion & { anchor: HarnessDiscussionAnchor };
/** What a card keeps free under it at the chat's end: a gap, and the place of a completion offer. */
const endRoom = (scroller: HTMLElement) => CARD_STACK_GAP + (scroller.querySelector<HTMLElement>(".harness-clearance")?.offsetHeight ?? 0);
const isAnchored = (discussion: HarnessDiscussion): discussion is Anchored => !!discussion.anchor;
export const flat = (quote: string) => {
	const line = quote.replace(/\s+/g, " ").trim();
	return line.length > QUOTE_SHOWN ? `${line.slice(0, QUOTE_SHOWN - 1)}…` : line;
};

/** The block a card in the text goes under: an item of a list, else the reply's own top-level block. */
function blockUnder(range: Range, root: HTMLElement): HTMLElement {
	const element = range.endContainer instanceof HTMLElement ? range.endContainer : range.endContainer.parentElement;
	const item = element?.closest<HTMLElement>("li");
	if (item && root.contains(item)) return item;
	let block: HTMLElement | null = element ?? root;
	const top = root.firstElementChild;
	while (block?.parentElement && block.parentElement !== top && block.parentElement !== root) block = block.parentElement;
	return block ?? root;
}

/** The field of a discussion not sent yet. */
function NewDiscussionForm({ taskId, ...form }: { taskId: string } & Omit<Parameters<typeof DiscussionForm>[0], "text" | "sending" | "onChange" | "error" | "onError">) {
	// Kept by the message that failed: a draft that took its place does not show it.
	const messageId = useSyncExternalStore(subscribeDrafts, () => newDiscussionOf(taskId)?.messageId ?? "");
	const error = useSyncExternalStore(subscribeDrafts, () => cardFailure(taskId, messageId));
	const text = useSyncExternalStore(subscribeDrafts, () => newDiscussionOf(taskId)?.text ?? "");
	const sending = useSyncExternalStore(subscribeDrafts, () => cardBusy(taskId, NEW_DISCUSSION));
	return <DiscussionForm {...form} text={text} sending={sending} onChange={(words) => keepNewDiscussionText(taskId, words)} error={error} onError={(reason) => setCardFailure(taskId, messageId, reason)} />;
}

interface LayerProps {
	projectId: string;
	taskId: string;
	discussions: readonly HarnessDiscussion[];
	/** Ids of the stored messages on screen, joined, the running turn's after `live`: threads on others wait until theirs come back. */
	shown: string;
	draft: HarnessDiscussionAnchor | null;
	writable: boolean;
	scrollRef: RefObject<HTMLDivElement | null>;
	textScale: number;
	/** A completion offer floats over the chat's end. Only a reason to draw again: `endRoom` reads its place. */
	offer: boolean;
	/** The thread to bring forward, whether that waits on the user still being in its card, and a count that changes with each request. */
	focus: { id: string; onlyIfStayed: boolean; asked: number } | null;
	/** Changes when the user folds or opens a thread. */
	revision: number;
	onShown: () => void;
	onOpen: (discussion: HarnessDiscussion, open: boolean) => void;
	onDraftClose: () => void;
	onDraftSend: (text: string) => Promise<void>;
	onSend: (discussionId: string, text: string) => Promise<void>;
	onResolve: (discussion: HarnessDiscussion, resolved: boolean) => Promise<void>;
	onRemove: (discussionId: string) => Promise<void>;
	onRetry: (discussionId: string, messageId: string) => Promise<void>;
}

/** Paints the threads over the transcript: the marked words, the cards, their leaders and the folded ones' markers. */
const DiscussionLayer = memo(function DiscussionLayer({ projectId, taskId, discussions, shown, draft, writable, scrollRef, textScale, focus, revision, onShown, onOpen, onDraftClose, onDraftSend, onSend, onResolve, onRemove, onRetry }: LayerProps) {
	const t = useT();
	const [layout, setLayout] = useState<Layout>(NOWHERE);
	/** The thread the user is in: lit and in front. Pointing at one only lights it up, so nothing moves under the pointer. */
	const [active, setActive] = useState<string | null>(null);
	/** The thread whose card keeps its place beside its words. One pressed while they are off screen does not take it. */
	const [beside, setBeside] = useState<string | null>(null);
	const [pointed, setPointed] = useState<string | null>(null);
	const lit = pointed ?? active;
	const cards = useRef(new Map<string, HTMLElement>());
	const markers = useRef(new Map<string, HTMLButtonElement>());
	const field = useRef<HTMLTextAreaElement>(null);
	const observer = useRef<ResizeObserver | null>(null);
	const onScreen = useMemo(() => new Set(shown.split(" ")), [shown]);
	// `revision` and `discussions` decide what is open; the store is read again only when one of them changes.
	const threads = useMemo(() => discussions.filter(isAnchored).filter((each) => onScreen.has(each.anchor.entryId)).map((discussion) => ({ discussion, open: discussionOpen(taskId, discussion) })), [discussions, onScreen, taskId, revision]);
	const draftHere = draft && onScreen.has(draft.entryId) ? draft : null;
	const items = useMemo(() => [...threads.map(({ discussion, open }) => ({ id: discussion.id, anchor: discussion.anchor, open })), ...(draftHere ? [{ id: NEW, anchor: draftHere, open: true }] : [])], [threads, draftHere]);
	// Counted over the whole chat, loaded or not: text that wrapped anew as a card came and went would jump under the reader.
	const anyOpen = useMemo(() => !!draftHere || discussions.some((each) => isAnchored(each) && discussionOpen(taskId, each)), [draftHere, discussions, taskId, revision]);
	const anyOpenRef = useRef(anyOpen);
	anyOpenRef.current = anyOpen;
	const itemsRef = useRef(items);
	itemsRef.current = items;
	const besideRef = useRef(beside);
	besideRef.current = beside;
	const found = useRef(new Map<string, { anchor: HarnessDiscussionAnchor; ranges: Range[]; roots: HTMLElement[]; text: string }>());
	/** Inline styles this layer put on the reply's own elements: no node is ever added there, so React keeps its tree. */
	const styled = useRef(new Map<HTMLElement, LaidStyles>());

	const applyStyles = useCallback((next: Map<HTMLElement, LaidStyles>) => {
		for (const [element, styles] of styled.current) for (const key of Object.keys(styles) as (keyof typeof styles)[]) if (next.get(element)?.[key] === undefined) element.style[key] = "";
		for (const [element, styles] of next) for (const key of Object.keys(styles) as (keyof typeof styles)[]) if (element.style[key] !== styles[key]) element.style[key] = styles[key] as string;
		styled.current = next;
	}, []);

	const measure = useCallback(() => {
		const scroller = scrollRef.current;
		const stream = scroller?.querySelector<HTMLElement>(STREAM);
		const now = itemsRef.current;
		if (!scroller || !stream || (now.length === 0 && !anyOpenRef.current) || !stream.clientWidth) {
			applyStyles(new Map());
			stream?.removeAttribute(CARDS_BESIDE_ATTR);
			found.current.clear();
			setLayout((current) => (current === NOWHERE ? current : NOWHERE));
			return;
		}
		const host = scroller.getBoundingClientRect();
		const toX = (x: number) => x - host.left + scroller.scrollLeft;
		const toY = (y: number) => y - host.top + scroller.scrollTop;
		const styles = new Map<HTMLElement, LaidStyles>();
		const give = (element: HTMLElement, style: LaidStyles) => styles.set(element, { ...styles.get(element), ...style });
		const pad = Number.parseFloat(getComputedStyle(stream).paddingLeft) || 0;
		const width = stream.clientWidth - pad * 2;
		const left = toX(stream.getBoundingClientRect().left) + pad;
		const margin = width >= MARGIN_MIN_WIDTH;
		const places = now.map((item) => {
			let known = found.current.get(item.id);
			const roots = replyRoots(stream, item.anchor.entryId);
			const text = roots.map((root) => root.textContent).join("\n");
			if (!known || known.anchor !== item.anchor || known.text !== text || known.roots.some((root, index) => root !== roots[index]) || known.ranges.some((range) => range.collapsed || !range.startContainer.isConnected)) {
				known = { anchor: item.anchor, roots, text, ranges: anchorRanges(item.anchor, stream) };
				found.current.set(item.id, known);
			}
			return { ...item, ...known };
		}).filter((item) => item.roots.length > 0);
		const gutter = places[0] ? toX(places[0].roots[0].getBoundingClientRect().left) - left : 0;
		const measured = MEASURE_REM * (Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);
		const reserve = margin && anyOpenRef.current;
		const marginCardWidth = cardWidth(width - gutter - measured - CARD_GAP);
		const textRight = left + gutter + Math.min(measured, (reserve ? width - marginCardWidth - CARD_GAP : width) - gutter);
		stream.toggleAttribute(CARDS_BESIDE_ATTR, reserve);
		if (reserve) give(stream, { paddingInlineEnd: `${Math.round(left + width - textRight + pad)}px` });
		const tight = !margin && width - gutter < measured + LANE;
		const boxes = places.map((item) => {
			const edge = Math.max(...item.roots.map((root) => root.getBoundingClientRect().right));
			const lines = lineRects(item.ranges.flatMap((range) => (typeof range.getClientRects === "function" ? [...range.getClientRects()] : [])).map((rect) => ({ left: rect.left, top: rect.top, right: Math.min(rect.right, edge), bottom: rect.bottom })))
				.map((rect) => ({ left: toX(rect.left), top: toY(rect.top), right: toX(rect.right), bottom: toY(rect.bottom) }));
			if (tight) for (const root of item.roots) give(root, { paddingInlineEnd: `${LANE}px` });
			// A thread whose words are gone hangs on the start of its reply.
			const top = lines[0]?.top ?? toY(item.roots[0].getBoundingClientRect().top);
			return { ...item, lines, top, height: cards.current.get(item.id)?.offsetHeight ?? 0 };
		}).sort((a, b) => a.top - b.top || (a.lines[0]?.left ?? 0) - (b.lines[0]?.left ?? 0));
		const result: Record<string, Placed> = {};
		const open = boxes.filter((item) => item.open);
		if (margin) {
			const tops = stackCards(open.map((item) => ({ wanted: (item.lines[0]?.bottom ?? item.top) - CARD_HEAD_CENTRE - 12, height: item.height })), open.findIndex((item) => item.id === besideRef.current));
			open.forEach((item, index) => {
				const card = { left: Math.round(textRight + CARD_GAP), top: Math.round(tops[index]), width: marginCardWidth };
				const line = item.lines[0];
				result[item.id] = { lines: item.lines, card, ...(line ? { leader: leaderPath({ x: Math.round(line.right), y: Math.round(line.bottom) }, { x: card.left, y: card.top + CARD_HEAD_CENTRE }) } : {}) };
			});
			// A card lower than the last reply counts as content, so a chat that rests on its end shows the card's field.
			const end = Math.max(...tops.map((top, index) => top + open[index].height));
			if (open.length > 0) give(stream, { minHeight: `${Math.round(end + endRoom(scroller) - toY(stream.getBoundingClientRect().top))}px` });
		} else {
			const taken = new Map<HTMLElement, number>();
			for (const item of open) {
				const last = item.ranges[item.ranges.length - 1];
				const root = item.roots.find((each) => last && each.contains(last.endContainer)) ?? item.roots[0];
				const block = last ? blockUnder(last, root) : root;
				const before = taken.get(block) ?? 0;
				const bottom = toY(block.getBoundingClientRect().bottom);
				const own = Math.round(Math.min(width - gutter, measured));
				result[item.id] = { lines: item.lines, card: { left: Math.round(left + gutter), top: Math.round(bottom + CARD_STACK_GAP + before), width: own } };
				taken.set(block, before + item.height + CARD_STACK_GAP);
			}
			for (const [block, height] of taken) give(block, { marginBlockEnd: `${Math.round(height + CARD_STACK_GAP * 2)}px` });
		}
		let floor = Number.NEGATIVE_INFINITY;
		for (const item of boxes) {
			if (item.open) continue;
			const last = item.lines[item.lines.length - 1];
			const right = tight ? left + width - MARKER_WIDTH : Math.min(left + width - MARKER_WIDTH, Math.max(textRight, last?.right ?? 0) + 6);
			const top = Math.max(floor, last ? (last.top + last.bottom - MARKER) / 2 : item.top);
			floor = top + MARKER + 2;
			result[item.id] = { lines: item.lines, marker: { left: Math.round(right), top: Math.round(top) } };
		}
		applyStyles(styles);
		const view = scroller.clientHeight;
		setLayout((current) => (current.margin === margin && current.view === view && JSON.stringify(current.items) === JSON.stringify(result) ? current : { margin, view, items: result }));
	}, [scrollRef, applyStyles]);

	/** Brings a card into view with as little movement as it takes: the words it is about stay on screen, if both fit. */
	const showCard = useCallback((id: string) => {
		const scroller = scrollRef.current;
		const card = cards.current.get(id);
		if (!scroller || !card) return onShown();
		const view = scroller.getBoundingClientRect();
		const box = card.getBoundingClientRect();
		const words = found.current.get(id)?.ranges[0]?.getBoundingClientRect?.();
		const clear = endRoom(scroller);
		const over = box.bottom + clear - view.bottom;
		const wordsTop = words?.top ?? box.top;
		const top = box.bottom + clear - (wordsTop - 24) > view.height ? box.top : Math.min(box.top, wordsTop);
		if (over > 0) scroller.scrollTop += Math.min(over, Math.max(0, top - view.top - 24));
		onShown();
	}, [scrollRef, onShown]);

	const fieldEnds = useRef(new WeakMap<Element, number>());
	/** The user writes in a card and it grew: if its field was wholly on screen, the card comes back whole. One they scrolled away does not call them back. */
	const keepCardInView = useCallback(() => {
		const scroller = scrollRef.current;
		if (!scroller) return;
		const view = scroller.getBoundingClientRect().bottom;
		const clear = endRoom(scroller);
		for (const [id, card] of cards.current) {
			const input = card.querySelector("textarea");
			if (!input) continue;
			const bottom = input.getBoundingClientRect().bottom;
			const box = card.getBoundingClientRect();
			const end = bottom - box.top;
			const moved = end - (fieldEnds.current.get(card) ?? end);
			fieldEnds.current.set(card, end);
			if (input === document.activeElement && moved > 0 && box.bottom + clear > view && bottom - moved <= view) showCard(id);
		}
	}, [scrollRef, showCard]);

	// Each change of what is shown is placed before it paints; afterwards, whenever a card or the text changes size.
	useLayoutEffect(measure);
	const none = items.length === 0 && !anyOpen;
	useEffect(() => {
		const scroller = scrollRef.current;
		const stream = scroller?.querySelector(STREAM);
		if (none || !scroller || !stream || typeof ResizeObserver === "undefined") return;
		let frame = 0;
		let width = scroller.clientWidth;
		// A new width is placed before it paints. The rest waits a frame: placing a card resizes the text this watches too.
		const watch = new ResizeObserver((entries) => {
			if (scroller.clientWidth !== width && entries.some((entry) => entry.target === scroller)) measure();
			width = scroller.clientWidth;
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => {
				measure();
				keepCardInView();
			});
		});
		// The rows moved in the content and kept their size: the cards go with them before it paints.
		const onRowsMoved = (event: Event) => ((event as CustomEvent<boolean>).detail ? measure() : flushSync(measure));
		scroller.addEventListener(ROWS_MOVED_EVENT, onRowsMoved);
		observer.current = watch;
		watch.observe(scroller);
		watch.observe(stream);
		for (const card of cards.current.values()) watch.observe(card);
		return () => {
			observer.current = null;
			scroller.removeEventListener(ROWS_MOVED_EVENT, onRowsMoved);
			cancelAnimationFrame(frame);
			watch.disconnect();
		};
	}, [scrollRef, measure, keepCardInView, none]);
	useEffect(() => () => applyStyles(new Map()), [applyStyles]);

	const cardRef = (id: string) => (node: HTMLElement | null) => {
		const old = cards.current.get(id);
		if (old === node) return;
		if (old) observer.current?.unobserve(old);
		if (node) {
			cards.current.set(id, node);
			observer.current?.observe(node);
		} else cards.current.delete(id);
	};

	/** A thread's field, else its card, else its marker. A phone's keyboard is not raised unasked. */
	const focusThread = useCallback((id: string) => {
		const card = cards.current.get(id);
		const field = isTouchPrimary() ? null : card?.querySelector("textarea");
		(field ?? card ?? markers.current.get(id))?.focus({ preventScroll: true });
	}, []);

	/** Brought forward by the app: lit, and its card takes its place beside its words. */
	const bringForward = useCallback((id: string) => {
		setActive(id);
		setBeside(id);
	}, []);
	const layoutRef = useRef(layout);
	layoutRef.current = layout;
	/** Whether the first line of a thread's words is on screen. */
	const inView = useCallback((id: string) => {
		const scroller = scrollRef.current;
		const line = layoutRef.current.items[id]?.lines[0];
		return !!scroller && !!line && line.bottom > scroller.scrollTop && line.top < scroller.scrollTop + scroller.clientHeight;
	}, [scrollRef]);
	/** A press or focus of the user's: with the words off screen, lining the card up with them would take it off too. */
	const enter = (id: string) => {
		setActive(id);
		if (inView(id)) setBeside(id);
	};

	const draftKey = draftHere ? `${draftHere.entryId}:${draftHere.nth}:${draftHere.quote}` : null;
	useEffect(() => {
		if (!draftKey) return;
		bringForward(NEW);
		// A frame later: a card is not visible, so takes no focus, until it was measured.
		const frame = requestAnimationFrame(() => {
			field.current?.focus({ preventScroll: true });
			showCard(NEW);
		});
		return () => cancelAnimationFrame(frame);
	}, [draftKey, showCard, bringForward]);
	useEffect(() => {
		if (!focus) return;
		const hasLeft = () => focus.onlyIfStayed && !focusStaysIn(cards.current.get(focus.id));
		const inAnotherCard = hasLeft() && [...cards.current.values()].some((card) => card.contains(document.activeElement));
		if (!inAnotherCard) {
			setActive(focus.id);
			// After the user's own action on a card (Resolve, a send) it moves only to words they can see.
			if (!focus.onlyIfStayed || inView(focus.id)) setBeside(focus.id);
		}
		const frame = requestAnimationFrame(() => {
			if (hasLeft()) return onShown();
			focusThread(focus.id);
			showCard(focus.id);
		});
		return () => cancelAnimationFrame(frame);
	}, [focus, focusThread, showCard, onShown, inView]);

	const fold = useCallback((discussion: HarnessDiscussion, open: boolean) => {
		onOpen(discussion, open);
		// The control the user pressed is gone: focus goes to what took its place.
		requestAnimationFrame(() => requestAnimationFrame(() => {
			if (!open) return markers.current.get(discussion.id)?.focus({ preventScroll: true });
			focusThread(discussion.id);
			showCard(discussion.id);
		}));
		if (open) bringForward(discussion.id);
	}, [onOpen, focusThread, showCard, bringForward]);

	// A click on marked words opens their thread. The marks take no pointer events, so the text stays selectable.
	useEffect(() => {
		const scroller = scrollRef.current;
		if (!scroller || threads.length === 0) return;
		const onClick = (event: MouseEvent) => {
			const target = event.target instanceof Element ? event.target : null;
			if (event.button !== 0 || !target?.closest(STREAM) || target.closest("a, button, input, textarea, summary") || window.getSelection()?.isCollapsed === false) return;
			const host = scroller.getBoundingClientRect();
			const x = event.clientX - host.left + scroller.scrollLeft;
			const y = event.clientY - host.top + scroller.scrollTop;
			const hit = threads.find(({ discussion }) => layoutRef.current.items[discussion.id]?.lines.some((line) => x >= line.left && x <= line.right && y >= line.top && y <= line.bottom));
			if (hit) fold(hit.discussion, true);
		};
		scroller.addEventListener("click", onClick);
		return () => scroller.removeEventListener("click", onClick);
	}, [threads, scrollRef, fold]);

	if (items.length === 0) return null;
	const place = (id: string) => layout.items[id];
	// Until it is measured a card is laid out but not seen, so its height is right the first time it paints.
	const box = (placed: Placed | undefined) => (placed?.card ? { left: placed.card.left, top: placed.card.top, width: placed.card.width } : { left: 0, top: 0, width: CARD_MIN_WIDTH, visibility: "hidden" as const });
	const rootStyle = { ...chatTextScaleStyle(textScale), ...(layout.view > 0 ? { "--discussion-view": `${layout.view}px` } : {}) } as CSSProperties;
	return (
		<div className="harness-discussions pointer-events-none absolute start-0 top-0 z-[5] h-0 w-full" style={rootStyle} data-mode={layout.margin ? "margin" : "text"} data-testid="harness-discussions">
			<svg aria-hidden className="absolute start-0 top-0 h-px w-px overflow-visible" fill="none">
				{items.map(({ id }) => {
					const placed = place(id);
					return placed?.leader && placed.card ? (
						<g key={id} className="harness-discussion-leader" data-active={lit === id || undefined}>
							<path d={placed.leader} />
							<circle cx={placed.card.left} cy={placed.card.top + CARD_HEAD_CENTRE} r="3" />
						</g>
					) : null;
				})}
			</svg>
			{items.map(({ id }) => {
				const resolved = threads.some(({ discussion }) => discussion.id === id && discussion.resolvedAt);
				return place(id)?.lines.map((line, index) => (
					<span key={`${id}:${index}`} aria-hidden className="harness-discussion-mark absolute" data-active={lit === id || undefined} data-resolved={resolved || undefined} data-testid="harness-discussion-mark" data-discussion-id={id} style={{ left: line.left - 1, top: line.top, width: line.right - line.left + 2, height: line.bottom - line.top }} />
				));
			})}
			{threads.map(({ discussion, open }) => {
				const placed = place(discussion.id);
				const quote = flat(discussion.anchor.quote);
				if (open)
					return (
						<div key={discussion.id} className="absolute" onPointerEnter={() => setPointed(discussion.id)} onPointerLeave={() => setPointed(null)} style={box(placed)} data-front={active === discussion.id || undefined}>
							<DiscussionCard
								cardRef={cardRef(discussion.id)}
								discussion={discussion}
								projectId={projectId}
								taskId={taskId}
								active={lit === discussion.id}
								writable={writable}
								lost={placed !== undefined && placed.lines.length === 0}
								onDraft={(text) => keepReplyDraft(taskId, discussion.id, text)}
								onActive={() => enter(discussion.id)}
								onFold={() => fold(discussion, false)}
								onSend={(text) => onSend(discussion.id, text)}
								onResolve={(resolved) => onResolve(discussion, resolved)}
								onRemove={() => onRemove(discussion.id)}
								onRetry={(messageId) => onRetry(discussion.id, messageId)}
								onReveal={() => showCard(discussion.id)}
							/>
						</div>
					);
				const unread = discussionUnread(taskId, discussion);
				const resolved = !!discussion.resolvedAt;
				const label = [t.plural(resolved ? "harness.discussionMarkerResolved" : "harness.discussionMarker", discussion.messages.length, { quote }), ...(unread ? [t("harness.discussionNewAnswer")] : [])].join(". ");
				return (
					<button
						key={discussion.id}
						ref={(node) => {
							if (node) markers.current.set(discussion.id, node);
							else markers.current.delete(discussion.id);
						}}
						type="button"
						aria-expanded={false}
						aria-label={label}
						title={label}
						onClick={() => fold(discussion, true)}
						onPointerEnter={() => setPointed(discussion.id)}
						onPointerLeave={() => setPointed(null)}
						onFocus={() => bringForward(discussion.id)}
						style={placed?.marker ? { left: placed.marker.left, top: placed.marker.top } : { visibility: "hidden" }}
						data-testid="harness-discussion-marker"
						data-discussion-id={discussion.id}
						data-resolved={resolved || undefined}
						data-unread={unread || undefined}
						className="harness-discussion-marker pointer-events-auto absolute flex h-[26px] w-[38px] items-center justify-center gap-[3px] rounded-full text-micro font-semibold tabular-nums outline-none transition-[background-color,color,scale] duration-150 after:absolute after:-inset-x-1 after:-inset-y-1 after:content-[''] motion-safe:active:scale-[0.96] [@media(pointer:coarse)]:after:-inset-[9px]"
					>
						{resolved ? <HarnessIcon name="circle-check" className="size-4" /> : <><HarnessIcon name="text-discuss" className="size-[14px]" />{discussion.messages.length}</>}
						{unread && <span aria-hidden className="absolute -end-0.5 -top-0.5 size-2 rounded-full bg-accent ring-2 ring-base" />}
					</button>
				);
			})}
			{draftHere && (
				<div key={NEW} className="absolute" style={box(place(NEW))} data-front={active === NEW || undefined}>
					<DiscussionFrame cardRef={cardRef(NEW)} quote={draftHere.quote} name={t("harness.discussionLabel", { quote: flat(draftHere.quote) })} active={lit === NEW} onCancel={onDraftClose} onActive={() => enter(NEW)} testId="harness-discussion-new">
						<div className="shrink-0 pt-2">
							<NewDiscussionForm key={draftKey} taskId={taskId} fieldRef={field} placeholder={t("harness.discussionPlaceholder")} onCancel={onDraftClose} onSend={onDraftSend} onReveal={() => showCard(NEW)} />
						</div>
					</DiscussionFrame>
				</div>
			)}
		</div>
	);
});

const NONE: readonly HarnessDiscussion[] = [];

interface UseDiscussionsOptions {
	projectId: string;
	taskId: string;
	discussions: readonly HarnessDiscussion[] | undefined;
	messages: readonly HarnessTranscriptMessage[];
	/** Messages of the running turn that are stored already and still show as its live rows. */
	liveEntries: readonly (string | undefined)[] | undefined;
	/** The chat takes messages: awake, and this dev3 may write to it. */
	writable: boolean;
	/** The conversation was read: its threads are known. */
	loaded: boolean;
	scrollRef: RefObject<HTMLDivElement | null>;
	textScale: number;
	/** A completion offer floats over the chat's end. */
	offer: boolean;
	/** Keeps the reader's line, and the view off the bottom, while they are in a discussion. True for a new hold. */
	hold: (discussionId: string) => boolean;
	/** Ends that for one card, or hands it over to `nextId`. */
	release: (discussionId: string, nextId?: string) => void;
	/** Ends it for every card `openAs` no longer knows as open: with none left the view follows again if it did before. */
	keepHolds: (openAs: (discussionId: string) => string | undefined) => void;
	reload: () => Promise<void>;
	/** Lets the view follow new text again when that left it at the bottom. */
	settle: () => void;
	/** Brings the quoted words on screen, loading their page when needed. */
	reveal: (anchor: HarnessDiscussionAnchor) => Promise<RevealResult | undefined>;
	announce: (text: string) => void;
	composerInput: RefObject<HTMLTextAreaElement | null>;
}

/**
 * Discussions beside a reply's text (bible §12.3): the user selects words in a reply, asks about them, and the agent
 * answers there. The host owns every thread; this places them and sends what the user writes.
 */
export function useDiscussions({ projectId, taskId, discussions: known, messages, liveEntries, writable, loaded, scrollRef, textScale, offer, hold, release, keepHolds, settle, reload, reveal, announce, composerInput }: UseDiscussionsOptions): { layer: ReactNode; start: ((range: Range, excerpt: string) => void) | undefined; /** A new discussion is on its way: none can be started until it lands. */ sending: boolean; show: (discussionId: string) => void; /** The parts whose thread is still there: a removed one leaves no trace. */ standing: (parts: readonly HarnessDiscussionPart[]) => HarnessDiscussionPart[]; has: (discussionId: string) => boolean } {
	const t = useT();
	const discussions = known ?? NONE;
	const draft = useSyncExternalStore(subscribeDrafts, () => newDiscussionOf(taskId)?.anchor ?? null);
	/** A new discussion is on its way. Kept in the store: a chat shown again must not send the words twice. */
	const sending = useSyncExternalStore(subscribeDrafts, () => cardBusy(taskId, NEW_DISCUSSION));
	// The thread's card can come back before the request does, and then it stands for the draft.
	const arrivedId = sending ? discussions.find((each) => each.messages[0]?.id === newDiscussionOf(taskId)?.messageId)?.id : undefined;
	useLayoutEffect(() => {
		if (arrivedId) release(NEW_DISCUSSION, arrivedId);
	}, [arrivedId, release]);
	const [revision, setRevision] = useState(0);
	const [focus, setFocus] = useState<LayerProps["focus"]>(null);
	// A live row that becomes the stored one changes this too: its words are then looked up in the new row.
	const shown = useMemo(() => [...messages.map((message) => message.id), ...(liveEntries ?? []).flatMap((id) => (id ? [`live ${id}`] : []))].join(" "), [messages, liveEntries]);
	const list = useRef(discussions);
	list.current = discussions;
	const bring = useCallback((id: string, onlyIfStayed = false) => setFocus((current) => ({ id, onlyIfStayed, asked: (current?.asked ?? 0) + 1 })), []);
	/** Threads being reopened: held already, while the host has yet to open their card. */
	const reopening = useRef(new Set<string>());
	// Runs with the change laid out. A card can also go without its controls here: the agent, or the Topics tab, closes it.
	useLayoutEffect(() => {
		keepHolds((id) => {
			if (id === NEW_DISCUSSION) return draft || sending ? id : undefined;
			if (reopening.current.has(id)) return id;
			const thread = discussions.find((each) => isThread(each, id));
			return thread && discussionOpen(taskId, thread) ? thread.id : undefined;
		});
	}, [discussions, revision, draft, sending, taskId, keepHolds]);

	const start = useCallback((range: Range, excerpt: string) => {
		const stream = scrollRef.current?.querySelector(STREAM);
		const anchor = stream && anchorOf(range, excerpt, stream);
		if (!anchor) return;
		hold(NEW_DISCUSSION);
		// The words already typed stay when the user only picks another place for them.
		keepNewDiscussion(taskId, { anchor, text: newDiscussionOf(taskId)?.text ?? "", messageId: crypto.randomUUID() });
	}, [scrollRef, taskId, hold]);
	const closeDraft = useCallback(() => {
		keepNewDiscussion(taskId, null);
		composerInput.current?.focus({ preventScroll: true });
	}, [taskId, composerInput]);
	const sendDraft = useCallback(async (text: string) => {
		const kept = newDiscussionOf(taskId);
		if (!kept) return;
		setCardBusy(taskId, NEW_DISCUSSION, true);
		try {
			const { discussionId } = await sendingUnsent(openingKey(taskId), kept.text, (outgoing) => api.request.discussHarnessReply({ projectId, taskId, anchor: kept.anchor, text, messageId: kept.messageId, draft: outgoing }));
			if (!list.current.some((each) => each.id === discussionId)) await reload();
			if (newDiscussionOf(taskId) === kept) keepNewDiscussion(taskId, null);
			release(NEW_DISCUSSION, discussionId);
			bring(discussionId, true);
		} finally {
			setCardBusy(taskId, NEW_DISCUSSION, false);
		}
	}, [projectId, taskId, reload, bring, release]);
	const send = useCallback(async (discussionId: string, text: string) => {
		const messageId = replyDraftOf(taskId, discussionId)?.messageId ?? crypto.randomUUID();
		const words = replyDraftOf(taskId, discussionId)?.text ?? text;
		await sendingUnsent(replyBoxKey(taskId, discussionId), words, (draft) => api.request.replyHarnessDiscussion({ projectId, taskId, discussionId, text, messageId, draft }));
	}, [projectId, taskId]);
	const open = useCallback((discussion: HarnessDiscussion, next: boolean) => {
		if (next) hold(discussion.id);
		keepDiscussionOpen(taskId, discussion, next);
		setRevision((current) => current + 1);
	}, [taskId, hold]);
	const resolve = useCallback(async (discussion: HarnessDiscussion, resolved: boolean) => {
		// Held before the request, so a "Latest" pressed meanwhile wins.
		const added = !resolved && hold(discussion.id);
		if (!resolved) reopening.current.add(discussion.id);
		try {
			await api.request.resolveHarnessDiscussion({ projectId, taskId, discussionId: discussion.id, resolved });
		} catch (error) {
			if (added) release(discussion.id);
			throw error;
		} finally {
			reopening.current.delete(discussion.id);
		}
		announce(t(resolved ? "harness.discussionResolvedAnnounce" : "harness.discussionReopenedAnnounce"));
		bring(discussion.id, true);
	}, [projectId, taskId, announce, bring, hold, release, t]);
	const remove = useCallback(async (discussionId: string) => {
		await api.request.removeHarnessDiscussion({ projectId, taskId, discussionId });
		forgetDiscussion(taskId, discussionId);
		announce(t("harness.discussionRemovedAnnounce"));
		if (focusStaysIn(document.querySelector(`section[data-discussion-id="${discussionId}"]`))) composerInput.current?.focus({ preventScroll: true });
	}, [projectId, taskId, announce, composerInput, t]);
	const retry = useCallback(async (discussionId: string, messageId: string) => {
		await api.request.retryHarnessDiscussion({ projectId, taskId, discussionId, messageId });
	}, [projectId, taskId]);
	const show = useCallback((discussionId: string) => {
		const discussion = list.current.find((each) => isThread(each, discussionId));
		if (!discussion) return;
		if (!discussion.anchor) return openTopic(taskId, discussion.id);
		void reveal(discussion.anchor).then((result) => {
			if (result !== "shown") return;
			// Its card scrolls into view by itself, which must not count as the reader reaching the end.
			hold(discussion.id);
			keepDiscussionOpen(taskId, discussion, true);
			setRevision((current) => current + 1);
			bring(discussion.id);
		}, () => {});
	}, [taskId, reveal, bring, hold]);

	// An answer is said out loud once, wherever its thread is; what was there when the chat opened is not news.
	const heard = useRef<Map<string, { answers: number; failed: boolean }> | null>(null);
	useEffect(() => {
		const before = heard.current;
		const now = new Map(discussions.map((each) => [each.id, { answers: each.messages.filter((message) => message.from === "agent").length, failed: each.messages.some(discussionNeedsRetry) }]));
		if (loaded) heard.current = now;
		if (!before) return;
		const news = discussions.flatMap((each) => {
			const was = before.get(each.id);
			const is = now.get(each.id);
			const quote = flat(each.anchor?.quote ?? topicName({ discussion: each, open: [], settled: [] }, t("topics.picture")));
			if ((is?.answers ?? 0) > (was?.answers ?? 0)) return [t("harness.discussionAnnounce", { quote })];
			return is?.failed && !was?.failed ? [t("harness.discussionFailedAnnounce", { quote })] : [];
		});
		if (news.length) announce(news.join(" "));
	}, [discussions, loaded, announce, t]);

	const layer = (
		<DiscussionLayer projectId={projectId} taskId={taskId} discussions={discussions} shown={shown} draft={writable && !arrivedId ? draft : null} writable={writable} scrollRef={scrollRef} textScale={textScale} offer={offer} focus={focus} revision={revision} onShown={settle} onOpen={open} onDraftClose={closeDraft} onDraftSend={sendDraft} onSend={send} onResolve={resolve} onRemove={remove} onRetry={retry} />
	);
	// Until the conversation is read, every thread counts as there.
	const has = useCallback((id: string) => !known || known.some((each) => isThread(each, id)), [known]);
	// A topic's part stays when the host no longer sends the topic: only an anchored thread can be gone.
	const standing = useCallback((parts: readonly HarnessDiscussionPart[]) => parts.filter((part) => !part.removed && (!part.entryId || has(part.id))), [has]);
	return { layer, start: writable ? start : undefined, sending, show, standing, has };
}

/** One line of the main conversation that leads to a thread. */
export function ThreadLine({ icon = "message-square-text", label, title, action, onShow }: { icon?: "message-square-text" | "text-discuss"; label: string; title: string; action: string; /** Absent where there is nowhere to go: no button. */ onShow?: () => void }) {
	return (
		<li className="flex min-h-6 min-w-0 max-w-full items-center gap-2 text-xs text-fg-3">
			<HarnessIcon name={icon} className="size-3.5 shrink-0 text-accent" />
			<span className="min-w-0 truncate" title={title}>{label}</span>
			{onShow && (
				<button type="button" onClick={onShow} className="relative shrink-0 rounded-md px-1.5 py-0.5 font-medium text-accent outline-none after:absolute after:-inset-2 after:content-[''] hover:bg-accent/10 hover:text-accent-emphasis" data-testid="harness-discussion-show">
					{action}
				</button>
			)}
		</li>
	);
}

/** Where a turn the user started from a discussion shows in the main conversation, when it did more than answer there. */
export function DiscussionTrace({ parts, entries, topics = false, has, onShow, ...time }: { parts: readonly HarnessDiscussionPart[]; entries?: string; at?: string | null; day?: boolean; /** The chat has a Topics panel to open a topic in. */ topics?: boolean; has: (discussionId: string) => boolean; onShow: (discussionId: string) => void }) {
	const t = useT();
	const threads = [...new Map(parts.map((part) => [part.id, part])).values()];
	return (
		<StreamRow {...time} entries={entries} glyph="you">
			<ul className="flex flex-col items-start gap-1" data-testid="harness-discussion-trace">
				{threads.map((part) => (
					<ThreadLine key={part.id} icon={part.entryId ? "text-discuss" : undefined} label={part.entryId ? t("harness.discussionTrace", { quote: flat(part.quote) }) : t("topics.trace", { name: flat(part.quote) || t("topics.picture") })} title={part.quote} action={t(part.entryId ? "harness.discussionShow" : "topics.openTopic")} onShow={part.entryId || (topics && has(part.id)) ? () => onShow(part.id) : undefined} />
				))}
			</ul>
		</StreamRow>
	);
}
