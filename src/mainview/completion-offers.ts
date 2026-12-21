import { useSyncExternalStore } from "react";
import { DEFAULT_COMPLETION_OFFER_STYLE, type ApprovalRequester, type CompletionOfferStyle } from "../shared/types";
import type { ApprovalReason } from "../shared/approval-reason";
import type { ConfirmOptions } from "./confirm";
import type { Route } from "./state";
import { requesterSeqLabel } from "./utils/approvalRequester";
import { taskLinkSlot } from "./components/TaskSeqLink";

/**
 * Completion offers the user has not answered yet: "the branch merged" and "the
 * agent asks to complete". The `completionOfferStyle` setting picks where they ask:
 * the app-level dialog (`CompletionOfferDialogHost`) or the bar on the task.
 * Markers on the card and sidebar show in both. The user's own Complete/Cancel is
 * not an offer: it asks through `confirmTaskCompletion`.
 * See `decisions/2026/11/09/completion-offer-style-setting.md`.
 */
export type CompletionOfferKind = "merge" | "agent";

/** `true` completes, `false` keeps the task open, `"manual"` keeps it open and stops merge offers. */
export type CompletionOfferAnswer = boolean | "manual";

export interface AttachedWorktreeCheck {
	repo: string | null;
	onChecked: (repo: string | null) => void;
}

export interface CompletionOffer {
	id: string;
	taskId: string;
	projectId: string;
	kind: CompletionOfferKind;
	/** Merge offers only: the branch that landed. */
	branchName?: string;
	/** Agent offers only: why the agent asks (`--reason`). */
	reason?: ApprovalReason;
	/** Agent offers only: the other task whose agent asks, when it is not this task's own. */
	requester?: ApprovalRequester;
	/** Agent offers only: the task has no session and no worktree, so approving deletes nothing. */
	nothingToDestroy?: boolean;
	/** The task card the Dialog style shows, built by the caller exactly as before offers existed. */
	dialogInfo?: ConfirmOptions["info"];
	/** Agent offers only: completing keeps the task's folder, so the Dialog style says so. */
	keepsFolder?: boolean;
	/** Set when the style switched to Dialog while this offer waited, or the user opened its task from a dialog: it keeps asking on its task. */
	staysOnTask?: boolean;
	/** The task has no terminal view to hold a bar (To Do): the offer asks in the dialog in either style. */
	noTaskView?: boolean;
	/**
	 * Agent offers only: the task's attached repo lies in its own folder, so completing
	 * removes it if it is a worktree. The ask checks `repo` first and reports it to
	 * `onChecked` once that check succeeded; only that repo is approved for removal.
	 */
	attachedWorktree?: AttachedWorktreeCheck;
	/** Epoch ms the offer was made: the merged-branch list marks rows that arrive while it is open. */
	offeredAt: number;
	/** Merge offers only: the user asked for this check (the git refresh button), so it skips the settle wait. */
	asksAtOnce?: boolean;
	answer: (answer: CompletionOfferAnswer) => void;
}

export interface OfferCompletionParams {
	taskId: string;
	projectId: string;
	kind: CompletionOfferKind;
	branchName?: string;
	reason?: ApprovalReason;
	requester?: ApprovalRequester;
	nothingToDestroy?: boolean;
	dialogInfo?: ConfirmOptions["info"];
	keepsFolder?: boolean;
	noTaskView?: boolean;
	attachedWorktree?: AttachedWorktreeCheck;
	asksAtOnce?: boolean;
	/** Aborting withdraws the offer and resolves `false` (answered on another client). */
	signal?: AbortSignal;
}

let offers: CompletionOffer[] = [];
const listeners = new Set<() => void>();
let nextId = 0;
/**
 * Tasks whose asks the user moved to the bar, so a re-asked request waits there too.
 * `null` while an ask is on the task; once the last one ended without the user's
 * answer here (answered elsewhere, or withdrawn), the time it ended. An agent's
 * retry lands within {@link RETRY_WINDOW_MS}; anything later asks in the dialog again.
 */
const answeredOnTask = new Map<string, number | null>();
export const RETRY_WINDOW_MS = 60_000;

function staysOnTaskFor(taskId: string): boolean {
	if (!answeredOnTask.has(taskId)) return false;
	const endedAt = answeredOnTask.get(taskId);
	if (endedAt != null && Date.now() - endedAt > RETRY_WINDOW_MS) {
		answeredOnTask.delete(taskId);
		return false;
	}
	answeredOnTask.set(taskId, null);
	return true;
}

