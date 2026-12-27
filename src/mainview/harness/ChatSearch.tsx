import { type KeyboardEvent, type MutableRefObject, type RefObject, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ChatHistoryNav } from "../../shared/harness-history";
import { type HarnessHistoryHit, MAX_HISTORY_QUERY_CHARS } from "../../shared/harness-history-search";
import Tooltip from "../components/Tooltip";
import { useEscapeClaim } from "../hooks/useEscapeClaim";
import { useLocale, useT } from "../i18n";
import { matchesShortcut } from "../keymap";
import { coversFound, useChatSearchHighlight } from "./chat-search-highlight";
import { HarnessIcon } from "./HarnessIcon";
import { isKeyInChat } from "./key-in-chat";
import { clockMinute } from "./StreamRow";
import { type ChatSearch, useChatSearch } from "./useChatSearch";

/** Opens the bar, with a query when one was typed after `/find`. */
export type OpenChatSearch = (query?: string) => void;

interface ChatSearchProps {
	projectId: string;
	taskId: string;
	/** The chat: ⌘F belongs to the search only while the reader is in it. */
	viewRef: RefObject<HTMLElement | null>;
	/** True while the page has focus after a click in the chat: text there takes none. */
	clickedInside: RefObject<boolean>;
	scrollRef: RefObject<HTMLElement | null>;
	/** Changes when the stored history does. */
	revision: string;
	nav: ChatHistoryNav;
	openRef: MutableRefObject<OpenChatSearch | null>;
}

const ROW_PX = 64;
const OVERSCAN = 4;
/** Before the first layout, and where there is none (tests). */
const LIST_PX = 320;
/** A quick answer shows no waiting state at all. */
const BUSY_MS = 250;

/**
 * Search over the whole saved chat, as a bar and a list floating over it (UX bible §10, find in content). Typing never
 * moves the transcript: only a picked message does, so closing the bar before that leaves the reader where they were.
 */
