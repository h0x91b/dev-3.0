/**
 * Copy text to the clipboard, resilient to remote/mobile constraints.
 *
 * `navigator.clipboard.writeText` requires a secure context — which a phone
 * reaching `dev3 remote` over plain http on the LAN often is NOT. When it is
 * missing or rejects, fall back to a hidden `<textarea>` + `execCommand("copy")`
 * so copying still works on those devices. Returns whether the copy succeeded.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
	try {
		if (navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		/* fall through to the execCommand path */
	}
	// The textarea has to take focus to be copied from; hand it back so a keyboard user stays put.
	const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
	const ta = document.createElement("textarea");
	try {
		ta.value = text;
		ta.setAttribute("readonly", "");
		ta.style.position = "fixed";
		ta.style.top = "0";
		ta.style.left = "0";
		ta.style.opacity = "0";
		document.body.appendChild(ta);
		ta.focus();
		ta.select();
		return document.execCommand("copy");
	} catch {
		return false;
	} finally {
		ta.remove();
		focused?.focus({ preventScroll: true });
	}
}

/**
 * Copy text without touching the page's selection or focus, for copies made while the user's
 * selection must stay on screen. Without the async clipboard it answers the browser's own `copy`
 * command instead of selecting a hidden textarea, which would replace the selection.
 */
export async function copyTextKeepingSelection(text: string): Promise<boolean> {
	try {
		if (navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		/* fall through to the copy-event path */
	}
	let written = false;
	const onCopy = (event: ClipboardEvent) => {
		if (!event.clipboardData) return;
		event.clipboardData.setData("text/plain", text);
		event.preventDefault();
		written = true;
	};
	document.addEventListener("copy", onCopy, true);
	try {
		return document.execCommand("copy") && written;
	} catch {
		return false;
	} finally {
		document.removeEventListener("copy", onCopy, true);
	}
}
