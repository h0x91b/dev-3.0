import { useCallback, useEffect, useRef, useState } from "react";
import type { AutoHibernateSuggestion } from "../../shared/auto-hibernate";
import { api } from "../rpc";
import { RPC_STATUS_EVENT } from "../diagnostics";
import { toast } from "../toast";
import AutoHibernateSuggestionModal from "./AutoHibernateSuggestionModal";

export default function AutoHibernateSuggestions({ blocked = false }: { blocked?: boolean }) {
	const [suggestion, setSuggestion] = useState<AutoHibernateSuggestion | null>(null);
	// True until checked, so nothing is presented over a dialog not yet looked for.
	const [otherDialog, setOtherDialog] = useState(true);
	const [visible, setVisible] = useState(() => document.visibilityState === "visible");
	const revision = useRef(0);
	const presentedId = useRef<string | null>(null);
	const pressed = useRef(false);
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
	// A press can close a popover at pointerdown, and a dialog mounting then would steal the click's focus.
	// So a held button keeps it away until the task after the release.
	useEffect(() => {
		let timer: number | undefined;
		const press = (event: PointerEvent) => {
			if (event.button !== 0) return;
			window.clearTimeout(timer);
			pressed.current = true;
		};
		const release = () => {
			window.clearTimeout(timer);
			timer = window.setTimeout(() => { pressed.current = false; recheck.current?.(); });
		};
		// A native menu may swallow pointerup, so contextmenu and leaving the window release too.
		const releases = ["pointerup", "pointercancel", "contextmenu"];
		window.addEventListener("pointerdown", press, true);
		for (const type of releases) window.addEventListener(type, release, true);
		// Not capture: that would also hear every element losing focus.
		window.addEventListener("blur", release);
		return () => {
			window.clearTimeout(timer);
			window.removeEventListener("pointerdown", press, true);
			for (const type of releases) window.removeEventListener(type, release, true);
			window.removeEventListener("blur", release);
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
	const respond = useCallback(async (action: "hibernate" | "snooze" | "hold", taskIds: string[]) => {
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
			onPresent={() => { presentedId.current = suggestion.id; void api.request.presentAutoHibernateSuggestion({ id: suggestion.id }).catch(error => toast.error(String(error))); }}
			onHold={() => { void respond("hold", []).catch(() => {}); }}
			onRespond={respond} />
	</div>;
}