export function ChatSearch(props: ChatSearchProps) {
	const { viewRef, clickedInside, openRef } = props;
	const [open, setOpen] = useState<{ query: string; focus: number } | null>(null);
	const cameFrom = useRef<HTMLElement | null>(null);
	const show = useCallback<OpenChatSearch>((query) => {
		const focused = document.activeElement;
		setOpen((current) => {
			if (!current) cameFrom.current = focused instanceof HTMLElement && focused !== document.body ? focused : null;
			return { query: query ?? current?.query ?? "", focus: (current?.focus ?? 0) + 1 };
		});
	}, []);
	const close = useCallback(() => {
		setOpen(null);
		// Back to the message box or wherever ⌘F was pressed: focusing must not scroll the transcript.
		if (cameFrom.current?.isConnected) cameFrom.current.focus({ preventScroll: true });
	}, []);
	useEffect(() => {
		openRef.current = show;
		return () => {
			openRef.current = null;
		};
	}, [openRef, show]);
	const isOpen = open !== null;
	useEffect(() => {
		// Heard before the page's own listeners: the task sidebar takes the same key for its search from anywhere.
		const onFind = (e: globalThis.KeyboardEvent) => {
			if (!matchesShortcut(e, "harness-chat-search") || !isKeyInChat(e, viewRef.current, clickedInside.current)) return;
			if (!viewRef.current?.contains(e.target as Node) && document.querySelector('[aria-modal="true"]')) return;
			e.preventDefault();
			e.stopPropagation();
			show();
		};
		window.addEventListener("keydown", onFind, { capture: true });
		return () => window.removeEventListener("keydown", onFind, { capture: true });
	}, [viewRef, clickedInside, show]);
	useEffect(() => {
		if (!isOpen) return;
		const onKey = (e: globalThis.KeyboardEvent) => {
			if (e.key !== "Escape" || e.isComposing || !isKeyInChat(e, viewRef.current, clickedInside.current)) return;
			e.preventDefault();
			e.stopPropagation();
			close();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [viewRef, clickedInside, close, isOpen]);
	return open && <ChatSearchPanel {...props} initialQuery={open.query} focus={open.focus} onClose={close} />;
}

interface PanelProps extends ChatSearchProps {
	initialQuery: string;
	/** Changes when the shortcut is pressed again: the query takes focus, selected. */
	focus: number;
	onClose: () => void;
}

const BAR_BUTTON = "grid size-7 shrink-0 place-items-center rounded-md text-fg-3 transition-colors hover:bg-elevated-hover hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:pointer-events-none disabled:opacity-40 [@media(pointer:coarse)]:size-11";

function ChatSearchPanel({ projectId, taskId, scrollRef, revision, nav, initialQuery, focus, onClose }: PanelProps) {
	const t = useT();
	const listId = useId();
	const inputRef = useRef<HTMLInputElement>(null);
	const [query, setQuery] = useState(initialQuery);
	const search = useChatSearch({ projectId, taskId, query, revision, nav });
	const { found, selected, step, problem } = search;
	useEscapeClaim();
	useChatSearchHighlight(scrollRef, found?.query ?? "", search.shownEntryId);
	const panelRef = useRef<HTMLElement>(null);
	const [atBottom, setAtBottom] = useState(false);
	// The chat's first message cannot scroll out from under the panel, nor its last: the panel steps aside instead.
	useLayoutEffect(() => {
		const root = scrollRef.current;
		if (panelRef.current && root && found && search.shownEntryId && coversFound(panelRef.current, root, found.query, search.shownEntryId)) setAtBottom((bottom) => !bottom);
	}, [search.jumps]);
	useEffect(() => setQuery(initialQuery), [initialQuery, focus]);
	useEffect(() => {
		inputRef.current?.focus({ preventScroll: true });
		inputRef.current?.select();
	}, [focus]);

	const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.nativeEvent.isComposing) return;
		const { key, shiftKey, metaKey, ctrlKey, altKey } = event;
		if (metaKey || ctrlKey || altKey) return;
		if (key === "Enter") step(shiftKey ? 1 : -1);
		else if (key === "Escape") onClose();
		else if (key === "ArrowUp" && !shiftKey) step(-1);
		else if (key === "ArrowDown" && !shiftKey) step(1);
		else return;
		event.preventDefault();
		event.stopPropagation();
	};

	const total = found?.total ?? 0;
	const listed = found !== null && total > 0;
	return (
		<search
			ref={panelRef}
			data-side={atBottom ? "bottom" : "top"}
			className="absolute end-2 z-30 data-[side=bottom]:bottom-12 data-[side=top]:top-2 flex max-h-[45%] w-[26rem] max-w-[calc(100%-1rem)] flex-col overflow-hidden rounded-lg glass-float shadow-[0_0_0_1px_rgb(var(--border-default)/0.7),0_8px_24px_-6px_rgb(0_0_0/0.35)] has-[input:focus-visible]:shadow-[0_0_0_1.5px_rgb(var(--accent)),0_8px_24px_-6px_rgb(0_0_0/0.35)]"
			aria-label={t("chatSearch.label")}
			data-testid="chat-search"
		>
			<div className="flex shrink-0 items-center gap-1 py-1 ps-2.5 pe-1">
				<HarnessIcon name="search" className="size-3.5 shrink-0 text-fg-muted" />
				<input
					ref={inputRef}
					type="text"
					role="combobox"
					value={query}
					maxLength={MAX_HISTORY_QUERY_CHARS}
					onChange={(event) => setQuery(event.target.value)}
					onKeyDown={onKeyDown}
					placeholder={t("chatSearch.placeholder")}
					aria-label={t("chatSearch.placeholder")}
					aria-expanded={listed}
					aria-controls={listed ? listId : undefined}
					aria-autocomplete="list"
					aria-activedescendant={listed && selected !== null ? `${listId}-${selected}` : undefined}
					spellCheck={false}
					autoComplete="off"
					autoCorrect="off"
					autoCapitalize="off"
					className="h-7 min-w-0 flex-1 bg-transparent px-1 text-sm text-fg outline-none focus-visible:outline-none placeholder:text-fg-muted [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:text-base"
				/>
				<SearchCount search={search} />
				<Tooltip content={t("chatSearch.older")} placement="bottom">
					<button type="button" onClick={() => step(-1)} disabled={!listed} aria-label={t("chatSearch.older")} className={BAR_BUTTON}>
						<HarnessIcon name="chevron-right" className="size-4 -rotate-90" />
					</button>
				</Tooltip>
				<Tooltip content={t("chatSearch.newer")} placement="bottom">
					<button type="button" onClick={() => step(1)} disabled={!listed} aria-label={t("chatSearch.newer")} className={BAR_BUTTON}>
						<HarnessIcon name="chevron-right" className="size-4 rotate-90" />
					</button>
				</Tooltip>
				<Tooltip content={t("chatSearch.close")} placement="bottom">
					<button type="button" onClick={onClose} aria-label={t("chatSearch.close")} className={BAR_BUTTON} data-testid="chat-search-close">
						<HarnessIcon name="x" className="size-4" />
					</button>
				</Tooltip>
			</div>
			{problem && (
				<p role="alert" className="flex shrink-0 items-center gap-2 border-t border-edge/50 px-3 py-1.5 text-xs text-danger-strong">
					<span className="min-w-0 flex-1 text-pretty">{t(problem === "gone" ? "chatSearch.gone" : problem === "reveal" ? "chatSearch.revealFailed" : "chatSearch.failed")}</span>
					{problem !== "gone" && (
						<button type="button" onClick={search.retry} className="shrink-0 rounded px-1.5 py-0.5 font-medium text-fg-2 underline-offset-2 hover:text-fg hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent [@media(pointer:coarse)]:min-h-11">
							{t("chatSearch.retry")}
						</button>
					)}
				</p>
			)}
			{listed && <SearchHits key={found.query} id={listId} search={search} total={total} />}
			{found && total === 0 && !problem && <p className="shrink-0 border-t border-edge/50 px-3 py-2 text-xs text-fg-3 text-pretty">{t("chatSearch.noneHint")}</p>}
		</search>
	);
}

