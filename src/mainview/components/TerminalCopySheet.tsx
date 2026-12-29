import { useT } from "../i18n";
import { toast } from "../toast";
import { copyTextInClick } from "../utils/clipboard";
import BottomSheet from "./BottomSheet";

const PREVIEW_CHARS = 300;

interface TerminalCopySheetProps {
	text: string | null;
	onClose: () => void;
	taskId?: string;
}

/**
 * Fallback for an OSC 52 copy the browser refused (no recent user gesture, or an
 * insecure page): the Copy button's own tap is the gesture the write needs.
 */
export default function TerminalCopySheet({ text, onClose, taskId }: TerminalCopySheetProps) {
	const t = useT();
	if (text === null) return null;

	async function copy() {
		if (await copyTextInClick(text!)) {
			toast.success(t("terminal.copySheetCopied"), { taskId, source: "terminal" });
			onClose();
		} else {
			toast.error(t("terminal.copySheetFailed"), { taskId, source: "terminal" });
		}
	}

	return (
		<BottomSheet open onClose={onClose} title={t("terminal.copySheetTitle")} testId="terminal-copy-sheet">
			<p className="mb-3 max-h-40 overflow-y-auto whitespace-pre-wrap break-all rounded-lg bg-base px-3 py-2 font-mono text-sm text-fg">
				{text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS)}…` : text}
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
