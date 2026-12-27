import { type KeyboardEvent, memo, type ReactNode, type RefObject, type WheelEvent, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { type HarnessDiscussion, type HarnessDiscussionAnchor, type HarnessDiscussionMessage, discussionNeedsRetry, discussionWaits, MAX_DISCUSSION_TEXT_CHARS } from "../../shared/harness-discussions";
import { confirm } from "../confirm";
import { type TranslationKey, useLocale, useT } from "../i18n";
import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { HarnessReplyMarkdown } from "../components/pr-review/markdown";
import { HarnessIcon } from "./HarnessIcon";
import { isTouchPrimary } from "../utils/platform";
import { useChatTextScale } from "./chat-text-size";
import { cardBusy, claimMemoryNote, discussionUnread, hasMemoryNote, replyDraftOf, setCardBusy, subscribeDrafts } from "./discussion-store";
import { useDiscussionPreviews } from "./discussion-preview-store";
import { failureText } from "./provider-failure";
import { clockMinute, SpeakerBadge } from "./StreamRow";
import { useReadWhenSeen } from "./useReadWhenSeen";
import { UserText } from "./UserText";

const PRESS = "transition-[background-color,color,scale] duration-150 motion-safe:active:scale-[0.96]";
/** 40px on a desk, 44px to the finger. */
const TARGET = "min-h-8 max-sm:min-h-[44px] [@media(pointer:coarse)]:min-h-[44px]";
const ICON_BUTTON = `relative grid size-7 shrink-0 place-items-center rounded-md text-fg-3 hover:bg-fg/10 hover:text-fg after:absolute after:-inset-1.5 after:content-[''] [@media(pointer:coarse)]:after:-inset-2 ${PRESS}`;
const TEXT_BUTTON = `inline-flex items-center gap-1.5 rounded-md px-2.5 text-xs font-medium ${TARGET} ${PRESS}`;

const STATE_KEY: Record<NonNullable<HarnessDiscussionMessage["state"]>, TranslationKey> = {
	sending: "harness.discussionSending",
	approval: "harness.discussionApproval",
	answering: "harness.discussionAnswering",
	stopped: "harness.discussionStopped",
	failed: "harness.discussionFailed",
	silent: "harness.discussionSilent",
};

/** The frame every discussion shares: the quoted words on top, then what was said about them. */
export function DiscussionFrame({ cardRef, quote, name, resolved = false, active, onFold, onCancel, onActive, children, testId, id }: { cardRef: (node: HTMLElement | null) => void; quote: string; name: string; resolved?: boolean; active: boolean; /** Absent on one not sent yet: it is cancelled, not folded. */ onFold?: () => void; onCancel?: () => void; onActive: () => void; children: ReactNode; testId: string; id?: string }) {
	const t = useT();
	// Becoming active may move the cards: on a press it waits for the click, or the button would slide away from under it.
	const pressed = useRef(false);
	return (
		<section ref={cardRef} tabIndex={-1} aria-label={name} data-testid={testId} data-discussion-id={id} data-active={active || undefined} data-resolved={resolved || undefined} onPointerDown={() => { pressed.current = true; }} onPointerUp={() => setTimeout(() => { pressed.current = false; })} onPointerCancel={() => { pressed.current = false; }} onPointerLeave={() => { pressed.current = false; }} onClick={onActive} onFocus={() => !pressed.current && onActive()} className="harness-discussion pointer-events-auto flex flex-col rounded-xl bg-overlay text-fg outline-none">
			<header className="harness-discussion-head flex min-h-11 shrink-0 items-center gap-2 border-b border-edge px-3">
				<HarnessIcon name={resolved ? "circle-check" : "text-discuss"} className={`size-4 shrink-0 ${resolved ? "text-success" : "text-accent"}`} />
				<h3 className={`min-w-0 flex-1 truncate font-mono text-xs ${resolved ? "text-fg-3" : "text-accent-emphasis"}`} title={quote}>{t("harness.discussionQuote", { quote: quote.replace(/\s+/g, " ") })}</h3>
				{onFold && (
					<button type="button" onClick={onFold} aria-label={t("harness.discussionFold")} title={t("harness.discussionFold")} className={ICON_BUTTON} data-testid="harness-discussion-fold">
						<HarnessIcon name="chevron-up" className="size-4" />
					</button>
				)}
				{onCancel && (
					<button type="button" onClick={onCancel} aria-label={t("harness.discussionCancel")} title={t("harness.discussionCancel")} className={ICON_BUTTON} data-testid="harness-discussion-cancel">
						<HarnessIcon name="x" className="size-4" />
					</button>
				)}
			</header>
			{children}
		</section>
	);
}

/** Where the user's message is, and "Ask again" once its turn ended without an answer. */
export function DiscussionMessageState({ message, busy, onRetry, className = "mt-1.5" }: { message: HarnessDiscussionMessage; busy: boolean; onRetry: () => void; /** The box, where the caller's flow already spaces it. */ className?: string }) {
	const t = useT();
	if (!message.state) return null;
	const waits = discussionWaits(message);
	return (
		<div className={`flex flex-wrap items-center gap-x-2 text-xs ${className}`} data-testid="harness-discussion-state" data-state={message.state}>
			<p className={`flex min-w-0 items-center gap-1.5 [overflow-wrap:anywhere] ${waits ? "text-fg-3" : "text-warning-strong"}`}>
				{waits ? <span aria-hidden className="harness-discussion-pulse size-1.5 shrink-0 rounded-full bg-accent" /> : <HarnessIcon name="triangle-alert" className="size-3.5 shrink-0" />}
				<span>{message.error ? t("harness.discussionFailedWhy", { error: failureText(t, message) ?? message.error }) : t(STATE_KEY[message.state])}</span>
			</p>
			{discussionNeedsRetry(message) && (
				<button type="button" disabled={busy} onClick={onRetry} className={`${TEXT_BUTTON} -ms-2.5 text-accent hover:bg-accent/10 hover:text-accent-emphasis disabled:text-fg-muted`} data-testid="harness-discussion-retry">
					<HarnessIcon name="refresh-cw" className="size-3.5" />
					{t("harness.discussionAskAgain")}
				</button>
			)}
		</div>
	);
}

/** `writing`: the agent still writes it, and no answer is there yet. The row stays the same one when it becomes the answer. */
const Message = memo(function Message({ id, at, from, text, state, writing = false, projectId, taskId, last, onRetry, busy, itemRef }: { itemRef?: RefObject<HTMLLIElement | null>; id: string; at: string; from: HarnessDiscussionMessage["from"]; text: string; /** The message, while something is said of where it is. */ state?: HarnessDiscussionMessage; writing?: boolean; projectId: string; taskId: string; last: boolean; onRetry: (messageId: string) => void; busy: boolean }) {
	const t = useT();
	const [locale] = useLocale();
	const time = writing ? null : clockMinute(at, locale);
	const mine = from === "user";
	return (
		<li ref={itemRef} className="harness-discussion-message relative grid shrink-0 grid-cols-[1.5rem_minmax(0,1fr)] gap-x-2.5" data-last={last || undefined} data-from={from} aria-busy={writing || undefined} data-testid={writing ? "harness-discussion-writing" : "harness-discussion-message"}>
			<SpeakerBadge kind={mine ? "you" : "agent"} />
			<div className="min-w-0">
				{/* In a long answer it stays in sight: what is still being written must not look finished. */}
				<p className={`text-xs leading-5 ${writing ? "sticky -top-3 z-[1] bg-overlay" : ""}`}>
					<span className="font-semibold text-fg">{t(mine ? "harness.you" : "harness.agent")}</span>
					{time && <time dateTime={time.iso} title={time.full} className="ms-1.5 tabular-nums text-fg-3">{time.minute}</time>}
					{writing && (
						<span className="ms-2 text-fg-3">
							<span aria-hidden className="harness-discussion-pulse me-1.5 inline-block size-1.5 rounded-full bg-accent align-middle" />
							{t("harness.discussionWriting")}
						</span>
					)}
				</p>
				{mine ? (
					<UserText text={text} contextProjectId={projectId} taskId={harnessOwnerTaskId(taskId)} className="whitespace-pre-wrap font-mono text-sm-plus text-fg [overflow-wrap:anywhere]" />
				) : (
					<HarnessReplyMarkdown body={text} projectId={projectId} taskId={taskId} streaming={writing} compact="answer" />
				)}
				{state && <DiscussionMessageState message={state} busy={busy} onRetry={() => onRetry(id)} />}
			</div>
		</li>
	);
});

/** A list this close to its end follows it. */
const AT_END_PX = 2;
/** How long an accepted answer keeps the height it was written at: it is drawn once more, whole. */
const FLOOR_MS = 500;

/** Keeps a thread's list at its newest words until the reader scrolls up in it, and again once they are back at the end. */
function useListEnd(list: RefObject<HTMLOListElement | null>, own: number, content: string, writing: boolean) {
	const [scrolls, setScrolls] = useState(false);
	const following = useRef(true);
	const top = useRef(0);
	/**
	 * The row being written never gets lower. WebKit lays new Markdown out empty for a moment and cuts `scrollTop` to
	 * that shorter list (`transcript-scroll-floor` decision), which would look like the reader scrolling up.
	 */
	const floor = useRef<{ row: HTMLElement; width: number } | null>(null);
	const lift = useCallback(() => {
		if (floor.current) floor.current.row.style.minHeight = "";
		floor.current = null;
	}, []);
	const settle = useCallback(() => {
		const node = list.current;
		if (!node) return;
		const row = node.lastElementChild as HTMLElement | null;
		if (floor.current && (floor.current.row !== row || floor.current.width !== row.clientWidth)) lift();
		if (row && (writing || floor.current)) {
			floor.current ??= { row, width: row.clientWidth };
			row.style.minHeight = `${row.getBoundingClientRect().height}px`;
		}
		setScrolls(node.scrollHeight > node.clientHeight + 1);
		if (following.current) node.scrollTop = node.scrollHeight;
		top.current = node.scrollTop;
	}, [list, writing, lift]);
	useEffect(() => {
		if (writing) return;
		const timer = setTimeout(lift, FLOOR_MS);
		return () => clearTimeout(timer);
	}, [writing, lift]);
	const settleNow = useRef(settle);
	settleNow.current = settle;
	// What the user just sent is shown wherever they were.
	useLayoutEffect(() => {
		following.current = true;
		settleNow.current();
	}, [own]);
	useLayoutEffect(() => {
		settle();
		// Markdown lands after its text did, and grows a row on its own; a growing field shrinks the list.
		const node = list.current;
		if (!node || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(settle);
		observer.observe(node);
		for (const row of node.children) observer.observe(row);
		return () => observer.disconnect();
	}, [content, settle, list]);
	/** The reader's line, counted from the end, while earlier messages are added above it. */
	const kept = useRef<number | null>(null);
	const keepPlace = useCallback(() => {
		const node = list.current;
		if (!node) return;
		kept.current = node.scrollHeight - node.scrollTop;
	}, [list]);
	useLayoutEffect(() => {
		const node = list.current;
		if (!node || kept.current === null) return;
		node.scrollTop = node.scrollHeight - kept.current;
		top.current = node.scrollTop;
		following.current = node.scrollHeight - node.scrollTop - node.clientHeight <= AT_END_PX;
		kept.current = null;
	});
	const onScroll = useCallback(() => {
		const node = list.current;
		if (!node) return;
		if (node.scrollHeight - node.scrollTop - node.clientHeight <= AT_END_PX) following.current = true;
		else if (node.scrollTop < top.current) following.current = false;
		top.current = node.scrollTop;
	}, [list]);
	// Pulling the list up lets go at once: a piece landing before the first scroll event would undo it.
	const letGo = useCallback(() => {
		if ((list.current?.scrollTop ?? 0) > 0) following.current = false;
	}, [list]);
	const onWheel = useCallback((event: WheelEvent) => void (event.deltaY < 0 && letGo()), [letGo]);
	return { scrolls, keepPlace, handlers: { onScroll, onWheel, onTouchMove: letGo, onTouchEnd: onScroll } };
}

/** The field a discussion is written in: Enter sends where there is a keyboard, and what was typed stays after a failure. */
export function DiscussionForm({ text, sending = false, onChange, onSend, onCancel, onGrow, fieldRef, placeholder }: { text: string; /** A send of these words is under way, maybe one that an earlier form of this thread began. */ sending?: boolean; onChange: (text: string) => void; onSend: (text: string) => Promise<void>; onCancel?: () => void; /** The field got taller while being typed in. */ onGrow: () => void; fieldRef: RefObject<HTMLTextAreaElement | null>; placeholder: string }) {
	const t = useT();
	const [busy, setBusy] = useState(false);
	const inFlight = useRef(false);
	const locked = busy || sending;
	const [error, setError] = useState<string | null>(null);
	const errorId = useId();
	const box = useRef<HTMLDivElement>(null);
	const fittedWidth = useRef(0);
	const frame = useRef(0);
	const grew = useRef(onGrow);
	grew.current = onGrow;
	const textScale = useChatTextScale();
	const fit = useCallback(() => {
		const node = fieldRef.current;
		const wrap = box.current;
		if (!node || !wrap) return;
		const before = node.offsetHeight;
		// The box keeps its height meanwhile, or the message list would grow and lose its scroll position.
		wrap.style.height = `${wrap.offsetHeight}px`;
		// A scrollbar at the temporary height would wrap a line more and leave an empty row.
		node.style.overflowY = "hidden";
		node.style.height = "auto";
		const height = node.scrollHeight;
		node.style.overflowY = "";
		if (height) node.style.height = `${height}px`;
		wrap.style.height = "";
		fittedWidth.current = node.clientWidth;
		if (node.offsetHeight <= before || document.activeElement !== node) return;
		cancelAnimationFrame(frame.current);
		frame.current = requestAnimationFrame(() => grew.current());
	}, [fieldRef]);
	useLayoutEffect(fit, [text, textScale, fit]);
	useEffect(() => () => cancelAnimationFrame(frame.current), []);
	// The card is laid out narrow and widened afterwards: the words wrap anew.
	useEffect(() => {
		const node = fieldRef.current;
		if (!node || typeof ResizeObserver === "undefined") return;
		let refit = 0;
		// A frame later: a field resized inside its own observer reports a ResizeObserver loop.
		const watch = new ResizeObserver(() => {
			if (node.clientWidth === fittedWidth.current) return;
			cancelAnimationFrame(refit);
			refit = requestAnimationFrame(fit);
		});
		watch.observe(node);
		return () => {
			watch.disconnect();
			cancelAnimationFrame(refit);
		};
	}, [fieldRef, fit]);
	const send = async () => {
		const own = text.trim();
		if (!own || sending || inFlight.current) return;
		inFlight.current = true;
		setBusy(true);
		setError(null);
		try {
			await onSend(own);
			// Not when the user went elsewhere meanwhile.
			const at = document.activeElement;
			if (!isTouchPrimary() && (!at || at === document.body || box.current?.contains(at))) fieldRef.current?.focus({ preventScroll: true });
		} catch (cause) {
			setError(t("harness.sendFailed", { error: String((cause as Error)?.message ?? cause) }));
		} finally {
			inFlight.current = false;
			setBusy(false);
		}
	};
	const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.nativeEvent.isComposing) return;
		if (event.key === "Enter" && ((event.metaKey || event.ctrlKey) || (!isTouchPrimary() && !event.shiftKey && !event.altKey))) {
			event.preventDefault();
			void send();
		} else if (event.key === "Escape") {
			// Words the user typed are never thrown away by a key.
			event.preventDefault();
			event.stopPropagation();
			if (!text.trim() && onCancel) return onCancel();
			fieldRef.current?.closest("section")?.focus({ preventScroll: true });
		}
	};
	return (
		<div className="shrink-0 px-3 pb-3 pt-1">
			<div ref={box} className="relative rounded-lg bg-base ring-1 ring-edge focus-within:ring-2 focus-within:ring-accent">
				<textarea
					ref={fieldRef}
					rows={1}
					value={text}
					maxLength={MAX_DISCUSSION_TEXT_CHARS}
					readOnly={locked}
					aria-label={t("harness.discussionField")}
					aria-describedby={error ? errorId : undefined}
					placeholder={placeholder}
					onChange={(event) => onChange(event.target.value)}
					onKeyDown={onKeyDown}
					className="harness-discussion-field block w-full resize-none border-0 bg-transparent py-2.5 pe-[max(3.5rem,56px)] ps-3 font-mono text-sm-plus text-fg !outline-none placeholder:text-fg-3"
					data-own-size=""
					data-testid="harness-discussion-field"
				/>
				<button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => {
					if (!isTouchPrimary()) fieldRef.current?.focus({ preventScroll: true });
					void send();
				}} aria-disabled={locked || !text.trim()} aria-busy={locked} aria-label={t("harness.discussionSend")} title={t("harness.discussionSend")} className={`absolute bottom-1 end-3 grid size-8 place-items-center rounded-full bg-accent-fill text-white hover:bg-accent-fill-hover aria-disabled:cursor-default aria-disabled:opacity-45 after:absolute after:-inset-y-1 after:-start-1 after:end-0 after:content-[''] [@media(pointer:coarse)]:after:bottom-auto [@media(pointer:coarse)]:after:top-1/2 [@media(pointer:coarse)]:after:-translate-y-1/2 [@media(pointer:coarse)]:after:start-auto [@media(pointer:coarse)]:after:size-[44px] ${PRESS}`} data-testid="harness-discussion-send">
					<HarnessIcon name="send-horizontal" className="size-4" />
				</button>
			</div>
			{error && <p id={errorId} role="alert" className="mt-1.5 text-xs text-danger-strong [overflow-wrap:anywhere]">{error}</p>}
		</div>
	);
}

