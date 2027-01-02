import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { errorText } from "./error-text";
import { takeHandoffInstruction } from "./chat-selection";
import { type ClipboardEvent, type DragEvent, type MutableRefObject, type RefObject, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { signInOf } from "../../shared/harness-account-label";
import { isSubscriptionSignIn } from "../../shared/harness-accounts";
import { findDev3AgentLimits, hasReportedLimits } from "../../shared/rate-limits";
import { type HarnessAccountStatus, type HarnessComposerAccount, type HarnessComposerState, type HarnessMessageImage, type HarnessPastedPart, type HarnessModelRef, type HarnessQueue, type HarnessQueuedMessage, type HarnessQueueItem, type HarnessThinkingLevel, MAX_PROMPT_IMAGES, MAX_PROMPT_IMAGES_BYTES, MAX_PROMPT_PASTES } from "../../shared/harness-conversation";
import { useT, type TFunction, type TranslationKey } from "../i18n";
import { api } from "../rpc";
import { RPC_STATUS_EVENT } from "../diagnostics";
import { _resetHarnessModels, cachedHarnessModels, harnessModelLists, loadHarnessModelLists, loadHarnessModels, useHarnessModelLists, useHarnessModels } from "./model-lists";
import { type CurrentRoute, directRoute, modelEntries, modelKey, type ModelRoute } from "./model-routes";
import { mustPickModel, nextModelOf } from "./effort-step";
import type { Route } from "../state";
import { isMac, isRemote, isTouchPrimary } from "../utils/platform";
import { matchesShortcut, paletteShortcutKeys } from "../keymap";
import { type ComposerCommandName, completeSuggestion, composerSuggestions, matchModel, matchThinkingLevel, parseComposerCommand, suggestionToken, type ComposerSuggestion } from "./composer-commands";
import { HARNESS_COLUMN } from "./column";
import { COMPOSER_ROW_GAP, HIT_ICON, PILL_HIT_TARGET, ROUND_HIT_TARGET, TOUCH_TARGET } from "./touch-target";
import { useAgentRateLimitsReport } from "../hooks/useAgentRateLimitsReport";
import ComposerUsageMeter, { liveContext } from "./ComposerUsageMeter";
import { withBudget } from "./context-limits";
import type { SaveContextLimits } from "./HarnessContextLimits";
import { _resetUsageLive, refreshHarnessUsage, useHarnessUsage } from "./usage-live";
import HarnessAccountName from "./HarnessAccountName";
import { AUTO_ACCOUNT_ID } from "../../shared/agent-accounts";
import { noteChatAccount } from "./chat-account";
import { useComposerMenuRequest } from "./open-composer-menu";
import HarnessSettingsChip, { type SettingsChipOpen } from "./HarnessSettingsChip";
import { type CarriedEffort, carriedEffort } from "./account-switch";
import type { HarnessTurnEnd } from "./useHarnessConversation";
import { admitImages, base64Bytes, hasFiles, filesOf, isPromptImage, missedReads, readImageFiles, rememberSentImages, type TrayImage, type TrayRefusal, trayFromMessage } from "./composer-images";
import { DeliveryUnknownError, reconnectPause, sendOnce } from "./send-delivery";
import type { StrayDropPlace } from "./stray-drop";
import type { OpenChatSearch } from "./ChatSearch";
import { subscribeTerminalPaste } from "../terminal-paste-request";
import { toast } from "../toast";
import { selectingElsewhere } from "../utils/popup-focus";
import { uploadOrHostPath } from "../utils/droppedFiles";
import { quoteForShell } from "../utils/quoteForShell";
import { trapCovers } from "../utils/useFocusTrap";
import { chipText, editedPaste, overMessageLimit, pasteRefusal, type TrayPaste, trayPaste, trayPastesFromMessage, windowRefusal } from "./composer-pastes";
import { AttachmentTray } from "./AttachmentTray";
import { chatTextScaleStyle, useChatTextScale } from "./chat-text-size";
import { HarnessSleepCard } from "./HarnessSleepCard";
import HarnessQueueTray, { type SteerRecallOutcome } from "./HarnessQueueTray";
import HarnessStashStrip from "./HarnessStashStrip";
import { HarnessIcon } from "./HarnessIcon";
import { ComposerQuoteBackdrop } from "./ComposerQuoteBackdrop";
import { caretOnFirstLine, caretOnLastLine, type HistoryPrompt } from "./composer-keys";
import { useKeypadLineBreak } from "./keypad-line-break";
import { _resetComposerStash, loadStashed, MAX_STASHED_DRAFTS, newestStashed, onStashChanged, popStashedDraft, stashDraft, stashedDrafts, stashKept, stashKey, type StoredDraft } from "./composer-stash";
import { _resetSkillList, reloadHarnessSkills, type SkillReload, useHarnessSkills } from "./skill-list";
import { countAttachingTo, isAttachingTo, noteDraftProject } from "./unsent-drafts";
import { parseUnsentKey, type StoredAttachments, type UnsentSend, unsentKey } from "../../shared/unsent-text";
import { adoptionsOf, flushUnsent, forgetUnsent, outgoing, registerUnsentKind, saveUnsent, settleOutgoing } from "../unsent-text";
import { takesNewsQuotes } from "./news-ask";
import { NEWS_QUOTES_ID } from "./NewsQuote";
import { BorrowedSignInNotice } from "./BorrowedSignIn";
import { type Attachments, loadAttachments, NO_STORED, storeAttachments } from "./stored-attachments";

const NO_ACCOUNTS: readonly HarnessComposerAccount[] = [];

const NO_ACCOUNT_MESSAGE = {
	none: "harness.noAccount",
	"signed-out": "harness.accountSignedOut",
	removed: "harness.accountGone",
	"not-harness": "harness.accountNotHarness",
	ready: "harness.accountSignedOut",
} as const satisfies Record<HarnessAccountStatus | "none", TranslationKey>;

/** Each chat's unsent words, on disk too: every change here is saved (`unsent-text.ts`). */
const drafts = new Map<string, string>();
const draftKey = (id: string) => unsentKey(id, "draft");
const recalledKey = (id: string) => unsentKey(id, "recalled");
const editKey = (id: string) => unsentKey(id, "edit");

const textDraft = (id: string): string => drafts.get(id) ?? "";

/** A draft's attachments that are only on disk so far: read when its chat shows. */
const storedDrafts = new Map<string, StoredAttachments>();

/** Whether this chat holds words or files the user has not sent. */
export const hasUnsentDraft = (id: string): boolean => !!textDraft(id).trim() || attachmentDrafts.has(id) || storedDrafts.has(id);

function saveDraft(id: string): void {
	const empty = () => !textDraft(id).trim() && !attachmentDrafts.has(id) && !storedDrafts.has(id);
	saveUnsent(draftKey(id), async () => (empty() ? afterStash(id) : toStored(draftKey(id), { text: textDraft(id), ...(attachmentDrafts.get(id) ?? NO_ATTACHMENTS) }, storedDrafts.get(id))), empty());
}

/** A box emptied into the stash is cleared on disk only once the stash is there. */
async function afterStash(id: string): Promise<null> {
	await flushUnsent(stashKey(id));
	return null;
}

/** Words and attachments as the disk holds them: the attachments by name. */
async function toStored(key: string, held: { text: string } & Attachments, stored: StoredAttachments = NO_STORED): Promise<StoredDraft> {
	const now = await storeAttachments(key, held);
	const images = [...stored.images, ...now.images];
	const pastes = [...stored.pastes, ...now.pastes];
	return { text: held.text, ...(images.length ? { images } : {}), ...(pastes.length ? { pastes } : {}) };
}

function rememberText(id: string, text: string): void {
	drafts.set(id, text);
	saveDraft(id);
}

const NO_ATTACHMENTS: Attachments = { images: [], pastes: [] };
/** Attachments wait with the draft, the oldest tasks' dropped past a size bound (review 2693 W3). */
const attachmentDrafts = new Map<string, Attachments>();
/** Tasks whose draft attachments that bound dropped: their tray says so when they show again (review 2693 n5). */
const clearedDrafts = new Set<string>();
/** Tasks whose draft holds a taken-back steer's attachments: the bound never drops them, and their growth drops nobody's. */
const pinnedDrafts = new Set<string>();
export const MAX_DRAFT_ATTACHMENT_BYTES = 32 * 1024 * 1024;
/** Pasted text counts as it sits in memory: two bytes a character. */
const draftBytes = ({ images, pastes }: Attachments) => images.reduce((bytes, image) => bytes + image.bytes, 0) + pastes.reduce((bytes, paste) => bytes + paste.text.length * 2, 0);
export function rememberAttachmentDraft(taskId: string, draft: Attachments): void {
	keepAttachments(taskId, draft);
	saveDraft(taskId);
}
function keepAttachments(taskId: string, draft: Attachments): void {
	attachmentDrafts.delete(taskId);
	clearedDrafts.delete(taskId);
	if (draft.images.length === 0 && draft.pastes.length === 0) return void pinnedDrafts.delete(taskId);
	attachmentDrafts.set(taskId, draft);
	if (pinnedDrafts.has(taskId)) return;
	let total = [...attachmentDrafts.values()].reduce((sum, each) => sum + draftBytes(each), 0);
	for (const [key, each] of attachmentDrafts) {
		if (total <= MAX_DRAFT_ATTACHMENT_BYTES || key === taskId) break;
		if (pinnedDrafts.has(key)) continue;
		attachmentDrafts.delete(key);
		clearedDrafts.add(key);
		// On disk they stay: only this window's memory lets go of them.
		void storeAttachments(draftKey(key), each).then((stored) => {
			if (!clearedDrafts.delete(key)) return;
			storedDrafts.set(key, stored);
			draftTargets.get(key)?.();
		}, () => {});
		total -= draftBytes(each);
	}
}
/** Tests only: whether a task's draft still holds attachments. */
export function _hasAttachmentDraft(taskId: string): boolean {
	return attachmentDrafts.has(taskId);
}
/** What the box holds at one moment: words, attachments and where the caret was. */
interface Snapshot extends Attachments {
	text: string;
	caret: number;
}
/** A recalled prompt as the user changed it while browsing; `loading` while its attachments are read. */
interface HistoryCopy extends Snapshot {
	original: string;
	loading?: boolean;
	/** One of its pastes was edited: a change of the user's, like changed words. */
	pasteEdited?: boolean;
}
const copyChanged = (copy: HistoryCopy) => copy.text !== copy.original || !!copy.pasteEdited;
/**
 * ↑/↓ browsing per chat: the draft from before it, the prompt on show, and every copy the user changed meanwhile.
 * The draft memory keeps the pre-browse draft untouched; a reload ends the browse with that draft.
 */
interface Browse {
	origin: Snapshot;
	shown: string;
	copies: Map<string, HistoryCopy>;
}
const browses = new Map<string, Browse>();

/** The user's changes to recalled prompts, kept while the browse lasts. */
function saveRecalled(id: string): void {
	const changed = [...(browses.get(id)?.copies.values() ?? []), ...(heldCopies.has(id) ? [heldCopies.get(id)!] : [])].filter(copyChanged);
	if (!changed.length) return forgetUnsent(recalledKey(id), () => afterStash(id));
	saveUnsent(recalledKey(id), async () => ({ copies: await Promise.all(changed.map((copy) => toStored(recalledKey(id), copy))) }));
}
function dropBrowse(id: string): void {
	browses.delete(id);
	saveRecalled(id);
}

/** An edit of a sent message that its composer left, or that a restart cut short: it goes on when its chat shows. */
export interface KeptEdit extends StoredDraft {
	entryId: string;
}
const keptEdits = new Map<string, KeptEdit>();

/** The composers on screen, to show again what the memory holds for their chat. */
const draftTargets = new Map<string, () => void>();

registerUnsentKind("draft", {
	adopt: (key, value) => {
		const { chatKey } = parseUnsentKey(key);
		const { text = "", images = [], pastes = [] } = (value ?? {}) as Partial<StoredDraft>;
		drafts.set(chatKey, text);
		keepAttachments(chatKey, NO_ATTACHMENTS);
		if (images.length || pastes.length) storedDrafts.set(chatKey, { images, pastes });
		else storedDrafts.delete(chatKey);
		draftTargets.get(chatKey)?.();
	},
	setAside: (key, value) => stashKept(parseUnsentKey(key).chatKey, value as StoredDraft),
});
registerUnsentKind("recalled", {
	// Its browse is over: the changed prompts wait in the stash.
	adopt: (key, value, leftover) => {
		if (!leftover) return;
		const { chatKey } = parseUnsentKey(key);
		void (async () => {
			for (const copy of (value as { copies: StoredDraft[] }).copies) await stashKept(chatKey, copy);
			forgetUnsent(key);
		})();
	},
	setAside: async (key, value) => {
		for (const copy of (value as { copies?: StoredDraft[] } | null)?.copies ?? []) await stashKept(parseUnsentKey(key).chatKey, copy);
	},
});
registerUnsentKind("edit", {
	adopt: (key, value, leftover) => {
		if (leftover) keptEdits.set(parseUnsentKey(key).chatKey, value as KeptEdit);
	},
	setAside: (key, value) => stashKept(parseUnsentKey(key).chatKey, value as StoredDraft),
});

/** Reads a draft's attachments from disk into its box; Send waits for them. */
function loadDraftAttachments(id: string): void {
	const stored = storedDrafts.get(id);
	if (!stored || isAttachingTo(id)) return;
	countAttaching(id, 1);
	void loadAttachments(draftKey(id), stored).then(({ lost, ...loaded }) => {
		// Another window changed them meanwhile: those are read next.
		if (storedDrafts.get(id) !== stored) return;
		storedDrafts.delete(id);
		keepAttachments(id, joinAttachments(loaded, attachmentDrafts.get(id) ?? NO_ATTACHMENTS));
		if (lost) clearedDrafts.add(id);
		draftTargets.get(id)?.();
	}).catch((err) => console.warn("[unsent-text] could not read a draft's attachments", String((err as Error)?.message ?? err))).finally(() => {
		countAttaching(id, -1);
		if (storedDrafts.has(id) && storedDrafts.get(id) !== stored) loadDraftAttachments(id);
	});
}

/** Chats with a send under way, with the recalled prompt it left from. Outside the composer: a chat shown again must not send twice. */
const sendingChats = new Map<string, HistoryCopy | null>();
/** A changed recalled prompt that is being sent while an edit has the box: set aside only if it did not go out. */
const heldCopies = new Map<string, HistoryCopy>();

/** Why a chat's last send did not go through, until the user types or sends again: it may have failed while he was elsewhere. */
interface SendFailure {
	key: TranslationKey;
	error: string;
	/** The connection lost the answer, and dev3 is being asked for it. */
	checking?: true;
	/** Of an edit: a draft's failure waits while an edit has the box. */
	edit?: true;
}
const sendFailures = new Map<string, SendFailure>();

function noteFailure(taskId: string, failure: SendFailure | null): void {
	if (failure) sendFailures.set(taskId, failure);
	else if (!sendFailures.delete(taskId)) return;
	for (const watch of watchers) watch();
}
const noteLost = (taskId: string) => noteFailure(taskId, { key: "harness.sendChecking", error: "", checking: true });
const failureOf = (err: unknown, refused: TranslationKey, unknown: TranslationKey = "harness.sendUnknown"): SendFailure => ({
	key: err instanceof DeliveryUnknownError ? unknown : refused,
	error: String((err as Error)?.message ?? err),
});

/** The message this window last sent per task, until its turn shows whether the prompt reached the model. */
const sent = new Map<string, { text: string; runId: string | null } & Attachments>();

/** What comes back goes ahead of the draft, behind it during a send, whose answer cuts the front. Nothing typed is lost. */
const joinDraft = (back: string, typed: string, behind: boolean) => (!typed.trim() ? back : behind ? `${typed}\n\n${back}` : `${back}\n\n${typed}`);

/**
 * A taken-back steer's attachments first, then every one of the draft's: nothing is dropped. Past the limits together,
 * the tray says which and Send waits until the user removes some.
 */
const joinAttachments = (back: Attachments, draft: Attachments): Attachments => ({ images: [...back.images, ...draft.images], pastes: [...back.pastes, ...draft.pastes] });

/** What a message took out of the box. */
interface SentDraft extends Attachments {
	text: string;
	/** The recalled prompt's copy it was sent from, the only place to cut it from; null for the draft. */
	from: HistoryCopy | null;
}
/** Cuts what went out off the front, with the separator a join left behind it. */
const cutSent = (now: string, gone: string) => (gone && now.startsWith(gone) ? now.slice(gone.length).replace(/^\n\n/, "") : now);
/** Where a caret in `now` sits after that cut. */
const caretAfterCut = (caret: number, now: string, gone: string) => Math.max(0, caret - (now.length - cutSent(now, gone).length));
/** What stays once a message left: whatever was attached behind it. */
const withoutSent = (held: Attachments, gone: Attachments): Attachments => ({ images: held.images.filter((image) => !gone.images.includes(image)), pastes: held.pastes.filter((paste) => !gone.pastes.includes(paste)) });
const cutSnapshot = (held: Snapshot, gone: SentDraft): Snapshot => ({ ...withoutSent(held, gone), text: cutSent(held.text, gone.text), caret: caretAfterCut(held.caret, held.text, gone.text) });

/** Why the tray cannot go out as it is: what the limits count, said for as long as it holds. */
function overAttachmentLimits({ images, pastes }: Attachments): TrayRefusal[] {
	const bytes = images.reduce((sum, image) => sum + image.bytes, 0);
	return [...(images.length > MAX_PROMPT_IMAGES ? ["count" as const] : []), ...(bytes > MAX_PROMPT_IMAGES_BYTES ? ["total" as const] : []), ...(pastes.length > MAX_PROMPT_PASTES ? ["pasteCount" as const] : [])];
}

/** Steers being taken back, by task and id: a recall outlives a task switch, and lands in that task's box. */
const recalls = new Map<string, Promise<{ outcome: SteerRecallOutcome; error?: string }>>();
/** The composers on screen, to render again when a recall, an upload or a send starts or ends. */
const watchers = new Set<() => void>();
/** The composer showing a task, to take a recalled steer straight into its box. */
const recallTargets = new Map<string, (message: HarnessQueuedMessage) => void>();
/** What came of a recall that ended while its task was not on screen: said once the task shows again. */
const recallNotices = new Map<string, { outcome: SteerRecallOutcome; error?: string }>();
/** Recalled steers this window already put in a box: the host may hand one back again, and it never lands twice. */
const landedRecalls = new Set<string>();
/** Tasks with a recall whose answer never arrived: each change of their queue asks the host for what it holds. */
const unsettledRecalls = new Set<string>();
const pickUps = new Map<string, Promise<void>>();
/** A recall the wire lost is asked again; the host keeps a recalled steer until a view releases it. */
const RECALL_RETRY_MS = [1_000, 4_000, 15_000, 60_000];
/** How long after a steer landed Escape is still taken as meant for it. */
const STEER_LANDED_GRACE_MS = 1_000;
const recallKey = (taskId: string, id: string) => `${taskId}\u0000${id}`;
const recallingOf = (taskId: string) => new Set([...recalls.keys()].filter((key) => key.startsWith(`${taskId}\u0000`)).map((key) => key.slice(taskId.length + 1)));

/**
 * Puts recalled steer `id` in its task's box once, and releases it on the host once that box is saved; with the task off screen it
 * stays on the host until the task shows (or the release is lost), and a second hand-back only releases again.
 */
function landRecalled(projectId: string, taskId: string, id: string, message: HarnessQueuedMessage): boolean {
	const key = recallKey(taskId, id);
	if (!landedRecalls.has(key)) {
		const target = recallTargets.get(taskId);
		if (!target) return false;
		target(message);
		landedRecalls.add(key);
	}
	unsettledRecalls.delete(taskId);
	releaseSaved(projectId, taskId, id);
	return true;
}

/** The host drops its copy of a message taken back only once the box that holds it is on disk. */
function releaseSaved(projectId: string, taskId: string, id: string): void {
	void Promise.all([draftKey(taskId), recalledKey(taskId)].map(flushUnsent))
		.then((saved) => (saved.every(Boolean) ? api.request.releaseRecalledHarnessSteer({ projectId, taskId, id }) : undefined))
		.catch(() => {});
}

/** Takes back what the host still holds for the task on screen: a recall whose answer the wire lost, a reload, a reconnect. */
function pickUpRecalled(projectId: string, taskId: string): Promise<void> {
	const running = pickUps.get(taskId);
	if (running) return running;
	const pickUp = Promise.resolve()
		.then(() => api.request.listRecalledHarnessSteers({ projectId, taskId }))
		.then((waiting) => {
			for (const { id, message } of waiting ?? []) landRecalled(projectId, taskId, id, message);
		})
		.catch(() => {})
		.finally(() => pickUps.delete(taskId));
	pickUps.set(taskId, pickUp);
	return pickUp;
}

/** Takes steer `id` back, once however often it is asked; a recalled message lands in its task's box exactly once. */
function recallSteer(projectId: string, taskId: string, id: string): Promise<{ outcome: SteerRecallOutcome; error?: string }> {
	const key = recallKey(taskId, id);
	const running = recalls.get(key);
	if (running) return running;
	const recall = (async (): Promise<{ outcome: SteerRecallOutcome; error?: string }> => {
		for (let attempt = 0; ; attempt++) {
			try {
				const result = await api.request.recallHarnessSteer({ projectId, taskId, id });
				if (result.status === "recalled") landRecalled(projectId, taskId, id, result.message);
				return { outcome: result.status };
			} catch (err) {
				if (attempt >= RECALL_RETRY_MS.length) {
					unsettledRecalls.add(taskId);
					return { outcome: "failed", error: String((err as Error)?.message ?? err) };
				}
				await reconnectPause(RECALL_RETRY_MS[attempt]);
			}
		}
	})();
	recalls.set(key, recall);
	for (const watch of watchers) watch();
	void recall.then(() => {
		recalls.delete(key);
		for (const watch of watchers) watch();
	});
	return recall;
}

function countAttaching(taskId: string, by: number): void {
	countAttachingTo(taskId, by);
	for (const watch of watchers) watch();
}

function markSending(taskId: string, on: boolean, from: HistoryCopy | null = null): void {
	if (on) {
		sendingChats.set(taskId, from);
		sendFailures.delete(taskId);
	} else {
		sendingChats.delete(taskId);
		for (const key of [draftKey(taskId), recalledKey(taskId), editKey(taskId)]) settleOutgoing(key);
		const held = heldCopies.get(taskId);
		heldCopies.delete(taskId);
		if (held && (held.text.trim() || held.images.length || held.pastes.length)) stashDraft(taskId, { text: held.text, images: held.images, pastes: held.pastes, caret: held.caret }, { keep: true });
		if (held) saveRecalled(taskId);
	}
	for (const watch of watchers) watch();
}

/** The composer showing a chat: it takes a sent message out of its box, whichever composer sent it. */
const clearTargets = new Map<string, (gone: SentDraft) => void>();

/** The message a file was given to: the draft (null), this one edit, or a recalled prompt's copy; compared by identity. */
type UploadPlace = HistoryCopy | HarnessEdit | null;
/** The composer showing a chat: types the paths when its box holds that message, else says no. */
type UploadTarget = (place: UploadPlace, paths: string) => boolean;
const uploadTargets = new Map<string, UploadTarget>();

const appendText = (text: string, more: string) => (text && !/\s$/.test(text) ? `${text} ${more}` : text + more);

/** A path stays with its message: out of sight it waits there; an ended edit or browse takes it along. */
function landPaths(taskId: string, place: UploadPlace, paths: string): void {
	if (uploadTargets.get(taskId)?.(place, paths)) return;
	const browse = browses.get(taskId);
	if (place === null) {
		if (browse) browse.origin.text = appendText(browse.origin.text, paths);
		rememberText(taskId, appendText(textDraft(taskId), paths));
	} else if (browse && [...browse.copies.values()].some((copy) => copy === place)) {
		place.text = appendText(place.text, paths);
		saveRecalled(taskId);
	}
}

/** Cuts a sent message from the stored place it was sent from: the part no box on screen shows. */
function cutStored(taskId: string, gone: SentDraft): void {
	const browse = browses.get(taskId);
	if (gone.from) {
		const found = browse && [...browse.copies].find(([, copy]) => copy === gone.from);
		if (!browse || !found) return;
		const [id, copy] = found;
		Object.assign(copy, cutSnapshot(copy, gone));
		if (!copy.text.trim() && !copy.images.length && !copy.pastes.length) {
			if (id === browse.shown) browses.delete(taskId);
			else browse.copies.delete(id);
		}
		saveRecalled(taskId);
	} else {
		rememberText(taskId, cutSent(textDraft(taskId), gone.text));
		const held = attachmentDrafts.get(taskId);
		if (held) rememberAttachmentDraft(taskId, withoutSent(held, gone));
		if (browse) browse.origin = cutSnapshot(browse.origin, gone);
	}
	// An emptied draft takes back a stashed one, as it does on screen.
	if (browses.has(taskId) || textDraft(taskId) || attachmentDrafts.has(taskId) || !newestStashed(taskId) || newestStashed(taskId)?.stored) return;
	const back = popStashedDraft(taskId);
	if (!back) return;
	rememberText(taskId, back.text);
	rememberAttachmentDraft(taskId, { images: back.images, pastes: back.pastes });
}

/** Uploads together, then lands every path that came back at once, in the files' order. */
async function uploadIntoChat(projectId: string, taskId: string, place: UploadPlace, files: File[], dropped: boolean, t: TFunction): Promise<void> {
	const owner = harnessOwnerTaskId(taskId);
	const results = await Promise.all(files.map(async (file) => {
		const result = await uploadOrHostPath(projectId, file, dropped, t, owner);
		if (result.kind === "empty") toast.error(t("harness.attachmentRefusedUnreadable"), { taskId: owner });
		return result;
	}));
	const paths = results.flatMap((result) => (result.kind === "uploaded" ? [quoteForShell(result.path)] : result.kind === "host" ? [result.path] : []));
	if (paths.length) landPaths(taskId, place, `${paths.join(" ")} `);
}

/** Tests only: what the composer remembers lives for the app, so each test starts without it. */
export function _resetComposerMemory(): void {
	drafts.clear();
	attachmentDrafts.clear();
	clearedDrafts.clear();
	pinnedDrafts.clear();
	sent.clear();
	browses.clear();
	_resetComposerStash();
	recalls.clear();
	recallTargets.clear();
	recallNotices.clear();
	landedRecalls.clear();
	unsettledRecalls.clear();
	pickUps.clear();
	storedDrafts.clear();
	keptEdits.clear();
	draftTargets.clear();
	uploadTargets.clear();
	sendingChats.clear();
	heldCopies.clear();
	sendFailures.clear();
	clearTargets.clear();
	_resetHarnessModels();
	_resetSkillList();
	_resetUsageLive();
}
/** Names a reload's answer spells out per kind; the rest become an ellipsis. */
const MAX_NAMED_SKILLS = 3;
const skillNames = (names: string[]) => names.slice(0, MAX_NAMED_SKILLS).join(", ") + (names.length > MAX_NAMED_SKILLS ? "…" : "");

const SKILL_SOURCE_LABELS = { dev3: "harness.skillFromDev3", project: "harness.skillFromProject", global: "harness.skillFromGlobal" } as const;
const MAX_INPUT_HEIGHT_PX = 200;
/** Queue and Steer give up their key caps, then their words, before their row wraps: a draft must not move the chat. */
const STEER_ACTION =
	"flex h-8 shrink-0 items-center justify-center gap-1.5 !rounded-full !px-3 !py-0 text-sm [@container(max-width:34rem)]:!w-8 [@container(max-width:34rem)]:!px-0 [@container(max-width:34rem)]:max-sm:!w-[36px] [@container(max-width:34rem)]:[@media(pointer:coarse)]:!w-[36px] max-sm:after:-inset-x-[5px] [@media(pointer:coarse)]:after:-inset-x-[5px]";
const STEER_WORD = "[@container(max-width:34rem)]:sr-only";
const STEER_KEY = "rounded px-1 font-sans text-micro max-sm:hidden [@media(pointer:coarse)]:hidden [@container(max-width:42rem)]:hidden";
/** A line in the composer's bottom padding, beside the jump buttons. */
const UNDER_BOX = "absolute end-[min(60%,max(17rem,220px))] start-0 top-full mt-1";
const HINT_KEY = "me-1 rounded border border-edge/70 px-1 font-sans text-fg-2";
const NO_QUEUE: HarnessQueue = { items: [], together: true, held: false, waitsFor: null };

/** A queued message taken back into the box: its images and pastes go back in the tray. */
function trayOf(message: HarnessQueuedMessage): Attachments {
	return {
		images: message.images.map((image, index) => ({ ...image, key: `queued-${Date.now()}-${index}`, name: `${index + 1}`, bytes: base64Bytes(image.data) })),
		pastes: message.pastes.map(trayPaste),
	};
}

/** The user's newest message, being edited in the composer (H8 item 8). */
export interface HarnessEdit {
	entryId: string;
	text: string;
	images?: HarnessMessageImage[];
	pastes?: HarnessPastedPart[];
	/** What the user had made of it before dev3 restarted or they left the chat: the edit goes on from there. */
	resume?: KeptEdit;
}

/** The model or account pick each chat is saving. Kept outside the composer, which moves between chats. */
const pendingPicks = new Map<string, Promise<void>>();

interface HarnessComposerProps {
	/** Leave the draft editable while the handoff is being summarized. */
	handoffPending?: boolean;
	/** The stopped reply above already asks for the sign-in that takes the borrowed one's place. */
	recovering?: boolean;
	handoffFailed?: boolean;
	projectId: string;
	taskId: string;
	composer: HarnessComposerState;
	/** What waits for the agent's next turn: the "Up next" tray above the box. */
	queue?: HarnessQueue;
	runningRunId: string | null;
	/** A newer dev3 continued the conversation: this one would refuse the turn, so nothing can be sent. */
	newerVersion?: boolean;
	/** The agent's question waits: what the user writes here goes beside it, its card answers it. */
	questionPending?: boolean;
	/** The agent's parked calls wait: a message sent now declines them (H4b-2a). */
	approvalPending?: boolean;
	/** A coordinator that shows its jobs as cards: the box is where the next one is given. */
	givesJobs?: boolean;
	/** The running turn waits for a decision of the user's. */
	decisionOpen?: boolean;
	/** How the last turn ended: one that never sent its prompt gives this window's message back. */
	lastEnd?: HarnessTurnEnd | null;
	/** The task is hibernated: the user's Send wakes it and delivers the message; nothing else here does. */
	hibernated?: boolean;
	/** Wakes the task without a message. */
	onWake?: () => Promise<void>;
	/** Terminal agents share this task: the sleep card says they stay stopped. */
	terminalAgents?: boolean;
	onMode: (mode: import("../../shared/dev3-agent").Dev3Mode) => Promise<void>;
	/** A model for the next turns (null: the account's default). */
	onModel: (model: HarnessModelRef | null, bySettings?: boolean) => Promise<void>;
	/** Another account for the next turns, with the model and effort it runs there, stored together. */
	onAccount: (accountId: string, model: HarnessModelRef | null, level: HarnessThinkingLevel | null) => Promise<void>;
	/** An effort for the next turns (null: the account's default). */
	onThinkingLevel: (level: HarnessThinkingLevel | null) => Promise<void>;
	/** Saves the token limits of every chat or of this one. */
	onContextBudget?: SaveContextLimits;
	navigate: (route: Route) => void;
	/** The message box, for the view to focus once the decision dock empties. */
	inputRef?: RefObject<HTMLTextAreaElement | null>;
	/** The message being edited: Send replaces it, Cancel or Escape gives the draft back. */
	editing?: HarnessEdit | null;
	/** Edit the newest message (↑ in an empty box); absent while it cannot be edited. */
	onEditLast?: () => void;
	onEditEnd?: () => void;
	/** Goes on with an edit left unsent; false when its message can no longer be edited. */
	onEditResume?: (kept: KeptEdit) => boolean;
	/** The user sends a message; the returned call says it went into the conversation, not for one kept in the queue. */
	onSending?: () => () => void;
	/** The host refused a Send because a turn this view does not know runs: the view reads the conversation again. */
	onBehind?: () => void;
	/** Opens the search over this chat. */
	findRef?: RefObject<OpenChatSearch | null>;
	/** Set by the composer: files dropped anywhere on the conversation are attached here. */
	dropRef?: MutableRefObject<((files: File[], place?: StrayDropPlace) => void) | null>;
	/** Set by the composer while a turn runs: the view's Escape stops it as Stop does, or cuts in with a pending steer. */
	escapeRef?: MutableRefObject<(() => void) | null>;
	/** The user's own prompts in this chat, newest first: ↑ and ↓ recall them as editable copies. */
	history?: readonly HistoryPrompt[];
}
const NO_HISTORY: readonly HistoryPrompt[] = [];

function HarnessComposer({ projectId, taskId, handoffPending, recovering = false, handoffFailed, composer, queue = NO_QUEUE, runningRunId, newerVersion = false, questionPending = false, approvalPending = false, givesJobs = false, decisionOpen = false, lastEnd = null, hibernated = false, onWake, terminalAgents = false, onMode, onModel, onAccount, onThinkingLevel, onContextBudget, navigate, inputRef: givenInputRef, editing = null, onEditLast, onEditEnd, onEditResume, onSending, onBehind, dropRef, escapeRef, findRef, history = NO_HISTORY }: HarnessComposerProps) {
	const t = useT();
	const [text, setText] = useState(() => textDraft(taskId));
	const [images, setImages] = useState<TrayImage[]>(() => attachmentDrafts.get(taskId)?.images ?? []);
	const imagesRef = useRef(images);
	imagesRef.current = images;
	const [pastes, setPastes] = useState<TrayPaste[]>(() => attachmentDrafts.get(taskId)?.pastes ?? []);
	const pastesRef = useRef(pastes);
	pastesRef.current = pastes;
	const [refused, setRefused] = useState<TrayRefusal[]>([]);
	const [dragging, setDragging] = useState(false);
	const fileInput = useRef<HTMLInputElement>(null);
	const attachButton = useRef<HTMLButtonElement>(null);
	const isAttaching = isAttachingTo(taskId);
	const sending = sendingChats.has(taskId);
	const [loadingAttachments, setLoadingAttachments] = useState(false);
	const [waking, setWaking] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const failed = sendFailures.get(taskId);
	const failure = failed && (failed.edit || !editing) ? failed : null;
	const shownError = error ?? (failure && t(failure.key, { error: errorText(t, failure.error) }));
	const skills = useHarnessSkills(projectId, taskId);
	/** What `/reload-skills` found, under the box until the user types or leaves the chat. */
	const [skillsNote, setSkillsNote] = useState<string | null>(null);
	const [caret, setCaret] = useState(0);
	const [stashed, setStashed] = useState(() => stashedDrafts(taskId));
	/** Said to a screen reader when ⌃S sets a draft aside or brings one back. */
	const [stashNotice, setStashNotice] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);
	const [dismissedAt, setDismissedAt] = useState<string | null>(null);
	const [chipOpen, setChipOpen] = useState<SettingsChipOpen | null>(null);
	/** Bumped by `/usage`: the meter opens its panel. */
	const [usageOpen, setUsageOpen] = useState(0);
	const openChip = (view: SettingsChipOpen["view"], more: Pick<SettingsChipOpen, "focus" | "entry" | "everyAccount"> = {}) => setChipOpen((current) => ({ view, ...more, n: (current?.n ?? 0) + 1 }));
	useComposerMenuRequest(taskId, (view) => (view === "account" ? openChip("main", { focus: "account" }) : openChip(view)));
	const listId = useId();
	const sleepNoteId = useId();
	const ownInputRef = useRef<HTMLTextAreaElement>(null);
	const inputRef = givenInputRef ?? ownInputRef;
	useKeypadLineBreak(inputRef);
	/** Gives the box the keyboard back after a delay, unless a dialog opened over it meanwhile. */
	const returnToBox = (caret?: number) => {
		const box = inputRef.current;
		// The selection is skipped too: setting it can take focus in WebKit.
		if (!box || trapCovers(box)) return;
		box.focus();
		if (caret !== undefined) box.setSelectionRange(caret, caret);
	};
	const { choice, account } = composer;
	const latest = useRef({ choice, accounts: composer.accounts ?? NO_ACCOUNTS });
	const accounts = useMemo(() => {
		const listed = composer.accounts ?? NO_ACCOUNTS;
		// A chat can run on an account the list does not hold yet.
		if (!choice || !account || listed.some((entry) => entry.id === account.id)) return listed;
		return [...listed, { id: account.id, label: account.label ?? "", named: account.named, signedIn: true, signIns: account.signIns }];
	}, [composer]);
	latest.current = { choice, accounts };
	const borrowed = accounts.find((entry) => entry.id === account?.id && entry.borrowed);
	const models = useHarnessModels(choice?.accountId ?? null);
	/** The other accounts' models are read from the chip's first open on. */
	const [listsWanted, setListsWanted] = useState(false);
	const modelLists = useHarnessModelLists(accounts, listsWanted);
	// The settings chip also stands in for an account that can no longer run, when another one can.
	const switchable = !choice && accounts.some((entry) => entry.signedIn && entry.id !== account?.id);
	const running = runningRunId !== null;

	useEffect(() => {
		// A chat left mid-browse shows the prompt it was on, as the user left it.
		const browse = browses.get(taskId);
		const copy = browse?.copies.get(browse.shown);
		const draft = copy ?? attachmentDrafts.get(taskId) ?? NO_ATTACHMENTS;
		// The refs move with the state: a send's answer can land before the commit.
		textRef.current = copy ? copy.text : textDraft(taskId);
		imagesRef.current = draft.images;
		pastesRef.current = draft.pastes;
		setText(textRef.current);
		setImages(draft.images);
		setPastes(draft.pastes);
		if (copy) setDismissedAt(copy.text);
		if (copy || !editingRef.current) setLoadingAttachments(!!copy?.loading);
		setStashed(stashedDrafts(taskId));
		setRefused(clearedDrafts.delete(taskId) ? ["cleared"] : []);
		const notice = recallNotices.get(taskId);
		recallNotices.delete(taskId);
		setError(notice ? recallMessage(notice) : null);
		setSkillsNote(null);
	}, [taskId]);

	// Editing borrows the box: the draft waits and comes back when the edit is sent or cancelled.
	const stash = useRef<string | null>(null);
	const stashedAttachments = useRef<Attachments | null>(null);
	const original = useRef("");
	/** Pastes of the message being edited that the user rewrote. */
	const editedPastes = useRef(new Set<string>());
	const endedHere = useRef(false);
	const endEdit = () => {
		endedHere.current = true;
		if (sendFailures.get(taskId)?.edit) noteFailure(taskId, null);
		onEditEnd?.();
	};
	useEffect(() => {
		if (editing) {
			const browse = browses.get(taskId);
			if (browse) {
				// Editing borrows the box from the pre-browse draft; a recalled copy the user changed is stashed, not lost.
				browses.delete(taskId);
				const copy = browse.copies.get(browse.shown);
				if (copy && copyChanged(copy) && sendingChats.get(taskId) === copy) heldCopies.set(taskId, copy);
				else if (copy && !copy.loading && copyChanged(copy) && !stashDraft(taskId, { text: copy.text, images: copy.images, pastes: copy.pastes, caret: copy.caret })) setStashed(stashedDrafts(taskId));
				saveRecalled(taskId);
			}
			stash.current ??= textDraft(taskId);
			stashedAttachments.current ??= attachmentDrafts.get(taskId) ?? NO_ATTACHMENTS;
			original.current = editing.text;
			editedPastes.current.clear();
			endedHere.current = false;
			textRef.current = editing.resume?.text ?? editing.text;
			setText(textRef.current);
			setImages((imagesRef.current = []));
			setPastes((pastesRef.current = []));
			setRefused([]);
			setError(null);
			if (sendFailures.get(taskId)?.edit) noteFailure(taskId, null);
			const entryId = editing.entryId;
			const storedImages = editing.images ?? [];
			const storedPastes = editing.pastes ?? [];
			const resume = editing.resume;
			if (resume) {
				setLoadingAttachments(true);
				void loadAttachments(editKey(taskId), { images: resume.images ?? [], pastes: resume.pastes ?? [] }).then((loaded) => {
					if (editingId.current !== entryId) return;
					updateImages([...loaded.images, ...imagesRef.current]);
					updatePastes([...loaded.pastes, ...pastesRef.current]);
					if (loaded.lost) setRefused(["cleared"]);
				}, () => editingId.current === entryId && setRefused(["cleared"])).finally(() => {
					if (editingId.current === entryId) setLoadingAttachments(false);
				});
			} else if (storedImages.length || storedPastes.length) {
				// Send waits for them: an edit sent before they land would drop them (review 2693 N5).
				setLoadingAttachments(true);
				void Promise.all([
					storedImages.length ? trayFromMessage(projectId, taskId, entryId, storedImages) : { images: [], reads: [] },
					storedPastes.length ? trayPastesFromMessage(projectId, taskId, entryId, storedPastes) : { pastes: [], reads: [] },
				]).then(([loaded, loadedPastes]) => {
					if (editingId.current !== entryId) return;
					setLoadingAttachments(false);
					// The stored ones first; what was attached meanwhile only where the limits leave room (review 2693 n4).
					const meanwhile = imagesRef.current;
					const admitted = admitImages(loaded.images, meanwhile.map((image) => ({ size: image.bytes })));
					updateImages([...loaded.images, ...admitted.admitted.map((index) => meanwhile[index])]);
					const kept = [...loadedPastes.pastes];
					const pasteRefused: TrayRefusal[] = [];
					for (const paste of pastesRef.current) {
						const reason = pasteRefusal(kept, inputRef.current?.value ?? "", paste.text);
						if (reason) pasteRefused.push(reason);
						else kept.push(paste);
					}
					updatePastes(kept);
					setRefused([...new Set([...missedReads([...loaded.reads, ...loadedPastes.reads]), ...admitted.refused, ...pasteRefused])]);
				});
			}
			requestAnimationFrame(() => returnToBox(textRef.current.length));
		} else if (stash.current !== null) {
			// An edit ended from outside (a turn started) keeps its typed text, merged like a not-run send.
			const kept = !endedHere.current && text.trim() && text !== original.current;
			const restored = kept ? joinDraft(text, stash.current, sendingChats.has(taskId)) : stash.current;
			textRef.current = restored;
			setText(restored);
			rememberText(taskId, restored);
			stash.current = null;
			imagesRef.current = stashedAttachments.current?.images ?? [];
			setImages(imagesRef.current);
			const rewritten = endedHere.current ? [] : pastesRef.current.filter((paste) => editedPastes.current.has(paste.key));
			const restoredPastes = [...rewritten, ...(stashedAttachments.current?.pastes ?? [])];
			pastesRef.current = restoredPastes;
			setPastes(restoredPastes);
			if (rewritten.length) rememberAttachmentDraft(taskId, { images: stashedAttachments.current?.images ?? [], pastes: restoredPastes });
			setRefused([]);
			setLoadingAttachments(false);
			stashedAttachments.current = null;
			forgetUnsent(editKey(taskId));
		}
	}, [editing?.entryId]);
	const editingId = useRef<string | null>(null);
	const pulling = useRef(false);
	const textRef = useRef(text);
	textRef.current = text;
	const editingRef = useRef(editing);
	/** An edit in progress is its own text on disk, beside the draft it borrowed the box from. */
	const editInBox = (): (() => Promise<KeptEdit>) | null => {
		const edit = editingRef.current;
		if (!edit) return null;
		const box = { text: textRef.current, images: imagesRef.current, pastes: pastesRef.current };
		const same = box.text === original.current && !editedPastes.current.size && box.images.length === (edit.images?.length ?? 0) && box.pastes.length === (edit.pastes?.length ?? 0);
		return same && !edit.resume ? null : async () => ({ entryId: edit.entryId, ...(await toStored(editKey(taskId), box)) });
	};
	const saveEdit = () => {
		// Its attachments are still being read: they are saved with the words once they are here.
		if (loadingAttachments) return;
		const edit = editInBox();
		if (edit) saveUnsent(editKey(taskId), edit);
		else forgetUnsent(editKey(taskId));
	};
	const leaveEdit = useRef(editInBox);
	leaveEdit.current = editInBox;
	useEffect(() => noteDraftProject(taskId, projectId), [taskId, projectId]);
	const resumeEdit = useRef(onEditResume);
	resumeEdit.current = onEditResume;
	useEffect(() => {
		const show = () => {
			const memory = { text: textDraft(taskId), ...(attachmentDrafts.get(taskId) ?? NO_ATTACHMENTS) };
			if (storedDrafts.has(taskId)) loadDraftAttachments(taskId);
			if (editingRef.current) {
				stash.current = memory.text;
				stashedAttachments.current = { images: memory.images, pastes: memory.pastes };
				return;
			}
			const browse = browses.get(taskId);
			if (browse) return void Object.assign(browse.origin, memory);
			const box = inputRef.current;
			const at = box && document.activeElement === box ? box.selectionStart : null;
			if (memory.text !== textRef.current) setText((textRef.current = memory.text));
			setImages((imagesRef.current = memory.images));
			setPastes((pastesRef.current = memory.pastes));
			if (at !== null) requestAnimationFrame(() => returnToBox(Math.min(at, memory.text.length)));
			if (clearedDrafts.delete(taskId)) setRefused(["cleared"]);
		};
		draftTargets.set(taskId, show);
		loadDraftAttachments(taskId);
		void loadStashed(taskId).catch(() => {});
		const kept = keptEdits.get(taskId);
		if (kept && !editingRef.current) {
			keptEdits.delete(taskId);
			// Its message is out of reach, a turn runs say: the words wait in the stash.
			if (!resumeEdit.current?.(kept)) {
				void stashKept(taskId, kept).then(() => forgetUnsent(editKey(taskId)));
			}
		}
		return () => {
			if (draftTargets.get(taskId) === show) draftTargets.delete(taskId);
			const left = editingRef.current && leaveEdit.current();
			if (left) void left().then((edit) => keptEdits.set(taskId, edit), () => {});
		};
	}, [taskId]);
	useEffect(() => onStashChanged((chatId) => {
		if (chatId !== taskId) return;
		setStashed(stashedDrafts(taskId));
		void loadStashed(taskId).catch(() => {});
	}), [taskId]);
	editingRef.current = editing;
	/** The chat this composer shows; null once it left the screen. */
	const shownTask = useRef<string | null>(taskId);
	shownTask.current = taskId;
	editingId.current = editing?.entryId ?? null;

	// The chat's text size: the box grows with its text, like the transcript above it.
	const textScale = useChatTextScale();
	useLayoutEffect(() => {
		const input = inputRef.current;
		if (!input) return;
		input.style.height = "auto";
		input.style.height = `${Math.min(input.scrollHeight, MAX_INPUT_HEIGHT_PX)}px`;
	}, [text, textScale]);

	/** The recalled prompt on show, while ↑/↓ browse: what the box holds is that copy, not the draft. */
	const shownCopy = (): HistoryCopy | undefined => {
		const browse = browses.get(taskId);
		return browse?.copies.get(browse.shown);
	};
	// An edit's attachments are not the draft: the draft is what comes back afterwards.
	const updateImages = (next: TrayImage[]) => {
		setImages(next);
		imagesRef.current = next;
		const copy = shownCopy();
		if (copy) {
			copy.images = next;
			saveRecalled(taskId);
		} else if (editing) saveEdit();
		else rememberAttachmentDraft(taskId, { images: next, pastes: pastesRef.current });
	};
	const updatePastes = (next: TrayPaste[]) => {
		setPastes(next);
		pastesRef.current = next;
		const copy = shownCopy();
		if (copy) {
			copy.pastes = next;
			saveRecalled(taskId);
		} else if (editing) saveEdit();
		else rememberAttachmentDraft(taskId, { images: imagesRef.current, pastes: next });
	};
	/** What the box holds now, as a place a file can be given to. */
	const boxPlace = (): UploadPlace => (editingRef.current ?? shownCopy() ?? null);
	const typedSinceAttach = useRef(false);
	const attach = async (files: File[], dropped: boolean) => {
		if (files.length === 0) return;
		// An earlier file still on its way keeps what was typed since: it must not split that word either.
		if (!isAttachingTo(taskId)) typedSinceAttach.current = false;
		setRefused([]);
		// Decided now: the box may hold another message by the time an upload lands. A send in flight already left.
		const place = sending ? null : boxPlace();
		const pictures = files.filter(isPromptImage);
		const others = files.filter((file) => !isPromptImage(file));
		const readPictures = async () => {
			const { images: added, refused: why } = await readImageFiles(imagesRef.current, pictures);
			updateImages([...imagesRef.current, ...added]);
			setRefused((current) => [...new Set([...current, ...why])]);
		};
		countAttaching(taskId, 1);
		try {
			await Promise.all([others.length > 0 && uploadIntoChat(projectId, taskId, place, others, dropped, t), pictures.length > 0 && readPictures()]);
		} finally {
			countAttaching(taskId, -1);
		}
	};
	const removeImage = (key: string) => {
		updateImages(imagesRef.current.filter((image) => image.key !== key));
		setRefused([]);
	};
	const removePaste = (key: string) => {
		updatePastes(pastesRef.current.filter((paste) => paste.key !== key));
		setRefused([]);
		inputRef.current?.focus();
	};
	/** An edited paste takes its own place and nothing else moves; refused while a send is carrying the old text away. */
	const editPaste = (key: string, edited: string): boolean => {
		if (sending || !pastesRef.current.some((paste) => paste.key === key)) return false;
		const copy = shownCopy();
		if (copy) copy.pasteEdited = true;
		else if (editing) editedPastes.current.add(key);
		updatePastes(pastesRef.current.map((paste) => (paste.key === key ? editedPaste(paste, edited) : paste)));
		setRefused([]);
		return true;
	};
	const attachable = !!choice && !newerVersion;
	// The note above the box says why; the tray points at it rather than the drop doing nothing.
	const refuseFiles = (files: File[]) => files.length > 0 && setRefused(["unavailable"]);
	useEffect(() => {
		if (!dropRef) return;
		dropRef.current = (files, place) => {
			if (!attachable) return void refuseFiles(files);
			if (place !== "drawer") return void attach(files, true);
			if (files.length > 0) setRefused(["drawer"]);
		};
		return () => {
			dropRef.current = null;
		};
	});

	const updateText = (value: string) => {
		setText(value);
		textRef.current = value;
		const copy = shownCopy();
		if (copy) {
			copy.text = value;
			saveRecalled(taskId);
		}
		// An edit's text is not the draft: the draft is what comes back afterwards.
		else if (editing) saveEdit();
		else rememberText(taskId, value);
		if (error) setError(null);
		if (skillsNote) setSkillsNote(null);
	};

	/** Puts a whole snapshot in the box without touching the draft memory, the caret where it was. */
	const showSnapshot = (shown: Snapshot, caretAt: number) => {
		setText(shown.text);
		textRef.current = shown.text;
		setImages(shown.images);
		imagesRef.current = shown.images;
		setPastes(shown.pastes);
		pastesRef.current = shown.pastes;
		setRefused([]);
		setCaret(caretAt);
		requestAnimationFrame(() => returnToBox(caretAt));
	};
	const snapshotNow = (): Snapshot => ({ text: textRef.current, images: imagesRef.current, pastes: pastesRef.current, caret: inputRef.current?.selectionStart ?? textRef.current.length });

	/** A recalled prompt's images and pastes are read from the stored message; Send waits for them. */
	const loadCopy = (chat: string, prompt: HistoryPrompt, copy: HistoryCopy) => {
		const settle = (loaded: Attachments, why: TrayRefusal[]) => {
			copy.loading = false;
			// The stored ones first, then whatever the user attached while they loaded.
			copy.images = [...loaded.images, ...copy.images];
			copy.pastes = [...loaded.pastes, ...copy.pastes];
			const browse = browses.get(chat);
			if (shownTask.current !== chat || browse?.copies.get(browse.shown) !== copy) return;
			setLoadingAttachments(false);
			setImages(copy.images);
			imagesRef.current = copy.images;
			setPastes(copy.pastes);
			pastesRef.current = copy.pastes;
			setRefused(why);
		};
		void Promise.all([
			prompt.images?.length ? trayFromMessage(projectId, chat, prompt.id, prompt.images) : { images: [], reads: [] },
			prompt.pastes?.length ? trayPastesFromMessage(projectId, chat, prompt.id, prompt.pastes) : { pastes: [], reads: [] },
		]).then(
			([loaded, loadedPastes]) => settle({ images: loaded.images, pastes: loadedPastes.pastes }, missedReads([...loaded.reads, ...loadedPastes.reads])),
			() => settle(NO_ATTACHMENTS, ["unreadable"]),
		);
	};
	const showPrompt = (browse: Browse, prompt: HistoryPrompt, at: "start" | "end") => {
		let copy = browse.copies.get(prompt.id);
		if (!copy) {
			copy = { text: prompt.text, original: prompt.text, images: [], pastes: [], caret: 0, loading: !!(prompt.images?.length || prompt.pastes?.length) };
			browse.copies.set(prompt.id, copy);
			if (copy.loading) loadCopy(taskId, prompt, copy);
		}
		browse.shown = prompt.id;
		setLoadingAttachments(!!copy.loading);
		// A recalled `/model` is text to edit: the list stays shut until the user types.
		setDismissedAt(copy.text);
		showSnapshot(copy, at === "start" ? 0 : copy.text.length);
	};
	/**
	 * One step through this chat's own prompts: ↑ older, ↓ back toward the present, where the pre-browse draft comes
	 * back exactly. False when there is nowhere to go, so the key keeps its ordinary job.
	 */
	const browseStep = (older: boolean): boolean => {
		const browse = browses.get(taskId);
		const at = browse ? history.findIndex((prompt) => prompt.id === browse.shown) : -1;
		if (older) {
			const next = history[at + 1];
			if (!next) return false;
			const session = browse ?? { origin: snapshotNow(), shown: next.id, copies: new Map<string, HistoryCopy>() };
			browses.set(taskId, session);
			showPrompt(session, next, "start");
			return true;
		}
		if (!browse) return false;
		if (at > 0) {
			showPrompt(browse, history[at - 1], "end");
			return true;
		}
		endBrowse();
		return true;
	};
	/** Leaves the browse with the pre-browse draft in the box; false when no browse was on. */
	const endBrowse = (): boolean => {
		const browse = browses.get(taskId);
		if (!browse) return false;
		dropBrowse(taskId);
		setLoadingAttachments(false);
		setDismissedAt(null);
		showSnapshot(browse.origin, browse.origin.caret);
		return true;
	};

	useEffect(() => {
		if (editing || !(handoffFailed || running || queue.items.length)) return;
		const instruction = takeHandoffInstruction(taskId);
		if (instruction && handoffFailed) {
			endBrowse();
			updateText(joinDraft(instruction, textDraft(taskId), sendingChats.has(taskId)));
		}
	}, [taskId, handoffFailed, running, queue.items.length, editing]);

	// The end and the send's answer race over the wire: whichever lands second restores.
	// Read from the record: the composer that sent may be gone, and its `markSending` renders this one again.
	const sentRunId = sent.get(taskId)?.runId;
	useEffect(() => {
		const mine = sent.get(taskId);
		if (!lastEnd || !mine?.runId || mine.runId !== lastEnd.runId) return;
		sent.delete(taskId);
		if (!lastEnd.notRun) return;
		endBrowse();
		const restored = joinDraft(mine.text, textDraft(taskId), sendingChats.has(taskId));
		updateText(restored);
		// The draft's own attachments join only where the limits leave room, as during an edit's load (review 2701 N3).
		const draft = attachmentDrafts.get(taskId) ?? NO_ATTACHMENTS;
		const why: TrayRefusal[] = [];
		if (mine.images.length) {
			const admitted = admitImages(mine.images, draft.images.map((image) => ({ size: image.bytes })));
			updateImages([...mine.images, ...admitted.admitted.map((index) => draft.images[index])]);
			why.push(...admitted.refused);
		}
		if (mine.pastes.length) {
			const kept = [...mine.pastes];
			for (const paste of draft.pastes) {
				const reason = pasteRefusal(kept, restored, paste.text);
				if (reason) why.push(reason);
				else kept.push(paste);
			}
			updatePastes(kept);
		}
		if (why.length) setRefused([...new Set(why)]);
	}, [lastEnd, sentRunId, taskId]);

	// How full the context is: moves after every model call of a running turn, read again at each turn's end.
	const { usage, error: usageError } = useHarnessUsage(projectId, taskId, choice?.accountId ?? null);

	/** Reads the chat's own list again and the others that are missing or old. */
	const refreshLists = () => {
		setListsWanted(true);
		if (choice) loadHarnessModels(choice.accountId).catch(() => {});
		void loadHarnessModelLists(accounts.filter((entry) => entry.signedIn && entry.id !== choice?.accountId).map((entry) => entry.id));
	};

	/** Saves a model or account pick of this chat; Send waits for it, and an error shows only while the chat does. */
	const savePick = (failure: "harness.modelChangeFailed" | "harness.accountChangeFailed", save: () => Promise<void>): Promise<void> => {
		const from = taskId;
		setError(null);
		const promise = save().catch((err) => {
			if (shownTask.current === from) setError(t(failure, { error: String((err as Error)?.message ?? err) }));
			throw err;
		});
		pendingPicks.set(from, promise);
		const settled = () => {
			if (pendingPicks.get(from) === promise) pendingPicks.delete(from);
		};
		promise.then(settled, settled);
		return promise;
	};
	const chooseDefaultModel = () => void savePick("harness.modelChangeFailed", () => onModel(null)).catch(() => {});
	/** The chat's own account keeps its effort pick, as a plain model change does; another one takes account, model and effort in one write. */
	const chooseRoute = async ({ account: target, option, billing }: ModelRoute, bySettings = false): Promise<CarriedEffort["change"]> => {
		const model = { provider: option.provider, id: option.id };
		const now = latest.current.choice;
		if (target.id === now?.accountId || (bySettings && billing === "subscription")) {
			await savePick("harness.modelChangeFailed", () => onModel(model, bySettings));
			return null;
		}
		const { level, change } = carriedEffort(now?.thinkingLevel ?? null, option);
		await savePick("harness.accountChangeFailed", () => onAccount(target.id, model, level));
		return change;
	};
	const payer = composer.subscription && {
		mode: composer.subscription.mode,
		onAuto: () => savePick("harness.accountChangeFailed", () => onAccount(AUTO_ACCOUNT_ID, nextModel ? { provider: nextModel.provider, id: nextModel.id } : null, latest.current.choice?.thinkingLevel ?? null)),
		onKeep: () => savePick("harness.accountChangeFailed", () => onAccount(latest.current.choice?.accountId ?? "", nextModel ? { provider: nextModel.provider, id: nextModel.id } : null, latest.current.choice?.thinkingLevel ?? null)),
	};
	const chooseThinkingLevel = (level: HarnessThinkingLevel | null) => {
		onThinkingLevel(level).catch((err) => setError(t("harness.effortChangeFailed", { error: String((err as Error)?.message ?? err) })));
	};
	const writable = !!choice && !newerVersion;
	const pickModel = writable && mustPickModel(choice, models);

	/** Types a path over `start`..`end`, spaced from the words around it, and returns where the caret belongs now. */
	const typePath = (inserted: string, start: number, end: number): number => {
		const current = textRef.current;
		const before = current.slice(0, start);
		const after = current.slice(end);
		const body = /^\s/.test(after) ? inserted.trimEnd() : inserted;
		const piece = (before && !/\s$/.test(before) ? " " : "") + body;
		const caretAt = start + piece.length;
		updateText(before + piece + after);
		setCaret(caretAt);
		return caretAt;
	};
	// The file explorer's Insert path, addressed to the task: a chat on screen takes it at the caret.
	// A chat tab mounts only while selected, and then the task's terminal (background) does not listen.
	const insertPath = useRef<(inserted: string) => void>(() => {});
	insertPath.current = (inserted) => {
		const input = inputRef.current;
		if (!input) return;
		if (!writable) return void toast.info(t("harness.insertPathBlocked"));
		const { length } = textRef.current;
		// A send in flight removes what it sent from the front of the box: anything new goes after it.
		const start = sending ? length : Math.min(input.selectionStart ?? length, length);
		const caretAt = typePath(inserted, start, sending ? length : Math.min(input.selectionEnd ?? start, length));
		requestAnimationFrame(() => returnToBox(caretAt));
	};
	/** Where the next upload goes while the DOM caret is stale: it holds only for the text it was taken from. */
	const uploadCaret = useRef<{ text: string; caret: number } | null>({ text, caret: text.length });
	const takeUpload: UploadTarget = (place, paths) => {
		if (boxPlace() !== place) {
			// The draft an edit borrowed the box from comes back with the path.
			if (place === null && stash.current !== null) stash.current = appendText(stash.current, paths);
			return false;
		}
		const current = textRef.current;
		const known = uploadCaret.current?.text === current ? uploadCaret.current.caret : inputRef.current?.selectionEnd;
		const caret = Math.min(known ?? current.length, current.length);
		// Typed since the pick and now inside a word: the path goes to the end, the caret stays.
		const midWord = typedSinceAttach.current && /\S$/.test(current.slice(0, caret));
		const at = sending || midWord ? current.length : caret;
		// In the page at once: React moves the caret to the end, and a key could be pressed before a later frame.
		const afterPath = flushSync(() => typePath(paths, at, at));
		const caretAt = midWord ? caret : afterPath;
		if (midWord) setCaret(caretAt);
		uploadCaret.current = { text: textRef.current, caret: caretAt };
		// The next file must not take this path for a word being typed.
		typedSinceAttach.current = midWord;
		// An upload ends on its own time: it takes the keyboard only from the box, its button or an idle page.
		const box = inputRef.current;
		const active = document.activeElement;
		const idle = active === document.body && !!box && !isTouchPrimary() && !selectingElsewhere(box);
		if (active === box || active === attachButton.current || idle) returnToBox(caretAt);
		return true;
	};
	const takeUploadRef = useRef(takeUpload);
	takeUploadRef.current = takeUpload;
	useEffect(() => {
		const target: UploadTarget = (place, paths) => takeUploadRef.current(place, paths);
		uploadTargets.set(taskId, target);
		return () => {
			if (uploadTargets.get(taskId) === target) uploadTargets.delete(taskId);
		};
	}, [taskId]);
	const quoteNews = useRef<(quote: string) => void>(() => {});
	quoteNews.current = (quote) => {
		if (!pastesRef.current.some((paste) => paste.text === quote)) {
			const reason = pasteRefusal(pastesRef.current, textRef.current, quote);
			const paste = trayPaste(quote);
			const copy = shownCopy();
			if (!reason) {
				if (copy) copy.pasteEdited = true;
				else if (editing) editedPastes.current.add(paste.key);
				updatePastes([...pastesRef.current, paste]);
			}
			setRefused(reason ? [reason] : []);
		}
		inputRef.current?.focus();
	};
	useEffect(() => takesNewsQuotes(taskId, (quote) => quoteNews.current(quote)), [taskId]);
	useEffect(() => subscribeTerminalPaste(harnessOwnerTaskId(taskId), (inserted) => insertPath.current(inserted), "message"), [taskId]);

	const wake = async () => {
		if (!onWake || waking) return;
		setWaking(true);
		setError(null);
		try {
			await onWake();
		} catch (err) {
			setError(t("harness.wakeFailed", { error: String((err as Error)?.message ?? err) }));
		} finally {
			setWaking(false);
		}
	};
	// Text typed after a paste can still pass the limit: Send waits, and the tray says why (review 2701 W1).
	const overLimit = pastes.length > 0 && overMessageLimit(text, pastes);
	const nextModel = nextModelOf(choice, models, composer.accounts);
	const limitsReport = useAgentRateLimitsReport();
	const payingAccount = choice && accounts.find((entry) => entry.id === choice.accountId);
	const paysAt = (nextModel ?? choice?.model)?.provider;
	const paying = payingAccount && paysAt ? signInOf(payingAccount.signIns, paysAt) : null;
	const payerTeam = paying?.team?.kind === "team" ? (paying.team.name ?? null) : null;
	const payerName = paying?.email ?? payingAccount?.label ?? null;
	const payerId = choice?.accountId;
	const payPerUse = !!paying && !isSubscriptionSignIn(paying.provider, paying.type);
	useEffect(() => noteChatAccount(taskId, payerId && paysAt ? { accountId: payerId, provider: paysAt, team: payerTeam, name: payerName, payPerUse, mode: composer.subscription?.mode ?? null } : null), [taskId, payerId, paysAt, payerTeam, payerName, payPerUse, composer.subscription?.mode]);
	const knownLimits = payPerUse ? null : findDev3AgentLimits(limitsReport, payerId, paysAt);
	const accountLimits = knownLimits && hasReportedLimits(knownLimits) ? knownLimits : null;
	const chosenModel = useMemo(() => withBudget(nextModel, composer.contextBudgets), [nextModel, composer.contextBudgets]);
	// A turn that found its provider takes less than the listed window: the list says so from then on, so it is read again.
	const ranWindow = chosenModel?.chatgptAstra && usage?.model?.id === chosenModel.id ? usage.limits?.window : undefined;
	useEffect(() => {
		if (ranWindow !== undefined && ranWindow !== chosenModel?.contextWindow && choice) loadHarnessModels(choice.accountId).catch(() => {});
	}, [ranWindow]);
	// Checked again on every model switch: the same draft goes to a model whose context holds it.
	const tooBig = overLimit ? null : windowRefusal(text, pastes, chosenModel);
	const overAttachments = overAttachmentLimits({ images, pastes });
	// Quoted news alone asks nothing, and Enter held on "Ask" must not send it.
	const saysSomething = text.trim().length > 0 || images.length > 0 || pastes.some((paste) => !paste.news);
	// An edit rewrites the conversation, which a sleeping task does not do: it waits in the box for the wake.
	const canSend = !handoffPending && writable && !(editing && hibernated) && !running && !sending && !isAttaching && !loadingAttachments && !overLimit && !tooBig && overAttachments.length === 0 && saysSomething;
	// An edit is a message, and so is anything with attachments: `/compact` and the other commands are not offered in its place.
	const typedCommand = editing ? null : parseComposerCommand(text);
	// `/reload-skills` never becomes a message: what is attached stays in the tray for the next one.
	const command = typedCommand?.name === "reload-skills" || (images.length === 0 && pastes.length === 0) ? typedCommand : null;
	const hasDraft = text.trim().length > 0 || images.length > 0 || pastes.length > 0;
	// While the agent works a message steers it (Enter) or waits for after this run (Tab).
	const steering = running && !editing && !command && hasDraft;
	const canSteer = !handoffPending && steering && saysSomething && writable && !sending && !isAttaching && !loadingAttachments && !overLimit && !tooBig && overAttachments.length === 0;
	const ownQueued = queue.items.filter((item) => item.kind === "you");
	const newestQueued = ownQueued.reduce<HarnessQueueItem | undefined>((newest, item) => (!newest || (item.at ?? "") >= (newest.at ?? "") ? item : newest), undefined);
	const stashKeys = paletteShortcutKeys("harness-stash", isMac(), isRemote());
	const sendKeys = ["harness-steer", "harness-queue"].map((id) => paletteShortcutKeys(id, isMac(), isRemote())).filter(Boolean).join(" / ");
	const blindModel = chosenModel && !chosenModel.images ? chosenModel.name : null;
	/** How often another window had changed the draft when this render's send left. */
	let adoptionsAtSend: number | undefined;
	/** What this send takes out of the box, for dev3 to take from disk with it. */
	const taken = (): { draft: UnsentSend } => {
		adoptionsAtSend = adoptionsOf(draftKey(taskId));
		return { draft: outgoing(editing ? editKey(taskId) : from ? recalledKey(taskId) : draftKey(taskId), text) };
	};
	const payload = () => ({
		...(images.length ? { images: images.map(({ data, mimeType }) => ({ data, mimeType })) } : {}),
		...(pastes.length ? { pastes: pastes.map((paste) => paste.text) } : {}),
	});
	// Reading usage or picking a model or effort touches no turn, so they work while one runs.
	const canRun = !handoffPending && command !== null && writable && !sending && !isAttaching && (command.name !== "compact" || !running);

	const token = writable ? suggestionToken(text, caret) : null;
	const suggestions = token && dismissedAt !== text ? composerSuggestions(token.query, skills, { commands: token.start === 0 }) : [];
	const suggesting = suggestions.length > 0;
	const active = Math.min(activeIndex, suggestions.length - 1);

	useEffect(() => {
		if (suggesting) document.getElementById(`${listId}-${active}`)?.scrollIntoView?.({ block: "nearest" });
	}, [suggesting, active, listId]);

	// A refresh can land while the list is open: the highlighted row stays the one the user was on, wherever it moved.
	const highlighted = useRef<{ skills: typeof skills; key?: string }>({ skills });
	useLayoutEffect(() => {
		const { skills: before, key } = highlighted.current;
		const at = before !== skills && key ? suggestions.findIndex((suggestion) => suggestion.key === key) : -1;
		if (at >= 0 && at !== active) setActiveIndex(at);
		else highlighted.current = { skills, key: suggestions[active]?.key };
	});

	const accept = (suggestion: ComposerSuggestion) => {
		if (!token) return;
		const next = completeSuggestion(text, token, suggestion.insert);
		updateText(next.text);
		// Set now, not on the next frame: the old caret inside the new text would reopen the list for a frame.
		setCaret(next.caret);
		setActiveIndex(0);
		requestAnimationFrame(() => returnToBox(next.caret));
	};

	// What changed comes first: a narrow pane cuts the line's end.
	const reloadNote = (reload: Extract<SkillReload, { outcome: "done" }>) => {
		const parts = [
			reload.added.length ? t("harness.skillsAdded", { names: skillNames(reload.added) }) : "",
			reload.removed.length ? t("harness.skillsRemoved", { names: skillNames(reload.removed) }) : "",
			reload.changed.length ? t("harness.skillsChanged", { names: skillNames(reload.changed) }) : "",
		].filter(Boolean);
		return [...(parts.length ? parts : [t("harness.skillsSame")]), t.plural("harness.skillsReloaded", reload.count)].join(" ");
	};
	/** Touches no turn and holds nothing up: the box is free at once, and words typed after the command stay in it. */
	const reloadSkills = async (rest: string) => {
		const from = taskId;
		updateText(rest);
		setCaret(rest.length);
		setError(null);
		setSkillsNote(t("harness.skillsReloading"));
		const reload = await reloadHarnessSkills(projectId, from);
		if (shownTask.current !== from || reload.outcome === "superseded") return;
		if (reload.outcome === "failed") {
			setSkillsNote(null);
			setError(t("harness.skillsReloadFailed", { error: reload.error }));
		} else setSkillsNote(reloadNote(reload));
	};

	/** `/model x`: the chat's own account is searched first, then the others; an account to choose is asked for in the chip. */
	const pickNamedModel = async (query: string) => {
		const from = taskId;
		await pendingPicks.get(from)?.catch(() => {});
		const search = async (ids: string[]) => {
			await loadHarnessModelLists(ids);
			const { choice: now, accounts: all } = latest.current;
			const own = harnessModelLists(all);
			const current: CurrentRoute | null = now ? { accountId: now.accountId, model: nextModelOf(now, cachedHarnessModels(now.accountId), all) ?? now.model } : null;
			const entries = modelEntries(own, current).filter((entry) => entry.routes.some((route) => ids.includes(route.account.id)));
			const match = matchModel(entries.map((entry) => ({ ...entry.option, name: entry.label })), query);
			return { match, current, entry: typeof match === "string" ? null : (entries.find((entry) => entry.key === modelKey(match)) ?? null) };
		};
		const ownId = latest.current.choice?.accountId;
		let found = await search(ownId ? [ownId] : []);
		if (found.match === "none") found = await search(latest.current.accounts.filter((entry) => entry.signedIn).map((entry) => entry.id));
		if (found.match === "many") {
			setError(t("harness.modelManyMatch", { query }));
			openChip("model", { everyAccount: true });
			return;
		}
		if (!found.entry) return setError(t("harness.modelNoMatch", { query }));
		const route = directRoute(found.entry, found.current);
		// The chat was left meanwhile and no picker can open: the command stays in its draft.
		if (!route && shownTask.current !== from) return;
		clearDraft();
		if (route) chooseRoute(route).catch(() => {});
		else openChip("route", { entry: found.entry, everyAccount: true });
	};

	const runCommand = async (name: ComposerCommandName, args: string) => {
		if (name === "reload-skills") return reloadSkills(args);
		markSending(taskId, true, from);
		setError(null);
		try {
			if (name === "compact") {
				try {
					await sendOnce({ projectId, taskId }, (sendId) => api.request.compactHarnessConversation({ projectId, taskId, instructions: args, sendId, ...taken() }), () => noteLost(taskId));
					clearDraft();
				} catch (err) {
					noteFailure(taskId, failureOf(err, "harness.compactFailed", "harness.compactUnknown"));
				}
			} else if (name === "find") {
				updateText("");
				findRef?.current?.(args || undefined);
			} else if (name === "usage") {
				updateText("");
				setUsageOpen((n) => n + 1);
			} else if (name === "thinking") {
				const level = args ? matchThinkingLevel(args) : undefined;
				if (level === "none") setError(t("harness.effortNoMatch", { query: args }));
				else {
					updateText("");
					if (level === undefined) openChip("main", { focus: "effort" });
					else chooseThinkingLevel(level);
				}
			} else if (!args) {
				updateText("");
				openChip("model");
			} else {
				await pickNamedModel(args);
			}
		} finally {
			markSending(taskId, false);
		}
	};

	const sendEdit = async (edit: HarnessEdit) => {
		const landed = onSending?.();
		markSending(taskId, true);
		setError(null);
		sent.set(taskId, { text, images, pastes, runId: null });
		// Its own turn may start before the answer lands: that end is a send, not an interruption.
		endedHere.current = true;
		try {
			const { runId } = await sendOnce({ projectId, taskId }, (sendId) => api.request.editHarnessMessage({ projectId, taskId, entryId: edit.entryId, text, ...payload(), sendId, ...taken() }), () => noteFailure(taskId, { key: "harness.sendChecking", error: "", checking: true, edit: true }));
			noteFailure(taskId, null);
			rememberSentImages(taskId, runId, images);
			const mine = sent.get(taskId);
			if (mine?.text === text) mine.runId = runId;
			landed?.();
			settleOutgoing(editKey(taskId));
			endEdit();
		} catch (err) {
			sent.delete(taskId);
			endedHere.current = false;
			// Still editing: the edited text is not lost.
			noteFailure(taskId, { ...failureOf(err, "harness.editFailed"), edit: true });
		} finally {
			markSending(taskId, false);
			returnToBox();
		}
	};

	/** Takes a sent message out of what this box shows or borrowed; an emptied box takes back a stashed draft. */
	const clearSent = (gone: SentDraft) => {
		const browse = browses.get(taskId);
		if (!gone.from && stash.current !== null) {
			// An edit borrowed the box: what went out leaves the draft waiting behind it, not the edit.
			stash.current = cutSent(stash.current, gone.text);
			rememberText(taskId, stash.current);
			stashedAttachments.current = withoutSent(stashedAttachments.current ?? NO_ATTACHMENTS, gone);
			rememberAttachmentDraft(taskId, stashedAttachments.current);
			return;
		}
		// A recalled prompt not on show, or the draft behind one, is not in the box.
		if (gone.from ? browse?.copies.get(browse.shown) !== gone.from : browse) return cutStored(taskId, gone);
		const box = inputRef.current;
		const selected = box && document.activeElement === box ? ([box.selectionStart, box.selectionEnd, box.selectionDirection] as const) : null;
		const before = textRef.current;
		// In the page at once: a key pressed before a later commit would bring the sent text back.
		flushSync(() => {
			// Added while the message travelled stays.
			updateText(cutSent(textRef.current, gone.text));
			const left = withoutSent({ images: imagesRef.current, pastes: pastesRef.current }, gone);
			updateImages(left.images);
			updatePastes(left.pastes);
			setRefused([]);
		});
		// The caret, or what is selected, stays in the text still being typed beside the sent one.
		if (box && selected && textRef.current !== before) box.setSelectionRange(caretAfterCut(selected[0], before, gone.text), caretAfterCut(selected[1], before, gone.text), selected[2]);
		const emptied = () => !textRef.current && !imagesRef.current.length && !pastesRef.current.length;
		// Nothing left of the recalled prompt: the draft from before the browse comes back.
		if (gone.from && emptied()) flushSync(endBrowse);
		if (emptied() && stashedDrafts(taskId).length) restoreStashed();
	};
	const clearSentRef = useRef(clearSent);
	clearSentRef.current = clearSent;
	useEffect(() => {
		const target = (gone: SentDraft) => clearSentRef.current(gone);
		clearTargets.set(taskId, target);
		shownTask.current = taskId;
		return () => {
			shownTask.current = null;
			if (clearTargets.get(taskId) === target) clearTargets.delete(taskId);
		};
	}, [taskId]);
	const from = shownCopy() ?? null;
	/** `text`, `images` and `pastes` are what this render sent; the composer now showing the chat takes them out. */
	const clearDraft = () => {
		const gone = { text, images, pastes, from };
		settleOutgoing(from ? recalledKey(taskId) : draftKey(taskId));
		noteFailure(taskId, null);
		// Another window's text took the box while this was on its way: none of it went out.
		if (!from && adoptionsAtSend !== undefined && adoptionsOf(draftKey(taskId)) !== adoptionsAtSend && hasUnsentDraft(taskId) && textDraft(taskId).trim() !== text.trim()) return;
		const held = heldCopies.get(taskId);
		if (held && held === from) Object.assign(held, cutSnapshot(held, gone));
		const target = clearTargets.get(taskId);
		if (target) target(gone);
		else cutStored(taskId, gone);
	};

	/** ⌃S with a draft: it is set aside whole and the box is free; on an empty box the newest one comes back. */
	const stashOrRestore = () => {
		if (editing || sending || isAttaching || loadingAttachments) return;
		const box = snapshotNow();
		if (!box.text.trim() && !box.images.length && !box.pastes.length) {
			if (stashedDrafts(taskId).length) restoreStashed();
			return;
		}
		const refusal = stashDraft(taskId, box);
		if (refusal) return setError(refusal === "full" ? t("harness.stashFull", { max: String(MAX_STASHED_DRAFTS), keys: stashKeys }) : t("harness.stashTooBig"));
		setStashed(stashedDrafts(taskId));
		setError(null);
		noteFailure(taskId, null);
		if (!endBrowse()) {
			updateText("");
			updateImages([]);
			updatePastes([]);
		}
		setRefused([]);
		setStashNotice(t("harness.stashSaved"));
	};
	const restoreStashed = () => {
		if (newestStashed(taskId)?.stored) {
			const from = taskId;
			void loadStashed(from).then(() => shownTask.current === from && restoreStashedRef.current(), (err) => setError(String((err as Error)?.message ?? err)));
			return;
		}
		const draft = popStashedDraft(taskId);
		setStashed(stashedDrafts(taskId));
		if (!draft) return;
		updateText(draft.text);
		updateImages(draft.images);
		updatePastes(draft.pastes);
		setRefused([]);
		if (draft.lost) setError(t("harness.stashImagesLost"));
		setStashNotice(t("harness.stashRestored"));
		const at = Math.min(draft.caret, draft.text.length);
		setCaret(at);
		requestAnimationFrame(() => returnToBox(at));
	};

	const restoreStashedRef = useRef(restoreStashed);
	restoreStashedRef.current = () => {
		// The box may have been typed in while the attachments were read.
		if (!textRef.current && !imagesRef.current.length && !pastesRef.current.length) restoreStashed();
	};

	/** Steers on their way to dev3, from the box or the tray: each settles with the ids the running turn took. */
	const steersOnWay = useRef(new Set<{ taskId: string; ids: Promise<string[]> }>());
	/** dev3's last answer: the turn, or a new one, may have the steer before this view ever sees it wait. */
	const steersAnswered = useRef<{ taskId: string; runId: string | null; taken: boolean; at: number } | null>(null);
	const trackSteers = (request: Promise<string[]>) => {
		const ids = request.then((steered) => {
			steersAnswered.current = { taskId, runId: runningRunId ?? null, taken: steered.length > 0, at: performance.now() };
			return steered;
		}).catch(() => []);
		const onWay = { taskId, ids };
		steersOnWay.current.add(onWay);
		void ids.then(() => steersOnWay.current.delete(onWay));
	};
	// The host steers it into the running turn, queues it when the turn cannot take it, or sends it when the turn ended.
	const steer = async () => {
		if (!canSteer) return;
		const landed = onSending?.();
		markSending(taskId, true, from);
		setError(null);
		try {
			sent.set(taskId, { text, images, pastes, runId: null });
			const request = sendOnce({ projectId, taskId }, (sendId) => api.request.steerHarnessMessage({ projectId, taskId, text, ...payload(), sendId, ...taken() }), () => noteLost(taskId));
			trackSteers(request.then((result) => (result.mode === "steered" ? [result.id] : [])));
			const result = await request;
			clearDraft();
			if (result.mode !== "queued") landed?.();
			if (result.mode === "sent") {
				rememberSentImages(taskId, result.runId, images);
				const mine = sent.get(taskId);
				if (mine?.text === text) mine.runId = result.runId;
			} else sent.delete(taskId);
		} catch (err) {
			sent.delete(taskId);
			noteFailure(taskId, failureOf(err, "harness.steerFailed"));
		} finally {
			markSending(taskId, false);
			returnToBox();
		}
	};

	const enqueue = async () => {
		if (!canSteer) return;
		markSending(taskId, true, from);
		setError(null);
		try {
			await sendOnce({ projectId, taskId }, (sendId) => api.request.queueHarnessMessage({ projectId, taskId, text, ...payload(), sendId, ...taken() }), () => noteLost(taskId));
			clearDraft();
		} catch (err) {
			noteFailure(taskId, failureOf(err, "harness.queueFailed"));
		} finally {
			markSending(taskId, false);
			returnToBox();
		}
	};

	// ↑ in an empty box takes the newest message the user queued back into it, attachments and all.
	const pullBack = async (id: string) => {
		// A second ↑ before the tray's push lands would ask for the same message again (review 2744 nit 5).
		if (pulling.current) return;
		endBrowse();
		pulling.current = true;
		setError(null);
		try {
			const message = await api.request.takeQueuedHarnessMessage({ projectId, taskId, id, keep: true });
			landedRecalls.add(recallKey(taskId, id));
			const back = trayOf(message);
			updateText(message.text);
			updateImages([...back.images, ...imagesRef.current]);
			updatePastes([...back.pastes, ...pastesRef.current]);
			releaseSaved(projectId, taskId, id);
			requestAnimationFrame(() => returnToBox(message.text.length));
		} catch (err) {
			setError(t("harness.queueUpdateFailed", { error: String((err as Error)?.message ?? err) }));
		} finally {
			pulling.current = false;
		}
	};
	// A steer taken back joins what is in the box (in front; behind during a send), typed text included; the caret stays put.
	const takeRecalled = (message: HarnessQueuedMessage) => {
		const back = trayOf(message);
		if (editingRef.current) {
			// Editing borrows the box: the steer waits in the draft that comes back when the edit ends.
			const waiting = joinDraft(message.text, stash.current ?? textDraft(taskId), sendingChats.has(taskId));
			stash.current = waiting;
			rememberText(taskId, waiting);
			stashedAttachments.current = joinAttachments(back, stashedAttachments.current ?? attachmentDrafts.get(taskId) ?? NO_ATTACHMENTS);
			if (back.images.length || back.pastes.length) pinnedDrafts.add(taskId);
			rememberAttachmentDraft(taskId, stashedAttachments.current);
			setError(t("harness.steerRecalledAfterEdit"));
			return;
		}
		endBrowse();
		const input = inputRef.current;
		const typed = textRef.current;
		const caret = input && document.activeElement === input ? input.selectionStart : null;
		const behind = sendingChats.has(taskId);
		const restored = joinDraft(message.text, typed, behind);
		updateText(restored);
		if (back.images.length || back.pastes.length) pinnedDrafts.add(taskId);
		const joined = joinAttachments(back, { images: imagesRef.current, pastes: pastesRef.current });
		pastesRef.current = joined.pastes;
		updateImages(joined.images);
		updatePastes(joined.pastes);
		const caretAt = behind ? (caret ?? restored.length) : caret === null ? message.text.length : caret + restored.length - typed.length;
		requestAnimationFrame(() => returnToBox(caretAt));
	};
	const takeRecalledRef = useRef(takeRecalled);
	takeRecalledRef.current = takeRecalled;
	useEffect(() => {
		const target = (message: HarnessQueuedMessage) => takeRecalledRef.current(message);
		recallTargets.set(taskId, target);
		void pickUpRecalled(projectId, taskId);
		// Back on the wire: what a recall took while the answer could not arrive comes into the box now.
		const onStatus = (event: Event) => (event as CustomEvent<{ state: string }>).detail?.state === "connected" && void pickUpRecalled(projectId, taskId);
		window.addEventListener(RPC_STATUS_EVENT, onStatus);
		return () => {
			window.removeEventListener(RPC_STATUS_EVENT, onStatus);
			if (recallTargets.get(taskId) === target) recallTargets.delete(taskId);
		};
	}, [projectId, taskId]);
	// The host finishes a recall whose answer timed out on its own time; its queue push says so.
	useEffect(() => {
		if (unsettledRecalls.has(taskId)) void pickUpRecalled(projectId, taskId);
	}, [queue, projectId, taskId]);
	const [, setWatchTick] = useState(0);
	useEffect(() => {
		const watch = () => {
			setWatchTick((tick) => tick + 1);
			if (shownTask.current) setStashed(stashedDrafts(shownTask.current));
		};
		watchers.add(watch);
		return () => void watchers.delete(watch);
	}, []);
	const recallMessage = ({ outcome, error }: { outcome: SteerRecallOutcome; error?: string }) =>
		outcome === "delivered" ? t("harness.steerRecallTooLate") : outcome === "gone" ? t("harness.steerRecallGone") : outcome === "failed" ? t("harness.steerRecallFailed", { error: error ?? "" }) : null;
	const recall = async (item: HarnessQueueItem): Promise<SteerRecallOutcome> => {
		const from = taskId;
		setError(null);
		const result = await recallSteer(projectId, from, item.id);
		if (result.outcome === "recalled") return result.outcome;
		if (shownTask.current === from && recallTargets.has(from)) {
			setError(recallMessage(result));
			requestAnimationFrame(() => returnToBox());
		} else recallNotices.set(from, result);
		return result.outcome;
	};

	// An edit whose row went out meanwhile comes back into the box, so the typing is not lost (review 2744 W2).
	const restoreEdit = (edited: string) => {
		endBrowse();
		const typed = textRef.current;
		updateText(typed.trim() ? `${typed}\n\n${edited}` : edited);
		setError(t("harness.queueEditRestored"));
		requestAnimationFrame(() => returnToBox());
	};

	/** `later`: sent with Tab, so a turn this view missed takes it only after its end. */
	const send = async (later = false) => {
		if (steering) {
			await steer();
			return;
		}
		if (editing) {
			if (canSend) await sendEdit(editing);
			return;
		}
		if (command) {
			// Compacting is a turn of its own, not a message: it never wakes the task.
			if (hibernated && command.name === "compact") return setError(t("harness.compactAsleep"));
			if (canRun) await runCommand(command.name, command.args);
			return;
		}
		if (!canSend) return;
		const landed = onSending?.();
		markSending(taskId, true, from);
		setError(null);
		const leaving = taken();
		// Enter right after a model or account pick sends on that pick: never ahead of its save, never after it failed.
		const picking = pendingPicks.get(taskId);
		if (picking && !(await picking.then(() => true, () => false))) {
			markSending(taskId, false);
			return;
		}
		sent.set(taskId, { text, images, pastes, runId: null });
		try {
			const result = await sendOnce({ projectId, taskId }, (sendId) => api.request.sendHarnessMessage({ projectId, taskId, text, ...payload(), ...(hibernated ? { wake: true as const } : {}), ...(later ? { later: true as const } : {}), sendId, ...leaving }), () => noteLost(taskId));
			clearDraft();
			// A turn this view missed has it, or a restart holds it: the fresh read shows which.
			if ("queued" in result) {
				sent.delete(taskId);
				onBehind?.();
				return;
			}
			const { runId } = result;
			landed?.();
			rememberSentImages(taskId, runId, images);
			const mine = sent.get(taskId);
			if (mine?.text === text) mine.runId = runId;
		} catch (err) {
			sent.delete(taskId);
			// The draft stays: a refused message is not lost.
			noteFailure(taskId, failureOf(err, "harness.sendFailed"));
		} finally {
			markSending(taskId, false);
			returnToBox();
		}
	};

	// One stop per run, from the button or Escape: a second press only repeats what is already on its way.
	const stopSent = useRef<string | null>(null);
	const stop = () => {
		if (!runningRunId || stopSent.current === runningRunId) return;
		const runId = runningRunId;
		stopSent.current = runId;
		api.request.abortHarnessTurn({ projectId, taskId, runId }).catch((err) => {
			if (stopSent.current === runId) stopSent.current = null;
			setError(String((err as Error)?.message ?? err));
		});
	};
	// A steer of the user's the running turn has not taken yet: what Escape interrupts for, instead of stopping.
	const pendingSteers = queue.items.filter((item) => item.kind === "steer").map((item) => item.id);
	const pendingKey = pendingSteers.join(" ");
	/** The last pending steers, and when the turn took the newest: an Escape meant for them must not stop their answer. */
	const steersSeen = useRef<{ taskId: string; ids: string[]; landedAt: number }>({ taskId, ids: [], landedAt: 0 });
	useEffect(() => {
		const seen = steersSeen.current;
		const ids = pendingKey ? pendingKey.split(" ") : [];
		const landed = seen.taskId === taskId && seen.ids.some((id) => !ids.includes(id) && !landedRecalls.has(recallKey(taskId, id)));
		steersSeen.current = { taskId, ids, landedAt: landed ? performance.now() : seen.taskId === taskId ? seen.landedAt : 0 };
	}, [pendingKey, taskId]);
	const interruptFor = (runId: string, steerIds: string[]) =>
		api.request.interruptHarnessForSteer({ projectId, taskId, runId, steerIds }).catch((err) => setError(t("harness.steerNowFailed", { error: String((err as Error)?.message ?? err) })));
	/** One Escape waits at a time: a second press while dev3 answers means the same steers. */
	const escapeWaits = useRef<string | null>(null);
	// The box is untouched either way. A steer still on its way to dev3 is waited for: Escape right after Enter or "Steer now"
	// means that one. Refused, or answered by a turn of its own, it leaves nothing to interrupt, and nothing is stopped.
	const escape = () => {
		if (!runningRunId) return;
		const runId = runningRunId;
		const onWay = [...steersOnWay.current].filter((each) => each.taskId === taskId);
		if (onWay.length > 0) {
			if (escapeWaits.current === runId) return;
			escapeWaits.current = runId;
			return void Promise.all(onWay.map((each) => each.ids)).then((taken) => {
				if (escapeWaits.current === runId) escapeWaits.current = null;
				const steerIds = [...new Set([...pendingSteers, ...taken.flat()])];
				if (steerIds.length > 0) void interruptFor(runId, steerIds);
			});
		}
		if (pendingSteers.length > 0) return void interruptFor(runId, pendingSteers);
		if (steersSeen.current.landedAt && performance.now() - steersSeen.current.landedAt < STEER_LANDED_GRACE_MS) return;
		const answered = steersAnswered.current;
		if (answered?.taskId === taskId && (answered.taken || answered.runId !== runId) && performance.now() - answered.at < STEER_LANDED_GRACE_MS) return;
		stop();
	};
	useEffect(() => {
		if (!escapeRef) return;
		escapeRef.current = running ? escape : null;
		return () => {
			escapeRef.current = null;
		};
	});

	/** The key now held already did its work here: its repeats must not send the draft that comes back, nor move the focus. */
	const pressSpent = useRef(false);
	const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
		if (!e.repeat) pressSpent.current = false;
		else if (pressSpent.current) return e.preventDefault();
		if (suggesting && !e.nativeEvent.isComposing) {
			// Shift+arrows select text here as in any field, the open menu included.
			if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !e.shiftKey) {
				e.preventDefault();
				const step = e.key === "ArrowDown" ? 1 : -1;
				setActiveIndex((active + step + suggestions.length) % suggestions.length);
				return;
			}
			if (e.key === "Tab" || (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.shiftKey)) {
				const chosen = suggestions[active];
				// A command typed in full runs on Enter instead of being offered again.
				if (!(e.key === "Enter" && chosen.insert.trim() === text.trim() && command)) {
					e.preventDefault();
					if (e.key === "Tab") pressSpent.current = true;
					accept(chosen);
					return;
				}
			}
			if (e.key === "Escape") {
				e.preventDefault();
				setDismissedAt(text);
				return;
			}
		}
		if (editing && e.key === "Escape" && !e.nativeEvent.isComposing) {
			e.preventDefault();
			endEdit();
			return;
		}
		// Literal Control on every platform, ⌘S stays the app's; only this box claims it, so the browser keeps it elsewhere.
		if (!e.nativeEvent.isComposing && matchesShortcut(e.nativeEvent, "harness-stash", { typing: false })) {
			e.preventDefault();
			stashOrRestore();
			return;
		}
		// Tab with a draft queues it for after the run, or sends it as Enter does when no run works. Nothing to send: Tab
		// moves the focus. 229: WebKit's keydown that ends a composition. A Tab held since another control only passes by.
		const composing = e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229;
		if (!composing && !e.repeat && matchesShortcut(e.nativeEvent, "harness-queue", { typing: false })) {
			const sendable = !running && (command ? canRun : canSend);
			if (steering || sendable || ((sending || isAttaching) && hasDraft)) {
				e.preventDefault();
				pressSpent.current = true;
				if (steering) void enqueue();
				else if (sendable) void send(true);
				return;
			}
		}
		// typing: false — this box is the field; its own ↑ is meant for it, not left to typing.
		const pullable = !editing && text === "" && images.length === 0 && pastes.length === 0 && !browses.has(taskId) ? newestQueued : undefined;
		if ((pullable || (!editing && onEditLast && text === "")) && !e.nativeEvent.isComposing && matchesShortcut(e.nativeEvent, "harness-edit-last", { typing: false })) {
			e.preventDefault();
			if (pullable) void pullBack(pullable.id);
			else onEditLast?.();
			return;
		}
		// ↑ from the first line recalls an older prompt of this chat, ↓ from the last line comes back toward the draft.
		const input = e.currentTarget;
		if (!editing && !e.nativeEvent.isComposing) {
			const older = matchesShortcut(e.nativeEvent, "harness-history-prev", { typing: false }) && caretOnFirstLine(input.value, input.selectionStart, input.selectionEnd);
			const newer = !older && matchesShortcut(e.nativeEvent, "harness-history-next", { typing: false }) && caretOnLastLine(input.value, input.selectionStart, input.selectionEnd);
			if ((older || newer) && browseStep(older)) {
				e.preventDefault();
				return;
			}
		}
		if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
		const explicit = e.metaKey || e.ctrlKey;
		// On a phone Enter is a newline; Send sends. Elsewhere Shift+Enter is the newline.
		if (explicit || (!e.shiftKey && !isTouchPrimary())) {
			e.preventDefault();
			void send();
		}
	};

	const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
		const files = filesOf(e.clipboardData?.files);
		if (files.length === 0) return pasteText(e);
		if (!attachable) return void refuseFiles(files);
		// A page's caption still pastes; a copied file's own name is not text the user meant (review 2693 N6).
		const pasted = e.clipboardData.types.includes("text/plain") ? e.clipboardData.getData("text/plain").trim() : "";
		const names = new Set(files.map((file) => file.name));
		if (!pasted || pasted.split(/\r?\n/).every((line) => names.has(line.trim()))) e.preventDefault();
		void attach(files, false);
	};
	// A long paste becomes a chip instead of filling the box (A2); a short one types as always.
	const pasteText = (e: ClipboardEvent<HTMLTextAreaElement>) => {
		if (!attachable) return;
		const pasted = chipText(e.clipboardData?.getData("text/plain") ?? "");
		if (pasted === null) return;
		e.preventDefault();
		const reason = pasteRefusal(pastesRef.current, text, pasted);
		if (reason) return setRefused([reason]);
		updatePastes([...pastesRef.current, trayPaste(pasted)]);
		setRefused([]);
	};
	// Its own drop: `attach` decides what each file becomes, and the browser never opens it.
	const onDragOver = (e: DragEvent<HTMLDivElement>) => {
		if (!hasFiles(e.dataTransfer)) return;
		e.preventDefault();
		e.stopPropagation();
		if (attachable) setDragging(true);
	};
	const onDrop = (e: DragEvent<HTMLDivElement>) => {
		if (!hasFiles(e.dataTransfer)) return;
		e.preventDefault();
		e.stopPropagation();
		setDragging(false);
		if (attachable) void attach(filesOf(e.dataTransfer.files), true);
		else refuseFiles(filesOf(e.dataTransfer.files));
	};

	const startsWithNote = newerVersion || (!hibernated && (!choice || (pickModel && !running) || !!editing));
	return (
		<div
			className="dev3-ui harness-composer bg-base py-1.5"
			data-testid="harness-composer"
			data-chat-edge={startsWithNote ? "line" : "frame"}
			onDragOver={onDragOver}
			onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDragging(false)}
			onDrop={onDrop}
		>
			<div className={`${HARNESS_COLUMN} flex flex-col gap-2`}>
				{newerVersion && (
					<p className="text-xs text-fg-2 text-pretty" data-testid="harness-newer-version">
						{t("harness.newerVersion")}
					</p>
				)}
				{hibernated && <HarnessSleepCard id={sleepNoteId} terminalAgents={terminalAgents} waking={waking || sending} onWake={onWake && (() => void wake())} />}
				{borrowed && !recovering && <BorrowedSignInNotice account={{ id: borrowed.id, label: borrowed.label, named: borrowed.named }} borrowed={borrowed.borrowed!} />}
				{!choice && !composer.needsModel && !(borrowed && !borrowed.borrowed?.endsAt) && (
					<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-2" data-testid="harness-no-account">
						<span>{t(NO_ACCOUNT_MESSAGE[account?.status ?? "none"])}</span>
						{/* Settings can sign an account in; another signed-in account is one pick away in the settings chip. */}
						{(!account || account.status === "signed-out" || !switchable) && (
							<button
								type="button"
								className="px-2.5 py-1 text-xs"
								onClick={() => navigate({ screen: "settings", section: "accounts" })}
							>
								{t("harness.openAccounts")}
							</button>
						)}
					</div>
				)}
				{(pickModel || composer.needsModel) && !running && (
					<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-2" data-testid="harness-pick-model">
						<span className="text-pretty">{t(composer.needsModel ? "harness.modelFirst" : "harness.modelMustPick")}</span>
						<button type="button" className="px-2.5 py-1 text-xs" onClick={() => openChip("model")}>
							{t("harness.modelChoose")}
						</button>
					</div>
				)}
				{editing && (
					<div className="flex items-center gap-2 text-xs text-fg-2" data-testid="harness-editing">
						<span id="harness-editing-note" className="min-w-0 flex-1 text-pretty">{t("harness.editing")}</span>
						<button type="button" onClick={endEdit} className={`ghost shrink-0 px-2 py-1 text-xs ${TOUCH_TARGET}`} data-testid="harness-edit-cancel">
							{t("harness.editCancel")}
						</button>
					</div>
				)}
				<div className="relative flex flex-col">
				<HarnessQueueTray projectId={projectId} taskId={taskId} queue={queue} running={running} asleep={hibernated} onError={setError} onRestore={restoreEdit} onRecall={recall} decisionOpen={decisionOpen} onSteering={trackSteers} recalling={recallingOf(taskId)} />
				<div
					className={`relative flex flex-col gap-1 rounded-[22px] border border-edge bg-raised p-1.5 shadow-[0_10px_30px_rgb(var(--dev3-shadow)/0.14)] transition-[border-color,box-shadow] focus-within:border-accent focus-within:ring-[3px] focus-within:ring-accent/15 ${dragging ? "ring-2 ring-accent/60" : ""}`}
					data-testid="harness-composer-box"
					data-composer-card
					data-dragging={dragging || undefined}
				>
					{suggesting && (
						<div
							id={listId}
							role="listbox"
							aria-label={t("harness.suggestions")}
							data-open=""
							className="popover"
							style={{ position: "absolute", bottom: "calc(100% + 4px)", left: 0, right: 0, maxWidth: "none", maxHeight: "16rem" }}
							data-testid="harness-suggestions"
						>
							{suggestions.map((suggestion, index) => (
								<button
									key={suggestion.key}
									id={`${listId}-${index}`}
									type="button"
									role="option"
									tabIndex={-1}
									aria-selected={index === active}
									className={index === active ? "!bg-accent/15" : undefined}
									onMouseMove={() => setActiveIndex(index)}
									// Keeps the caret in the message box.
									onMouseDown={(e) => e.preventDefault()}
									onClick={() => accept(suggestion)}
								>
									<span className="shrink-0 font-medium">{suggestion.label}</span>
									<span className="truncate text-xs text-fg-muted">{typeof suggestion.description === "string" ? suggestion.description : t(suggestion.description.key)}</span>
									{suggestion.source && (
										<span className="ms-auto shrink-0 ps-2 text-xs text-fg-3" data-skill-source={suggestion.source}>
											{t(SKILL_SOURCE_LABELS[suggestion.source])}
										</span>
									)}
								</button>
							))}
						</div>
					)}
					{!editing && <HarnessStashStrip drafts={stashed} busy={hasDraft} keys={stashKeys} onRestore={stashOrRestore} />}
					<div className="px-1 pt-1 empty:hidden">
						<AttachmentTray projectId={projectId} taskId={taskId} images={images} pastes={pastes} refused={[...new Set([...refused, ...overAttachments, ...(overLimit ? ["messageTotal" as const] : [])])]} tooBig={tooBig} blindModel={blindModel} onRemoveImage={removeImage} onRemovePaste={removePaste} onEditPaste={editPaste} />
					</div>
					<div className="relative">
						<ComposerQuoteBackdrop input={inputRef} text={text} />
						<textarea
							ref={inputRef}
							rows={1}
							value={text}
							disabled={!writable}
							onChange={(e) => {
								uploadCaret.current = null;
								typedSinceAttach.current = true;
								if (!failure?.checking) noteFailure(taskId, null);
								updateText(e.target.value);
								setCaret(e.target.selectionStart);
							}}
							onSelect={(e) => {
								uploadCaret.current = null;
								setCaret(e.currentTarget.selectionStart);
							}}
							onKeyDown={onKeyDown}
							onBlur={() => {
								pressSpent.current = false;
							}}
							onPaste={onPaste}
							aria-label={t("harness.composerLabel")}
							aria-describedby={[hibernated ? sleepNoteId : "", editing ? "harness-editing-note" : "", shownError ? "harness-send-error" : "", pastes.some((paste) => paste.news) ? NEWS_QUOTES_ID : ""].filter(Boolean).join(" ") || undefined}
							aria-autocomplete="list"
							aria-controls={suggesting ? listId : undefined}
							aria-activedescendant={suggesting ? `${listId}-${active}` : undefined}
							placeholder={t(questionPending ? "harness.besideQuestionPlaceholder" : approvalPending ? "harness.approvalPlaceholder" : running && !editing ? "harness.steerPlaceholder" : hibernated ? "harness.asleepPlaceholder" : givesJobs ? "harness.nextJobPlaceholder" : "harness.composerPlaceholder")}
							className="relative block max-h-[11rem] min-h-[2.75rem] w-full resize-none !border-0 !bg-transparent px-2 pb-1 pt-2 font-mono text-base placeholder:truncate focus:shadow-none focus-visible:outline-none sm:text-chat"
							style={chatTextScaleStyle(textScale)}
							data-testid="harness-composer-input"
						/>
					</div>
					<div className={`flex min-w-0 items-center gap-1.5 ${COMPOSER_ROW_GAP}`} data-testid="harness-control-row">
						{choice && (
							<>
								<button
									ref={attachButton}
									type="button"
									disabled={!attachable}
									onClick={() => fileInput.current?.click()}
									aria-label={t("images.attachFiles")}
									title={t("images.attachFiles")}
									aria-busy={isAttaching}
									className={`flex size-8 shrink-0 items-center justify-center !rounded-full !p-0 text-fg-2 hover:text-fg ${ROUND_HIT_TARGET}`}
									data-testid="harness-attach"
								>
									{isAttaching ? (
										<span aria-hidden="true" className="size-3.5 rounded-full border-2 border-fg-muted/30 border-t-accent motion-safe:animate-spin" data-testid="harness-attach-uploading" />
									) : (
										<svg viewBox="0 0 16 16" aria-hidden="true" className={`size-4 ${HIT_ICON}`} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
											<path d="M8 3v10M3 8h10" />
										</svg>
									)}
								</button>
								<input
									ref={fileInput}
									type="file"
									multiple
									hidden
									tabIndex={-1}
									onChange={(e) => {
										const files = filesOf(e.currentTarget.files);
										e.currentTarget.value = "";
										void attach(files, false);
									}}
									data-testid="harness-attach-input"
								/>
							</>
						)}
						{/* One slot with and without a runnable account: recovering a signed-out chat must not remount the open panel. */}
						{(choice || switchable) && (
							<HarnessSettingsChip
								key={taskId}
								account={account}
								choice={choice}
								lists={modelLists}
								limits={limitsReport}
								onRoute={chooseRoute}
								payer={payer}
								needsModel={composer.needsModel}
								onDefaultModel={chooseDefaultModel}
								running={running}
								disabled={choice ? !writable : newerVersion}
								onOpen={refreshLists}
								mode={composer.mode}
								foreignCode={composer.foreignCode}
								onMode={onMode}
								onThinkingLevel={chooseThinkingLevel}
								contextBudgets={choice ? composer.contextBudgets : undefined}
								contextTokens={liveContext(usage)?.tokens ?? null}
								onContextBudget={choice ? onContextBudget : undefined}
								chat={{ projectId, taskId }}
								coordinator={composer.coordinator}
								open={chipOpen}
								triggerClassName={PILL_HIT_TARGET}
							/>
						)}
						{choice && <ComposerUsageMeter usage={usage} usageError={usageError} model={chosenModel} accountLimits={accountLimits} onOpen={() => void refreshHarnessUsage(projectId, taskId)} openSignal={usageOpen} />}
						{!choice && <span className="flex-1" />}
						{steering ? (
							<div className={`ms-auto flex shrink-0 items-center gap-1.5 ${COMPOSER_ROW_GAP}`}>
								<button
									type="button"
									onClick={() => void enqueue()}
									disabled={!canSteer}
									title={t("harness.queueTitle")}
									className={`ghost font-medium ${PILL_HIT_TARGET} ${STEER_ACTION}`}
									data-testid="harness-queue"
								>
									<HarnessIcon name="list-plus" className="hidden size-3.5 [@container(max-width:34rem)]:block" />
									<span className={STEER_WORD}>{t("harness.queue")}</span>
									<kbd aria-hidden="true" className={`bg-edge/35 text-fg-2 ${STEER_KEY}`}>⇥</kbd>
								</button>
								<button
									type="button"
									onClick={() => void steer()}
									disabled={!canSteer}
									title={t("harness.steerTitle")}
									className={`primary ${PILL_HIT_TARGET} ${STEER_ACTION}`}
									data-testid="harness-steer"
								>
									<HarnessIcon name="corner-up-right" className="size-3.5" />
									<span className={STEER_WORD}>{t("harness.steer")}</span>
									<kbd aria-hidden="true" className={`bg-base-ink/20 ${STEER_KEY}`}>↵</kbd>
								</button>
								<button
									type="button"
									onClick={stop}
									aria-label={t("harness.stop")}
									aria-keyshortcuts={pendingSteers.length ? undefined : "Escape"}
									title={t("harness.stop")}
									className={`flex size-8 shrink-0 items-center justify-center !rounded-full !p-0 ${ROUND_HIT_TARGET}`}
									data-testid="harness-stop"
								>
									<HarnessIcon name="stopDisc" className="size-2.5 text-fg-2" />
								</button>
							</div>
						) : running ? (
							<button
								type="button"
								onClick={stop}
								aria-keyshortcuts={pendingSteers.length ? undefined : "Escape"}
								className={`flex h-8 shrink-0 items-center gap-1.5 !rounded-full !px-3 !py-0 text-sm ${PILL_HIT_TARGET}`}
								data-testid="harness-stop"
							>
								<HarnessIcon name="stopDisc" className="size-2.5 text-fg-2" />
								{t("harness.stop")}
							</button>
						) : hibernated && !editing ? (
							<button
								type="button"
								onClick={() => void send()}
								disabled={!canSend && !canRun}
								title={sendKeys}
								className={`primary flex h-8 shrink-0 items-center gap-1.5 !rounded-full !px-3 !py-0 text-sm ${PILL_HIT_TARGET}`}
								data-testid="harness-send"
							>
								<HarnessIcon name="send-horizontal" className="size-3.5" />
								{t(sending ? "harness.waking" : command ? "harness.send" : "harness.wakeAndSend")}
							</button>
						) : (
							<button
								type="button"
								onClick={() => void send()}
								disabled={!canSend && !canRun}
								aria-label={t("harness.send")}
								title={`${t("harness.send")} (${sendKeys})`}
								className={`primary flex size-8 shrink-0 items-center justify-center !rounded-full !p-0 ${ROUND_HIT_TARGET}`}
								data-testid="harness-send"
							>
								<HarnessIcon name="send-horizontal" className={`size-4 ${HIT_ICON}`} />
							</button>
						)}
					</div>
				</div>
				{/* Lies in the composer's own bottom padding, beside the jump buttons, one line, so its coming and going moves nothing. */}
				{steering && choice && !shownError && !skillsNote && (
					<p className={`${UNDER_BOX} flex h-4 flex-wrap gap-x-3.5 overflow-hidden whitespace-nowrap px-3 text-micro leading-4 text-fg-3 max-sm:hidden [@media(pointer:coarse)]:hidden`} data-testid="harness-steer-hints">
						<span aria-hidden="true"><kbd className={HINT_KEY}>↵</kbd>{t("harness.hintSteer")}</span>
						<span aria-hidden="true"><kbd className={HINT_KEY}>⇥</kbd>{t("harness.hintQueue")}</span>
						<span aria-hidden="true"><kbd className={HINT_KEY}>⇧↵</kbd>{t("harness.hintNewline")}</span>
						<span aria-hidden="true"><kbd className={HINT_KEY}>Esc</kbd>{t(pendingSteers.length ? "harness.hintInterrupt" : "harness.hintStop")}</span>
					</p>
				)}
				{/* The hints' place, on a phone too: it goes with the first letter typed, which must not move the chat. */}
				<p
					aria-live="polite"
					title={skillsNote ?? undefined}
					className={`${UNDER_BOX} h-4 truncate px-3 text-micro leading-4 text-fg-2 empty:h-0 max-sm:mt-0 max-sm:h-3 max-sm:leading-3 [@media(pointer:coarse)]:mt-0 [@media(pointer:coarse)]:h-3 [@media(pointer:coarse)]:leading-3`}
					data-testid="harness-skills-note"
				>
					{skillsNote}
				</p>
				</div>
				<p className="sr-only" aria-live="polite">
					{stashNotice}
				</p>
				{!choice && account?.label != null && (
					<span className="flex min-w-0 items-center gap-1.5 px-1 text-xs text-fg-muted" data-testid="harness-account">
						{t("harness.account")}
						<span className="truncate text-fg-2">
							<HarnessAccountName account={{ ...account, label: account.label }} />
						</span>
					</span>
				)}
				{shownError && (
					<p id="harness-send-error" role="alert" className={`text-sm ${!error && failure?.checking ? "text-fg-2" : "text-danger-strong"} [overflow-wrap:anywhere]`} data-testid="harness-send-error">
						{shownError}
					</p>
				)}
			</div>
		</div>
	);
}

export default HarnessComposer;