function SearchCount({ search: { found, busy, selected } }: { search: ChatSearch }) {
	const t = useT();
	const [slow, setSlow] = useState(false);
	useEffect(() => {
		if (!busy) return setSlow(false);
		const timer = setTimeout(() => setSlow(true), BUSY_MS);
		return () => clearTimeout(timer);
	}, [busy]);
	const text = slow ? t("chatSearch.searching") : !found ? "" : found.total === 0 ? t("chatSearch.none") : selected === null ? t.plural("chatSearch.messages", found.total) : `${selected + 1}/${found.total}`;
	return (
		<span role="status" className={`shrink-0 whitespace-nowrap text-xs tabular-nums ${found?.total === 0 && !slow ? "text-danger-strong" : "text-fg-3"}`} data-testid="chat-search-count">
			{text}
		</span>
	);
}

/** Every hit in the chat's own order, the newest at the bottom; only the rows in view are in the page. */
function SearchHits({ id, search, total }: { id: string; search: ChatSearch; total: number }) {
	const t = useT();
	const { found, selected, pick, want } = search;
	const ref = useRef<HTMLDivElement>(null);
	const [view, setView] = useState({ top: Math.max(0, total * ROW_PX - LIST_PX), height: LIST_PX });
	const atEnd = useRef(true);
	const measure = useCallback(() => {
		const el = ref.current;
		if (!el || !el.clientHeight) return;
		atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < ROW_PX / 2;
		setView({ top: el.scrollTop, height: el.clientHeight });
	}, []);
	// The list opens on the newest hits, and stays on them as new ones arrive.
	useLayoutEffect(() => {
		const el = ref.current;
		if (el && atEnd.current && selected === null) el.scrollTop = el.scrollHeight;
		measure();
	}, [total, selected, measure]);
	useLayoutEffect(() => {
		const el = ref.current;
		if (!el || selected === null) return;
		const top = selected * ROW_PX;
		const height = el.clientHeight || LIST_PX;
		if (top < el.scrollTop) el.scrollTop = top;
		else if (top + ROW_PX > el.scrollTop + height) el.scrollTop = top + ROW_PX - height;
		measure();
	}, [selected, measure]);
	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		return () => observer.disconnect();
	}, [measure]);
	const first = Math.max(0, Math.floor(view.top / ROW_PX) - OVERSCAN);
	const last = Math.min(total - 1, Math.ceil((view.top + view.height) / ROW_PX) + OVERSCAN);
	useEffect(() => want(first, last), [want, first, last, found]);
	return (
		// The query keeps focus and moves the pick; the list itself is not a tab stop.
		<div ref={ref} id={id} role="listbox" tabIndex={-1} aria-label={t("chatSearch.results")} onScroll={measure} className="min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-edge/50" data-testid="chat-search-hits">
			<div className="relative" style={{ height: total * ROW_PX }} role="presentation">
				{Array.from({ length: Math.max(0, last - first + 1) }, (_, index) => first + index).map((rank) => (
					<div
						key={rank}
						id={`${id}-${rank}`}
						role="option"
						aria-selected={rank === selected}
						aria-setsize={total}
						aria-posinset={rank + 1}
						// Focus stays in the query, so ↑ and ↓ go on from the row clicked.
						onMouseDown={(event) => event.preventDefault()}
						onClick={() => pick(rank)}
						className={`absolute inset-x-1 flex cursor-pointer flex-col justify-center gap-0.5 rounded-md px-2 ${rank === selected ? "bg-accent/15" : "hover:bg-elevated-hover"}`}
						style={{ top: rank * ROW_PX, height: ROW_PX }}
						data-testid="chat-search-hit"
					>
						<Hit hit={found?.hits.get(rank)} />
					</div>
				))}
			</div>
		</div>
	);
}

