import { currentLocale, type TFunction, useT } from "../i18n";
import { FoldGlyph } from "./ContextMarker";
import { HarnessIcon } from "./HarnessIcon";

/** The paste's mark: a clipboard in a tinted square, the size of an image card's thumbnail. */
function PasteIcon() {
	return (
		<span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-md bg-agent/15 text-agent">
			<HarnessIcon name="clipboard-list" className="size-4" />
		</span>
	);
}

/** A paste's size: lines, or characters (locale-grouped) for one long line. */
export const pasteSize = (t: TFunction, lines: number, chars: number): string =>
	lines > 1 ? t.plural("harness.pastedLines", lines) : t.plural("harness.pastedChars", chars, { count: new Intl.NumberFormat(currentLocale()).format(chars) });

/** What a waiting message carries: quoted news by its own name, then the other pastes. */
export const pastesLabel = (t: TFunction, pastes: number, news = 0): string =>
	[...(news ? [t.plural("away.quoted", news)] : []), ...(pastes > news ? [t.plural("harness.queuePastes", pastes - news)] : [])].join(", ");

/** The paste's name over its size and what a click does: plain words, since a bare card reads as a label nobody can open. */
export function PastedTextLabel({ lines, chars, name, action }: { lines: number; chars: number; name?: string; action?: string }) {
	const t = useT();
	return (
		<span className="flex min-w-0 items-center gap-2 text-start">
			<PasteIcon />
			<span className="flex min-w-0 flex-col text-xs leading-tight">
				<span className="truncate font-semibold text-fg">{name ?? t("harness.pastedText")}</span>
				<span className="flex min-w-0 text-fg-2">
					<span className="truncate tabular-nums">{pasteSize(t, lines, chars)}</span>
					{action && (
						<span className="shrink-0 whitespace-pre">
							{" · "}
							<span className="font-medium text-accent group-hover/paste:underline">{action}</span>
						</span>
					)}
				</span>
			</span>
		</span>
	);
}

/** Marks a paste the agent folded in its own context. */
export function PasteFoldedMark() {
	const t = useT();
	return (
		<span className="ms-2.5 flex shrink-0 items-center" title={t("harness.foldedTitle")} data-testid="harness-paste-folded">
			<FoldGlyph className="size-3.5" />
			<span className="sr-only">{t("harness.foldedTitle")}</span>
		</span>
	);
}