interface DiscussionCardProps {
	cardRef: (node: HTMLElement | null) => void;
	discussion: HarnessDiscussion & { anchor: HarnessDiscussionAnchor };
	projectId: string;
	taskId: string;
	active: boolean;
	/** False where nothing is sent from: a hibernated task, a chat of a newer dev3. */
	writable: boolean;
	/** The quoted text is no longer in the reply on screen. */
	lost: boolean;
	onDraft: (text: string) => void;
	onActive: () => void;
	onFold: () => void;
	onSend: (text: string) => Promise<void>;
	onResolve: (resolved: boolean) => Promise<void>;
	onRemove: () => Promise<void>;
	onRetry: (messageId: string) => Promise<void>;
	onGrow: () => void;
}

const ANSWERS_SHOWN = 3;

/** Where a thread's card opens: the last three answers with the questions before them, and everything still unanswered. */
function historyStart(messages: readonly HarnessDiscussionMessage[]): number {
	const answers = messages.flatMap((message, index) => (message.from === "agent" ? [index] : []));
	if (answers.length <= ANSWERS_SHOWN) return 0;
	let start = answers[answers.length - ANSWERS_SHOWN];
	while (start > 0 && messages[start].from !== "user") start--;
	while (start > 0 && messages[start - 1].from === "user") start--;
	const unsettled = messages.findIndex((message) => message.state);
	return unsettled < 0 ? start : Math.min(start, unsettled);
}

