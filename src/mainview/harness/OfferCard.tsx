import { type MouseEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { MessageOfferView, OfferBlockReason, OfferNotSentReason, OfferWaitReason } from "../../shared/message-offers";
import { offerCardKey } from "../../shared/waiting-cards";
import type { TranslationKey } from "../i18n";
import { useT } from "../i18n";
import { TaskRefText } from "../components/TaskRefText";
import { TaskSeqLink } from "../components/TaskSeqLink";
import { copyTextInClick } from "../utils/clipboard";
import { HARNESS_MEASURE } from "./column";
import { TOUCH_TARGET } from "./touch-target";
import { CARD_ID_ATTR, useWaitingCardPlace } from "./waiting-cards";
import { useMessageOffer } from "./useMessageOffer";

/** A card that appears or turns ready under a moving pointer never takes that click. */
const CLICK_GUARD_MS = 400;

const BLOCKED: Record<OfferBlockReason, TranslationKey> = {
	gone: "messageOffer.blocked.gone",
	closed: "messageOffer.blocked.closed",
	"not-started": "messageOffer.blocked.notStarted",
	hibernated: "messageOffer.blocked.hibernated",
	stopping: "messageOffer.blocked.stopping",
	"harness-off": "messageOffer.blocked.harnessOff",
	"chat-gone": "messageOffer.blocked.chatGone",
	"approval-open": "messageOffer.blocked.approvalOpen",
	"source-closed": "messageOffer.blocked.sourceClosed",
};
const NOT_SENT: Record<Exclude<OfferNotSentReason, "refused">, TranslationKey> = {
	busy: "messageOffer.notSent.busy",
	restart: "messageOffer.notSent.restart",
	cancelled: "messageOffer.notSent.cancelled",
	changed: "messageOffer.notSent.changed",
	blocked: "messageOffer.notSent.blocked",
	unreached: "messageOffer.notSent.unreached",
	dropped: "messageOffer.notSent.dropped",
	"no-agent": "messageOffer.notSent.noAgent",
	prompt: "messageOffer.notSent.prompt",
	draft: "messageOffer.notSent.draft",
	scrolled: "messageOffer.notSent.scrolled",
	terminal: "messageOffer.notSent.terminal",
};
const WAITING: Record<OfferWaitReason, TranslationKey> = {
	busy: "messageOffer.waiting.busy",
	prompt: "messageOffer.waiting.prompt",
	draft: "messageOffer.waiting.draft",
	scrolled: "messageOffer.waiting.scrolled",
};
const SENT = { started: "messageOffer.sentStarted", steered: "messageOffer.sentSteered", answered: "messageOffer.sentAnswered" } as const;

export function offerTaskLabel({ seq, variantIndex }: MessageOfferView["recipient"]): string {
	return `#${seq}${variantIndex == null ? "" : `-${variantIndex}`}`;
}

function SendIcon() {
	return (
		<svg viewBox="0 0 16 16" aria-hidden="true" className="size-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
			<path d="M14 2 7.25 8.75M14 2 9.75 14l-2.5-5.25L2 6.25 14 2Z" />
		</svg>
	);
}

/**
 * An inline task button (`offer_task_message`): the recipient, the whole text, and one button that sends it as the
 * user, without leaving the chat. Copying is a quiet way out beside it: for a terminal that did not get the message, and
 * alone for one dev3 cannot send to at all.
 * Everything shown comes from the host's stored offer, nothing from the call's arguments.
 */
export function OfferCard({ offerId, reserve, projectId, taskId }: { offerId: string; reserve: string; projectId: string; taskId: string }) {
	const t = useT();
	const id = useId();
	const { offer, error, sending, send, cancel, reload } = useMessageOffer(projectId, taskId, offerId);
	const place = useWaitingCardPlace(offerCardKey(offerId));
	const status = useRef<HTMLParagraphElement>(null);
	const hadFocus = useRef(false);
	const shownAt = useRef(0);
	const quote = useRef<HTMLQuoteElement>(null);
	const [copy, setCopy] = useState<"copied" | "failed" | null>(null);
	const ready = offer?.state.kind === "ready";
	const held = offer?.state.kind === "held";
	const action = ready ? "send" : held ? "cancel" : null;
	const actedOn = useRef(action);
	useEffect(() => {
		if (action) shownAt.current = performance.now();
	}, [action]);
	// The button goes once it did its job: a keyboard user standing on it lands on the outcome, not on the page.
	useLayoutEffect(() => {
		const before = actedOn.current;
		actedOn.current = action;
		if (before === action || !hadFocus.current) return;
		hadFocus.current = false;
		status.current?.focus({ preventScroll: true });
	}, [action]);
	// Cancel comes where Send was: the second half of a double click must not reach it.
	const act = (run: () => Promise<void>) => {
		if (sending || performance.now() - shownAt.current < CLICK_GUARD_MS) return;
		setCopy(null);
		void run();
	};
	const focusKept = {
		onFocus: () => {
			hadFocus.current = true;
		},
		onBlur: () => {
			hadFocus.current = false;
		},
		// The composer keeps its focus, and with it the draft's caret and the phone's keyboard.
		onMouseDown: (event: MouseEvent) => event.preventDefault(),
	};

	if (!offer) {
		return (
			<section className={`dev3-ui card ${HARNESS_MEASURE}`} aria-busy={!error} data-testid="offer-card" {...{ [CARD_ID_ATTR]: offerId }} data-state={error ? "error" : "loading"}>
				<h4 className="text-xs font-semibold text-fg-3">{t("messageOffer.heading")}</h4>
				{error ? (
					<div role="alert" className="mt-2 flex flex-wrap items-center gap-2 text-sm text-danger">
						<span className="min-w-0 break-words">{t("messageOffer.loadFailed", { error })}</span>
						<button type="button" onClick={reload} className={TOUCH_TARGET}>{t("messageOffer.retry")}</button>
					</div>
				) : (
					<>
						<p className="sr-only">{t("messageOffer.loading")}</p>
						{/* The height of what comes, so the reply below does not jump. */}
						<p aria-hidden="true" className="invisible mt-14 mb-14 whitespace-pre-wrap break-words px-3 py-2 text-sm">{reserve}</p>
					</>
				)}
			</section>
		);
	}
	const { recipient, state } = offer;
	const task = offerTaskLabel(recipient);
	const link = <TaskSeqLink seq={recipient.seq} projectId={recipient.projectId} taskId={recipient.taskId} label={task} preview />;
	const stuck = state.kind === "changed" || state.kind === "blocked" || state.kind === "unknown";
	const outcome =
		state.kind === "sent" ? t(state.read ? "messageOffer.sentRead" : SENT[state.mode])
		: state.kind === "queued" ? t(state.after === "step" ? "messageOffer.queuedStep" : "messageOffer.queued")
		: state.kind === "sending" ? t("messageOffer.sending")
		: state.kind === "waiting" ? t(WAITING[state.reason])
		: state.kind === "held" ? t("messageOffer.held")
		: state.kind === "changed" ? t(`messageOffer.changed.${state.reason}`)
		: state.kind === "blocked" ? t(BLOCKED[state.reason])
		: state.kind === "typed" ? t("messageOffer.typed")
		: state.kind === "unknown" ? t(state.unsubmitted ? "messageOffer.unsubmitted" : "messageOffer.unknown")
		: null;
	const { notSent } = offer;
	// Also once the task moved on: the last click's fate must not vanish behind "can no longer be sent".
	const lastTry = notSent && (ready || stuck) ? (notSent.reason === "refused" ? t("messageOffer.notSent.refused", { detail: notSent.detail ?? "" }) : t(NOT_SENT[notSent.reason])) : null;
	const failure = error ?? lastTry;
	const manual = recipient.terminal === "manual";
	// Never for an outdated offer that was not tried: its words may no longer fit.
	const canCopy = recipient.terminal && (ready ? manual || !!notSent : state.kind === "blocked" || (state.kind === "unknown" && !state.unsubmitted) || (stuck && !!notSent));
	const copyText = async () => {
		const copied = await copyTextInClick(offer.text);
		setCopy(copied ? "copied" : "failed");
		if (!copied && quote.current) window.getSelection()?.selectAllChildren(quote.current);
	};
	const note =
		manual ? t("messageOffer.manual", { task })
		: recipient.terminal === "typed" ? t(offer.working ? "messageOffer.asYouTypedWorking" : "messageOffer.asYouTyped")
		: recipient.terminal ? t(offer.working ? "messageOffer.asYouTerminalWorking" : "messageOffer.asYouTerminal")
		: t(offer.working ? "messageOffer.asYouWorking" : "messageOffer.asYou");
	const copyButton = canCopy && (
		<button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => void copyText()} className={`max-w-full text-sm ${TOUCH_TARGET}`} data-testid="offer-copy">
			{t(copy === "copied" ? "messageOffer.copied" : "messageOffer.copy")}
		</button>
	);
	const copyFailed = canCopy && copy === "failed" && <p role="alert" className="mb-0 mt-2 text-xs text-danger" data-testid="offer-copy-failed">{t("messageOffer.copyFailed")}</p>;
	const where = [recipient.projectName, recipient.agent].filter(Boolean).join(" · ");
	return (
		<section className={`dev3-ui card ${HARNESS_MEASURE}`} aria-labelledby={`${id}-heading`} {...place} {...{ [CARD_ID_ATTR]: offerId }} data-testid="offer-card" data-state={state.kind}>
			<h4 id={`${id}-heading`} className="text-xs font-semibold text-fg-3">{t("messageOffer.heading")}</h4>
			<div id={`${id}-to`} className="mt-1.5 flex min-w-0 items-baseline gap-2" data-testid="offer-recipient">
				{recipient.seq > 0 && <span className="shrink-0 text-sm font-semibold">{link}</span>}
				<div className="min-w-0">
					<p className="m-0 truncate text-sm font-medium text-fg" title={recipient.title}>{recipient.title}</p>
					{where && <p className="m-0 truncate text-xs text-fg-3">{where}</p>}
				</div>
			</div>
			{/* A quotation, not a field: a rule beside plain text, no fill and no frame. */}
			<blockquote
				ref={quote}
				id={`${id}-text`}
				aria-label={t(ready && !manual ? "messageOffer.textLabel" : "messageOffer.sentTextLabel")}
				className="m-0 mt-3 cursor-text select-text whitespace-pre-wrap border-0 border-l-2 border-solid border-edge-active py-0.5 pl-3 text-sm text-fg [overflow-wrap:anywhere]"
				data-testid="offer-text"
			>
				{/* As the recipient will read it: its own project is where a bare reference points. */}
				<TaskRefText text={offer.text} contextProjectId={recipient.projectId} taskId={taskId} pathLinks={false} />
			</blockquote>
			{offer.question && ready && (
				<p id={`${id}-question`} className="mt-2 break-words text-xs text-fg-3" data-testid="offer-question">
					<TaskRefText text={t(offer.question.answers ? "messageOffer.answersQuestion" : "messageOffer.leavesQuestion", { question: offer.question.text })} contextProjectId={recipient.projectId} taskId={taskId} pathLinks={false} />
				</p>
			)}
			{failure && (ready || stuck) && <p role="alert" className="mt-2 break-words text-xs text-danger" data-testid="offer-failure">{failure}</p>}
			{ready && (
				<>
					<div className="mt-3 flex flex-wrap items-center gap-2">
						{!manual && (
							<button
								type="button"
								{...focusKept}
								aria-disabled={sending || undefined}
								aria-busy={sending || undefined}
								aria-describedby={`${id}-to ${id}-text ${id}-note`}
								onClick={() => act(send)}
								className={`primary inline-flex max-w-full items-center justify-center gap-2 text-sm active:!scale-[0.96] motion-reduce:active:!scale-100 max-sm:w-full ${TOUCH_TARGET} aria-disabled:cursor-default aria-disabled:opacity-60`}
								data-testid="offer-send"
							>
								<SendIcon />
								{sending ? t("messageOffer.sending") : t(offer.question?.answers ? "messageOffer.sendAnswer" : "messageOffer.send", { task })}
							</button>
						)}
						{copyButton}
					</div>
					{copyFailed}
					<p id={`${id}-note`} className="mb-0 mt-2 text-xs text-fg-3 text-pretty">{note}</p>
				</>
			)}
			{/* Always there, so a screen reader hears the outcome as it is written. */}
			<p ref={status} tabIndex={-1} role="status" className={ready ? "sr-only" : `mt-2.5 break-words text-xs outline-none ${state.kind === "sent" ? "text-success-strong" : stuck ? "text-warning-strong" : "text-fg-3"}`} data-testid="offer-status">
				{outcome}
				{(stuck || state.kind === "typed" || state.kind === "waiting") && recipient.seq > 0 && <> {link}</>}
			</p>
			{held && error && <p role="alert" className="mb-0 mt-2 break-words text-xs text-danger">{error}</p>}
			{held && (
				<button type="button" {...focusKept} aria-disabled={sending || undefined} aria-describedby={`${id}-to ${id}-text`} onClick={() => act(cancel)} className={`mt-3 max-w-full text-sm max-sm:w-full ${TOUCH_TARGET} aria-disabled:cursor-default aria-disabled:opacity-60`} data-testid="offer-cancel">
					{t("messageOffer.cancel")}
				</button>
			)}
			{!ready && copyButton && <div className="mt-3">{copyButton}{copyFailed}</div>}
		</section>
	);
}
