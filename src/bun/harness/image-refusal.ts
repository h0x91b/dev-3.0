import { createHash } from "node:crypto";
import { rewriteContext } from "./context-rewrite";
import { transientFailure } from "./retry";
import type { ExtensionFactory } from "./turn";

type Block = { type?: string; text?: unknown; data?: unknown; [key: string]: unknown };
type Message = { role?: string; content?: unknown; stopReason?: string; errorMessage?: string; provider?: string; model?: string; customType?: string; details?: unknown; timestamp?: number | string; toolCallId?: string };
type ModelRef = { provider: string; id: string };

/** What the model reads in place of an image it cannot take. */
export const IMAGE_LEFT_OUT = "(image left out: the provider does not take it for this model)";
/** The custom message that tells the user, and every later call, which images a refusal left out. */
export const IMAGES_LEFT_OUT_TYPE = "dev3-images-left-out";
/** Refusals one turn answers by itself: enough for an agent looking at several files, never an endless loop. */
export const MAX_IMAGE_RETRIES = 10;

const NOT_TAKEN = String.raw`(?:n['’]t|\bnot|\bcannot) (?:currently )?(?:support|accept) (?:the |any |an? )?`;
/** The sentence ends here, or goes on about the model or the message: it is about images as such, not about this one. */
const ABOUT_ALL = String.raw`(?=\s*(?:$|[;,!"'\x60}]|\.(?!\w)|at all\b|yet\b|as input\b|(?:or|and) (?:audio|videos?|files?|documents?|pdfs?)\b|(?:for|in|by|on|with) (?:(?:this|the|your|any|selected|current) )*(?:models?|endpoint|deployment|provider|messages?|user|tool|assistant|requests?|api)\b))`;

/** No image is taken there, as each provider words it: Bedrock ("the image field"), OpenAI (`image_url`), OpenRouter ("image input"). */
const EVERY_IMAGE = new RegExp([
	String.raw`${NOT_TAKEN}(?:images?(?: (?:inputs?|content|field))?|image_url(?: content)?|vision(?: input)?)${ABOUT_ALL}`,
	String.raw`(?<!\b(?:these|provided|attached|type of) )\b(?:images|image (?:inputs?|content|modality|input modality)) (?:is |are )?(?:not (?:currently )?(?:supported|enabled)|unsupported)(?:${ABOUT_ALL}|(?=\s+-))`,
	String.raw`\bat most 0 images?\b`,
	String.raw`\bunknown variant \W?image_url\b`,
	String.raw`\bunsupported content type:? image_url\b`,
	String.raw`\bimage_url is only supported by certain models\b`,
	String.raw`\bsupport image inputs?${ABOUT_ALL}`,
	String.raw`\bnot a multimodal model\b`,
].join("|"), "i");

/** One image is unsuitable: its format, size, address or bytes. */
const ONE_IMAGE = new RegExp([
	String.raw`${NOT_TAKEN}(?:images?|image_url)\b(?! (?:generation|outputs?|editing|detail|tools?|models?)\b)`,
	String.raw`\bimage (?:file |media |mime )?(?:type|format|size|dimension|resolution|url)s?\b.{0,60}?(?:\bnot (?:supported|allowed)|\bunsupported|\bexceeds?|\btoo (?:large|big|small)|\binvalid)\b`,
	String.raw`\b(?:unsupported|invalid) image\b(?! (?:generation|outputs?|editing|detail|tools?|models?|tags?)\b)`,
	String.raw`\bimages? (?:is |are )?(?:not (?:supported|valid)|unsupported)\b`,
	String.raw`\b(?:unsupported|invalid) mime type\b.{0,40}\bimage\b`,
	String.raw`\binvalid ['"][^'"]*\bimage_url\b`,
	String.raw`\bmedia_type: input should be 'image/`,
	String.raw`\bimage does not match the provided media type\b`,
	String.raw`\bnot represent a valid image\b`,
	String.raw`\bimages? (?:exceeds?|(?:is|are) too (?:large|big|small))\b`,
	String.raw`\b(?:could not|cannot|unable to|failed to) (?:process|decode|read|download) (?:the |this |your |input )*images?\b`,
	String.raw`\bimage was specified using the\b`,
].join("|"), "i");

/** Each image is fine; the request holds more than the provider takes. */
const TOO_MANY = /\b(?:too many images|(?:at most|more than) \d+ images?)\b/i;

/** What a provider's error says about images: `every` it takes none there, `one` is unsuitable, `many` are too many, null when it is no image refusal. */
export function imageRefusal(error: string | undefined): "every" | "one" | "many" | null {
	if (!error) return null;
	// Before the transient check: llama.cpp answers "image input is not supported" with a 500.
	if (EVERY_IMAGE.test(error)) return "every";
	if (transientFailure(error)) return null;
	return TOO_MANY.test(error) ? "many" : ONE_IMAGE.test(error) ? "one" : null;
}

