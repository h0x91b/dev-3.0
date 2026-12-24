/**
 * The native `image_gen` tool, worker side: the model asks, the host reads the sources, holds the subscription's sign-in and
 * makes the one request. The worker never sees a credential. Offered to a chat's own turns and its workers, never to a scout
 * and never on somebody else's code. See decisions/2026/12/24/image-gen-on-chatgpt-subscription.md.
 */
import { type HarnessImageGenResult, IMAGE_GEN_TOOL, MAX_IMAGE_GEN_PROMPT_CHARS, MAX_IMAGE_GEN_SOURCES } from "../../shared/image-gen";
import type { ExtensionFactory } from "./turn";

export const IMAGE_GEN_EXTENSION = "dev3-image-gen";

/** A model's call as the host receives it: every field is checked there. */
export interface HarnessImageGenCall {
	toolCallId: string;
	prompt: string;
	images?: string[];
	transparentBackground?: boolean;
}

export interface HarnessImageGenReply {
	result: HarnessImageGenResult;
	/** What the model reads. */
	text: string;
	/** The image for a model that takes images; never a credential, never a source. */
	image?: { data: string; mimeType: string };
}

/** The host side of one conversation. `signal` aborts when the user stops the call or its turn ends. */
export interface HarnessImageGenHost {
	/** Not turned off, and an account can do it: read at every turn's start. */
	enabled: () => Promise<boolean>;
	call: (turn: HarnessImageGenTurn, call: HarnessImageGenCall, signal: AbortSignal) => Promise<HarnessImageGenReply>;
}

/** What the host knows of the turn that asks; nothing in it comes from the model. */
export interface HarnessImageGenTurn {
	runId: string;
	worktreePath: string;
	/** The conversation's folder. */
	dir: string;
	/** Images on the user's message this turn answers, named `attachment:1` on. */
	attachments: readonly { data: string; mimeType: string }[];
}

const PARAMETERS = {
	type: "object",
	properties: {
		prompt: { type: "string", minLength: 1, maxLength: MAX_IMAGE_GEN_PROMPT_CHARS, description: "What to draw, or what to change in the given images. Complete on its own: the image model sees nothing else of this conversation" },
		images: {
			type: "array",
			minItems: 1,
			maxItems: MAX_IMAGE_GEN_SOURCES,
			items: { type: "string", minLength: 1 },
			description: "Only for an edit: the 1 to 5 images it works from. Each is a PNG, JPEG or WebP path inside the worktree, `attachment:N` (the Nth image on the user's current message), or the `img-…` id of an image generated here",
		},
		transparentBackground: { type: "boolean", description: "True when the image needs a transparent background, a cutout included; false otherwise. For an edit, keep the transparency the image has unless the user asks to change it" },
	},
	required: ["prompt"],
	additionalProperties: false,
} as const;

/** The image as the model gets it, within what providers take; null when it cannot be made to fit. */
export type FitImage = (bytes: Uint8Array, mimeType: string) => Promise<{ data: string; mimeType: string } | null>;

export function imageGenExtension(call: (call: HarnessImageGenCall, signal: AbortSignal | undefined) => Promise<HarnessImageGenReply>, fit: FitImage, abortable: <T>(tool: T) => T): ExtensionFactory {
	return (pi) => {
		const tool = {
			name: IMAGE_GEN_TOOL,
			label: "Generate an image",
			exposure: "model-only",
			description:
				"Generate one image from text, or edit 1 to 5 images you name, on the user's ChatGPT subscription. Each call counts against its limits or may be billed, so make one call per image the user wants. " +
				"The prompt and the named images go to OpenAI; nothing else does. The original stays in dev3's media library and the user sees it in the chat. " +
				"Copy it into the project only when the user asks for it there.",
			promptSnippet: "Generate or edit an image on the user's ChatGPT subscription",
			promptGuidelines: [
				"Use image_gen only when the user asks for an image or the task clearly cannot be done without a new one, and then without asking again. Never use it for decoration, to illustrate a reply or on your own idea; a chart or diagram is not a job for it. It can take a few minutes. Look at a local image before you edit it. Name source images only when the user asked to edit or build on those very images.",
				"When image_gen fails, tell the user what it says. Never repeat or reword a call to get around a failure: it may already have counted against their limit or been billed.",
			],
			executionMode: "sequential",
			parameters: PARAMETERS as never,
			// Before pi's validation, which would quietly read "true", 1 or null as an answer the model never gave.
			prepareArguments(args: unknown) {
				const { transparentBackground } = (args ?? {}) as { transparentBackground?: unknown };
				if (transparentBackground !== undefined && typeof transparentBackground !== "boolean") throw new Error("Invalid arguments for image_gen: transparentBackground: expected a boolean. Nothing was sent.");
				return args as never;
			},
			async execute(toolCallId: string, params: Omit<HarnessImageGenCall, "toolCallId">, signal: AbortSignal | undefined, _onUpdate: unknown, ctx: { model?: { input?: readonly string[] } }) {
				const { prompt, images, transparentBackground } = params;
				const reply = await call({ toolCallId, prompt, ...(images ? { images } : {}), ...(transparentBackground !== undefined ? { transparentBackground } : {}) }, signal);
				const seen = reply.image && ctx.model?.input?.includes("image") ? await fit(Buffer.from(reply.image.data, "base64"), reply.image.mimeType).catch(() => null) : null;
				return {
					content: [{ type: "text" as const, text: reply.text }, ...(seen ? [{ type: "image" as const, data: seen.data, mimeType: seen.mimeType }] : [])],
					details: { imageGen: reply.result },
					...(reply.result.state === "failed" ? { isError: true } : {}),
				};
			},
		};
		pi.registerTool(abortable(tool) as never);
	};
}
