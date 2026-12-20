import { type ReactNode, useId, useState } from "react";
import { useT } from "../i18n";
import { visibleBidi } from "../../shared/visible-text";

/** The text box a marker's detail opens into, matching a tool card's output. */
export const MARKER_BOX = "max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md bg-raised px-2.5 py-2 font-mono text-xs leading-relaxed text-fg-2";

/** The context markers' one glyph: something pressed flat. */
export function FoldGlyph({ className = "size-3" }: { className?: string }) {
	return (
		<svg viewBox="0 0 16 16" aria-hidden="true" className={`${className} shrink-0 text-fg-3`} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
			<path d="M4.5 3.5L8 6l3.5-2.5M4.5 12.5L8 10l3.5 2.5" />
		</svg>
	);
}

/**
 * One quiet line saying what the agent's context holds in place of something the history still shows: dropped,
 * summarized or folded. With `detail`, a disclosure opens what the agent sees instead.
 */
export function ContextMarker({ label, detail, box = MARKER_BOX, testId }: { label: ReactNode; detail?: string; box?: string; testId?: string }) {
	const t = useT();
	const bodyId = useId();
	const [open, setOpen] = useState(false);
	return (
		<div className="flex min-w-0 flex-col gap-1" data-testid={testId}>
			<p className="flex min-w-0 items-center gap-1.5 text-xs text-fg-2">
				<FoldGlyph />
				<span className="min-w-0">{label}</span>
			</p>
			{detail !== undefined && (
				<>
					<button
						type="button"
						aria-expanded={open}
						aria-controls={bodyId}
						onClick={() => setOpen((value) => !value)}
						className="-mx-1 flex min-h-7 w-fit items-center gap-1 rounded-md px-1 text-xs text-fg-3 hover:text-fg-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent max-sm:min-h-[44px] [@media(pointer:coarse)]:min-h-[44px]"
					>
						<svg viewBox="0 0 16 16" aria-hidden="true" className={`size-3 transition-transform ${open ? "rotate-90" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.5">
							<path d="M6 4l4 4-4 4" />
						</svg>
						{t("harness.whatAgentSees")}
					</button>
					<div id={bodyId} hidden={!open}>
						{open && <pre className={box}>{visibleBidi(detail)}</pre>}
					</div>
				</>
			)}
		</div>
	);
}
