import { fillNext, MAX_SCALE, stepZoom, ZOOM_STEP, type SharedZoom } from "../hooks/usePinchZoom";
import { useT } from "../i18n";
import { paletteShortcutKeys } from "../keymap";
import { isMac, isRemote } from "../utils/platform";
import Tooltip from "./Tooltip";

const ICON = "'JetBrainsMono Nerd Font Mono'";

/** Zoom out / fit / zoom in, floating on the stage like the previous and next buttons. */
export default function ZoomControls({ zoom, fitLabel }: { zoom: SharedZoom; fitLabel: string }) {
	const t = useT();
	const { min = 1, fit = 1 } = zoom.scales ?? {};
	const fill = fillNext(zoom);
	// The maximum comes from a measured width, so it can move by a rounding error.
	const atMax = zoom.t.scale >= (zoom.maxScale ?? MAX_SCALE) * 0.999;
	const actions = [
		{ id: "media-zoom-out", label: t("imageViewer.zoomOut"), glyph: "\uf010", factor: 1 / ZOOM_STEP, disabled: zoom.t.scale <= min * 1.001 },
		{ id: "media-zoom-reset", label: fitLabel, glyph: fill ? "\uf065" : "\uf066", factor: null, disabled: !fill && zoom.t.scale === fit },
		{ id: "media-zoom-in", label: t("imageViewer.zoomIn"), glyph: "\uf00e", factor: ZOOM_STEP, disabled: atMax },
	];
	return (
		<div role="group" aria-label={t("imageViewer.zoom")} data-testid="viewer-zoom-controls" className="absolute bottom-3 right-3 z-20 flex rounded-full bg-black/70 p-0.5 text-white backdrop-blur-sm">
			{actions.map(({ id, label, glyph, factor, disabled }) => {
				const keys = paletteShortcutKeys(id, isMac(), isRemote());
				return (
					<Tooltip key={id} content={keys ? `${label} (${keys})` : label}>
						<button
							type="button"
							// Not `disabled`: a button that turned off under the keyboard would drop its focus.
							aria-disabled={disabled}
							onClick={() => { if (!disabled) stepZoom(zoom, factor); }}
							aria-label={label}
							data-testid={id}
							className={`flex h-10 w-10 items-center justify-center rounded-full outline-none transition-[background-color,opacity] focus-visible:ring-2 focus-visible:ring-accent ${disabled ? "cursor-default opacity-40" : "hover:bg-white/15"}`}
						>
							<span aria-hidden="true" className="text-xl leading-none" style={{ fontFamily: ICON }}>{glyph}</span>
						</button>
					</Tooltip>
				);
			})}
		</div>
	);
}
