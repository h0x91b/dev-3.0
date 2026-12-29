import { createContext, type HTMLAttributes, type SyntheticEvent, useCallback, useContext, useMemo, useRef, useSyncExternalStore } from "react";
import { type ButtonReplyRefusal, type ButtonReplyResult, buttonReplyText, MAX_BUTTON_REPLIES, MAX_BUTTON_REPLY_CHARS } from "../../shared/extension-reply";
import type { HarnessConversation } from "../../shared/harness-conversation";
import { guessMediaKind, mediaSource } from "../../shared/inline-media-source";
import { ACTIVE_STATUSES, type Task } from "../../shared/types";
import { MAX_IMAGES_PER_REPLY } from "../components/pr-review/reply-files";
import { RPC_STATUS_EVENT } from "../diagnostics";
import { DeliveryUnknownError, sendOnce } from "../harness/send-delivery";
import { type TFunction, type TranslationKey, useT } from "../i18n";
import { api, getRpcConnectionState } from "../rpc";
import { toast } from "../toast";
import type { HarnessActions } from "./public";

/** The chat an extension's block stands in. */
export interface ReplyChat {
	projectId: string;
	/** The chat's key (`harnessConversationKey`). */
	taskId: string;
	/** Why it takes no message from an extension now; null when it does. */
	blocked: ButtonReplyRefusal | null;
	/** Called as a message goes; what it returns, once it went. */
	onSending?: () => () => void;
}

/** Absent where there is no chat to answer in: a block there cannot reply. */
export const ReplyChatContext = createContext<ReplyChat | null>(null);

/** Why this chat takes no message from an extension. The host checks again. */
export function replyBlocked(conversation: Pick<HarnessConversation, "newerVersion" | "composer" | "handoff"> | null, task: Partial<Pick<Task, "status">> | undefined, asleep: boolean): ButtonReplyRefusal | null {
	if (task?.status && !ACTIVE_STATUSES.includes(task.status)) return "closed";
	if (!conversation || conversation.newerVersion || conversation.handoff?.state === "preparing") return "closed";
	if (conversation.composer.foreignCode) return "foreign-code";
	return asleep ? "asleep" : null;
}

const spent = new WeakSet<Event>();

/**
 * Whether the user pressed something just now, once per press: a trusted click or key press that is still being
 * dispatched, so nothing said later, on a timer or while drawing, rides on it. It guards against an extension's
 * mistakes; an extension's code has the page's own rights and could go around it.
 */
export function takePress(event: Event | null, activation: Pick<UserActivation, "hasBeenActive"> | undefined = navigator.userActivation): boolean {
	if (!event?.isTrusted || event.eventPhase === 0 || spent.has(event)) return false;
	if (event.type !== "click" && !(event.type === "keydown" && !(event as KeyboardEvent).repeat)) return false;
	// Not `isActive`: whatever else the press sets off, such as dev3 going fullscreen on the first one, uses that up first.
	if (activation && !activation.hasBeenActive) return false;
	spent.add(event);
	return true;
}

const REFUSAL: Record<Exclude<ButtonReplyRefusal, "not-pressed">, TranslationKey> = {
	"bad-text": "harness.buttonBadText",
	"too-many": "harness.buttonTooMany",
	asleep: "harness.buttonAsleep",
	"foreign-code": "harness.buttonForeignCode",
	closed: "harness.buttonClosed",
	offline: "harness.buttonOffline",
	failed: "harness.buttonFailed",
};

/** The refusal shown last, while its toast is still up: more presses add no second one. */
let shown: { reason: ButtonReplyRefusal; at: number } | null = null;
const TOAST_MS = 4_000;

