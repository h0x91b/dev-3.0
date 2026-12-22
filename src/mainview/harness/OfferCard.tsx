import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { MessageOfferView, OfferBlockReason } from "../../shared/message-offers";
import type { TranslationKey } from "../i18n";
import { useT } from "../i18n";
import { TaskSeqLink } from "../components/TaskSeqLink";
import { openTaskBySeq } from "../task-ref-open";
import { toast } from "../toast";
import { copyTextToClipboard } from "../utils/clipboard";
import { HARNESS_MEASURE } from "./column";
import { TOUCH_TARGET } from "./touch-target";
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
const SENT = { started: "messageOffer.sentStarted", steered: "messageOffer.sentSteered", answered: "messageOffer.sentAnswered" } as const;

export function offerTaskLabel({ seq, variantIndex }: MessageOfferView["recipient"]): string {
	return `#${seq}${variantIndex == null ? "" : `-${variantIndex}`}`;
}

/**
 * An inline task button (`offer_task_message`): the recipient, the whole text, and one button that sends it as the
 * user. For a terminal agent it copies the text and opens the task: dev3 types nothing there. Everything shown comes from the host's stored offer, nothing from the call's arguments.
 */
export function OfferCard({ offerId, reserve, projectId, taskId }: { offerId: string; reserve: string; projectId: string; taskId: string }) {
	const t = useT();
	const id = useId();
	const { offer, error, sending, send, reload } = useMessageOffer(projectId, taskId, offerId);
	const status = useRef<HTMLParagraphElement>(null);
	const hadFocus = useRef(false);
	const readyAt = useRef(0);
	const copying = useRef(false);
	const [copyFailed, setCopyFailed] = useState(false);
	const ready = offer?.state.kind === "ready";
	useEffect(() => {
		if (ready) readyAt.current = performance.now();
	}, [ready]);
	// The button goes once it did its job: a keyboard user standing on it lands on the outcome, not on the page.
	useLayoutEffect(() => {
		if (ready || !hadFocus.current) return;
		hadFocus.current = false;
		status.current?.focus();
	}, [ready]);

	if (!offer) {
		return (
			<section className={`dev3-ui card ${HARNESS_MEASURE}`} aria-busy={!error} data-testid="offer-card" data-state={error ? "error" : "loading"}>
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
		state.kind === "sent" ? t(SENT[state.mode])
		: state.kind === "sending" ? t("messageOffer.sending")
		: state.kind === "changed" ? t(`messageOffer.changed.${state.reason}`)
		: state.kind === "blocked" ? t(BLOCKED[state.reason])
		: state.kind === "unknown" ? t("messageOffer.unknown")
		: null;
	const failure = error ?? (copyFailed ? t("messageOffer.copyFailed", { task }) : null) ?? (offer.notSent && ready ? (offer.notSent.reason === "refused" ? t("messageOffer.notSent.refused", { detail: offer.notSent.detail ?? "" }) : t(`messageOffer.notSent.${offer.notSent.reason}`)) : null);
	const { terminal } = recipient;
	// Leaves the chat only with the text in the clipboard: without it the user would arrive empty-handed.
	const copyAndOpen = async () => {
		if (copying.current) return;
		copying.current = true;
		const copied = await copyTextToClipboard(offer.text);
		copying.current = false;
		setCopyFailed(!copied);
		if (!copied) return;
		toast.success(t("messageOffer.copied", { task }));
		await openTaskBySeq({ seq: recipient.seq, projectId: recipient.projectId, taskId: recipient.taskId }, { t });
	};
	const where = [recipient.projectName, recipient.agent].filter(Boolean).join(" · ");
	return (
		<section className={`dev3-ui card ${HARNESS_MEASURE}`} aria-labelledby={`${id}-heading`} data-testid="offer-card" data-state={state.kind}>
			<h4 id={`${id}-heading`} className="text-xs font-semibold text-fg-3">{t("messageOffer.heading")}</h4>
			<p id={`${id}-to`} className="mt-1 break-words text-sm text-fg" data-testid="offer-recipient">
				{recipient.seq > 0 && <>{link} </>}
				<span className="font-medium">{recipient.title}</span>
				{where && <span className="text-fg-3"> · {where}</span>}
			</p>
			<blockquote
				id={`${id}-text`}
				aria-label={t(state.kind === "sent" || terminal ? "messageOffer.sentTextLabel" : "messageOffer.textLabel")}
				className="m-0 mt-2.5 whitespace-pre-wrap rounded-lg bg-elevated px-3 py-2 text-sm text-fg [overflow-wrap:anywhere]"
				data-testid="offer-text"
			>
				{offer.text}
			</blockquote>
			{offer.question && ready && (
				<p id={`${id}-question`} className="mt-2 break-words text-xs text-fg-3" data-testid="offer-question">
					{t(offer.question.answers ? "messageOffer.answersQuestion" : "messageOffer.leavesQuestion", { question: offer.question.text })}
				</p>
			)}
			{failure && ready && <p role="alert" className="mt-2 break-words text-xs text-danger" data-testid="offer-failure">{failure}</p>}
			{ready && (
				<div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
					<button
						type="button"
						onFocus={() => {
							hadFocus.current = true;
						}}
						onBlur={() => {
							hadFocus.current = false;
						}}
						aria-disabled={sending || undefined}
						aria-busy={sending || undefined}
						aria-describedby={`${id}-to ${id}-text ${id}-note`}
						// The composer keeps its focus, and with it the draft's caret and the phone's keyboard.
						onMouseDown={(event) => event.preventDefault()}
						onClick={() => {
							if (sending || performance.now() - readyAt.current < CLICK_GUARD_MS) return;
							void (terminal ? copyAndOpen() : send());
						}}
						className={`max-w-full text-sm ${TOUCH_TARGET} aria-disabled:cursor-default aria-disabled:opacity-60`}
						data-testid={terminal ? "offer-copy" : "offer-send"}
					>
						{sending ? t("messageOffer.sending") : terminal ? t("messageOffer.copyAndOpen", { task }) : t(offer.question?.answers ? "messageOffer.sendAnswer" : "messageOffer.send", { task })}
					</button>
					<p id={`${id}-note`} className="min-w-0 flex-1 basis-48 text-xs text-fg-3 text-pretty">
						{t(terminal ? "messageOffer.pasteYourself" : offer.working ? "messageOffer.asYouWorking" : "messageOffer.asYou")}
					</p>
				</div>
			)}
			{/* Always there, so a screen reader hears the outcome as it is written. */}
			<p ref={status} tabIndex={-1} role="status" className={ready ? "sr-only" : `mt-2.5 break-words text-xs outline-none ${state.kind === "sent" ? "text-success-strong" : stuck ? "text-warning-strong" : "text-fg-3"}`} data-testid="offer-status">
				{outcome}
				{stuck && recipient.seq > 0 && <> {link}</>}
			</p>
		</section>
	);
}
