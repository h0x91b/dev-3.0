import { type KeyboardEvent, type ReactNode, type RefObject, useId, useLayoutEffect, useRef, useState } from "react";
import { type HarnessDiscussion, type HarnessDiscussionAnchor, type HarnessDiscussionMessage, discussionNeedsRetry, discussionWaits, MAX_DISCUSSION_TEXT_CHARS } from "../../shared/harness-discussions";
import { confirm } from "../confirm";
import { type TranslationKey, useLocale, useT } from "../i18n";
import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { TaskRefText } from "../components/TaskRefText";
import { HarnessReplyMarkdown } from "../components/pr-review/markdown";
import { HarnessIcon } from "./HarnessIcon";
import { failureText } from "./provider-failure";
import { clockMinute, SpeakerBadge } from "./StreamRow";
import { useReadWhenSeen } from "./useReadWhenSeen";

const FIELD_MAX_PX = 128;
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
export function DiscussionFrame({ cardRef, quote, name, resolved = false, active, onFold, onActive, children, testId, id }: { cardRef: (node: HTMLElement | null) => void; quote: string; name: string; resolved?: boolean; active: boolean; /** Absent on one not sent yet: it is cancelled, not folded. */ onFold?: () => void; onActive: () => void; children: ReactNode; testId: string; id?: string }) {
	const t = useT();
	// Becoming active may move the cards: on a press it waits for the click, or the button would slide away from under it.
	const pressed = useRef(false);
	return (
		<section ref={cardRef} tabIndex={-1} aria-label={name} data-testid={testId} data-discussion-id={id} data-active={active || undefined} data-resolved={resolved || undefined} onPointerDown={() => { pressed.current = true; }} onPointerUp={() => setTimeout(() => { pressed.current = false; })} onPointerCancel={() => { pressed.current = false; }} onPointerLeave={() => { pressed.current = false; }} onClick={onActive} onFocus={() => !pressed.current && onActive()} className="harness-discussion pointer-events-auto flex flex-col rounded-xl bg-overlay text-fg outline-none">
			<header className="harness-discussion-head flex min-h-11 items-center gap-2 border-b border-edge px-3">
				<HarnessIcon name={resolved ? "circle-check" : "message-square-text"} className={`size-4 shrink-0 ${resolved ? "text-success" : "text-accent"}`} />
				<h3 className={`min-w-0 flex-1 truncate font-mono text-xs ${resolved ? "text-fg-3" : "text-accent-emphasis"}`} title={quote}>{t("harness.discussionQuote", { quote: quote.replace(/\s+/g, " ") })}</h3>
				{onFold && (
					<button type="button" onClick={onFold} aria-label={t("harness.discussionFold")} title={t("harness.discussionFold")} className={ICON_BUTTON} data-testid="harness-discussion-fold">
						<HarnessIcon name="chevron-up" className="size-4" />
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

function Message({ message, projectId, taskId, last, onRetry, busy, itemRef }: { itemRef?: RefObject<HTMLLIElement | null>; message: HarnessDiscussionMessage; projectId: string; taskId: string; last: boolean; onRetry: () => void; busy: boolean }) {
	const t = useT();
	const [locale] = useLocale();
	const time = clockMinute(message.at, locale);
	const mine = message.from === "user";
	return (
		<li ref={itemRef} className="harness-discussion-message relative grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-2.5" data-last={last || undefined} data-from={message.from} data-testid="harness-discussion-message">
			<SpeakerBadge kind={mine ? "you" : "agent"} />
			<div className="min-w-0">
				<p className="text-xs leading-5">
					<span className="font-semibold text-fg">{t(mine ? "harness.you" : "harness.agent")}</span>
					{time && <time dateTime={time.iso} title={time.full} className="ms-1.5 tabular-nums text-fg-3">{time.minute}</time>}
				</p>
				{mine ? (
					<p className="whitespace-pre-wrap font-mono text-sm-plus text-fg [overflow-wrap:anywhere]"><TaskRefText text={message.text} contextProjectId={projectId} taskId={harnessOwnerTaskId(taskId)} pathLinks={false} /></p>
				) : (
					<HarnessReplyMarkdown body={message.text} projectId={projectId} taskId={taskId} compact="answer" />
				)}
				<DiscussionMessageState message={message} busy={busy} onRetry={onRetry} />
			</div>
		</li>
	);
}

/** The field a discussion is written in: Enter sends where there is a keyboard, and what was typed stays after a failure. */
export function DiscussionForm({ initial, onChange, onSend, onCancel, fieldRef, placeholder }: { initial: string; onChange: (text: string) => void; onSend: (text: string) => Promise<void>; onCancel: () => void; fieldRef: RefObject<HTMLTextAreaElement | null>; placeholder: string }) {
	const t = useT();
	const [text, setText] = useState(initial);
	const [busy, setBusy] = useState(false);
	const inFlight = useRef(false);
	const [error, setError] = useState<string | null>(null);
	const errorId = useId();
	useLayoutEffect(() => {
		const node = fieldRef.current;
		if (!node) return;
		node.style.height = "auto";
		const height = node.scrollHeight;
		if (height) node.style.height = `${Math.min(height, FIELD_MAX_PX)}px`;
		node.style.overflowY = height > FIELD_MAX_PX ? "auto" : "hidden";
	}, [text, fieldRef]);
	const send = async () => {
		const own = text.trim();
		if (!own || inFlight.current) return;
		inFlight.current = true;
		setBusy(true);
		setError(null);
		try {
			await onSend(own);
		} catch (cause) {
			setError(t("harness.sendFailed", { error: String((cause as Error)?.message ?? cause) }));
		} finally {
			inFlight.current = false;
			setBusy(false);
		}
	};
	const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.nativeEvent.isComposing) return;
		const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
		if (event.key === "Enter" && ((event.metaKey || event.ctrlKey) || (!touch && !event.shiftKey && !event.altKey))) {
			event.preventDefault();
			void send();
		} else if (event.key === "Escape") {
			// Words the user typed are never thrown away by a key: Cancel does that.
			event.preventDefault();
			event.stopPropagation();
			if (!text.trim()) onCancel();
			else fieldRef.current?.blur();
		}
	};
	return (
		<div className="px-3 pb-3 pt-1">
			<div className="flex items-end gap-1 rounded-lg bg-base p-1 ring-1 ring-edge focus-within:ring-2 focus-within:ring-accent">
				<textarea
					ref={fieldRef}
					rows={1}
					value={text}
					maxLength={MAX_DISCUSSION_TEXT_CHARS}
					readOnly={busy}
					aria-label={t("harness.discussionField")}
					aria-describedby={error ? errorId : undefined}
					placeholder={placeholder}
					onChange={(event) => {
						setText(event.target.value);
						onChange(event.target.value);
					}}
					onKeyDown={onKeyDown}
					className="min-h-8 min-w-0 flex-1 resize-none overflow-y-hidden border-0 bg-transparent px-2 py-1.5 font-mono text-sm-plus text-fg !outline-none placeholder:text-fg-3 max-sm:text-base [@media(pointer:coarse)]:text-base"
					data-testid="harness-discussion-field"
				/>
				<button type="button" onClick={onCancel} aria-label={t("harness.discussionCancel")} title={t("harness.discussionCancel")} className={ICON_BUTTON} data-testid="harness-discussion-cancel">
					<HarnessIcon name="x" className="size-4" />
				</button>
				<button type="button" onClick={() => void send()} aria-disabled={busy || !text.trim()} aria-busy={busy} aria-label={t("harness.discussionSend")} title={t("harness.discussionSend")} className={`relative grid size-8 shrink-0 place-items-center rounded-full bg-accent-fill text-white hover:bg-accent-fill-hover aria-disabled:cursor-default aria-disabled:opacity-45 after:absolute after:-inset-1 after:content-[''] [@media(pointer:coarse)]:after:-inset-1.5 ${PRESS}`} data-testid="harness-discussion-send">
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
	draft: string;
	onDraft: (text: string) => void;
	onActive: () => void;
	onFold: () => void;
	onSend: (text: string) => Promise<void>;
	onResolve: (resolved: boolean) => Promise<void>;
	onRemove: () => Promise<void>;
	onRetry: (messageId: string) => Promise<void>;
}

/** One thread: every message in it, where the newest one is, a follow-up, Resolve, and the removal that cannot be undone. */
export function DiscussionCard({ cardRef, discussion, projectId, taskId, active, writable, lost, draft, onDraft, onActive, onFold, onSend, onResolve, onRemove, onRetry }: DiscussionCardProps) {
	const t = useT();
	const [writing, setWriting] = useState(draft !== "");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [refused, setRefused] = useState(false);
	const working = !!discussion.busy;
	const field = useRef<HTMLTextAreaElement>(null);
	const replyButton = useRef<HTMLButtonElement>(null);
	const list = useRef<HTMLOListElement>(null);
	const [scrolls, setScrolls] = useState(false);
	const { messages } = discussion;
	const resolved = !!discussion.resolvedAt;
	const newest = [...messages].reverse().find((message) => message.from === "agent")?.id;
	const answer = useRef<HTMLLIElement>(null);
	useReadWhenSeen(answer, projectId, taskId, discussion);
	// The newest message is the one to read: a long thread opens on it.
	useLayoutEffect(() => {
		const node = list.current;
		if (!node) return;
		setScrolls(node.scrollHeight > node.clientHeight + 1);
		node.scrollTop = node.scrollHeight;
	}, [messages.length, messages[messages.length - 1]?.state]);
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
	const stopWriting = () => {
		onDraft("");
		setWriting(false);
		requestAnimationFrame(() => replyButton.current?.focus({ preventScroll: true }));
	};
	const anchored = discussion.anchor.quote;
	const quote = anchored.replace(/\s+/g, " ");
	return (
		<DiscussionFrame cardRef={cardRef} quote={anchored} name={t("harness.discussionLabel", { quote })} resolved={resolved} active={active} onFold={onFold} onActive={onActive} testId="harness-discussion" id={discussion.id}>
			<ol ref={list} {...(scrolls && { tabIndex: 0, "aria-label": t("harness.discussionMessages") })} className="harness-discussion-messages flex flex-col gap-3 overflow-y-auto overscroll-contain px-3 py-3">
				{messages.map((message, index) => (
					<Message key={message.id} itemRef={message.id === newest ? answer : undefined} message={message} projectId={projectId} taskId={taskId} last={index === messages.length - 1} busy={busy || !writable} onRetry={() => void run(() => onRetry(message.id))} />
				))}
			</ol>
			{lost && <p className="px-3 pb-2 text-xs text-fg-3" data-testid="harness-discussion-lost">{t("harness.discussionLost")}</p>}
			{error && <p role="alert" className="px-3 pb-2 text-xs text-danger-strong [overflow-wrap:anywhere]">{error}</p>}
			{refused && working && <p role="status" className="px-3 pb-2 text-xs text-fg-3" data-testid="harness-discussion-remove-wait">{t("harness.discussionRemoveBusy")}</p>}
			{writing && writable && (
				<DiscussionForm
					fieldRef={field}
					initial={draft}
					placeholder={t("harness.discussionReplyPlaceholder")}
					onChange={onDraft}
					onCancel={stopWriting}
					onSend={async (text) => {
						await onSend(text);
						stopWriting();
					}}
				/>
			)}
			<footer className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-edge px-1.5 py-1.5">
				{!writing && writable && (
					<button ref={replyButton} type="button" onClick={() => {
						setWriting(true);
						requestAnimationFrame(() => field.current?.focus({ preventScroll: true }));
					}} className={`${TEXT_BUTTON} text-accent hover:bg-accent/10 hover:text-accent-emphasis`} data-testid="harness-discussion-reply">
						<HarnessIcon name="reply" className="size-4" />
						{t("harness.discussionReply")}
					</button>
				)}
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
