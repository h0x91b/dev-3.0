/**
 * Copy text to the clipboard, resilient to remote/mobile constraints.
 *
 * `navigator.clipboard.writeText` requires a secure context — which a phone
 * reaching `dev3 remote` over plain http on the LAN often is NOT. When it is
 * missing or rejects, fall back to a hidden `<textarea>` + `execCommand("copy")`
 * so copying still works on those devices. Returns whether the copy succeeded.
 */
export async function copyTextToClipboard(source: string | Promise<string>): Promise<boolean> {
	if (typeof source !== "string") return copyLoadingText(source);
	const text = source;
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
 * Text still being read. WebKit lets the clipboard be written only within the click, so it is handed the promise at
 * once; elsewhere, and where that is refused, the text is copied when it arrives.
 */
async function copyLoadingText(loading: Promise<string>): Promise<boolean> {
	try {
		if (navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
			const blob = loading.then((text) => new Blob([text], { type: "text/plain" }));
			// A refused write never looks at it: a failed read is answered below.
			blob.catch(() => {});
			await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
			return true;
		}
	} catch {
		/* fall through: a browser without promised items may still copy the text once it is here */
	}
	try {
		return await copyTextToClipboard(await loading);
	} catch {
		return false;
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
	return copyThroughCopyEvent(text);
}

/** Answers the browser's own `copy` command: no focus, no selection, and true only when the text was handed over. */
function copyThroughCopyEvent(text: string): boolean {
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

/** A write still unanswered by then counts as failed: some webviews leave the promise open for good. */
const CLIPBOARD_ANSWER_MS = 2_000;

/**
 * Copy from inside a click, for text the user is about to rely on. The synchronous way goes first, while the click still
 * counts: once the async clipboard has refused, that moment has passed and nothing else may write. Never hangs, and
 * true only when the browser confirmed it. Leaves the page's focus and selection alone.
 */
export async function copyTextInClick(text: string): Promise<boolean> {
	if (copyThroughCopyEvent(text)) return true;
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		if (!navigator.clipboard?.writeText) return false;
		return await Promise.race([
			navigator.clipboard.writeText(text).then(() => true),
			new Promise<boolean>((resolve) => {
				timer = setTimeout(() => resolve(false), CLIPBOARD_ANSWER_MS);
			}),
		]);
	} catch {
		return false;
	} finally {
		clearTimeout(timer);
	}
}