export interface ImagesLeftOut {
	provider: string;
	model: string;
	/** The images this refusal took out (`Image.key`, or `Image.id` over a count limit). */
	images: string[];
	/** How many of them the user attached, and how many came from a tool or an extension. */
	attached: number;
	returned: number;
	/** The model takes no image from a tool: later ones stay out too. An image the user attaches is always tried. */
	toolImages: boolean;
	/** The request held too many images: these were the oldest. */
	tooMany: boolean;
}

interface Image {
	/** What a refusal of the image itself takes out: for a tool's, its bytes, so reading the file again is no new try. */
	key: string;
	/** This one appearance of it, which a count limit takes out: read again, it is the newest. */
	id: string;
	role: string;
}

function imageOf(message: Message, block: Block): Image {
	const hash = createHash("sha256").update(String(block.data ?? "")).digest("hex").slice(0, 24);
	// The user attaching the same picture again is a new try. pi may restamp an extension's message, so its bytes must do.
	// The same picture twice in one message is two images: a count limit takes out one.
	const twin = (message.content as Block[]).filter((each) => each.type === "image" && each.data === block.data).indexOf(block);
	const suffix = twin > 0 ? `:${twin}` : "";
	const id = message.role === "user" ? `${message.timestamp ?? ""}:${hash}${suffix}` : message.role === "toolResult" ? `${message.toolCallId ?? message.timestamp ?? ""}:${hash}${suffix}` : hash;
	return { key: message.role === "user" ? id : hash, id, role: message.role as string };
}

const carriesImages = (message: Message) => (message.role === "user" || message.role === "toolResult" || message.role === "custom") && Array.isArray(message.content);

function noticeOf(message: Message, model: ModelRef): ImagesLeftOut | null {
	if (message.role !== "custom" || message.customType !== IMAGES_LEFT_OUT_TYPE) return null;
	const details = message.details as Partial<ImagesLeftOut> | undefined;
	return details?.provider === model.provider && details.model === model.id && Array.isArray(details.images) ? (details as ImagesLeftOut) : null;
}

/** The context with each notice a fold or a compaction dropped back in its place: images it left out would else look accepted. */
function withStoredNotices(context: readonly Message[], model: ModelRef, branch: readonly unknown[]): Message[] {
	const messages = [...context];
	const known = new Set(messages.flatMap((message) => JSON.stringify(noticeOf(message, model)) ?? []));
	for (const entry of branch as readonly (Message & { type?: string })[]) {
		const notice = entry.type === "custom_message" ? { ...entry, role: "custom" } : null;
		const details = notice && noticeOf(notice, model);
		if (!details || known.has(JSON.stringify(details))) continue;
		// After the last older message: a summary row is stamped later than what follows it.
		const at = new Date(entry.timestamp ?? 0).getTime();
		let index = messages.length;
		while (index > 0 && !(new Date(messages[index - 1].timestamp ?? Infinity).getTime() <= at)) index--;
		messages.splice(index, 0, { ...notice, timestamp: at });
	}
	return messages;
}

/**
 * What `model`'s refusals in this history leave out, replayed in order. A refusal is about the images the model had not
 * answered before, a tool's ahead of the user's; one of their number, about the oldest. A notice then settles what it took out. `untold`: no notice says it yet.
 * `branch`: the session's entries, whose notices stand even when a fold or a compaction took them out of the context.
 */
