import { api } from "../rpc";
import { keepPreview } from "./ModelThumb";
import type { ModelScene } from "./model-scene";

/** Four by three, twice the largest place it is shown in. */
export const PREVIEW_SIZE = { width: 480, height: 360 };

export async function toBase64(blob: Blob): Promise<string> {
	const bytes = new Uint8Array(await blob.arrayBuffer());
	let binary = "";
	for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(binary);
}

/** The model is on stage anyway: its picture for the rail and the chat costs one more frame. */
export async function saveStageModelPreview(scene: ModelScene, target: { projectId: string; taskId: string; mediaId: string }): Promise<void> {
	const picture = await scene.picture(PREVIEW_SIZE.width, PREVIEW_SIZE.height);
	if (!picture) return;
	const base64 = await toBase64(picture);
	keepPreview(target.mediaId, `data:image/png;base64,${base64}`);
	await api.request.saveModelPreview({ ...target, base64 }).catch(() => {});
}
