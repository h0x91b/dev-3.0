import { useRef, useState, type ReactNode } from "react";
import ControlMenu from "../components/ControlMenu";
import Tooltip from "../components/Tooltip";
import { useT } from "../i18n";
import { paletteShortcutKeys } from "../keymap";
import { isMac, isRemote } from "../utils/platform";
import type { MapKind } from "./model-doc";
import type { Projection } from "./orbit";
import { SHADING_MODES, type ShadingMode, type SurfaceView } from "./view-options";

const EASE = "duration-150 ease-[cubic-bezier(0.2,0,0,1)]";
const BALL = <circle cx="8" cy="8" r="5.75" />;
const GLYPHS: Record<ShadingMode, ReactNode> = {
	textured: <>{BALL}<path d="M8 2.25v11.5M2.25 8h11.5" /><path d="M8 2.25A5.75 5.75 0 0 1 13.75 8H8zM8 13.75A5.75 5.75 0 0 1 2.25 8H8z" fill="currentColor" stroke="none" /></>,
	solid: <circle cx="8" cy="8" r="6" fill="currentColor" stroke="none" />,
	wireframe: <>{BALL}<ellipse cx="8" cy="8" rx="2.6" ry="5.75" /><path d="M2.7 5.8h10.6M2.7 10.2h10.6" /></>,
	texturedWire: <><circle cx="8" cy="8" r="5.75" fill="currentColor" fillOpacity=".35" /><ellipse cx="8" cy="8" rx="2.6" ry="5.75" /><path d="M2.7 5.8h10.6M2.7 10.2h10.6" /></>,
	normals: <><path d="M2.5 13.5 8 11l5.5 2.5" /><path d="M8 11V2.5M5.6 4.9 8 2.5l2.4 2.4" /></>,
};
const Glyph = ({ children }: { children: ReactNode }) => (
	<svg aria-hidden="true" viewBox="0 0 16 16" className="h-4 w-4 flex-shrink-0" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
);

export const ALL_MAPS: readonly MapKind[] = ["baseColor", "roughness", "metallic", "normal", "ao", "emissive"];
/** Without a picture these still have a value to show: the number or colour the material holds. */
const ALWAYS_THERE = new Set<MapKind>(["baseColor", "roughness", "metallic"]);

interface ModelToolbarProps {
	disabled: boolean;
	/** Maps the model has. */
	maps: readonly MapKind[];
	surface: SurfaceView;
	onSurface: (surface: SurfaceView) => void;
	projection: Projection;
	onProjection: () => void;
	panel: "scene" | "facts" | null;
	onPanel: (panel: "scene" | "facts") => void;
}