function replay(context: readonly Message[], model: ModelRef, branch: readonly unknown[]): { isOut: (image: Image) => boolean; untold: ImagesLeftOut | null } | null {
	const ours = (message: Message) => message.role === "assistant" && message.provider === model.provider && message.model === model.id;
	const refusalOf = (message: Message) => (ours(message) && message.stopReason === "error" ? imageRefusal(message.errorMessage) : null);
	const messages = withStoredNotices(context, model, branch);
	if (!messages.some((message) => refusalOf(message) || noticeOf(message, model))) return null;

	const out = new Set<string>();
	let toolImages = false;
	const isOut = (image: Image) => out.has(image.key) || out.has(image.id) || (toolImages && image.role === "toolResult");
	const accepted: Image[] = [];
	let fresh: Image[] = [];
	let untold: { mark: string; role: string }[] = [];
	let tooMany = false;
	let toolImagesTold = false;
	for (const message of messages) {
		const refused = refusalOf(message);
		const notice = noticeOf(message, model);
		// A refusal no notice followed: an older build sent the same images again, so it says nothing new.
		if (refused && untold.length > 0) continue;
		if (refused === "many") {
			// Half of them, so a long chat at its limit is not refused again for each new image.
			const held = [...accepted, ...fresh].filter((image) => !isOut(image));
			for (const image of held.slice(0, Math.ceil(held.length / 2))) {
				out.add(image.id);
				untold.push({ mark: image.id, role: image.role });
				tooMany = true;
			}
		} else if (refused) {
			const sent = fresh.filter((image) => !isOut(image));
			const unseen = sent.filter((image) => !accepted.some((seen) => seen.key === image.key));
			const suspects = [unseen, sent, accepted.filter((image) => !isOut(image))].find((images) => images.length > 0) ?? [];
			const tools = suspects.filter((image) => image.role === "toolResult");
			const left = tools.length > 0 ? tools : suspects;
			if (refused === "every" && tools.length > 0 && !accepted.some((image) => image.role === "toolResult")) toolImages = true;
			for (const image of left) out.add(image.key);
			untold.push(...left.map((image) => ({ mark: image.key, role: image.role })));
		} else if (notice) {
			// What the notice recorded stands: the agent may have folded away the image it was about since.
			for (const image of untold) out.delete(image.mark);
			for (const key of notice.images) out.add(key);
			toolImagesTold ||= notice.toolImages === true;
			toolImages = toolImagesTold;
			untold = [];
			tooMany = false;
		} else if (ours(message)) {
			// A reply that began proves the provider took the images, even when it was stopped or cut off.
			const failed = message.stopReason === "error" || message.stopReason === "aborted";
			if (failed && !(Array.isArray(message.content) && message.content.length > 0)) continue;
			accepted.push(...fresh.filter((image) => !isOut(image)));
			fresh = [];
		} else if (carriesImages(message)) {
			for (const block of message.content as Block[]) if (block.type === "image") fresh.push(imageOf(message, block));
		}
	}
	const attached = untold.filter((image) => image.role === "user").length;
	return {
		isOut,
		untold: untold.length === 0 ? null : { provider: model.provider, model: model.id, images: [...new Set(untold.map((image) => image.mark))], attached, returned: untold.length - attached, toolImages, tooMany },
	};
}

/** The images refusals took out that no notice names yet; null when there is nothing more to leave out. */
export function untoldImages(messages: readonly unknown[], model: ModelRef | undefined, branch: readonly unknown[] = []): ImagesLeftOut | null {
	return model ? (replay(messages as readonly Message[], model, branch)?.untold ?? null) : null;
}

/** The notice: the chat shows it to the user, the model reads its text. */
export function imagesLeftOutMessage(details: ImagesLeftOut): { customType: string; content: string; display: true; details: ImagesLeftOut } {
	const from = [details.attached > 0 ? "the user attached" : "", details.returned > 0 ? "a tool returned" : ""].filter(Boolean).join(" and ");
	const later = details.toolImages ? " It takes no images from tools." : "";
	const what = details.tooMany ? "The chat holds more images than the provider takes at once, so you no longer see the oldest ones." : `The provider refused images ${from}, so you do not see them.`;
	return {
		customType: IMAGES_LEFT_OUT_TYPE,
		content: `dev3: ${what}${later} Continue answering the last user message.`,
		display: true,
		details,
	};
}

/** The messages `model` can be sent: {@link IMAGE_LEFT_OUT} in place of each image its provider refused; nothing else changes. */
export function withoutRefusedImages<T>(messages: readonly T[], model: ModelRef | undefined, branch: readonly unknown[] = []): T[] {
	if (!model) return [...messages];
	const plan = replay(messages as readonly Message[], model, branch);
	// Another model's notice says the images are missing, and this one gets them.
	const own = messages.filter((item) => (item as Message).customType !== IMAGES_LEFT_OUT_TYPE || noticeOf(item as Message, model));
	if (!plan) return own;
	return own.map((item) => {
		const message = item as Message;
		if (!carriesImages(message)) return item;
		const content: Block[] = [];
		let changed = false;
		for (const block of message.content as Block[]) {
			if (block.type !== "image" || !plan.isOut(imageOf(message, block))) {
				content.push(block);
				continue;
			}
			changed = true;
			if (content[content.length - 1]?.text !== IMAGE_LEFT_OUT) content.push({ type: "text", text: IMAGE_LEFT_OUT });
		}
		return changed ? { ...item, content } : item;
	});
}

/** Leaves the refused images out of every model call. The session keeps them, and another model still gets them. */
export function imageRefusalContext(): ExtensionFactory {
	return (pi) => rewriteContext(pi, (messages, ctx) => withoutRefusedImages(messages, ctx.model, ctx.sessionManager.getBranch()));
}
