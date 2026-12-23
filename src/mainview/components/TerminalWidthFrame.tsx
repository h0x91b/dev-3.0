import type { ReactNode, Ref } from "react";
import { useT } from "../i18n";
import { saveTerminalFullWidth } from "../terminal-width";
import { requestTaskTerminalFocus } from "../terminal-focus-request";
import Tooltip from "./Tooltip";

/**
 * The terminal area as a left-aligned sheet. The limit only changes the sheet's
 * style: the terminals inside keep their tree position and never remount.
 */
export default function TerminalWidthFrame({ areaRef, sheetWidth, children }: {
	areaRef: Ref<HTMLDivElement>;
	/** Null = full width. */
	sheetWidth: number | null;
	children: ReactNode;
}) {
	return (
		<div ref={areaRef} data-testid="terminal-width-area" className="flex-1 min-h-0 min-w-0 flex">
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

/** Sits at the right end of the terminal tab row. */
export function TerminalWidthToggle({ taskId, fullWidth }: { taskId: string; fullWidth: boolean }) {
	const t = useT();
	return (
		<Tooltip content={t(fullWidth ? "windowNav.limitWidthHint" : "windowNav.fullWidthHint")} placement="bottom">
			<button
				type="button"
				data-terminal-width-toggle=""
				onClick={() => {
					void saveTerminalFullWidth(!fullWidth);
					requestTaskTerminalFocus(taskId);
				}}
				className="ml-auto flex-shrink-0 h-6 px-2 rounded-lg flex items-center gap-1.5 text-xs font-medium text-fg-3 hover:text-fg hover:bg-elevated transition-[background-color,color,scale] duration-150 ease-out active:scale-[0.96] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
			>
				<svg aria-hidden="true" viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
					<path d={fullWidth ? "M3 12h7M7 9l3 3-3 3M21 12h-7M17 9l-3 3 3 3" : "M3 5v14M21 5v14M7 12h10M10 9l-3 3 3 3M14 9l3 3-3 3"} />
				</svg>
				{t(fullWidth ? "windowNav.limitWidth" : "windowNav.fullWidth")}
			</button>
		</Tooltip>
	);
}
