/** Draws a model nobody has opened yet, for its thumbnail: one at a time, on a small canvas that is gone right after. */
import { modelExt } from "../../shared/model-media";
import type { SharedImage } from "../../shared/types";
import { api } from "../rpc";
import { loadModel } from "./load-model";
import { ModelScene } from "./model-scene";
import { PREVIEW_SIZE } from "./save-preview";
import { DEFAULT_OPTIONS } from "./view-options";

/** Enough for a picture this small, and a fraction of the memory. */
const PREVIEW_TEXTURE = 512;

export async function drawModelPreview(item: SharedImage, signal: AbortSignal): Promise<Blob | null> {
	const scene = new ModelScene({ still: PREVIEW_SIZE });
	try {
		const sides = item.companions ?? [];
		const own = item.bytes - sides.reduce((sum, each) => sum + each.bytes, 0);
		const files = [{ name: item.name, storedPath: item.storedPath, bytes: own }, ...sides].map(({ name, storedPath, bytes }) => ({
			name, bytes,
			url: async () => {
				const answer = await api.request.getSharedMediaUrl({ path: storedPath });
				if (!answer) throw new Error("The file is gone");
				return answer.url;
			},
		}));
		const doc = await loadModel({ ext: modelExt(item.storedPath), files }, { gpu: scene.gpu, maxTexture: PREVIEW_TEXTURE, signal });
		return (await scene.show(doc, doc.up, "textured", DEFAULT_OPTIONS)) ? await scene.picture(PREVIEW_SIZE.width, PREVIEW_SIZE.height) : null;
	} finally {
		scene.dispose();
	}
}
