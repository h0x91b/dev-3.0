import { describe, expect, it } from "vitest";
import { MAX_PROMPT_IMAGE_BYTES, MAX_PROMPT_IMAGES } from "../../../shared/harness-conversation";
import { checkPromptImages } from "../prompt-images";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff, 0xe0];
const image = (head: number[], size = 64, mimeType = "image/png") => ({ data: Buffer.concat([Buffer.from(head), Buffer.alloc(size)]).toString("base64"), mimeType });

describe("checkPromptImages", () => {
	it("takes nothing as no images and types each image by its own bytes, not by what the caller says", () => {
		expect(checkPromptImages(undefined)).toEqual([]);
		expect(checkPromptImages(null)).toEqual([]);
		const [first, second] = checkPromptImages([image(PNG), image(JPEG, 64, "image/png")]);
		expect(first.mimeType).toBe("image/png");
		expect(second.mimeType).toBe("image/jpeg");
	});

	it("refuses what is not an image list, not base64 or not a supported type", () => {
		expect(() => checkPromptImages("x")).toThrow("malformed");
		expect(() => checkPromptImages([{ data: "not base64!", mimeType: "image/png" }])).toThrow("base64");
		expect(() => checkPromptImages([{ mimeType: "image/png" }])).toThrow("base64");
		expect(() => checkPromptImages([image([0x3c, 0x73, 0x76, 0x67])])).toThrow("PNG, JPEG, GIF and WebP");
	});

	it("caps the count, each image and all of them together, and says which", () => {
		expect(() => checkPromptImages(Array.from({ length: MAX_PROMPT_IMAGES + 1 }, () => image(PNG)))).toThrow(`at most ${MAX_PROMPT_IMAGES} images`);
		expect(() => checkPromptImages([image(PNG, MAX_PROMPT_IMAGE_BYTES)])).toThrow("An image is limited to 4 MB");
		// Too long to be one image is refused before the string is scanned or decoded (review 2693 N4).
		expect(() => checkPromptImages([{ data: "!".repeat(4 * Math.ceil(MAX_PROMPT_IMAGE_BYTES / 3) + 4), mimeType: "image/png" }])).toThrow("An image is limited to 4 MB");
		const big = image(PNG, MAX_PROMPT_IMAGE_BYTES - 16);
		expect(checkPromptImages([big, big, big, big])).toHaveLength(4);
		expect(() => checkPromptImages([big, big, big, big, big])).toThrow("16 MB together");
	});
});