function offerEnded(taskId: string, byUser: boolean): void {
	if (!answeredOnTask.has(taskId) || offers.some((o) => o.taskId === taskId)) return;
	if (byUser) answeredOnTask.delete(taskId);
	else answeredOnTask.set(taskId, Date.now());
}
let style: CompletionOfferStyle = DEFAULT_COMPLETION_OFFER_STYLE;

function emit() {
	for (const listener of listeners) listener();
}

/** Merge offers on screen, by offer id: an agent's ask on their task withdraws them unanswered. */
const mergeWithdrawers = new Map<string, () => void>();

/**
 * Agent completion asks this client knows are waiting, request id → task id, including
 * ones only the batch dialog shows. While one waits, its task gets no merge offer: the
 * agent's ask is the one question, and the host answers the merge offer with it.
 * See `decisions/2026/12/21/agent-completion-ask-absorbs-merge-offer.md`.
 */
const agentAsks = new Map<string, string>();

function agentAsksAbout(taskId: string): boolean {
	if (offers.some((o) => o.taskId === taskId && o.kind === "agent")) return true;
	for (const asked of agentAsks.values()) if (asked === taskId) return true;
	return false;
}

function withdrawMergeOffers(taskId: string): void {
	for (const offer of offers.filter((o) => o.taskId === taskId && o.kind === "merge")) mergeWithdrawers.get(offer.id)?.();
}

/** The task's agent asks to complete it (`requestId`): its merge offer steps aside until that ask ends. */
export function holdMergeOffersForAgentAsk(requestId: string, taskId: string): void {
	agentAsks.set(requestId, taskId);
	withdrawMergeOffers(taskId);
}

/** The ask was answered, here or anywhere: a later merge offer for its task may ask again. */
export function endAgentAsk(requestId: string): void {
	agentAsks.delete(requestId);
}

/** Keeps only the asks the host still lists as pending, so a missed resolution cannot hold forever. */
export function retainAgentAsks(pendingRequestIds: Iterable<string>): void {
	const pending = new Set(pendingRequestIds);
	for (const requestId of [...agentAsks.keys()]) if (!pending.has(requestId)) agentAsks.delete(requestId);
}

function remove(id: string) {
	const before = offers.length;
	offers = offers.filter((o) => o.id !== id);
	if (offers.length !== before) emit();
}

/**
 * Shows an offer on its task and resolves with the user's answer, or `null` when
 * the same kind of offer is already on that task (a forced re-check, a replay), or
 * when it is a merge offer the task's agent's own ask took over.
 */
export function offerCompletion(params: OfferCompletionParams): Promise<CompletionOfferAnswer | null> {
	return new Promise((resolve) => {
		if (params.signal?.aborted) {
			resolve(false);
			return;
		}
		if (hasCompletionOffer(params.taskId, params.kind) || (params.kind === "merge" && agentAsksAbout(params.taskId))) {
			resolve(null);
			return;
		}
		if (params.kind === "agent") withdrawMergeOffers(params.taskId);
		const id = `offer-${++nextId}`;
		let settled = false;
		const settle = (answer: CompletionOfferAnswer | null) => {
			if (settled) return;
			settled = true;
			params.signal?.removeEventListener("abort", onAbort);
			mergeWithdrawers.delete(id);
			remove(id);
			resolve(answer);
		};
		if (params.kind === "merge") {
			mergeWithdrawers.set(id, () => {
				settle(null);
				offerEnded(params.taskId, false);
			});
		}
		const answer = (value: CompletionOfferAnswer) => {
			if (settled) return;
			settle(value);
			offerEnded(params.taskId, true);
		};
		const onAbort = () => {
			settle(false);
			offerEnded(params.taskId, false);
		};
		params.signal?.addEventListener("abort", onAbort);
		offers = [...offers, {
			id,
			taskId: params.taskId,
			projectId: params.projectId,
			kind: params.kind,
			branchName: params.branchName,
			...(params.reason ? { reason: params.reason } : {}),
			...(params.requester ? { requester: params.requester } : {}),
			...(params.nothingToDestroy ? { nothingToDestroy: true } : {}),
			...(params.dialogInfo ? { dialogInfo: params.dialogInfo } : {}),
			...(params.keepsFolder !== undefined ? { keepsFolder: params.keepsFolder } : {}),
			...(params.noTaskView ? { noTaskView: true } : {}),
			...(!params.noTaskView && staysOnTaskFor(params.taskId) ? { staysOnTask: true } : {}),
			...(params.attachedWorktree ? { attachedWorktree: params.attachedWorktree } : {}),
			...(params.asksAtOnce ? { asksAtOnce: true } : {}),
			offeredAt: Date.now(),
			answer,
		}];
		emit();
	});
}

