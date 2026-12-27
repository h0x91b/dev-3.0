import { useCallback, useEffect, useRef, useState } from "react";
import type { HarnessConversationEvent } from "../../shared/harness-conversation";
import type { MessageOfferView } from "../../shared/message-offers";
import type { Task } from "../../shared/types";
import { RPC_STATUS_EVENT } from "../diagnostics";
import { api } from "../rpc";

/** Recipient events that can change what the card says: never streamed text, tools or figures. */
const TELLING_EVENTS: ReadonlySet<HarnessConversationEvent["kind"]> = new Set([
	"turn-started", "turn-ended", "steer-delivered", "queued", "restarted", "questions", "approval",
]);
const REFRESH_MS = 300;

interface OfferHandle {
	offer: MessageOfferView | null;
	error: string | null;
	sending: boolean;
	send: () => Promise<void>;
	/** Takes back a click that waits for a restart. */
	cancel: () => Promise<void>;
	reload: () => void;
}

/** One inline task button as the host sees it, re-read when its recipient or its own state moves. */
export function useMessageOffer(projectId: string, taskId: string, offerId: string): OfferHandle {
	const [offer, setOffer] = useState<MessageOfferView | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [sending, setSending] = useState(false);
	// A ref: two clicks in one render both read the same state.
	const inFlight = useRef(false);
	// Reads may answer out of order; only the newest one is shown.
	const newest = useRef(0);
	const apply = useCallback(async (read: () => Promise<MessageOfferView>) => {
		const turn = ++newest.current;
		try {
			const view = await read();
			if (turn !== newest.current) return;
			setOffer(view);
			setError(null);
		} catch (err) {
			if (turn === newest.current) setError(String((err as Error)?.message ?? err));
		}
	}, []);
	const load = useCallback(() => apply(() => api.request.getMessageOffer({ projectId, taskId, offerId })), [apply, projectId, taskId, offerId]);

	useEffect(() => {
		setOffer(null);
		void load();
		return () => {
			newest.current++;
		};
	}, [load]);

	const recipient = offer?.recipient;
	const settled = offer?.state.kind === "sent" || offer?.state.kind === "typed" || offer?.state.kind === "unknown";
	const held = offer?.state.kind === "held";
	useEffect(() => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const refresh = () => {
			timer ??= setTimeout(() => {
				timer = undefined;
				void load();
			}, REFRESH_MS);
		};
		const onOffer = (event: Event) => {
			if ((event as CustomEvent<{ offerId: string }>).detail?.offerId === offerId) refresh();
		};
		const onConversation = (event: Event) => {
			const detail = (event as CustomEvent<HarnessConversationEvent>).detail;
			if (detail?.taskId === recipient?.conversationId && TELLING_EVENTS.has(detail.kind)) refresh();
		};
		const onTask = (event: Event) => {
			const id = (event as CustomEvent<{ task?: Task }>).detail?.task?.id;
			if (id && (id === recipient?.taskId || taskId.startsWith(id))) refresh();
		};
		// The dev3 that sends a held click is not the one this page spoke to: what became of it is read once the new one answers.
		const onConnection = (event: Event) => {
			if ((event as CustomEvent<{ state: string }>).detail?.state === "connected") refresh();
		};
		window.addEventListener("rpc:messageOfferChanged", onOffer);
		if (held) window.addEventListener(RPC_STATUS_EVENT, onConnection);
		if (recipient && !settled) {
			window.addEventListener("rpc:harnessConversationEvent", onConversation);
			window.addEventListener("rpc:taskUpdated", onTask);
			window.addEventListener("focus", refresh);
		}
		return () => {
			clearTimeout(timer);
			window.removeEventListener("rpc:messageOfferChanged", onOffer);
			window.removeEventListener(RPC_STATUS_EVENT, onConnection);
			window.removeEventListener("rpc:harnessConversationEvent", onConversation);
			window.removeEventListener("rpc:taskUpdated", onTask);
			window.removeEventListener("focus", refresh);
		};
	}, [load, offerId, taskId, recipient?.taskId, recipient?.conversationId, settled, held]);

	const press = useCallback(async (method: "sendMessageOffer" | "cancelMessageOffer") => {
		if (inFlight.current) return;
		inFlight.current = true;
		setSending(true);
		try {
			await apply(() => api.request[method]({ projectId, taskId, offerId }));
		} finally {
			inFlight.current = false;
			setSending(false);
		}
	}, [apply, projectId, taskId, offerId]);

	return { offer, error, sending, send: useCallback(() => press("sendMessageOffer"), [press]), cancel: useCallback(() => press("cancelMessageOffer"), [press]), reload: () => void load() };
}
