import type { DragEvent, ReactNode, Ref } from "react";
import { useT } from "../i18n";
import { saveTerminalFullWidth } from "../terminal-width";
import { requestTaskTerminalFocus } from "../terminal-focus-request";
import { OPEN_SETTINGS_SECTION_EVENT, type OpenSettingsSectionDetail } from "../state";
import { WorktreeSettingsIcon } from "./TaskIcons";
import Tooltip from "./Tooltip";

function openWidthSetting(): void {
	window.dispatchEvent(
		new CustomEvent<OpenSettingsSectionDetail>(OPEN_SETTINGS_SECTION_EVENT, {
			detail: { section: "terminal", anchor: "terminal-line-limit" },
		}),
	);
}

/**
 * The terminal area as a left-aligned sheet. The limit only changes the sheet's
 * style: the terminals inside keep their tree position and never remount.
 */
export default function TerminalWidthFrame({ areaRef, sheetWidth, onDropFiles, children }: {
	areaRef: Ref<HTMLDivElement>;
	/** Null = full width. */
	sheetWidth: number | null;
	/** Files dropped beside the sheet, which was terminal before the limit. */
	onDropFiles: (files: File[]) => void;
	children: ReactNode;
}) {
	// Only the empty area's own events: the terminal handles drops on itself.
	const onDrag = (event: DragEvent<HTMLDivElement>) => {
		if (event.target !== event.currentTarget) return;
		event.preventDefault();
		event.stopPropagation();
		if (event.type === "drop") onDropFiles(Array.from(event.dataTransfer.files));
	};
	return (
		<div ref={areaRef} data-testid="terminal-width-area" className="flex-1 min-h-0 min-w-0 flex" onDragOver={onDrag} onDrop={onDrag}>
			<div
				data-testid="terminal-width-sheet"
				className={`relative flex-1 min-h-0 min-w-0 flex flex-col ${sheetWidth === null ? "" : "border-e border-edge"}`}
				style={sheetWidth === null ? undefined : { maxWidth: sheetWidth }}
			>
				{children}
			</div>
		</div>
	);
}

/** Sits at the right end of the terminal tab row: the switch, then the way to its setting. */
export function TerminalWidthToggle({ taskId, fullWidth }: { taskId: string; fullWidth: boolean }) {
	const t = useT();
	return (
		<div className="ml-auto flex-shrink-0 flex items-center gap-1">
			<Tooltip content={t("windowNav.fullWidthHint")} placement="bottom">
				<button
					type="button"
					data-terminal-width-toggle=""
					aria-pressed={fullWidth}
					onClick={() => {
						void saveTerminalFullWidth(!fullWidth);
						requestTaskTerminalFocus(taskId);
					}}
					className={`h-6 px-2 rounded-lg flex items-center gap-1.5 text-xs font-medium transition-[background-color,color,box-shadow,scale] duration-150 ease-out active:scale-[0.96] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent ${
						fullWidth ? "bg-accent/15 text-fg shadow-[inset_0_0_0_1px_rgb(var(--accent)/0.3)]" : "text-fg-3 hover:text-fg hover:bg-elevated"
					}`}
				>
					<svg aria-hidden="true" viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
						<path d="M3 5v14M21 5v14M7 12h10M10 9l-3 3 3 3M14 9l3 3-3 3" />
					</svg>
					{t("windowNav.fullWidth")}
				</button>
			</Tooltip>
			<Tooltip content={t("windowNav.widthSettings")} placement="bottom">
				<button
					type="button"
					aria-label={t("windowNav.widthSettings")}
					onClick={openWidthSetting}
					className="task-anim h-6 w-6 rounded-lg flex items-center justify-center text-fg-3 hover:text-fg hover:bg-elevated transition-[background-color,color,scale] duration-150 ease-out active:scale-[0.96] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
				>
					<WorktreeSettingsIcon className="w-3.5 h-3.5" />
				</button>
			</Tooltip>
		</div>
	);
}
