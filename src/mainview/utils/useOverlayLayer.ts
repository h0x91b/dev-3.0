import { useEffect, useRef, type RefObject } from "react";
import { registerOverlayLayer } from "./overlay-layers";
import { useLiftOverDialog } from "./useLiftOverDialog";
import { useInsideAgentRequestDialog } from "../components/AgentRequestDialogScope";
import { AGENT_REQUEST_DIALOG_ATTR } from "../user-input-activity";

/**
 * Wire a portalled panel (dropdown / anchored popover / menu) into the app's
 * overlay-layer stack so Tab reaches it, Escape dismisses it before the
 * surrounding modal, and moving focus away closes it.
 *
 * Use this INSTEAD of `useEscapeKey` in a portalled panel — see
 * `utils/overlay-layers.ts` for why a panel's own Escape listener loses to the
 * modal that opened it.
 *
 * @param panelRef  the portalled panel element
 * @param onDismiss close the panel (also runs on Escape and on focus leaving)
 * @param triggerRef the control that opened it; focus landing there is "inside"
 * @param autoFocus  move focus to the panel's first focusable on mount. Off by
 *                   default: components with their own roving focus (a listbox
 *                   with `aria-activedescendant`) keep focus on the trigger.
 */
export function useOverlayLayer(
	panelRef: RefObject<HTMLElement | null>,
	{
		onDismiss,
		triggerRef,
		autoFocus = false,
	}: {
		onDismiss: () => void;
		triggerRef?: RefObject<HTMLElement | null>;
		autoFocus?: boolean;
	},
): void {
	// Read through a ref so a re-rendered closure never leaves the stack holding
	// a stale dismiss callback.
	const dismissRef = useRef(onDismiss);
	dismissRef.current = onDismiss;
	const insideAgentRequest = useInsideAgentRequestDialog();
	useLiftOverDialog(panelRef, () => triggerRef?.current);

	useEffect(() => {
		const panel = panelRef.current;
		if (!panel) return;

		const unregister = registerOverlayLayer(panel, () => dismissRef.current());
		// Portalled out of the agent's dialog, so it carries the dialog's marker itself.
		if (insideAgentRequest) panel.setAttribute(AGENT_REQUEST_DIALOG_ATTR, "");

		if (autoFocus) {
			panel.querySelector<HTMLElement>("[data-overlay-autofocus]")?.focus();
		}

		// Keyboard dismissal on the way out: the document-level `mousedown`
		// handlers each panel already has only cover the pointer.
		function onFocusOut(e: FocusEvent) {
			const next = e.relatedTarget as Node | null;
			if (!next) return;
			if (panel?.contains(next)) return;
			if (triggerRef?.current?.contains(next)) return;
			dismissRef.current();
		}
		panel.addEventListener("focusout", onFocusOut);
		return () => {
			panel.removeEventListener("focusout", onFocusOut);
			unregister();
		};
	// The panel element identity is stable for the panel's lifetime, and
	// onDismiss is read at dismissal time via the registered closure.
	// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);
}

/**
 * A hover preview (a `<seq:N>` card, a PR status popover) while it is open: Escape
 * closes it before any dialog behind it answers, yet Tab never gets trapped in it.
 */
export function useHoverPreviewLayer(panelRef: RefObject<HTMLElement | null>, open: boolean, onDismiss: () => void): void {
	const dismissRef = useRef(onDismiss);
	dismissRef.current = onDismiss;
	const insideAgentRequest = useInsideAgentRequestDialog();
	useEffect(() => {
		const panel = panelRef.current;
		if (!open || !panel) return;
		if (insideAgentRequest) panel.setAttribute(AGENT_REQUEST_DIALOG_ATTR, "");
		return registerOverlayLayer(panel, () => dismissRef.current(), { passive: true });
	}, [open, panelRef, insideAgentRequest]);
}
