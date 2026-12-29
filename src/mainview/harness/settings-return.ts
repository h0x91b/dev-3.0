import { type RefObject, useEffect } from "react";
import { REPLY_ENTRY_ATTR } from "./reply-selection";
import type { ChatView, useChatWindow } from "./useChatWindow";

/** A `<settings:NAME>` button of a chat (`SettingsRefLink`). */
const SETTINGS_REF = "button[data-settings-ref]";
/** Past this the user has moved on, and a chat opens at its end again. */
const KEPT_MS = 30 * 60_000;

/** The button that took the user to Settings: a chat view is gone while they are there, and opens at its end. */
interface LeftFrom {
	chatId: string;
	sessionId: string;
	entryId: string;
	/** Which of the message's buttons. */
	nth: number;
	at: number;
}
let left: LeftFrom | null = null;

const buttonsOf = (stream: Element, entryId: string) => [...stream.querySelectorAll<HTMLElement>(`[${REPLY_ENTRY_ATTR}="${CSS.escape(entryId)}"] ${SETTINGS_REF}`)];

/** Brings a user who comes back from Settings to the button they pressed, with the focus on it. */
export function useSettingsReturn(chatId: string, sessionId: string | undefined, paging: ReturnType<typeof useChatWindow>, view: RefObject<ChatView | null>): void {
	const { reveal } = paging.nav;
	useEffect(() => {
		if (!sessionId) return;
		const onClick = (event: globalThis.MouseEvent) => {
			const button = (event.target as Element | null)?.closest?.<HTMLElement>(SETTINGS_REF);
			const stream = view.current?.stream();
			const entryId = button?.closest(`[${REPLY_ENTRY_ATTR}]`)?.getAttribute(REPLY_ENTRY_ATTR);
			if (button && entryId && stream?.contains(button)) left = { chatId, sessionId, entryId, nth: buttonsOf(stream, entryId).indexOf(button), at: Date.now() };
		};
		// Capture: the button itself stops the click.
		document.addEventListener("click", onClick, true);
		return () => document.removeEventListener("click", onClick, true);
	}, [chatId, sessionId, view]);
	useEffect(() => {
		const from = left;
		if (!sessionId || from?.chatId !== chatId) return;
		if (from.sessionId !== sessionId || Date.now() - from.at > KEPT_MS) {
			left = null;
			return;
		}
		const button = () => {
			const stream = view.current?.stream();
			return (stream && buttonsOf(stream, from.entryId)[from.nth]) ?? null;
		};
		void reveal({ sessionId, entryId: from.entryId }, { target: button }).then((result) => {
			if (result === "superseded" || left !== from) return;
			left = null;
			if (result === "shown") button()?.focus({ preventScroll: true });
		});
	}, [chatId, sessionId, reveal, view]);
}