async function send(chat: ReplyChat | null, itemId: string, said: unknown, t: TFunction): Promise<ButtonReplyResult> {
	// Told to the user as well: an extension that ignores the result must not leave them with a dead button.
	const refused = (reason: Exclude<ButtonReplyRefusal, "not-pressed">): ButtonReplyResult => {
		const at = Date.now();
		if (shown?.reason !== reason || at - shown.at > TOAST_MS) {
			shown = { reason, at };
			toast.error(t(REFUSAL[reason], { max: String(MAX_BUTTON_REPLY_CHARS), count: String(MAX_BUTTON_REPLIES) }), { durationMs: TOAST_MS });
		}
		return { sent: false, reason };
	};
	const text = buttonReplyText(said);
	if (!text) return refused("bad-text");
	if (!chat || chat.blocked) return refused(chat?.blocked && chat.blocked !== "not-pressed" ? chat.blocked : "closed");
	if (getRpcConnectionState() !== "connected") return refused("offline");
	const { projectId, taskId } = chat;
	const landed = chat.onSending?.();
	try {
		const result = await sendOnce({ projectId, taskId }, (sendId) => api.request.sendHarnessButtonReply({ projectId, taskId, itemId, text, sendId }));
		if (!result.sent) return refused(result.reason === "not-pressed" ? "failed" : result.reason);
		landed?.();
		return { sent: true };
	} catch (err) {
		if (!(err instanceof DeliveryUnknownError)) console.error(`[harness reply] ${itemId}`, err);
		toast.error(err instanceof DeliveryUnknownError ? t("harness.sendUnknown", { error: err.message }) : t("harness.buttonFailed"));
		return { sent: false, reason: "failed" };
	}
}

/** A file of the task's worktree as `<media>` would show it: a picture's data, or a stream of a sound or video. */
async function fileUrl(chat: ReplyChat, src: string): Promise<string | null> {
	if (mediaSource(src).at !== "worktree") return null;
	const { projectId, taskId } = chat;
	const kind = guessMediaKind(src);
	if (kind === "image") return (await api.request.readHarnessImage({ projectId, taskId, src })).dataUrl;
	return kind === "audio" || kind === "video" ? ((await api.request.getHarnessMediaUrl({ projectId, taskId, src }))?.url ?? null) : null;
}

function onConnection(changed: () => void): () => void {
	window.addEventListener(RPC_STATUS_EVENT, changed);
	return () => window.removeEventListener(RPC_STATUS_EVENT, changed);
}
const isConnected = () => getRpcConnectionState() === "connected";

/**
 * What item `itemId` may do in the chat around it, and the handlers its element needs: React hands a press inside it,
 * a portal's too, to them before the extension's own handler runs.
 */
export function useChatActions(itemId: string): { actions: HarnessActions; pressed: Pick<HTMLAttributes<HTMLElement>, "onClickCapture" | "onKeyDownCapture"> } {
	const t = useT();
	const chat = useContext(ReplyChatContext);
	const connected = useSyncExternalStore(onConnection, isConnected);
	const press = useRef<Event | null>(null);
	const latest = useRef({ chat, t });
	latest.current = { chat, t };
	const note = useCallback((event: SyntheticEvent) => {
		press.current = event.nativeEvent;
	}, []);
	const pressed = useMemo(() => ({ onClickCapture: note, onKeyDownCapture: note }), [note]);
	const reply = useCallback(async (text: string): Promise<ButtonReplyResult> => {
		if (takePress(press.current)) return send(latest.current.chat, itemId, text, latest.current.t);
		console.warn(`[harness reply] ${itemId}: reply() was not called in the handler of the user's click or key press, or twice in one. Nothing was sent.`);
		return { sent: false, reason: "not-pressed" };
	}, [itemId]);
	const where = chat && `${chat.projectId}/${chat.taskId}`;
	const mediaUrl = useMemo(() => {
		const urls = new Map<string, Promise<string | null>>();
		return (path: string): Promise<string | null> => {
			const src = String(path ?? "");
			const { chat: here } = latest.current;
			const known = urls.get(src);
			if (known || !here || urls.size >= MAX_IMAGES_PER_REPLY) return known ?? Promise.resolve(null);
			const url = fileUrl(here, src).catch(() => null);
			urls.set(src, url);
			return url;
		};
	}, [where]);
	const canReply = !!chat && !chat.blocked && connected;
	const actions = useMemo<HarnessActions>(() => ({ reply, canReply, mediaUrl }), [reply, canReply, mediaUrl]);
	return { actions, pressed };
}