const SPEAKER = { you: "harness.you", agent: "harness.agent", traffic: "harness.peerAgent" } as const;

function Hit({ hit }: { hit: HarnessHistoryHit | undefined }) {
	const t = useT();
	const [locale] = useLocale();
	if (!hit) return <span className="h-3 w-3/5 rounded bg-fg/10" aria-label={t("chatSearch.searching")} />;
	const time = clockMinute(hit.at, locale);
	const day = time && new Date(time.iso).toDateString() !== new Date().toDateString() ? new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(new Date(time.iso)) : null;
	return (
		<>
			<span className="flex min-w-0 items-center gap-1.5 text-micro text-fg-3">
				<span className="min-w-0 truncate font-medium text-fg-2">
					{t(SPEAKER[hit.speaker])}
					{hit.from && ` · ${hit.from}`}
				</span>
				{hit.pasted && <span className="shrink-0">· {t("chatSearch.pasted")}</span>}
				{hit.matches > 1 && <span className="shrink-0 tabular-nums">· {t.plural("chatSearch.matches", hit.matches)}</span>}
				{time && (
					<time dateTime={time.iso} title={time.full} className="ms-auto shrink-0 whitespace-nowrap tabular-nums">
						{day ? `${day}, ${time.minute}` : time.minute}
					</time>
				)}
			</span>
			<span className="line-clamp-2 break-words text-xs leading-4 text-fg-2" dir="auto">
				{hit.before}
				<mark className="harness-search-mark">{hit.match}</mark>
				{hit.after}
			</span>
		</>
	);
}
