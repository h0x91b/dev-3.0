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
		"Image input modality is not enabled for models/example",
		"Image input is not enabled for this model",
		"400 At most 0 image(s) may be provided in one prompt.",
		"400 unknown variant `image_url`, expected `text`",
		"500 image input is not supported - hint: if this is unexpected, you may need to provide the mmproj",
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
		"The provided image is not supported.",
		"This type of image is not supported.",
		"These images are not supported by the API",
		"messages.0.content.0.image.source.base64.data: Image does not match the provided media type image/png",
		"messages.0.content.0.image.source.base64.media_type: Input should be 'image/jpeg', 'image/png', 'image/gif' or 'image/webp'",
		"The image data you provided does not represent a valid image.",
		"Invalid 'input[0].content[1].image_url'. Expected a base64-encoded data URL",
		"Invalid MIME type. Only image types are supported.",
		"Unsupported MIME type: image/bmp",
		"Provided image is not valid.",
		"You uploaded an unsupported image. Please make sure your image is valid.",
	])("takes %j as this image only", (error) => expect(imageRefusal(error)).toBe("one"));

	it.each([
		"Too many images in request: 101 > 100",
		"400 At most 5 image(s) may be provided in one prompt.",
		"messages: too many images and documents: 101 > 100",
		"cannot accept more than 20 images per request",
	])("takes %j as too many images", (error) => expect(imageRefusal(error)).toBe("many"));

	it.each([
		undefined,
		"",
		"429 rate limited",
		"503 overloaded: could not process image",
		"400 prompt is too long: context length exceeded",
		"Validation error: malformed tool call",
		"does not support the 'temperature' parameter with images",
		"The model does not support image generation",
		"The model does not support the image tool",
		"This model does not support image tools",
		"Unsupported image model: example",
		"400 The model does not support image detail high",
	])("takes %j as no image refusal", (error) => expect(imageRefusal(error)).toBeNull());
});

describe("what a refusal leaves out", () => {
	let at = 0;
	const image = (data: string) => ({ type: "image", data, mimeType: "image/png" });
	const user = (...data: string[]) => ({ role: "user", content: [{ type: "text", text: "look" }, ...data.map(image)], timestamp: ++at });
	const tool = (...data: string[]) => ({ role: "toolResult", content: [{ type: "text", text: "read" }, ...data.map(image)], timestamp: ++at });
	const reply = (id = model.id) => ({ role: "assistant", content: [{ type: "text", text: "ok" }], stopReason: "stop", provider: model.provider, model: id, timestamp: ++at });
	const refusal = (errorMessage = BEDROCK, id = model.id) => ({ role: "assistant", content: [], stopReason: "error", errorMessage, provider: model.provider, model: id, timestamp: ++at });
	const notice = (messages: unknown[]) => ({ role: "custom", ...imagesLeftOutMessage(untoldImages(messages, model)!), timestamp: ++at });
	/** The images the next request carries. */
	const sent = (messages: unknown[], to = model, branch: unknown[] = []) =>
		withoutRefusedImages(messages as { content?: unknown }[], to, branch).flatMap((message) => (Array.isArray(message.content) ? message.content : []).flatMap((block) => (block.type === "image" ? [block.data] : [])));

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

	it("keeps an image the model answered before when the agent reads it again beside an unsuitable one", () => {
		expect(sent([tool("a"), reply(), tool("a"), tool("webp"), refusal(WEBP)])).toEqual(["a", "a"]);
	});

	it("does not tell another model that images it gets are missing", () => {
		const history: unknown[] = [tool("shot"), refusal()];
		history.push(notice(history), user());
		const other = { provider: model.provider, id: "global.anthropic.claude-opus-5-5" };
		const texts = (to: typeof model) => JSON.stringify(withoutRefusedImages(history as { content?: unknown }[], to));
		expect(texts(other)).not.toContain("you do not see them");
		expect(sent(history, other)).toEqual(["shot"]);
		expect(texts(model)).toContain("you do not see them");
	});

	it("keeps an image the model was answering when the user stopped it or the stream broke", () => {
		const cut = (stopReason: string, errorMessage?: string) => ({ ...reply(), stopReason, errorMessage });
		expect(sent([user("good"), cut("aborted"), user("huge"), refusal(WEBP)])).toEqual(["good"]);
		expect(sent([user("good"), cut("error", "fetch failed"), user("huge"), refusal(WEBP)])).toEqual(["good"]);
	});

	it("leaves out the oldest images over a count limit and always sends the newest", () => {
		const LIMIT = "400 At most 1 image(s) may be provided in one request.";
		const history: unknown[] = [user("a"), reply(), user("b"), refusal(LIMIT)];
		expect(sent(history)).toEqual(["b"]);
		expect(untoldImages(history, model)).toMatchObject({ attached: 1, returned: 0, tooMany: true, toolImages: false });
		history.push(notice(history), reply(), tool("c"), refusal(LIMIT));
		expect(sent(history)).toEqual(["c"]);
		history.push(notice(history), reply());
		// Reading an image again brings it back as the newest one.
		expect(sent([...history, tool("d"), refusal(LIMIT), tool("c")])).toEqual(["d", "c"]);
		expect(sent([user("a", "b"), refusal(LIMIT)])).toEqual(["b"]);
	});

	it("counts the repeated refusals of a chat an older build left stuck once: it sent the same image every time", () => {
		const stuck = [user("design"), reply(), tool("shot"), refusal(), user(), refusal(), user("mine"), refusal()];
		expect(sent(stuck)).toEqual(["design", "mine"]);
		expect(untoldImages(stuck, model)).toMatchObject({ attached: 0, returned: 1 });
		const LIMIT = "400 At most 1 image(s) may be provided in one request.";
		expect(sent([user("a"), reply(), user("b"), refusal(LIMIT), user(), refusal(LIMIT)])).toEqual(["b"]);
		expect(sent([user("a", "a"), refusal(LIMIT)])).toEqual(["a"]);
		expect(sent([tool("a", "a"), refusal(LIMIT)])).toEqual(["a"]);
	});

	it("applies a notice where it stood when a fold or a compaction took it out of the context", () => {
		const entries = (history: unknown[]) => (history as { role: string; timestamp: number }[]).map((message) =>
			message.role === "custom" ? { ...message, type: "custom_message", timestamp: new Date(message.timestamp).toISOString() } : { type: "message", message },
		);
		const seen = (context: unknown[], history: unknown[]) => {
			expect(untoldImages(context, model, entries(history))).toBeNull();
			return sent(context, model, entries(history));
		};
		const history: unknown[] = [user("design"), reply(), user(), tool("shot"), refusal(), user()];
		history.push(notice(history), reply(), tool("second"), reply(), user("mockup"));
		const summary = { role: "user", content: [{ type: "text", text: "[folded]" }], timestamp: ++at };
		// The turn with the notice is folded; the refusal before it stays, and is about the tool's image, not the design.
		expect(seen([...history.slice(0, 5), summary, history[10]], history)).toEqual(["design", "mockup"]);
		// An earlier turn is folded too: its later-stamped row does not pull the notice before the refusal.
		expect(seen([history[0], history[1], summary, ...history.slice(3, 5), history[10]], history)).toEqual(["design", "mockup"]);
		// Compacted: only the turn after the notice is left, whose tool image was never sent.
		expect(seen([summary, ...history.slice(8)], history)).toEqual(["mockup"]);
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