/** What is used all the time: how the surface is drawn, one map alone, the projection. The rest is in the side panel. */
export default function ModelToolbar({ disabled, maps, surface, onSurface, projection, onProjection, panel, onPanel }: ModelToolbarProps) {
	const t = useT();
	const [menu, setMenu] = useState<{ top: number; left: number } | null>(null);
	const mapsRef = useRef<HTMLButtonElement>(null);
	const map = ALL_MAPS.find((each) => each === surface);
	const flat = projection === "orthographic";
	const keys = paletteShortcutKeys("model-projection", isMac(), isRemote()) || undefined;
	const button = `flex h-8 flex-shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold outline-none transition-[background-color,color,transform] ${EASE} active:scale-[0.96] focus-visible:ring-2 focus-visible:ring-accent disabled:pointer-events-none disabled:opacity-40 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11 [@media(pointer:coarse)]:justify-center`;
	const tone = (on: boolean) => (on ? "bg-accent/15 text-accent" : "text-fg-2 hover:bg-raised-hover hover:text-fg");
	return (
		<div role="toolbar" aria-label={t("modelViewer.toolbar")} data-testid="model-toolbar" className="flex min-h-11 flex-shrink-0 flex-wrap items-center gap-x-3 gap-y-1 max-sm:gap-x-1 max-sm:px-2 border-b border-edge bg-raised px-3 py-1">
			<div role="radiogroup" aria-label={t("modelViewer.shading")} className="flex flex-shrink-0 items-center gap-0.5 rounded-lg border border-edge bg-base p-0.5">
				{SHADING_MODES.map((mode) => {
					const on = surface === mode;
					const label = t(`modelViewer.mode.${mode}`);
					return (
						<Tooltip key={mode} content={label} placement="bottom">
							<button
								type="button"
								role="radio"
								aria-checked={on}
								aria-label={label}
								disabled={disabled}
								data-testid={`model-mode-${mode}`}
								onClick={() => onSurface(mode)}
								className={`flex h-7 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-medium outline-none transition-[background-color,color,transform] ${EASE} active:scale-[0.96] focus-visible:ring-2 focus-visible:ring-accent disabled:pointer-events-none disabled:opacity-40 [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:min-w-9 ${on ? "bg-accent-fill text-white" : "text-fg-3 hover:bg-elevated-hover hover:text-fg"}`}
							>
								<Glyph>{GLYPHS[mode]}</Glyph>
								<span className="hidden xl:inline">{label}</span>
							</button>
						</Tooltip>
					);
				})}
			</div>
			<button
				ref={mapsRef}
				type="button"
				aria-haspopup="menu"
				aria-expanded={menu !== null}
				disabled={disabled}
				data-testid="model-maps"
				onClick={() => { const rect = mapsRef.current!.getBoundingClientRect(); setMenu({ top: rect.bottom + 4, left: rect.left }); }}
				className={`${button} ${tone(map !== undefined)}`}
			>
				<Glyph><path d="M8 2.2 14 5.4 8 8.6 2 5.4zM2.4 8.2 8 11.2l5.6-3M2.4 10.9 8 13.9l5.6-3" /></Glyph>
				<span className="max-sm:sr-only">{map ? t(`modelViewer.map.${map}`) : t("modelViewer.maps")}</span>
			</button>
			<Tooltip content={t(flat ? "modelViewer.toPerspective" : "modelViewer.toOrthographic")} kbd={keys} placement="bottom">
				<button type="button" disabled={disabled} data-testid="model-projection" data-projection={projection} onClick={onProjection} aria-label={t(flat ? "modelViewer.toPerspective" : "modelViewer.toOrthographic")} className={`${button} ${tone(false)} ml-auto`}>
					<Glyph>{flat ? <path d="M3 3h10v10H3zM3 8h10M8 3v10" /> : <path d="M5 3.5h6l3 9H2zM3.6 8h8.8M8 3.5v9" />}</Glyph>
					<span className="hidden md:inline">{t(flat ? "modelViewer.orthographic" : "modelViewer.perspective")}</span>
				</button>
			</Tooltip>
			{(["scene", "facts"] as const).map((tab) => (
				<button key={tab} type="button" aria-pressed={panel === tab} aria-label={t(`modelViewer.panel.${tab}`)} disabled={disabled} data-testid={`model-panel-${tab}`} onClick={() => onPanel(tab)} className={`${button} ${tone(panel === tab)} ${tab === "facts" ? "max-sm:hidden" : ""}`}>
					<Glyph>{tab === "scene" ? <><circle cx="8" cy="8" r="2.75" /><path d="M8 1.5v1.75M8 12.75v1.75M1.5 8h1.75M12.75 8h1.75M3.4 3.4l1.25 1.25M11.35 11.35l1.25 1.25M12.6 3.4l-1.25 1.25M4.65 11.35 3.4 12.6" /></> : <><circle cx="8" cy="8" r="6" /><path d="M8 7.4v3.6M8 5v.1" /></>}</Glyph>
					<span className="hidden sm:inline">{t(`modelViewer.panel.${tab}`)}</span>
				</button>
			))}
			{menu && (
				<ControlMenu
					pos={menu}
					label={t("modelViewer.maps")}
					onClose={() => { setMenu(null); mapsRef.current?.focus(); }}
					entries={[
						...ALL_MAPS.map((each) => ({
							key: each,
							label: maps.includes(each) || !ALWAYS_THERE.has(each) ? t(`modelViewer.map.${each}`) : t("modelViewer.mapValue", { map: t(`modelViewer.map.${each}`) }),
							disabled: !maps.includes(each) && !ALWAYS_THERE.has(each),
							onSelect: () => { setMenu(null); onSurface(each); },
						})),
						{ key: "whole", label: t("modelViewer.mapsOff"), separated: true, disabled: map === undefined, onSelect: () => { setMenu(null); onSurface("textured"); } },
					]}
				/>
			)}
		</div>
	);
}