/** One thread: its latest messages and the earlier ones on demand, where the newest one is, a follow-up, Resolve, and the removal that cannot be undone. */
export function DiscussionCard({ cardRef, discussion, projectId, taskId, active, writable, lost, onDraft, onActive, onFold, onSend, onResolve, onRemove, onRetry, onGrow }: DiscussionCardProps) {
	const t = useT();
	const text = useSyncExternalStore(subscribeDrafts, () => replyDraftOf(taskId, discussion.id)?.text ?? "");
	const sending = useSyncExternalStore(subscribeDrafts, () => cardBusy(taskId, discussion.id));
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [refused, setRefused] = useState(false);
	const working = !!discussion.busy;
	const field = useRef<HTMLTextAreaElement>(null);
	const list = useRef<HTMLOListElement>(null);
	const { messages } = discussion;
	/** The first message shown, chosen as the card opens; `null` shows all. New ones only add below. */
	const [first, setFirst] = useState(() => {
		const start = historyStart(discussion.messages);
		return start ? discussion.messages[start].id : null;
	});
	const hidden = Math.max(0, messages.findIndex((message) => message.id === first));
	const written = useDiscussionPreviews(projectId, taskId, discussion);
	const resolved = !!discussion.resolvedAt;
	const newest = [...messages].reverse().find((message) => message.from === "agent")?.id;
	const answer = useRef<HTMLLIElement>(null);
	// Read before the answer is marked as seen, so only news takes one of the few showings.
	const news = newest !== undefined && discussionUnread(taskId, discussion);
	const [remembers, setRemembers] = useState(() => hasMemoryNote(discussion.id));
	useLayoutEffect(() => {
		if (news) setRemembers(claimMemoryNote(discussion.id));
	}, [news, discussion.id]);
	useReadWhenSeen(answer, projectId, taskId, discussion);
	// The newest message is the one to read: a long thread opens on it.
	const { scrolls, keepPlace, handlers } = useListEnd(list, messages.filter((message) => message.from === "user").length, `${hidden} ${messages.length + written.length} ${messages[messages.length - 1]?.state ?? ""}`, written.length > 0);
	const run = async (action: () => Promise<void>) => {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			await action();
		} catch (cause) {
			setError(t("harness.discussionActionFailed", { error: String((cause as Error)?.message ?? cause) }));
		} finally {
			setBusy(false);
		}
	};
	const retry = useRef<(messageId: string) => void>(() => {});
	retry.current = (messageId) => void run(() => onRetry(messageId));
	const onRetryMessage = useCallback((messageId: string) => retry.current(messageId), []);
	const remove = async (anchor: HTMLElement) => {
		if (working) return setRefused(true);
		const sure = await confirm({
			anchor,
			title: t("harness.discussionRemoveTitle"),
			message: t("harness.discussionRemoveMessage"),
			confirmLabel: t("harness.discussionRemoveConfirm"),
			danger: true,
			focusCancel: true,
		});
		if (sure) await run(onRemove);
	};
	const showEarlier = () => {
		keepPlace();
		setFirst(null);
		// The pressed button goes: focus stays with the list.
		list.current?.focus({ preventScroll: true });
	};
	// One keyed list: an answer that is accepted takes over the row it was written in, so nothing is drawn anew. While it
	// is written its row says so, in place of the line under the user's message.
	const all: (HarnessDiscussionMessage & { writing?: true })[] = [...messages, ...written.map((each) => ({ ...each, at: "", from: "agent" as const, writing: true as const }))];
	const shown = all.slice(hidden);
	const rows = shown.map((message, index) => {
		const state = message.state && !(written.length && message.state === "answering") ? message : undefined;
		return <Message key={message.id} id={message.id} at={message.at} from={message.from} text={message.text} state={state} writing={message.writing} itemRef={message.id === newest ? answer : undefined} projectId={projectId} taskId={taskId} last={index === shown.length - 1} busy={busy || !writable} onRetry={onRetryMessage} />;
	});
	const anchored = discussion.anchor.quote;
	const quote = anchored.replace(/\s+/g, " ");
	return (
		<DiscussionFrame cardRef={cardRef} quote={anchored} name={t("harness.discussionLabel", { quote })} resolved={resolved} active={active} onFold={onFold} onActive={onActive} testId="harness-discussion" id={discussion.id}>
			<ol ref={list} {...handlers} tabIndex={scrolls ? 0 : -1} aria-label={scrolls ? t("harness.discussionMessages") : undefined} className="harness-discussion-messages flex flex-col gap-3 overflow-y-auto overscroll-contain px-3 py-3">
				{hidden > 0 && (
					<li className="shrink-0">
						<button type="button" onClick={showEarlier} className={`${TEXT_BUTTON} -ms-2.5 text-accent hover:bg-accent/10 hover:text-accent-emphasis`} data-testid="harness-discussion-earlier">
							{t.plural("topics.earlier", hidden)}
						</button>
					</li>
				)}
				{rows}
			</ol>
			{remembers && !resolved && <p className="shrink-0 pb-2.5 pe-3 ps-[2.875rem] text-xs text-fg-3" data-testid="harness-discussion-memory">{t("harness.discussionMemory")}</p>}
			{lost && <p className="shrink-0 px-3 pb-2 text-xs text-fg-3" data-testid="harness-discussion-lost">{t("harness.discussionLost")}</p>}
			{error && <p role="alert" className="shrink-0 px-3 pb-2 text-xs text-danger-strong [overflow-wrap:anywhere]">{error}</p>}
			{refused && working && <p role="status" className="shrink-0 px-3 pb-2 text-xs text-fg-3" data-testid="harness-discussion-remove-wait">{t("harness.discussionRemoveBusy")}</p>}
			{writable && (
				<DiscussionForm
					fieldRef={field}
					text={text}
					sending={sending}
					placeholder={t("harness.discussionReplyPlaceholder")}
					onChange={onDraft}
					onGrow={onGrow}
					onSend={async (words) => {
						const sent = replyDraftOf(taskId, discussion.id)?.messageId;
						setCardBusy(taskId, discussion.id, true);
						try {
							await onSend(words);
							// Another window may have saved other words meanwhile: they stay.
							if (replyDraftOf(taskId, discussion.id)?.messageId === sent) onDraft("");
						} finally {
							setCardBusy(taskId, discussion.id, false);
						}
					}}
				/>
			)}
			<footer className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-t border-edge px-1.5 py-1.5">
				{resolved && <span className="px-1 text-xs text-success-strong">{t("harness.discussionResolved")}</span>}
				<button type="button" disabled={busy} aria-disabled={working || undefined} title={working ? t("harness.discussionRemoveBusy") : undefined} onClick={(event) => void remove(event.currentTarget)} className={`${TEXT_BUTTON} ms-auto text-danger-strong hover:bg-danger/10 disabled:text-fg-muted aria-disabled:cursor-default aria-disabled:text-fg-muted aria-disabled:hover:bg-transparent`} data-testid="harness-discussion-remove">
					<HarnessIcon name="trash-2" className="size-4" />
					{t(resolved ? "harness.discussionRemove" : "harness.discussionResolveRemove")}
				</button>
				<button type="button" disabled={busy} onClick={() => void run(() => onResolve(!resolved))} className={`${TEXT_BUTTON} text-fg ring-1 ring-inset ring-edge hover:bg-fg/5 disabled:text-fg-muted`} data-testid="harness-discussion-resolve">
					<HarnessIcon name={resolved ? "refresh-cw" : "circle-check"} className={`size-4 ${resolved ? "text-fg-3" : "text-success"}`} />
					{t(resolved ? "harness.discussionReopen" : "harness.discussionResolve")}
				</button>
			</footer>
		</DiscussionFrame>
	);
}
