import { useEffect, useRef, useState, type RefObject } from "react";
import { useT } from "../i18n";
import { api } from "../rpc";
import { toast } from "../toast";
import { copyTextInClick } from "../utils/clipboard";
import { writeClipboardText } from "../utils/clipboard-write";
import { isRemote } from "../utils/platform";
import BottomSheet from "./BottomSheet";

const PREVIEW_CHARS = 300;
const LOCAL_COPY_INTERACTION_MS = 30_000;

interface TerminalCopySheetProps {
	taskId: string;
	active: boolean;
	terminalRoot: RefObject<HTMLDivElement | null>;
}

function isForeground(): boolean {
	return document.visibilityState === "visible" && document.hasFocus();
}

/** The only trace of a refused copy: the terminal itself leaves a task's copies to this sheet. */
function logRefusedCopy(taskId: string, len: number): void {
	try {
		api.request.logRendererDiagnostic({
			level: "warn",
			tag: "terminal-copy",
			message: "osc52 clipboard write refused",
			extra: { taskId: taskId.slice(0, 8), len },
		})?.catch(() => {});
	} catch {
		/* diagnostics only */
	}
}

/** One clipboard offer for the visible task, regardless of the number of terminal panes. */
export default function TerminalCopySheet({ taskId, active, terminalRoot }: TerminalCopySheetProps) {
	const [text, setText] = useState<string | null>(null);
	const offer = useRef<string | null>(null);
	const dismissed = useRef<string | null>(null);

	function close(closedText: string, wasDismissed: boolean) {
		if (offer.current !== closedText) return;
		if (wasDismissed) dismissed.current = offer.current;
		offer.current = null;
		setText(null);
	}

	useEffect(() => {
		if (!active || !isRemote()) {
			offer.current = null;
			setText(null);
			return;
		}
		let request = 0;
		const root = terminalRoot.current;
		let lastInteraction = -Infinity;

		function markInteraction(event: Event) {
			if (event.target instanceof Element && event.target.closest("[data-terminal], [data-terminal-composer], [data-terminal-keys]")) {
				lastInteraction = performance.now();
				// After new input the same text may be a deliberate second copy, not a program repeating itself.
				dismissed.current = null;
			}
		}

		function clearIfBackground() {
			if (isForeground()) return;
			request += 1;
			lastInteraction = -Infinity;
			offer.current = null;
			setText(null);
		}

		async function receive(event: Event) {
			const detail = (event as CustomEvent<{ taskId?: string; text?: string }>).detail;
			if (detail?.taskId !== taskId || typeof detail.text !== "string" || !isForeground()) return;
			if (offer.current !== null) return;
			const current = ++request;
			// A host push is broadcast, so a foreground client still needs local terminal input.
			const canOffer = performance.now() - lastInteraction <= LOCAL_COPY_INTERACTION_MS;
			const method = await writeClipboardText(detail.text);
			if (method === "failed") logRefusedCopy(taskId, detail.text.length);
			if (!canOffer || current !== request || method !== "failed" || !isForeground() || detail.text === dismissed.current) return;
			offer.current = detail.text;
			setText(detail.text);
		}

		root?.addEventListener("keydown", markInteraction, true);
		root?.addEventListener("pointerdown", markInteraction, true);
		window.addEventListener("rpc:osc52Clipboard", receive);
		window.addEventListener("blur", clearIfBackground);
		document.addEventListener("visibilitychange", clearIfBackground);
		return () => {
			request += 1;
			root?.removeEventListener("keydown", markInteraction, true);
			root?.removeEventListener("pointerdown", markInteraction, true);
			window.removeEventListener("rpc:osc52Clipboard", receive);
			window.removeEventListener("blur", clearIfBackground);
			document.removeEventListener("visibilitychange", clearIfBackground);
		};
	}, [taskId, active, terminalRoot]);

	return active && text !== null && (
		<CopyOffer text={text} taskId={taskId} onClose={(wasDismissed) => close(text, wasDismissed)} />
	);
}

function CopyOffer({ text, taskId, onClose }: { text: string; taskId: string; onClose: (dismissed: boolean) => void }) {
	const t = useT();
	let characters = 0;
	let previewEnd = 0;
	for (const character of text) {
		characters += 1;
		if (characters <= PREVIEW_CHARS) previewEnd += character.length;
	}
	const lines = text.length === 0 ? 0 : 1 + (text.match(/\r\n|\r|\n/g)?.length ?? 0);
	const clipped = characters > PREVIEW_CHARS;

	async function copy() {
		if (await copyTextInClick(text)) {
			toast.success(t("terminal.copySheetCopied"), { taskId, source: "terminal" });
			onClose(false);
		} else {
			// A shortened preview must not be offered for copying by hand: the rest would be missing.
			toast.error(t(clipped ? "terminal.copySheetFailed" : "terminal.linkSheetCopyFailed"), { taskId, source: "terminal" });
		}
	}

	return (
		<BottomSheet open onClose={() => onClose(true)} title={t("terminal.copySheetTitle")} testId="terminal-copy-sheet">
			<p className="mb-1 text-sm text-fg-2">
				{t("terminal.copySheetSize", { characters: String(characters), lines: String(lines) })}
			</p>
			{clipped && <p className="mb-1 text-sm text-fg-2">{t("terminal.copySheetClipped")}</p>}
			<p className="mb-3 max-h-40 overflow-y-auto whitespace-pre-wrap break-all rounded-lg bg-base px-3 py-2 font-mono text-sm text-fg">
				{text.slice(0, previewEnd)}
			</p>
			<button
				type="button"
				onClick={() => void copy()}
				className="min-h-[44px] w-full rounded-xl bg-accent-fill px-4 py-3 text-sm font-semibold text-white transition-[background-color,transform] hover:bg-accent-fill-hover active:scale-[0.96]"
			>
				{t("terminal.copySheetCopy")}
			</button>
		</BottomSheet>
	);
}
