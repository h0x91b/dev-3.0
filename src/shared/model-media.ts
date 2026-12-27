/**
 * 3D model files in a task's Media: the formats the viewer opens and the side files a model may bring along.
 * See `decisions/2026/12/27/3d-models-in-the-media-viewer.md`.
 */

/** Formats `dev3 show-media` and a reply's `<media>` accept (lowercase, no dot). GLB is the main one. */
export const SHARED_MODEL_EXTS: readonly string[] = ["glb", "gltf", "fbx", "obj", "stl", "ply", "usdz", "dae", "3mf"];

const MODEL_MIME: Readonly<Record<string, string>> = {
	glb: "model/gltf-binary",
	gltf: "model/gltf+json",
	fbx: "model/x-fbx",
	obj: "model/obj",
	stl: "model/stl",
	ply: "model/x-ply",
	usdz: "model/vnd.usdz+zip",
	dae: "model/vnd.collada+xml",
	"3mf": "model/3mf",
};

/** What a model's own references may name. Anything else is never read, whatever the model says. */
export const MODEL_COMPANION_EXTS: readonly string[] = ["bin", "mtl", "png", "jpg", "jpeg", "webp", "avif", "bmp", "gif", "tga", "ktx2"];

/** Most side files one model may bring. */
export const MAX_MODEL_COMPANIONS = 200;

/** A model with side files is stored as `shared-images/<this>/<its own layout>`, so other apps open it too. */
export const MODEL_FOLDER = /^model-\d+-[0-9a-f]{4}$/;

export function modelExt(path: string): string {
	const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
	const dot = name.lastIndexOf(".");
	return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export const modelMime = (path: string): string | undefined => MODEL_MIME[modelExt(path)];
export const isModelPath = (path: string): boolean => modelMime(path) !== undefined;
export const isModelCompanionPath = (path: string): boolean => MODEL_COMPANION_EXTS.includes(modelExt(path));

/** One stored side file; `name` is its path beside the model, with `/`. */
export interface ModelCompanion {
	name: string;
	storedPath: string;
	bytes: number;
}
