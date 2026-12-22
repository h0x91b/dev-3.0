import { useCallback, useEffect, useRef, useState } from "react";
import { useT, type TFunction } from "../i18n";
import { confirm, whenConfirmHostMounted, type ConfirmAlternativeAction, type ConfirmOptions } from "../confirm";
import { markCompletionOfferHidden, markCompletionOfferShown, moveOffersToTask, offerAsksInDialog, showCompletionAskOnScreen, useCompletionOffers, useCompletionOfferStyle, type CompletionOffer } from "../completion-offers";
import { buildMergeCompletionDialogOptions } from "../utils/mergeCompletionPrompt";
import { unsavedWorkWarning } from "../utils/confirmTaskCompletion";
import { api } from "../rpc";
import { approvalDialogLinks, approvalRequesterVars } from "../utils/approvalRequester";
import { MergeCompletionBatchHost } from "./MergeCompletionBatchModal";

/** How long a lone merge offer waits for others from the same poll before it asks alone. */
export const MERGE_SETTLE_MS = 500;
let mergeSettleMs = MERGE_SETTLE_MS;

/** Test seam: how long a lone merge offer waits before its single dialog opens. */
export function _setMergeSettleMsForTests(ms: number | null): void {
	mergeSettleMs = ms ?? MERGE_SETTLE_MS;
}

/**
 * Asks merge and agent completion offers in the shared `confirm()` modal when the
 * `completionOfferStyle` setting is "dialog", with the same dialogs as before the
 * setting existed. The offer stays in the store, so an answer from anywhere closes the modal.
 */
export default function CompletionOfferDialogHost({ ready, onOpenTask }: {
	/** False until the host's settings arrived, so a stored "inline" choice never flashes a modal. */
	ready: boolean;
	/** Navigates to the offer's task. With it the card's title opens the task, leaving the offer unanswered. */
	onOpenTask?: (taskId: string, projectId: string) => void;
}) {
	const t = useT();
	const offers = useCompletionOffers();
	const style = useCompletionOfferStyle();
	const asked = useRef(new Map<string, AbortController>());
	const latestT = useRef(t);
	latestT.current = t;
	const latestOpenTask = useRef(onOpenTask);
	latestOpenTask.current = onOpenTask;

	// Two or more merge offers asking in the dialog share one list, which stays until
	// its last row is answered; a lone one asks in the single dialog, as before.
	const mergeOffers = ready ? offers.filter((o) => o.kind === "merge" && offerAsksInDialog(o, style)) : [];
	const [batchSession, setBatchSession] = useState<string | null>(null);
	const [batchOnScreen, setBatchOnScreen] = useState(false);
	if (batchSession === null && mergeOffers.length >= 2) setBatchSession(mergeOffers[0]!.id);
	if (batchSession !== null && mergeOffers.length === 0) {
		setBatchSession(null);
		setBatchOnScreen(false);
	}
	const batching = batchSession !== null;
	const onBatchShown = useCallback(() => setBatchOnScreen(true), []);
	// A lone merge offer waits out the settle window, so a burst from one poll opens as one list.
	// One the user asked for (the git refresh button) is no poll burst and asks at once.
	const [settleTick, setSettleTick] = useState(0);
	const settlingUntil = !batching && mergeOffers.length === 1 && !mergeOffers[0]!.asksAtOnce ? mergeOffers[0]!.offeredAt + mergeSettleMs : null;
	useEffect(() => {
		if (settlingUntil === null) return;
		const wait = settlingUntil - Date.now();
		if (wait <= 0) return;
		const timer = setTimeout(() => setSettleTick((n) => n + 1), wait);
		return () => clearTimeout(timer);
	}, [settlingUntil]);

	useEffect(() => {
		// A modal closes when its offer settled or no longer asks in the dialog (a switch
		// to On the task): the offer stays in the store and its bar takes over. A merge
		// modal also closes, unanswered, once the list that took its offer is on screen.
		for (const [id, controller] of asked.current) {
			const offer = offers.find((o) => o.id === id);
			if (offer && offerAsksInDialog(offer, style) && !(offer.kind === "merge" && batchOnScreen)) continue;
			controller.abort();
			asked.current.delete(id);
			if (offer) markCompletionOfferHidden(id);
		}
		// The merged-branch list shows every merge offer it holds, so an agent's ask joins its row.
		if (batchOnScreen) for (const offer of mergeOffers) markCompletionOfferShown(offer.id);
		if (!ready) return;
		for (const offer of offers) {
			if (!offerAsksInDialog(offer, style) || asked.current.has(offer.id)) continue;
			if (offer.kind === "merge" && (batching || (!offer.asksAtOnce && Date.now() < offer.offeredAt + mergeSettleMs))) continue;
			const controller = new AbortController();
			asked.current.set(offer.id, controller);
			// Opening a task the ask names hands the ask to its bar: the modal closes as withdrawn, never as Keep open.
			const park = latestOpenTask.current && !offer.noTaskView
				? () => {
					moveOffersToTask(offer.taskId);
					controller.abort();
				}
				: undefined;
			const openTask = park
				? () => {
					park();
					latestOpenTask.current?.(offer.taskId, offer.projectId);
				}
				: undefined;
			// Clicking Keep session on an agent's ask means the user stays with that task: take them to it.
			const goToTask = latestOpenTask.current && !offer.noTaskView && offer.kind === "agent"
				? () => latestOpenTask.current?.(offer.taskId, offer.projectId)
				: undefined;
			void askInDialog(offer, controller.signal, latestT.current, openTask, park, goToTask);
		}
	}, [offers, style, ready, batching, batchOnScreen, settleTick]);

	useEffect(() => () => {
		for (const controller of asked.current.values()) controller.abort();
		asked.current.clear();
	}, []);

	return batchSession === null ? null : <MergeCompletionBatchHost sessionId={batchSession} offers={mergeOffers} onShown={onBatchShown} />;
}

