import { useState } from "react";
import type { Dev3RepoConfig } from "../../../shared/types";
import { useT } from "../../i18n";
import { moveRadioFocus } from "../../harness/HarnessRoutes";
import { ListEditor, type ListEditorBrowse } from "../ListEditor";

type FilterMode = "except" | "only";

/** The Worktree File Filter's folders: all but the listed ones, or the listed ones alone. */
export function FileFilterEditor({ config, onChange, browse }: { config: Dev3RepoConfig; onChange: (config: Dev3RepoConfig) => void; browse?: ListEditorBrowse }) {
	const t = useT();
	const [picked, setPicked] = useState<FilterMode | null>(null);
	const mode = picked ?? (config.sparseCheckoutExclude?.length || !config.sparseCheckoutPaths?.length ? "except" : "only");
	const except = mode === "except";

	function pick(next: FilterMode) {
		setPicked(next);
		// An exclusion wins over the other list, so an empty one is what lets that list apply.
		onChange(next === "except"
			? { ...config, sparseCheckoutExclude: config.sparseCheckoutExclude?.length ? config.sparseCheckoutExclude : [""] }
			: { ...config, sparseCheckoutExclude: [], sparseCheckoutPaths: config.sparseCheckoutPaths?.length ? config.sparseCheckoutPaths : [""] });
	}

	const modes: Array<[FilterMode, string]> = [
		["except", t("projectSettings.sparseCheckoutModeExcept")],
		["only", t("projectSettings.sparseCheckoutModeOnly")],
	];
	return (
		<>
			<div role="radiogroup" aria-label={t("projectSettings.sparseCheckoutMode")} onKeyDownCapture={moveRadioFocus} className="inline-flex gap-1 rounded-lg border border-edge bg-base p-0.5 mb-2">
				{modes.map(([value, label]) => (
					<button
						key={value}
						type="button"
						role="radio"
						aria-checked={mode === value}
						tabIndex={mode === value ? 0 : -1}
						onClick={() => { if (mode !== value) pick(value); }}
						className={`px-3 py-1.5 rounded-md text-xs font-medium outline-none transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.96] focus-visible:ring-2 focus-visible:ring-accent/50 ${mode === value ? "bg-accent-fill text-white" : "text-fg-2 hover:bg-elevated-hover hover:text-fg"}`}
					>
						{label}
					</button>
				))}
			</div>
			<p className="text-fg-3 text-xs mb-3 text-pretty">
				{t(except ? "projectSettings.sparseCheckoutExceptHint" : "projectSettings.sparseCheckoutOnlyHint")}
			</p>
			<ListEditor
				items={(except ? config.sparseCheckoutExclude : config.sparseCheckoutPaths) ?? []}
				onChange={(items) => onChange({ ...config, [except ? "sparseCheckoutExclude" : "sparseCheckoutPaths"]: items })}
				placeholder={t(except ? "projectSettings.sparseCheckoutExceptPlaceholder" : "projectSettings.sparseCheckoutPlaceholder")}
				addLabel={t("projectSettings.sparseCheckoutAddPath")}
				removeLabel={t("listEditor.removeItem")}
				browse={browse}
			/>
		</>
	);
}
