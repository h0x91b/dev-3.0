import type { MapKind } from "./model-doc";
import type { Projection } from "./orbit";

export const SHADING_MODES = ["textured", "solid", "wireframe", "texturedWire", "normals"] as const;
export type ShadingMode = (typeof SHADING_MODES)[number];
/** What the surface shows: a way of drawing the whole model, or one of its maps alone. */
export type SurfaceView = ShadingMode | MapKind;

export const LIGHT_PRESETS = ["studio", "neutral", "outdoor", "dark"] as const;
export type LightPreset = (typeof LIGHT_PRESETS)[number];
export const BACKDROPS = ["theme", "light", "dark", "surroundings"] as const;
export type Backdrop = (typeof BACKDROPS)[number];

export interface ViewOptions {
	light: LightPreset;
	/** Turn of the light around the model, degrees. */
	lightTurn: number;
	/** Times the preset's own strength. */
	lightStrength: number;
	/** Stops: 0 leaves the picture as it is. */
	exposure: number;
	backdrop: Backdrop;
	grid: boolean;
	shadow: boolean;
	projection: Projection;
}

export const DEFAULT_OPTIONS: ViewOptions = { light: "studio", lightTurn: 0, lightStrength: 1, exposure: 0, backdrop: "theme", grid: true, shadow: true, projection: "perspective" };

const KEY = "dev3-model-view";
const oneOf = <T extends string>(list: readonly T[], value: unknown, fallback: T): T => list.find((each) => each === value) ?? fallback;
const between = (value: unknown, low: number, high: number, fallback: number) => (typeof value === "number" && value >= low && value <= high ? value : fallback);

const SURFACE_KEY = "dev3-model-surface";

/** The way of drawing stays for the next model, too; a single map does not, since that model may not have it. */
export function readShading(): ShadingMode {
	try {
		return oneOf(SHADING_MODES, localStorage.getItem(SURFACE_KEY), "textured");
	} catch {
		return "textured";
	}
}

export function writeShading(surface: SurfaceView): void {
	try {
		if (SHADING_MODES.some((mode) => mode === surface)) localStorage.setItem(SURFACE_KEY, surface);
	} catch {
		// It lasts for this viewer only.
	}
}

/** The look a person set stays for the next model. */
export function readViewOptions(): ViewOptions {
	let saved: Partial<Record<keyof ViewOptions, unknown>> = {};
	try {
		saved = (JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {}) as typeof saved;
	} catch {
		// Broken or unavailable storage: the defaults.
	}
	return {
		light: oneOf(LIGHT_PRESETS, saved.light, DEFAULT_OPTIONS.light),
		lightTurn: between(saved.lightTurn, -180, 180, 0),
		lightStrength: between(saved.lightStrength, 0, 3, 1),
		exposure: between(saved.exposure, -3, 3, 0),
		backdrop: oneOf(BACKDROPS, saved.backdrop, DEFAULT_OPTIONS.backdrop),
		grid: saved.grid !== false,
		shadow: saved.shadow !== false,
		projection: oneOf(["perspective", "orthographic"] as const, saved.projection, "perspective"),
	};
}

export function writeViewOptions(options: ViewOptions): void {
	try {
		localStorage.setItem(KEY, JSON.stringify(options));
	} catch {
		// It lasts for this viewer only.
	}
}