/** The dialogs these asks opened before the setting existed, so the default style behaves exactly as it did. */
function dialogOptions(offer: CompletionOffer, t: TFunction, signal: AbortSignal, openTask?: () => void, park?: () => void): ConfirmOptions & { alternativeAction?: ConfirmAlternativeAction } {
	const info = offer.dialogInfo && openTask
		? { ...offer.dialogInfo, onClick: openTask, openHint: t("completionStrip.openTaskHint") }
		: offer.dialogInfo;
	if (offer.kind === "merge") {
		return { ...buildMergeCompletionDialogOptions(t, offer.branchName ?? ""), info, signal, waitsForViewer: true };
	}
	const check = offer.attachedWorktree;
	const from = offer.requester && offer.dialogInfo?.seqLabel ? approvalRequesterVars(offer.requester, offer.dialogInfo, offer.projectId) : null;
	const taskLinks = from ? approvalDialogLinks(from.links, t, openTask, park) : undefined;
	const notRunning = offer.noTaskView ? t("app.approvalTargetNotRunning") : "";
	const effect = offer.nothingToDestroy
		? t("app.approvalNothingToDestroy")
		: t(offer.keepsFolder ? "app.agentCompletionEffectFolder" : "app.agentCompletionEffect");
	// Another task asked: name it, and keep the "not running" fact next to who asked.
	const message = from
		? `${t(from.crossBoard ? "app.agentCompletionIntroFromBoard" : "app.agentCompletionIntroFromTask", from.vars)}${notRunning && ` ${notRunning}`}\n\n${effect}`
		: offer.nothingToDestroy
			? `${t("app.agentCompletionIntro")}${notRunning && ` ${notRunning}`}\n\n${effect}`
			: t(offer.keepsFolder ? "app.agentCompletionMessageFolder" : "app.agentCompletionMessage") + (notRunning && `\n\n${notRunning}`);
	return {
		title: from ? t(from.crossBoard ? "app.agentCompletionTitleFromBoard" : "app.agentCompletionTitleFromTask", from.vars) : t("app.agentCompletionTitle"),
		message: message + (check ? `\n\n${t("task.attachedWorktreeNote")}` : ""),
		info,
		...(offer.reason ? { reason: offer.reason } : {}),
		...(taskLinks ? { taskLinks, ...(offer.reason?.from && taskLinks.from ? { reasonFrom: taskLinks.from } : {}) } : {}),
		confirmLabel: t("app.agentCompletionConfirm"),
		// "Keep session" makes no sense for a task that has none.
		cancelLabel: t(offer.noTaskView ? "app.agentCancellationCancel" : "app.agentCompletionCancel"),
		danger: true,
		agentInitiated: true,
		deferred: check
			? {
				pending: t("task.checkingBranchState"),
				unknown: t("task.branchStateUnknown"),
				gateConfirm: true,
				promise: api.request.getUnsavedWork({ taskId: offer.taskId, projectId: offer.projectId, expectedAttachedRepo: check.repo }).then((status) => {
					check.onChecked(check.repo);
					return unsavedWorkWarning(status, t);
				}),
			}
			: undefined,
		signal,
	};
}

async function askInDialog(offer: CompletionOffer, signal: AbortSignal, t: TFunction, openTask?: () => void, park?: () => void, goToTask?: () => void): Promise<void> {
	if (!await whenConfirmHostMounted()) {
		console.error("[CompletionOfferDialogHost] ConfirmHost never mounted; the offer stays pending");
		return;
	}
	if (signal.aborted) return;
	let keptByButton = false;
	const options = {
		...dialogOptions(offer, t, signal, openTask, park),
		onShown: () => {
			markCompletionOfferShown(offer.id);
			return showCompletionAskOnScreen({ taskId: offer.taskId, projectId: offer.projectId });
		},
		onCancelClick: () => { keptByButton = true; },
	};
	const { alternativeAction } = options;
	const result = alternativeAction ? await confirm({ ...options, alternativeAction }) : await confirm(options);
	if (signal.aborted) return;
	offer.answer(result === "manual" ? "manual" : result === true);
	// Esc and Enter only dismiss: tapping through a queue of asks must not hop between tasks.
	if (result === false && keptByButton) goToTask?.();
}
