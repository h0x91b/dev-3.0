import type { HarnessBlockFold } from "../../shared/harness-conversation";
import { type TFunction, useT } from "../i18n";
import { ContextMarker } from "./ContextMarker";
import { pasteSize } from "./MessagePastes";

function foldedWhat(t: TFunction, fold: HarnessBlockFold): string {
	if (fold.image !== undefined) return t("harness.foldedWhatImage", { n: String(fold.image + 1) });
	const size = fold.lines !== undefined && fold.chars !== undefined ? ` · ${pasteSize(t, fold.lines, fold.chars)}` : "";
	return `${fold.paste !== undefined ? t("harness.foldedWhatPaste", { n: String(fold.paste + 1) }) : t("harness.foldedWhatBlock")}${size}`;
}

/** The blocks of a user message the agent folded in its own context: the message above still shows them whole. */
export function MessageFolds({ folds }: { folds?: readonly HarnessBlockFold[] }) {
	const t = useT();
	if (!folds?.length) return null;
	return (
		<div className="flex flex-col gap-1 pt-1.5" data-testid="harness-message-folds">
			{folds.map((fold) => (
				<ContextMarker key={fold.block} label={t("harness.foldedBlock", { what: foldedWhat(t, fold) })} detail={fold.summary} testId="harness-message-fold" />
			))}
		</div>
	);
}
