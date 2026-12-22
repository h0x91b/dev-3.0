import { describe, expect, it } from "vitest";
import { IMAGE_LEFT_OUT, imageRefusal, imagesLeftOutMessage, untoldImages, withoutRefusedImages } from "../image-refusal";

// As pi's Bedrock provider words the ValidationException (`formatBedrockError`), measured on GPT-6.3 Astra.
const BEDROCK = "Validation error: This model doesn't support the image field for user messages. Remove image and try again.";
const WEBP = "400 This model does not support images in WebP format";
const model = { provider: "amazon-bedrock", id: "global.openai.gpt-6.3-astra" };

describe("imageRefusal", () => {
	it.each([
		BEDROCK,
		"400 Invalid content type. image_url is only supported by certain models.",
		"The model does not support image input",
		"400 This model does not support image_url content",
		"404 No endpoints found that support image input",
		"400 gpt-oss-120b is not a multimodal model",
		"This model doesn’t support the image field",
		"image content is not supported",
		"Unsupported content type: image_url",
		"Image inputs are not supported by this model.",
		"This model does not support images",
		"The model does not support images.",
		"This model does not support images or audio",
		"This model does not support images in tool results",
		'400 {"message":"This model does not support images"}',
	])("takes %j as no image at all", (error) => expect(imageRefusal(error)).toBe("every"));

	it.each([
		"does not support image formats such as image/bmp",
		"does not support images in WebP format",
		"does not support images in the WebP format",
		"does not support images exceeding 8000 pixels",
		"does not support image sizes above 5MB",
		"does not support image URLs",
		"does not support images larger than 5MB",
		"does not support image inputs larger than 5MB",
		"Invalid image: does not support image format image/bmp",
		"This model does not support images with transparency",
		"messages.1.content.0.image.source.base64: image exceeds 5 MB maximum: 6000000 bytes > 5242880 bytes",
		"At least one of the image dimensions exceed max allowed size: 8000 pixels",
		"400 Could not process image",
		"You uploaded an unsupported image. Please make sure your image is valid.",
	])("takes %j as this image only", (error) => expect(imageRefusal(error)).toBe("one"));

	it.each([
		undefined,
		"",
		"429 rate limited",
		"503 overloaded: could not process image",
		"400 prompt is too long: context length exceeded",
		"Validation error: malformed tool call",
		"does not support the 'temperature' parameter with images",
		"The model does not support image generation",
		"400 The model does not support image detail high",
	])("takes %j as no image refusal", (error) => expect(imageRefusal(error)).toBeNull());
});

describe("what a refusal leaves out", () => {
	let at = 0;
	const image = (data: string) => ({ type: "image", data, mimeType: "image/png" });
	const user = (...data: string[]) => ({ role: "user", content: [{ type: "text", text: "look" }, ...data.map(image)], timestamp: ++at });
	const tool = (...data: string[]) => ({ role: "toolResult", content: [{ type: "text", text: "read" }, ...data.map(image)], timestamp: ++at });
	const reply = (id = model.id) => ({ role: "assistant", content: [{ type: "text", text: "ok" }], stopReason: "stop", provider: model.provider, model: id });
	const refusal = (errorMessage = BEDROCK, id = model.id) => ({ role: "assistant", content: [], stopReason: "error", errorMessage, provider: model.provider, model: id });
	const notice = (messages: unknown[]) => ({ role: "custom", ...imagesLeftOutMessage(untoldImages(messages, model)!) });
	/** The images the next request carries. */
	const sent = (messages: unknown[], to = model) =>
		withoutRefusedImages(messages as { content?: unknown }[], to).flatMap((message) => (Array.isArray(message.content) ? message.content : []).flatMap((block) => (block.type === "image" ? [block.data] : [])));

	it("takes a tool's images first and keeps the user's, then the user's when that request is refused too", () => {
		const history: unknown[] = [user("mine"), tool("shot"), refusal()];
		expect(sent(history)).toEqual(["mine"]);
		expect(untoldImages(history, model)).toMatchObject({ attached: 0, returned: 1, toolImages: true });
		history.push(notice(history));
		expect(untoldImages(history, model)).toBeNull();
		history.push(refusal());
		expect(sent(history)).toEqual([]);
		expect(untoldImages(history, model)).toMatchObject({ attached: 1, returned: 0 });
	});

	it("leaves later tool images out after a refusal of tool images as such, and always sends a new attachment", () => {
		const history: unknown[] = [tool("shot"), refusal()];
		history.push(notice(history), reply(), tool("other"), user("new"));
		expect(sent(history)).toEqual(["new"]);
	});

	it("tries a new attachment even after a model refused images as such", () => {
		const history: unknown[] = [user("a"), refusal("This model does not support images")];
		history.push(notice(history), reply(), user("b"));
		expect(sent(history)).toEqual(["b"]);
		// The same picture attached again is a new try too, so its refusal is told again.
		expect(sent([...history, user("a")])).toEqual(["b", "a"]);
	});

	it("leaves out only the unsuitable image: earlier accepted ones and later tool images stay", () => {
		const history: unknown[] = [tool("fine"), user("good"), reply(), tool("webp"), refusal(WEBP)];
		history.push(notice(history), reply(), tool("next"));
		expect(sent(history)).toEqual(["fine", "good", "next"]);
		// Reading the refused file again is no new try, or an agent could loop on it.
		expect(sent([...history, tool("webp")])).toEqual(["fine", "good", "next"]);
	});

	it("falls back to the images accepted before when no new one explains the refusal", () => {
		expect(sent([user("a"), reply(), user(), refusal(WEBP)])).toEqual([]);
	});

	it("keeps what a notice recorded when the agent folds the refused image away afterwards", () => {
		const attached = user("mine");
		const history: unknown[] = [attached, tool("shot"), refusal()];
		const told = notice(history);
		expect(sent([attached, tool(), refusal(), told, reply()])).toEqual(["mine"]);
	});

	it("counts nothing for another model's refusal, another failure, a request without images, or no model", () => {
		expect(sent([user("a"), refusal(BEDROCK, "global.anthropic.claude-opus-5-5")])).toEqual(["a"]);
		expect(sent([user("a"), refusal("503 overloaded")])).toEqual(["a"]);
		expect(untoldImages([user(), refusal()], model)).toBeNull();
		expect(untoldImages([user("a"), refusal()], undefined)).toBeNull();
		const other = { provider: model.provider, id: "global.anthropic.claude-opus-5-5" };
		const history: unknown[] = [user("a"), refusal()];
		expect(sent([...history, notice(history)], other)).toEqual(["a"]);
	});

	it("puts one note in place of a run of images and never changes the session's own messages", () => {
		const message = user("a", "b");
		const plain = { role: "user", content: "plain" };
		expect(withoutRefusedImages([message, plain, refusal()] as { content?: unknown }[], model).slice(0, 2)).toEqual([
			{ ...message, content: [{ type: "text", text: "look" }, { type: "text", text: IMAGE_LEFT_OUT }] },
			plain,
		]);
		expect(message.content).toHaveLength(3);
	});
});
