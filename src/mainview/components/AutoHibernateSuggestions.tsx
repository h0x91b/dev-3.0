import { useCallback, useEffect, useRef, useState } from "react";
import type { AutoHibernateSuggestion, HibernateSuggestionAction } from "../../shared/auto-hibernate";
import { api } from "../rpc";
import { RPC_STATUS_EVENT } from "../diagnostics";
import { toast } from "../toast";
import AutoHibernateSuggestionModal from "./AutoHibernateSuggestionModal";

// A tap may produce no click, so a touch or pen release ends the press by itself after this long.
const TAP_CLICK_FALLBACK_MS = 400;

export default function AutoHibernateSuggestions({ blocked = false }: { blocked?: boolean }) {
	const [suggestion, setSuggestion] = useState<AutoHibernateSuggestion | null>(null);
	// True until checked, so nothing is presented over a dialog not yet looked for.
	const [otherDialog, setOtherDialog] = useState(true);
	const [visible, setVisible] = useState(() => document.visibilityState === "visible");
	const revision = useRef(0);
	const presentedId = useRef<string | null>(null);
	const pressed = useRef<{ pointerId: number; tap: boolean; lifted: boolean } | null>(null);
	const recheck = useRef<(() => void) | null>(null);
	useEffect(() => {
		let cancelled = false;
		const restore = () => {
			const at = ++revision.current;
			void api.request.getAutoHibernateSuggestion?.({})?.then(value => {
				if (!cancelled && at === revision.current) setSuggestion(value);
			}).catch(() => {});
		};
		const changed = (event: Event) => {
			revision.current++;
			setSuggestion((event as CustomEvent<{ suggestion: AutoHibernateSuggestion | null }>).detail.suggestion);
		};
		window.addEventListener("rpc:autoHibernateSuggestionChanged", changed);
		window.addEventListener(RPC_STATUS_EVENT, restore);
		restore();
		return () => {
			cancelled = true;
			window.removeEventListener("rpc:autoHibernateSuggestionChanged", changed);
			window.removeEventListener(RPC_STATUS_EVENT, restore);
		};
	}, []);
	// A dialog opening mid-press lets the click move focus behind it or get lost, and a tap can land on it.
	// So a press keeps it away until the click, or the task after a mouse release.
	useEffect(() => {
		let timer: number | undefined;
		const release = (delay: number) => {
			if (!pressed.current) return;
			window.clearTimeout(timer);
			timer = window.setTimeout(() => { pressed.current = null; recheck.current?.(); }, delay);
		};
		const releaseNow = () => release(0);
		// Only the pointer that started the press ends it: not a second finger, nor a mouse beside a touch.
		const press = (event: PointerEvent) => {
			if (!event.isPrimary || event.button !== 0) return;
			window.clearTimeout(timer);
			pressed.current = { pointerId: event.pointerId, tap: event.pointerType === "touch" || event.pointerType === "pen", lifted: false };
		};
		const own = (event: PointerEvent) => event.pointerId === pressed.current?.pointerId;
		// Touch and pen send mousedown, focus and click in a later task than pointerup.
		const pointerUp = (event: PointerEvent) => {
			if (!pressed.current || !own(event)) return;
			pressed.current.lifted = true;
			release(pressed.current.tap ? TAP_CLICK_FALLBACK_MS : 0);
		};
		// A release over a frame can go missing: the next move shows the button is up. Once, or a run of moves would put it off.
		const pointerMove = (event: PointerEvent) => {
			if (!pressed.current || !own(event) || pressed.current.tap || pressed.current.lifted || event.buttons & 1) return;
			pressed.current.lifted = true;
			releaseNow();
		};
		const pointerCancel = (event: PointerEvent) => { if (own(event)) releaseNow(); };
		// A native menu may swallow a mouse's pointerup; a long press raises the menu with the finger still down.
		const contextMenu = () => { if (!pressed.current?.tap) releaseNow(); };
		// A click from the keyboard can come while the pointer is still down.
		const click = () => { if (pressed.current?.lifted) releaseNow(); };
		const listening = new AbortController();
		const options = { capture: true, signal: listening.signal };
		window.addEventListener("pointerdown", press, options);
		window.addEventListener("pointerup", pointerUp, options);
		window.addEventListener("pointermove", pointerMove, options);
		window.addEventListener("pointercancel", pointerCancel, options);
		window.addEventListener("contextmenu", contextMenu, options);
		window.addEventListener("click", click, options);
		// WebKit's native drag may send neither pointerup nor pointercancel.
		window.addEventListener("dragend", releaseNow, options);
		// Not capture: that would also hear every element losing focus.
		window.addEventListener("blur", releaseNow, { signal: listening.signal });
		return () => {
			window.clearTimeout(timer);
			listening.abort();
		};
	}, []);
	const pending = suggestion !== null;
	useEffect(() => {
		if (!pending) return;
		// Only a rendered dialog counts: closed popovers and hidden tabs keep theirs mounted.
		// Older WebKit has no checkVisibility, so client rects stand in for it there.
		const check = () => {
			const open = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')]
				.some(element => !element.closest("[data-auto-hibernate-dialog]") && (element.checkVisibility?.() ?? element.getClientRects().length > 0));
			if (open || !pressed.current) setOtherDialog(open);
		};
		recheck.current = check;
		check();
		const observer = new MutationObserver(check);
		observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-open", "inert", "role"] });
		return () => { recheck.current = null; observer.disconnect(); setOtherDialog(true); };
	}, [pending]);
	useEffect(() => {
		const changed = () => setVisible(document.visibilityState === "visible");
		document.addEventListener("visibilitychange", changed);
		return () => document.removeEventListener("visibilitychange", changed);
	}, []);
	const respond = useCallback(async (action: HibernateSuggestionAction, taskIds: string[]) => {
		if (!suggestion) return;
		try { await api.request.respondAutoHibernateSuggestion({ id: suggestion.id, action, taskIds }); }
		catch (error) { toast.error(String(error)); throw error; }
	}, [suggestion]);
	useEffect(() => {
		if (suggestion?.autoConfirmAt && presentedId.current === suggestion.id && (blocked || otherDialog || !visible)) void respond("hold", []).catch(() => {});
	}, [suggestion?.autoConfirmAt, blocked, otherDialog, visible, respond]);
	if (!suggestion || blocked || otherDialog || !visible) return null;
	return <div data-auto-hibernate-dialog>
		<AutoHibernateSuggestionModal key={suggestion.id} suggestion={suggestion}
			onPresent={() => { presentedId.current = suggestion.id; void api.request.presentAutoHibernateSuggestion({ id: suggestion.id }).catch(error => toast.error(String(error), { background: true })); }}
			onHold={() => { void respond("hold", []).catch(() => {}); }}
			onRespond={respond} />
	</div>;
}
