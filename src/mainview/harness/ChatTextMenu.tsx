import { type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { REVIEW_CHAT_EXCERPT_LIMIT } from "../../shared/review";
import { useLocale, useT } from "../i18n";
import { toast } from "../toast";
import { copyTextKeepingSelection } from "../utils/clipboard";
import { blockMarkdown, rangeMarkdown } from "./chat-text-markdown";
import { type ChatSelection, chatTextBlockAt, rangeQuoteText, readChatSelection, REPLY_ENTRY_ATTR, REPLY_QUOTE_ATTR } from "./reply-selection";
import { HarnessIcon } from "./HarnessIcon";
import { chatAutoCopyEnabled } from "./selection-autocopy";

const GAP = 6;
const EDGE = 8;
/** How long a selection must hold still, with no pointer down, before the menu shows (keyboard and touch selections). */
const SETTLE_MS = 200;
/** How long an item shows Copied before the menu closes. */
const DONE_MS = 650;

interface Box {
	top: number;
	left: number;
	width: number;
	height: number;
}

interface MenuState {
	/** One finished selection or one clicked block: what every action of this menu acts on, read when it opened. */
	key: string;
	excerpt: string;
	markdown: string;
	quotable: boolean;
	/** The selection itself, still on screen, or the block a right-click with nothing selected acts on. */
	origin: "selection" | "block";
	/** The text acted on: the selection, or everything in the block. */
	range: Range;
	/** The text is of a stored reply, where a discussion can hang on it. Until then the item says why it waits. */
	stored: boolean;
	block: Element | null;
	/** Content coordinates of the scroller: below = where the menu starts, above = where a flipped menu ends. */
	below: number;
	above: number;
	x: number;
	centred: boolean;
	highlight: Box | null;
	autoCopied: boolean;
	done: "copy" | "markdown" | null;
}

type Placement = Pick<MenuState, "below" | "above" | "x" | "centred" | "highlight">;

function selectionKey(range: Range, excerpt: string): string {
	return `${range.startOffset}:${range.endOffset}:${excerpt}`;
}

function inside(range: Range, x: number, y: number): boolean {
	const rects = typeof range.getClientRects === "function" ? Array.from(range.getClientRects()) : [];
	return rects.some((rect) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom);
}

function rangeRects(range: Range): { first: DOMRect; last: DOMRect } {
	const rects = typeof range.getClientRects === "function" ? range.getClientRects() : null;
	const whole = range.getBoundingClientRect();
	return { first: rects?.[0] ?? whole, last: rects?.[rects.length - 1] ?? whole };
}

function editable(target: EventTarget | null): boolean {
	return target instanceof HTMLElement && (target.isContentEditable || target.matches("input, textarea, select"));
}

/** A reply with some words marked, and where the answer about them comes: beside them, or at the end of the chat. */
function AnswerPlace({ beside, className }: { beside: boolean; className: string }) {
	return (
		<svg aria-hidden="true" viewBox="0 0 160 44" fill="none" strokeWidth="2.5" strokeLinecap="round" className={`h-11 w-full shrink-0 rounded bg-base/70 group-data-[compact]/menu:h-7 [@container(max-width:280px)]:h-8 [@container(max-width:280px)]:w-24 ${className}`}>
			<path className="stroke-fg-3/50" d={beside ? "M10 8h62M10 29h48M10 37h56" : "M10 6h62M68 14h10M10 21h58"} />
			<rect className="fill-accent/45" x="8" y={beside ? 14 : 10} width="54" height="8" rx="2" />
			{beside && <path className="stroke-accent" strokeWidth="1.5" d="M62 18h20" />}
			<rect className="fill-accent/20 stroke-accent" strokeWidth="1.25" {...(beside ? { x: 82, y: 6, width: 70, height: 32 } : { x: 6, y: 26, width: 148, height: 14 })} rx="4" />
			<path className="stroke-fg" d={beside ? "M90 14h34M90 22h52M90 30h42" : "M14 33h96"} />
		</svg>
	);
}

interface UseChatTextMenuOptions {
	taskId: string;
	scrollRef: RefObject<HTMLDivElement | null>;
	onComment: (excerpt: string) => void;
	/** Starts a discussion on the text; absent where none can be started. */
	onDiscuss?: (range: Range, excerpt: string) => void;
	/** A new discussion is still on its way: the item waits for it. */
	discussSending?: boolean;
}

const replyOf = (range: Range): Element | null => (range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement)?.closest(`[${REPLY_QUOTE_ATTR}]`) ?? null;
const inStoredReply = (range: Range): boolean => !!replyOf(range)?.hasAttribute(REPLY_ENTRY_ATTR);

/**
 * One menu for the conversation's text — Copy, Copy as Markdown, Discuss here, Write in chat — shown
 * when a selection in one message is finished and on a right-click. A right-click inside the
 * selection keeps it; anywhere else it acts on the clicked block and leaves nothing selected.
 * A finished selection made by the user is copied as plain text by itself unless that is off.
 */
export function useChatTextMenu({ taskId, scrollRef, onComment, onDiscuss, discussSending = false }: UseChatTextMenuOptions): { menu: ReactNode; isOpen: boolean; close: () => void } {
	const t = useT();
	const [locale] = useLocale();
	const [state, setState] = useState<MenuState | null>(null);
	const stateRef = useRef<MenuState | null>(null);
	stateRef.current = state;
	const menuRef = useRef<HTMLDivElement>(null);
	const pointerDown = useRef(false);
	/** The user, not code, is selecting in the conversation: a primary press in it, or Shift-arrows outside a field. */
	const userSelecting = useRef(false);
	const mouseSelection = useRef(false);
	const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
	/** The selection a right press found, before WebKit selects the clicked word on its own; null = no press, so a key opened the menu. */
	const press = useRef<{ selection: ChatSelection | null } | null>(null);
	/** One automatic copy per selection: a re-measure never writes it again, nor over an explicit copy. */
	const handledKey = useRef<string | null>(null);
	/** The selection whose automatic copy landed, so a menu reopened on it by right-click still says so. */
	const autoCopiedKey = useRef<string | null>(null);
	const focusBefore = useRef<HTMLElement | null>(null);
	const focusFirst = useRef(false);
	const [announcement, setAnnouncement] = useState("");
	const menuOpen = state !== null;
	useEffect(() => {
		if (!menuOpen) setAnnouncement("");
	}, [menuOpen]);

	const menuFocused = useCallback(() => !!menuRef.current && menuRef.current.contains(document.activeElement), []);

	const close = useCallback(() => {
		if (menuFocused()) focusBefore.current?.focus({ preventScroll: true });
		focusBefore.current = null;
		setState(null);
	}, [menuFocused]);

	const place = useCallback((rects: { first: DOMRect; last: DOMRect } | null, point: { x: number; y: number } | null, block: Element | null): Placement | null => {
		const scroller = scrollRef.current;
		if (!scroller) return null;
		const host = scroller.getBoundingClientRect();
		const toY = (y: number) => y - host.top + scroller.scrollTop;
		const toX = (x: number) => x - host.left + scroller.scrollLeft;
		const box = block?.getBoundingClientRect();
		const highlight = box ? { top: toY(box.top), left: toX(box.left), width: box.width, height: box.height } : null;
		if (point) return { below: toY(point.y), above: toY(point.y), x: toX(point.x), centred: false, highlight };
		if (!rects) return null;
		return { below: toY(rects.last.bottom) + GAP, above: toY(rects.first.top) - GAP, x: toX(rects.last.right), centred: true, highlight };
	}, [scrollRef]);

	const openFor = useCallback((selected: ChatSelection, point: { x: number; y: number } | null, focus: boolean) => {
		const placement = place(rangeRects(selected.range), point, null);
		if (!placement) return;
		const key = selectionKey(selected.range, selected.excerpt);
		const range = selected.range.cloneRange();
		focusFirst.current = focus;
		if (focus) focusBefore.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		setState({
			key,
			excerpt: selected.excerpt,
			markdown: rangeMarkdown(range),
			quotable: selected.quotable,
			stored: inStoredReply(range),
			origin: "selection",
			range,
			block: null,
			...placement,
			autoCopied: autoCopiedKey.current === key,
			done: null,
		});
		return key;
	}, [place]);

	/** A finished selection: the menu beside its end, and the plain text on the clipboard when the user made it. */
	const finishSelection = useCallback(() => {
		const selected = userSelecting.current ? readChatSelection(window.getSelection(), scrollRef.current) : null;
		if (!selected) {
			if (stateRef.current?.origin === "selection" && !menuFocused()) setState(null);
			return;
		}
		const key = openFor(selected, null, false);
		if (!key || !mouseSelection.current || !chatAutoCopyEnabled() || handledKey.current === key) return;
		handledKey.current = key;
		void copyTextKeepingSelection(selected.excerpt).then((ok) => {
			if (!ok) return;
			autoCopiedKey.current = key;
			setState((current) => (current?.key === key ? { ...current, autoCopied: true } : current));
		});
	}, [openFor, scrollRef, menuFocused]);

	useEffect(() => {
		const clearSettle = () => {
			if (settle.current) clearTimeout(settle.current);
			settle.current = null;
		};
		const inScroller = (target: EventTarget | null) => target instanceof Node && !!scrollRef.current?.contains(target);
		const onDown = (event: PointerEvent) => {
			if (stateRef.current && !menuRef.current?.contains(event.target as Node | null)) setState(null);
			press.current = null;
			if (event.button === 2 || event.ctrlKey) {
				press.current = { selection: readChatSelection(window.getSelection(), scrollRef.current) };
				return;
			}
			if (event.button !== 0 || menuRef.current?.contains(event.target as Node | null)) return;
			pointerDown.current = true;
			userSelecting.current = inScroller(event.target);
			mouseSelection.current = userSelecting.current && event.pointerType !== "touch";
		};
		const onUp = (event: PointerEvent) => {
			if (event.button !== 0 || !pointerDown.current) return;
			pointerDown.current = false;
			clearSettle();
			// After this event's default action, so a click that collapses the selection is seen collapsed.
			settle.current = setTimeout(finishSelection, 0);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Shift" || event.key === "Escape" || event.key === "ContextMenu" || menuRef.current?.contains(event.target as Node | null)) return;
			const extends_ = event.shiftKey && /^(Arrow|Home|End|Page)/.test(event.key);
			userSelecting.current = extends_ && !editable(event.target);
			mouseSelection.current = userSelecting.current;
		};
		const onChange = () => {
			const selection = window.getSelection();
			const current = stateRef.current;
			if (!selection || selection.isCollapsed) {
				clearSettle();
				if (current?.origin === "selection" && !menuFocused()) setState(null);
				return;
			}
			if (pointerDown.current || !userSelecting.current) return;
			clearSettle();
			settle.current = setTimeout(finishSelection, SETTLE_MS);
		};
		document.addEventListener("pointerdown", onDown, true);
		document.addEventListener("pointerup", onUp, true);
		document.addEventListener("keydown", onKey, true);
		document.addEventListener("selectionchange", onChange);
		return () => {
			clearSettle();
			document.removeEventListener("pointerdown", onDown, true);
			document.removeEventListener("pointerup", onUp, true);
			document.removeEventListener("keydown", onKey, true);
			document.removeEventListener("selectionchange", onChange);
		};
	}, [finishSelection, menuFocused, scrollRef]);

	// Right-click: on the selection it keeps the selection; elsewhere it acts on the clicked block. Shift keeps the native menu.
	// On the document, not the scroller: the scroller mounts after a loading state, and an effect bound to it would miss it.
	useEffect(() => {
		const onContextMenu = (event: MouseEvent) => {
			const pressed = press.current?.selection ?? null;
			const keyboard = press.current === null;
			press.current = null;
			const scroller = scrollRef.current;
			if (event.shiftKey || !scroller || !scroller.contains(event.target as Node | null)) return;
			if (keyboard) {
				const selected = readChatSelection(window.getSelection(), scroller);
				if (!selected) return;
				event.preventDefault();
				openFor(selected, null, true);
				return;
			}
			if (pressed && inside(pressed.range, event.clientX, event.clientY)) {
				event.preventDefault();
				const selection = window.getSelection();
				if (selection && (selection.rangeCount === 0 || selection.getRangeAt(0).toString() !== pressed.range.toString())) {
					selection.removeAllRanges();
					selection.addRange(pressed.range);
				}
				openFor(pressed, { x: event.clientX, y: event.clientY }, false);
				return;
			}
			const hit = chatTextBlockAt(event.target as Node | null, scroller);
			if (!hit) return;
			event.preventDefault();
			// WebKit selects the clicked word before this event: that selection is not the user's, and neither is an older one elsewhere.
			window.getSelection()?.removeAllRanges();
			const range = document.createRange();
			range.selectNodeContents(hit.block);
			const excerpt = rangeQuoteText(range);
			const placement = place(null, { x: event.clientX, y: event.clientY }, hit.block);
			if (!excerpt || !placement) return;
			focusFirst.current = false;
			setState({ key: `block:${excerpt}`, excerpt, markdown: blockMarkdown(hit.block), quotable: hit.quotable, stored: inStoredReply(range), origin: "block", range, block: hit.block, ...placement, autoCopied: false, done: null });
		};
		document.addEventListener("contextmenu", onContextMenu);
		return () => document.removeEventListener("contextmenu", onContextMenu);
	}, [scrollRef, openFor, place]);

	// Another conversation never inherits this one's menu.
	useEffect(() => {
		setState(null);
		handledKey.current = null;
		autoCopiedKey.current = null;
	}, [taskId]);

	// Text streamed above the target moves it: the menu and the block's tint follow.
	useEffect(() => {
		const content = scrollRef.current?.firstElementChild;
		if (!state || !content || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(() => {
			const current = stateRef.current;
			if (!current) return;
			if (current.block && !current.block.isConnected) return setState(null);
			if (current.origin === "selection" && current.centred) {
				const placement = place(rangeRects(current.range), null, null);
				if (placement) setState((latest) => (latest === current ? { ...latest, ...placement } : latest));
			} else if (current.block) {
				const placement = place(null, { x: 0, y: 0 }, current.block);
				if (placement) setState((latest) => (latest === current ? { ...latest, highlight: placement.highlight } : latest));
			}
		});
		observer.observe(content);
		return () => observer.disconnect();
	}, [state !== null, place, scrollRef]);

	// Opened on a message still being written: once it is stored, the open menu offers the discussion too. Its text is drawn
	// anew when it is finished; a menu whose words went with that acts on nothing on screen, so it closes.
	const waitsFor = state?.quotable && !state.stored ? state.range : null;
	useEffect(() => {
		const reply = waitsFor && replyOf(waitsFor);
		if (!reply) return;
		const observer = new MutationObserver(() => {
			const gone = waitsFor.collapsed || !waitsFor.startContainer.isConnected;
			if (gone || inStoredReply(waitsFor)) setState((latest) => (latest?.range !== waitsFor ? latest : gone ? null : { ...latest, stored: true }));
		});
		observer.observe(reply, { attributes: true, attributeFilter: [REPLY_ENTRY_ATTR], childList: true, subtree: true });
		return () => observer.disconnect();
	}, [waitsFor]);

	// Below the target when it fits in view, otherwise above it, and always inside the scroller's sides.
	useLayoutEffect(() => {
		const menu = menuRef.current;
		const scroller = scrollRef.current;
		if (!menu || !scroller || !state) return;
		const position = () => {
			const highest = scroller.scrollTop + EDGE;
			menu.style.maxHeight = `${scroller.clientHeight - EDGE * 2}px`;
			const bottom = scroller.scrollTop + scroller.clientHeight - EDGE;
			const below = bottom - state.below;
			const above = state.above - highest;
			// Shorten the illustrations before covering a selection, never the copy targets.
			menu.removeAttribute("data-compact");
			if (state.centred && state.quotable && menu.offsetHeight > Math.max(above, below)) menu.setAttribute("data-compact", "");
			const height = menu.offsetHeight;
			const width = menu.offsetWidth;
			const preferBelow = below >= height || (state.centred && below > above);
			const top = Math.max(highest, Math.min(preferBelow ? state.below : state.above - height, bottom - height));
			const wanted = state.centred ? state.x - width / 2 : state.x;
			const max = scroller.scrollLeft + scroller.clientWidth - width - EDGE;
			menu.style.top = `${top}px`;
			menu.style.left = `${Math.max(scroller.scrollLeft + EDGE, Math.min(wanted, max))}px`;
		};
		position();
		if (focusFirst.current) {
			focusFirst.current = false;
			menu.querySelector<HTMLElement>("[role=menuitem]:not([aria-disabled=true])")?.focus({ preventScroll: true });
		}
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(position);
		observer.observe(menu);
		return () => observer.disconnect();
	}, [state, scrollRef]);

	useEffect(() => {
		if (!state?.done) return;
		const timer = setTimeout(close, DONE_MS);
		return () => clearTimeout(timer);
	}, [state?.done, close]);

	const copy = (kind: "copy" | "markdown") => {
		const current = stateRef.current;
		if (!current || current.done) return;
		handledKey.current = current.key;
		void copyTextKeepingSelection(kind === "copy" ? current.excerpt : current.markdown).then((ok) => {
			if (ok) {
				setAnnouncement(kind === "copy" ? t("harness.copied") : t("harness.chatTextCopiedMarkdown"));
				setState((latest) => (latest?.key === current.key ? { ...latest, done: kind } : latest));
			} else {
				setAnnouncement(t("harness.copyFailed"));
				toast.error(t("harness.copyFailed"));
				close();
			}
		});
	};

	const tooLong = !!state && state.excerpt.length > REVIEW_CHAT_EXCERPT_LIMIT;
	const quote = (act: (range: Range, excerpt: string) => void) => {
		const current = stateRef.current;
		if (!current?.quotable || current.excerpt.length > REVIEW_CHAT_EXCERPT_LIMIT) return;
		handledKey.current = current.key;
		setState(null);
		focusBefore.current = null;
		window.getSelection()?.removeAllRanges();
		act(current.range, current.excerpt);
	};

	const discuss = () => {
		if (stateRef.current?.stored && !discussSending && onDiscuss) quote(onDiscuss);
	};

	const onMenuKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
		// The arrows reach a disabled item too: its reason is read out only there.
		const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? []);
		if (!items.length) return;
		const at = items.indexOf(document.activeElement as HTMLElement);
		const go = (index: number) => {
			event.preventDefault();
			items[(index + items.length) % items.length].focus();
		};
		if (event.key === "ArrowDown" || event.key === "ArrowRight") go(at + 1);
		else if (event.key === "ArrowUp" || event.key === "ArrowLeft") go(at < 0 ? items.length - 1 : at - 1);
		else if (event.key === "Home") go(0);
		else if (event.key === "End") go(items.length - 1);
		else if (event.key === "Tab") close();
	};

	const number = new Intl.NumberFormat(locale);
	const tileId = useId();
	const TOUCH = "max-sm:min-h-[44px] [@media(pointer:coarse)]:min-h-[44px]";
	const FOCUS = "outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent/60 motion-safe:active:scale-[0.98]";
	const copyTile = (kind: "copy" | "markdown") => {
		const plain = kind === "copy";
		const done = state?.done === kind;
		const autoCopied = plain && state?.autoCopied && !state.done;
		return (
			<button
				type="button"
				role="menuitem"
				tabIndex={plain ? 0 : -1}
				data-testid={plain ? "chat-text-copy" : "chat-text-copy-markdown"}
				aria-label={t(plain ? "harness.chatTextCopy" : "harness.chatTextCopyMarkdown")}
				aria-describedby={`${tileId}-${kind}-hint`}
				onClick={() => copy(kind)}
				className={`flex min-h-[50px] min-w-0 items-center gap-2.5 rounded-md bg-fg/[0.04] px-2.5 py-2 text-start hover:bg-accent/15 focus-visible:bg-accent/15 ${FOCUS}`}
			>
				<HarnessIcon name={done ? "check-check" : plain ? "clipboard" : "markdown"} className={`size-[26px] shrink-0 ${done ? "text-success" : "text-accent"}`} />
				<span className="flex min-w-0 flex-col [overflow-wrap:anywhere]">
					<span className={`text-[13px] font-semibold leading-4 ${done ? "text-success" : "text-fg"}`}>
						{done ? t("harness.copied") : t(plain ? "harness.chatTextCopy" : "harness.chatTextAsMarkdown")}
					</span>
					<span id={`${tileId}-${kind}-hint`} data-testid={autoCopied ? "chat-text-auto-copied" : undefined} className="text-micro text-fg-3 max-sm:text-[11px]">
						{autoCopied ? t("harness.chatTextAutoCopied") : t(plain ? "harness.chatTextPlainHint" : "harness.chatTextMarkdownHint")}
					</span>
				</span>
			</button>
		);
	};
	/** One way to talk about the text: a picture of where its answer comes, its name and the same in words. */
	const tile = (way: "discuss" | "comment", hint: string, off: boolean, act: () => void) => (
		<button
			type="button"
			role="menuitem"
			tabIndex={-1}
			data-testid={`chat-text-${way}`}
			aria-labelledby={`${tileId}-${way}`}
			aria-describedby={`${tileId}-${way}-hint ${tileId}-note`}
			aria-disabled={off || undefined}
			onClick={act}
			className={`flex min-w-0 flex-col gap-1.5 rounded-md bg-fg/[0.04] p-1.5 text-start [@container(max-width:280px)]:flex-row [@container(max-width:280px)]:items-center [@container(max-width:280px)]:gap-2.5 ${TOUCH} ${FOCUS} ${off ? "cursor-default" : "hover:bg-accent/15 focus-visible:bg-accent/15"}`}
		>
			<AnswerPlace beside={way === "discuss"} className={off ? "opacity-45" : ""} />
			<span className="flex min-w-0 flex-col px-1">
				<span id={`${tileId}-${way}`} className={`flex items-center gap-1.5 text-xs font-semibold max-sm:text-[13px] ${off ? "text-fg-3" : "text-fg"}`}>
					<HarnessIcon name={way === "discuss" ? "text-discuss" : "message-square-text"} className={`size-3.5 shrink-0 ${off ? "" : "text-accent"}`} />
					{t(way === "discuss" ? "harness.chatTextDiscuss" : "harness.chatTextComment")}
				</span>
				<span id={`${tileId}-${way}-hint`} data-testid={`chat-text-${way}-hint`} className="text-pretty text-micro text-fg-3 max-sm:text-[11px]">{hint}</span>
			</span>
		</button>
	);

	const menu = (
		<>
			{state?.highlight && (
				<div
					aria-hidden="true"
					data-testid="chat-text-target"
					className="pointer-events-none absolute z-[9] rounded-md bg-accent/10 ring-1 ring-accent/35"
					style={{ top: state.highlight.top - 2, left: state.highlight.left - 4, width: state.highlight.width + 8, height: state.highlight.height + 4 }}
				/>
			)}
			{state && (
				<div
					ref={menuRef}
					role="menu"
					aria-label={t("harness.chatTextMenu")}
					data-testid="chat-text-menu"
					data-origin={state.origin}
					// Keeps the selection: a press on an item would otherwise collapse it before the click.
					onMouseDown={(event) => event.preventDefault()}
					onKeyDown={onMenuKey}
					onBlur={(event) => {
						if (!menuRef.current?.contains(event.relatedTarget as Node | null) && state.origin === "selection" && window.getSelection()?.isCollapsed !== false) setState(null);
					}}
					// Measured here, then placed before it paints: past the edge, even unseen, it leaves scrollbars behind in WebKit.
					style={{ top: 0, left: 0 }}
					className="group/menu absolute z-10 flex w-[23.5rem] max-w-[calc(100%-16px)] flex-col gap-1 overflow-y-auto rounded-lg border border-edge glass-float p-1 shadow-lg [container-type:inline-size] max-sm:w-full"
				>
					<div role="presentation" className="grid grid-cols-2 gap-1 [@container(max-width:280px)]:grid-cols-1">
						{copyTile("copy")}
						{copyTile("markdown")}
					</div>
					{state.quotable && (
						<div role="presentation">
							<div role="presentation" className="grid auto-cols-fr grid-flow-col gap-1 [@container(max-width:280px)]:grid-flow-row">
								{onDiscuss && tile("discuss", t(discussSending ? "harness.chatTextDiscussSending" : state.stored ? "harness.chatTextDiscussHint" : "harness.chatTextDiscussWaits"), tooLong || !state.stored || discussSending, discuss)}
								{tile("comment", t("harness.chatTextCommentHint"), tooLong, () => quote((_range, excerpt) => onComment(excerpt)))}
							</div>
							<p id={`${tileId}-note`} data-testid="chat-text-note" className="text-pretty px-2 pb-0.5 pt-1 text-micro text-fg-3 max-sm:text-[11px]">
								{tooLong ? t("harness.replyCommentTooLong", { limit: number.format(REVIEW_CHAT_EXCERPT_LIMIT), length: number.format(state.excerpt.length) }) : t("harness.chatTextMemory")}
							</p>
						</div>
					)}
				</div>
			)}
			{/* Mounted with the menu only: the chat's own announcer stays the one region at rest. */}
			{state && <span className="sr-only" aria-live="polite" aria-atomic="true" data-testid="chat-text-announcement">{announcement}</span>}
		</>
	);

	return { menu, isOpen: state !== null, close };
}