/**
 * Set by App from the global setting. A switch to Dialog applies to new offers:
 * the ones already waiting on their tasks stay there instead of opening a modal
 * each, which the user could only leave by answering or refusing every agent.
 */
export function setCompletionOfferStyle(next: CompletionOfferStyle): void {
	if (next === style) return;
	if (next === "dialog") offers = offers.map((o) => ({ ...o, staysOnTask: true }));
	style = next;
	emit();
}

export function getCompletionOfferStyle(): CompletionOfferStyle {
	return style;
}

/**
 * The strip, bell and screen-reader title for an offer: names the asking task when another one asked.
 * `linked` puts its seq in as the `from` `taskLinkSlot`, for a surface that renders it as a link.
 */
export function completionOfferTitle(offer: Pick<CompletionOffer, "kind" | "requester">, t: (key: "completionStrip.agentTitle" | "completionStrip.agentTitleFromTask" | "completionStrip.agentTitleFromBoard" | "completionStrip.mergedTitle", vars?: Record<string, string>) => string, linked = false): string {
	if (offer.kind !== "agent") return t("completionStrip.mergedTitle");
	if (!offer.requester) return t("completionStrip.agentTitle");
	const seqLabel = requesterSeqLabel(offer.requester);
	const seq = linked ? taskLinkSlot("from", seqLabel) : seqLabel;
	// The strip sits on the target task, so only another board needs naming there.
	return offer.requester.projectName && !offer.requester.sameBoard
		? t("completionStrip.agentTitleFromBoard", { seq, board: offer.requester.projectName })
		: t("completionStrip.agentTitleFromTask", { seq });
}

/**
 * Whether the offer asks in the app-level dialog rather than on its task. An offer
 * for a task with no terminal view always does: the bar would have nowhere to show.
 */
export function offerAsksInDialog(offer: Pick<CompletionOffer, "staysOnTask" | "noTaskView">, current: CompletionOfferStyle = style): boolean {
	if (offer.noTaskView) return true;
	return current === "dialog" && !offer.staysOnTask;
}

/**
 * The user opened the task from the dialog: every ask on it stops asking there and
 * waits, unanswered, on the task's bar, and so does a re-ask until the user answers.
 * A task with no view has no bar, so its asks stay in the dialog.
 */
export function moveOffersToTask(taskId: string): void {
	if (!offers.some((o) => o.taskId === taskId && !o.noTaskView)) return;
	answeredOnTask.set(taskId, null);
	const moves = (o: CompletionOffer) => o.taskId === taskId && !o.noTaskView && !o.staysOnTask;
	if (!offers.some(moves)) return;
	offers = offers.map((o) => (moves(o) ? { ...o, staysOnTask: true } : o));
	emit();
}

/**
 * The last task the user opened from a completion dialog: its bar takes focus on
 * arrival, and completing it from there returns to `from`. One entry, replaced
 * by the next hand-off and dropped once the user leaves the task.
 */
let handOff: { taskId: string; from: Route | null; focusUntil: number } | null = null;

/** The bar may claim focus only this soon after the click, never once the user moved on. */
export const HAND_OFF_FOCUS_MS = 2_000;

/** Records a hand-off from the dialog. `from` is the task route the user left, or null. */
export function startCompletionHandOff(taskId: string, from: Route | null): void {
	handOff = { taskId, from, focusUntil: Date.now() + HAND_OFF_FOCUS_MS };
}

/** True while the bar that just received the task's ask still owes the user focus. */
export function completionHandOffWantsFocus(taskId: string): boolean {
	return handOff?.taskId === taskId && Date.now() <= handOff.focusUntil;
}

/** The bar took focus: no later mount of it takes it again. */
export function completionHandOffFocused(taskId: string): void {
	if (handOff?.taskId === taskId) handOff.focusUntil = 0;
}

/** True while the user is on the task they opened from the dialog: its terminal leaves first focus to the bar. */
export function isCompletionHandOffTarget(taskId: string): boolean {
	return handOff?.taskId === taskId;
}

/** Drops the hand-off unless the route still shows its task. */
export function forgetCompletionHandOffUnlessOn(taskId: string | null): void {
	if (handOff && handOff.taskId !== taskId) handOff = null;
}

/**
 * Where to go after the handed-off task completed: the route the user came from,
 * if `isOpen` says its task still has a view. Null keeps the caller's fallback.
 */
