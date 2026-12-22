import { describe, expect, it } from "vitest";
import { IMAGE_LEFT_OUT, imageInputRefused, modelRefusedImages, withoutImages } from "../image-refusal";

// As pi's Bedrock provider words the ValidationException (`formatBedrockError`), measured on GPT-6.3 Astra.
const BEDROCK = "Validation error: This model doesn't support the image field for user messages. Remove image and try again.";
const image = { type: "image", data: "AAAA", mimeType: "image/png" };
const refusal = (provider: string, model: string, errorMessage = BEDROCK) => ({ role: "assistant", content: [], stopReason: "error", errorMessage, provider, model });

describe("imageInputRefused", () => {
	it("knows the providers' words for a refused image", () => {
		expect(imageInputRefused(BEDROCK)).toBe(true);
		expect(imageInputRefused("400 Invalid content type. image_url is only supported by certain models.")).toBe(true);
		expect(imageInputRefused("The model does not support image input")).toBe(true);
		expect(imageInputRefused("400 This model does not support image_url content")).toBe(true);
		expect(imageInputRefused("404 No endpoints found that support image input")).toBe(true);
		expect(imageInputRefused("400 gpt-oss-120b is not a multimodal model")).toBe(true);
		expect(imageInputRefused("This model doesn’t support the image field")).toBe(true);
		expect(imageInputRefused("image content is not supported")).toBe(true);
		expect(imageInputRefused("Unsupported content type: image_url")).toBe(true);
		expect(imageInputRefused("Image inputs are not supported by this model.")).toBe(true);
	});

	it("takes no other failure for one", () => {
		for (const error of [undefined, "", "429 rate limited", "400 prompt is too long: context length exceeded", "Validation error: malformed tool call", "Could not process image", "cannot accept more than 20 images per request", "does not support the 'temperature' parameter with images", "This tool does not support images larger than 5MB", "The model does not support image generation", "Invalid image: does not support image format image/bmp", "This model does not support images with transparency", "400 The model does not support image detail high"]) {
			expect(imageInputRefused(error)).toBe(false);
		}
	});
});

describe("modelRefusedImages", () => {
	const model = { provider: "amazon-bedrock", id: "global.openai.gpt-6.3-astra" };

	it("holds once this model's provider refused an image in the history", () => {
		expect(modelRefusedImages([{ role: "user", content: "hi" }, refusal(model.provider, model.id)], model)).toBe(true);
	});

	it("does not hold for another model's refusal, another failure, or no model", () => {
		expect(modelRefusedImages([refusal(model.provider, "global.anthropic.claude-opus-5-5")], model)).toBe(false);
		expect(modelRefusedImages([refusal(model.provider, model.id, "503 overloaded")], model)).toBe(false);
		expect(modelRefusedImages([refusal(model.provider, model.id)], undefined)).toBe(false);
	});
});

describe("withoutImages", () => {
	it("puts one note in place of each run of images in user messages and tool results, and keeps the rest", () => {
		const messages = [
			{ role: "user", content: [{ type: "text", text: "look" }, image, image] },
			{ role: "assistant", content: [{ type: "text", text: "reading" }] },
			{ role: "toolResult", content: [{ type: "text", text: "Read image file [image/png]" }, image] },
			{ role: "user", content: "plain" },
			{ role: "custom", content: [image] },
		];
		expect(withoutImages(messages)).toEqual([
			{ role: "user", content: [{ type: "text", text: "look" }, { type: "text", text: IMAGE_LEFT_OUT }] },
			messages[1],
			{ role: "toolResult", content: [{ type: "text", text: "Read image file [image/png]" }, { type: "text", text: IMAGE_LEFT_OUT }] },
			messages[3],
			{ role: "custom", content: [{ type: "text", text: IMAGE_LEFT_OUT }] },
		]);
		// The session's own messages are never changed.
		expect(messages[0].content).toContain(image);
	});
});
