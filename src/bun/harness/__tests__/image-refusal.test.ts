import { describe, expect, it } from "vitest";
import { IMAGE_LEFT_OUT, imageRefusal, imagesLeftOutMessage, untoldImages, withoutRefusedImages } from "../image-refusal";

// As pi's Bedrock provider words the ValidationException (`formatBedrockError`), measured on GPT-6.3 Astra.
const BEDROCK = "Validation error: This model doesn't support the image field for user messages. Remove image and try again.";
const model = { provider: "amazon-bedrock", id: "global.openai.gpt-6.3-astra" };

describe("imageRefusal", () => {
	it.each([
		BEDROCK,
		"400 Invalid content type. image_url is only supported by certain models.",
		"400 At most 0 image(s) may be provided in one prompt.",
	])("takes %j as no image at all", (error) => expect(imageRefusal(error)).toBe("every"));
});

describe("what a refusal leaves out", () => {
	let at = 0;
	const image = (data: string) => ({ type: "image", data, mimeType: "image/png" });
	const user = (...data: string[]) => ({ role: "user", content: [{ type: "text", text: "look" }, ...data.map(image)], timestamp: ++at });
	const tool = (...data: string[]) => ({ role: "toolResult", content: [{ type: "text", text: "read" }, ...data.map(image)], timestamp: ++at });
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
