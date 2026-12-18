import type { ReviewMarkerKind } from "../../shared/review";
import { useT } from "../i18n";
import { paletteShortcutKeys } from "../keymap";
import { isMac, isRemote } from "../utils/platform";
import { MARKER_TOOLS, ToolGlyph } from "./ReviewMarkerLayer";
import Tooltip from "./Tooltip";

const ICON = "'JetBrainsMono Nerd Font Mono'";
const EASE = "duration-150 ease-[cubic-bezier(0.2,0,0,1)]";

/** What a gesture on the stage can do right now; "fresh" is a never-played clip, whose first click plays it. */
export type AnnotateSurface = "ready" | "playing" | "fresh" | "none";

interface MediaAnnotateBarProps {
	on: boolean;
	onToggle: () => void;
	tool: ReviewMarkerKind;
	onTool: (kind: ReviewMarkerKind) => void;
	surface: AnnotateSurface;
	comments: { count: number; open: boolean; onToggle: () => void };
}

const keys = (id: string) => paletteShortcutKeys(id, isMac(), isRemote());

/**
 * The media viewer's annotation strip: on/off, the marker tools and the comments
 * aside, docked between the viewer chrome and the stage so none of it reads as
 * part of the picture. The strip tints while annotating; the stage draws its own ring.
 */
export default function MediaAnnotateBar({ on, onToggle, tool, onTool, surface, comments }: MediaAnnotateBarProps) {
	const t = useT();
	const toggleKeys = keys("media-markers");
	const hint = !on
		? t("imageViewer.annotateHintOff")
		: surface === "playing"
			? t("imageViewer.annotateHintPlaying")
			: surface === "fresh"
				? t("imageViewer.annotateHintFresh")
				: surface === "ready"
					? t(`imageViewer.annotateHint.${tool}`)
					: null;
	return (
		<div
			role="toolbar"
			aria-label={t("imageViewer.annotateBar")}
			data-testid="annotate-bar"
			data-annotate={on ? "on" : "off"}
			className={`flex h-11 flex-shrink-0 items-center gap-3 border-b border-edge px-3 transition-colors ${EASE} ${on ? "bg-accent/10" : "bg-raised"}`}
		>
			<Tooltip content={t("imageViewer.annotate")} kbd={toggleKeys || undefined} placement="bottom">
				<button
					type="button"
					role="switch"
					aria-checked={on}
					aria-keyshortcuts={toggleKeys ? toggleKeys.toLowerCase() : undefined}
					data-testid="annotate-toggle"
					onClick={onToggle}
					className={`flex h-8 flex-shrink-0 items-center gap-2 rounded-lg px-2 text-xs font-semibold outline-none transition-[background-color,color,transform] ${EASE} active:scale-[0.96] focus-visible:ring-2 focus-visible:ring-accent ${on ? "text-accent hover:bg-accent/15" : "text-fg-2 hover:bg-raised-hover hover:text-fg"}`}
				>
					<span aria-hidden="true" className={`relative h-[18px] w-8 flex-shrink-0 rounded-full transition-colors ${EASE} ${on ? "bg-accent" : "bg-base ring-1 ring-inset ring-edge-active"}`}>
						<span className={`absolute left-0.5 top-0.5 h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform ${EASE} ${on ? "translate-x-3.5" : ""}`} />
					</span>
					<span>{t("imageViewer.annotate")}</span>
				</button>
			</Tooltip>
			<div role="group" aria-label={t("imageViewer.markerTools")} data-testid="marker-tools" className="flex flex-shrink-0 items-center gap-0.5 rounded-lg border border-edge bg-base p-0.5">
				{MARKER_TOOLS.map(({ kind, shortcut }) => {
					const label = t(`imageViewer.markerTool.${kind}`);
					const combo = keys(shortcut);
					const active = tool === kind;
					return (
						<Tooltip key={kind} content={label} kbd={combo || undefined} placement="bottom">
							<button
								type="button"
								aria-pressed={on && active}
								aria-label={label}
								aria-keyshortcuts={combo ? combo.toLowerCase() : undefined}
								data-testid={`marker-tool-${kind}`}
								data-selected={active ? "true" : undefined}
								onClick={() => onTool(kind)}
								className={`flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium outline-none transition-[background-color,color,transform] ${EASE} active:scale-[0.96] focus-visible:ring-2 focus-visible:ring-accent ${
									active && on ? "bg-accent-fill text-white" : active ? "bg-elevated text-fg" : "text-fg-3 hover:bg-elevated-hover hover:text-fg"
								}`}
							>
								<ToolGlyph kind={kind} />
								<span className="hidden xl:inline">{label}</span>
							</button>
						</Tooltip>
					);
				})}
			</div>
			<p aria-live="polite" data-testid="annotate-hint" className="hidden min-w-0 flex-1 truncate text-xs text-fg-3 md:block">{hint}</p>
			<button
				type="button"
				aria-pressed={comments.open}
				data-testid="image-viewer-comment"
				onClick={comments.onToggle}
				className={`ml-auto inline-flex h-8 flex-shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold outline-none transition-[background-color,color,transform] ${EASE} active:scale-[0.96] focus-visible:ring-2 focus-visible:ring-accent ${
					comments.open ? "bg-accent/15 text-accent" : "text-fg-2 hover:bg-raised-hover hover:text-fg"
				}`}
			>
				<span aria-hidden="true" className="text-sm leading-none" style={{ fontFamily: ICON }}>{"\uf075"}</span>
				<span>{t("imageViewer.comments")}</span>
				{comments.count > 0 && (
					<span data-testid="image-viewer-comment-count" className="min-w-5 rounded-full bg-base px-1.5 py-0.5 text-center font-mono text-micro leading-none tabular-nums text-fg-2">{comments.count}</span>
				)}
			</button>
		</div>
	);
}
