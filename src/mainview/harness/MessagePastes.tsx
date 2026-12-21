import { useContext, useState } from "react";
import type { HarnessPastedPart } from "../../shared/harness-conversation";
import { currentLocale, type TFunction, useT } from "../i18n";
import { messagePastedText } from "./composer-pastes";
import { InlineToolsContext, itemPanelId, openHarnessItem, useItemInFront, useItemTabsAvailable } from "./item-tabs";
import { FoldGlyph } from "./ContextMarker";
import { ATTACHMENT_CARD, ReadFailed } from "./MessageImages";
import { READ_FAILED, useAttachmentRead } from "./read-cache";
import { TOUCH_TARGET } from "./touch-target";

/** The item id of a stored message's pasted text: no call id can look like it. */
export const messagePasteItemId = (entryId: string, index: number): string => `pasted:${entryId}/${index}`;

/** The paste's mark: a page in a tinted square, the size of an image card's thumbnail. */
function PasteIcon() {
	return (
		<span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-md bg-agent/15 text-agent">
			<svg viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
				<path d="M4.5 2.5h5l3 3v8h-8z M9.5 2.5v3h3 M6.5 8.5h4 M6.5 11h4" />
			</svg>
		</span>
	);
}

/** A paste's size: lines, or characters (locale-grouped) for one long line. */
export const pasteSize = (t: TFunction, lines: number, chars: number): string =>
	lines > 1 ? t.plural("harness.pastedLines", lines) : t.plural("harness.pastedChars", chars, { count: new Intl.NumberFormat(currentLocale()).format(chars) });

/** "Pasted text" over its size: lines, or characters for a paste that is one long line. */
export function PastedTextLabel({ lines, chars }: { lines: number; chars: number }) {
	const t = useT();
	return (
		<span className="flex min-w-0 items-center gap-2 text-start">
			<PasteIcon />
			<span className="flex min-w-0 flex-col text-xs leading-tight">
				<span className="truncate font-semibold text-fg">{t("harness.pastedText")}</span>
				<span className="truncate tabular-nums text-fg-2">{pasteSize(t, lines, chars)}</span>
			</span>
		</span>
	);
}

const CHIP = ATTACHMENT_CARD;

function StoredPaste({ projectId, taskId, entryId, at, part, position, folded }: { projectId: string; taskId: string; entryId: string; at?: string; part: HarnessPastedPart; position: number; folded: boolean }) {
	const t = useT();
	const itemId = messagePasteItemId(entryId, part.index);
	const tabsAvailable = useItemTabsAvailable(taskId);
	const inTab = useContext(InlineToolsContext);
	const asTab = tabsAvailable && !inTab;
	const selected = useItemInFront(taskId, itemPanelId(taskId, itemId)) && asTab;
	const label = t("harness.pastedTextLabel", { n: String(position + 1) });
	const [inline, setInline] = useState(false);
	const open = (event: React.MouseEvent<HTMLButtonElement>) => {
		const item = { id: itemId, name: "pasted", args: {}, state: "done" as const, projectId, taskId, kind: "pasted" as const, pasted: { entryId, index: part.index, position, at } };
		if (asTab && openHarnessItem(item, { from: event.currentTarget, keyboard: event.detail === 0 })) return;
		setInline((value) => !value);
	};
	return (
		<>
			<button
				type="button"
				onClick={open}
				aria-label={`${label}: ${pasteSize(t, part.lines, part.chars)}`}
				aria-current={selected || undefined}
				aria-expanded={asTab ? undefined : inline}
				className={`ghost ${CHIP} transition-colors hover:border-accent/50 ${selected ? "ring-2 ring-accent/60" : ""} ${TOUCH_TARGET}`}
				data-testid="harness-message-paste"
			>
				<PastedTextLabel lines={part.lines} chars={part.chars} />
				{folded && (
					<span className="ms-2.5 flex shrink-0 items-center" title={t("harness.foldedTitle")} data-testid="harness-paste-folded">
						<FoldGlyph className="size-3.5" />
						<span className="sr-only">{t("harness.foldedTitle")}</span>
					</span>
				)}
			</button>
			{/* Without a dock (a narrow pane, inside a tab) it opens in place, as an image does. */}
			{inline && !asTab && (
				<div className="max-h-80 basis-full overflow-auto rounded-md border border-edge bg-raised p-2" data-testid="harness-message-paste-inline">
					<MessagePastePanel projectId={projectId} taskId={taskId} entryId={entryId} index={part.index} />
				</div>
			)}
		</>
	);
}

/**
 * The text the user pasted as chips on a message (A2), under its typed text. A stored one opens as a dock tab, like
 * an image; the running turn's prompt shows the chips before the session has the message, without opening them.
 */
export function MessagePastes({ projectId, taskId, entryId, at, pasted, folded }: { projectId: string; taskId: string; entryId?: string; at?: string; pasted: readonly HarnessPastedPart[]; folded?: ReadonlySet<number> }) {
	if (pasted.length === 0) return null;
	return (
		<div className="contents" data-testid="harness-message-pastes">
			{pasted.map((part, position) =>
				entryId ? (
					<StoredPaste key={part.index} projectId={projectId} taskId={taskId} entryId={entryId} at={at} part={part} position={position} folded={folded?.has(part.index) ?? false} />
				) : (
					<span key={part.index} className={CHIP} data-testid="harness-message-paste">
						<PastedTextLabel lines={part.lines} chars={part.chars} />
					</span>
				),
			)}
		</div>
	);
}

/** A pasted text's dock tab: the whole text, as the user pasted it. */
export function MessagePastePanel({ projectId, taskId, entryId, index }: { projectId: string; taskId: string; entryId: string; index: number }) {
	const t = useT();
	const [text, retry] = useAttachmentRead(() => messagePastedText(projectId, taskId, entryId, index), `${projectId}/${taskId}/${entryId}/${index}`, true);
	if (text === undefined) return null;
	if (text === null) return <p className="text-sm text-fg-2">{t("harness.pastedGone")}</p>;
	if (text === READ_FAILED) return <ReadFailed onRetry={retry} />;
	return <pre className="min-w-0 whitespace-pre-wrap break-words font-mono text-xs text-fg" data-testid="harness-paste-panel">{text}</pre>;
}