export function takeCompletionReturnRoute(taskId: string, isOpen: (taskId: string, projectId: string) => boolean): Route | null {
	if (handOff?.taskId !== taskId) return null;
	const { from } = handOff;
	handOff = null;
	if (!from || (from.screen !== "task" && from.screen !== "project")) return null;
	const fromTaskId = from.screen === "task" ? from.taskId : from.activeTaskId;
	if (!fromTaskId || !isOpen(fromTaskId, from.projectId)) return null;
	// A one-shot arrival request already ran when the user was there.
	const { openUnresolvedComments: _once, ...back } = from;
	return back;
}

/**
 * "Keep open" means the task is not done, whichever offer asked: it says no to
 * the agent and dismisses the merge offer too, so a second bar never takes the
 * first one's place under the pointer.
 */
export function keepTaskOpen(taskId: string): void {
	for (const offer of offers.filter((o) => o.taskId === taskId)) offer.answer(false);
}

export function hasCompletionOffer(taskId: string, kind: CompletionOfferKind): boolean {
	return offers.some((o) => o.taskId === taskId && o.kind === kind);
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

function snapshot() {
	return offers;
}

/** The offer to show for a task: an agent's request before a merge. */
export function pickCompletionOffer(all: readonly CompletionOffer[], taskId: string): CompletionOffer | null {
	const mine = all.filter((o) => o.taskId === taskId);
	return mine.find((o) => o.kind === "agent") ?? mine[0] ?? null;
}

export function useCompletionOffer(taskId: string): CompletionOffer | null {
	return pickCompletionOffer(useSyncExternalStore(subscribe, snapshot, snapshot), taskId);
}

export function useCompletionOffers(): readonly CompletionOffer[] {
	return useSyncExternalStore(subscribe, snapshot, snapshot);
}

function styleSnapshot() {
	return style;
}

export function useCompletionOfferStyle(): CompletionOfferStyle {
	return useSyncExternalStore(subscribe, styleSnapshot, styleSnapshot);
}

/** The offer the task's own strip shows, or null while it asks in the dialog. */
export function useTaskStripOffer(taskId: string): CompletionOffer | null {
	const offer = useCompletionOffer(taskId);
	const current = useCompletionOfferStyle();
	return offer && !offerAsksInDialog(offer, current) ? offer : null;
}

const mountedStrips = new Map<string, number>();
const overlayHosts = new Map<string, number>();

function counted(map: Map<string, number>, taskId: string, onChange?: () => void): () => void {
	map.set(taskId, (map.get(taskId) ?? 0) + 1);
	onChange?.();
	return () => {
		const left = (map.get(taskId) ?? 1) - 1;
		if (left > 0) map.set(taskId, left);
		else map.delete(taskId);
		onChange?.();
	};
}

/** Counts the task's mounted strip hosts, so a caller can tell whether an offer is actually on screen. */
export function registerCompletionStrip(taskId: string): () => void {
	return counted(mountedStrips, taskId);
}

/**
 * A live terminal viewport hosts the offer as a floating bar, so the terminal
 * never resizes; the inline row under the inspector then stands down.
 */
export function registerCompletionOverlayHost(taskId: string): () => void {
	return counted(overlayHosts, taskId, emit);
}

export function useCompletionOverlayHosted(taskId: string): boolean {
	const read = () => overlayHosts.has(taskId);
	return useSyncExternalStore(subscribe, read, read);
}

/** True when a strip for this task is mounted: in immersive fullscreen it is not, even on the task. */
export function isCompletionStripMounted(taskId: string): boolean {
	return mountedStrips.has(taskId);
}

export interface CompletionAskTarget {
	taskId: string;
	projectId: string;
}

let askOnScreen: CompletionAskTarget | null = null;

/**
 * Marks the task whose ask is the dialog on screen, so its sidebar row can light up.
 * Returns the release; a release for a task no longer on screen does nothing.
 */
export function showCompletionAskOnScreen(target: CompletionAskTarget): () => void {
	askOnScreen = target;
	emit();
	return () => {
		if (askOnScreen !== target) return;
		askOnScreen = null;
		emit();
	};
}

function askOnScreenSnapshot() {
	return askOnScreen;
}

export function useCompletionAskOnScreen(): CompletionAskTarget | null {
	return useSyncExternalStore(subscribe, askOnScreenSnapshot, askOnScreenSnapshot);
}

export function _resetCompletionOffersForTests(): void {
	askOnScreen = null;
	offers = [];
	mergeWithdrawers.clear();
	agentAsks.clear();
	answeredOnTask.clear();
	handOff = null;
	style = DEFAULT_COMPLETION_OFFER_STYLE;
	mountedStrips.clear();
	overlayHosts.clear();
	emit();
}
