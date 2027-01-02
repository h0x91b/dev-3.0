import { userTextWithoutMarks } from "../../shared/user-quotes";
import { useT } from "../i18n";
import { HarnessIcon } from "./HarnessIcon";
import { pastesLabel } from "./MessagePastes";
import type { StashedDraft } from "./composer-stash";

interface HarnessStashStripProps {
	drafts: readonly StashedDraft[];
	/** The box holds a message of its own: the newest stashed draft returns once it is sent. */
	busy: boolean;
	/** The stash shortcut as this platform shows it; empty when the user unbound it. */
	keys: string;
	onRestore: () => void;
}

/** What ⌃S set aside in this chat, shown on the message box's top edge until the stash is empty again. */
function HarnessStashStrip({ drafts, busy, keys, onRestore }: HarnessStashStripProps) {
	const t = useT();
	const newest = drafts[drafts.length - 1];
	if (!newest) return null;
	const firstLine = userTextWithoutMarks(newest.text).trim().split("\n", 1)[0] ?? "";
	const preview = firstLine || [
		...(newest.images.length ? [t.plural("harness.queueImages", newest.images.length)] : []),
		...(newest.pastes.length ? [pastesLabel(t, newest.pastes.length, newest.pastes.filter((paste) => paste.news).length)] : []),
	].join(", ");
	return (
		<div
			className="mx-1 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-2xl border border-accent/40 bg-accent/15 py-1 pe-1 ps-2.5 text-xs"
			data-testid="harness-stash-strip"
		>
			<span className="flex min-w-0 flex-1 basis-40 items-center gap-1.5">
				<HarnessIcon name="archive" className="size-3.5 shrink-0 text-accent-emphasis" />
				<span className="shrink-0 font-medium text-accent-emphasis">{t.plural("harness.stashStrip", drafts.length)}</span>
				{preview && <span className="min-w-0 truncate text-fg-2" data-testid="harness-stash-preview">{preview}</span>}
			</span>
			{busy ? (
				<span className="ms-auto shrink-0 py-0.5 pe-1.5 text-fg-3" data-testid="harness-stash-after-send">{t("harness.stashAfterSend")}</span>
			) : (
				<button
					type="button"
					className="ghost ms-auto shrink-0 px-2 py-0.5 text-xs"
					onMouseDown={(e) => e.preventDefault()}
					onClick={onRestore}
					data-testid="harness-stash-restore"
				>
					{t("harness.stashRestore")}
					{keys && <kbd aria-hidden="true" className="ms-1.5 rounded border border-edge/70 px-1 font-sans text-micro text-fg-3">{keys}</kbd>}
				</button>
			)}
		</div>
	);
}

export default HarnessStashStrip;
