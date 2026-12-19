/**
 * Images the user attaches to a message. They arrive over RPC, from a desktop window or a remote browser, so
 * nothing about them is taken on trust: the bytes say what type they are, and the limits are the host's own.
 */
import {
	HARNESS_PROMPT_IMAGE_TYPES,
	type HarnessPromptImage,
	MAX_PROMPT_IMAGE_BYTES,
	MAX_PROMPT_IMAGES,
	MAX_PROMPT_IMAGES_BYTES,
} from "../../shared/harness-conversation";
import { imageMimeOf } from "./worktree-image";

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const ACCEPTED: ReadonlySet<string> = new Set(HARNESS_PROMPT_IMAGE_TYPES);
const MAX_IMAGE_BASE64 = 4 * Math.ceil(MAX_PROMPT_IMAGE_BYTES / 3);

/** The images as pi gets them, each typed by its own bytes; throws a message the composer can show. */
export function checkPromptImages(images: unknown): HarnessPromptImage[] {
	if (images === undefined || images === null) return [];
	if (!Array.isArray(images)) throw new Error("Attached images are malformed");
	if (images.length > MAX_PROMPT_IMAGES) throw new Error(`A message takes at most ${MAX_PROMPT_IMAGES} images`);
	let total = 0;
	return images.map((image) => {
		const data = typeof image?.data === "string" ? image.data : "";
		// The cheap length check first: a crafted huge string is never scanned or decoded (review 2693 N4).
		if (data.length > MAX_IMAGE_BASE64) throw new Error(`An image is limited to ${MAX_PROMPT_IMAGE_BYTES / (1024 * 1024)} MB`);
		if (!data || data.length % 4 !== 0 || !BASE64.test(data)) throw new Error("An attached image is not valid base64");
		const bytes = Buffer.from(data, "base64");
		if (bytes.length > MAX_PROMPT_IMAGE_BYTES) throw new Error(`An image is limited to ${MAX_PROMPT_IMAGE_BYTES / (1024 * 1024)} MB`);
		total += bytes.length;
		if (total > MAX_PROMPT_IMAGES_BYTES) throw new Error(`A message's images are limited to ${MAX_PROMPT_IMAGES_BYTES / (1024 * 1024)} MB together`);
		const mimeType = imageMimeOf(bytes);
		if (!mimeType || !ACCEPTED.has(mimeType)) throw new Error("Only PNG, JPEG, GIF and WebP images can be attached");
		return { data, mimeType };
	});
}
