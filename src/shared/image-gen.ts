/**
 * Image generation in dev3 Agent through the user's own ChatGPT subscription (experimental): the words the tool, the host, the
 * setting and the card share. Design: `decisions/2026/12/24/image-gen-on-chatgpt-subscription.md`.
 */
import type { NamedAccount } from "./harness-account-label";

export const IMAGE_GEN_TOOL = "image_gen";
/** The sign-in it runs on: names whose subscription pays. */
export const IMAGE_GEN_PROVIDER = "openai-codex";
export const MAX_IMAGE_GEN_SOURCES = 5;
export const MAX_IMAGE_GEN_PROMPT_CHARS = 32_000;

/** Nothing stored means on. `accountId`: the user's pick, or the account of the first image; only the user ever replaces it. */
export interface HarnessImageGenSetting {
	enabled: boolean;
	accountId?: string;
}

/** A stored setting. Only a literal true is on: anything malformed may have been an "off". */
export function parseImageGenSetting(value: unknown): HarnessImageGenSetting {
	const { enabled, accountId } = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
	return { enabled: enabled === true, ...(typeof accountId === "string" && accountId.length > 0 && accountId.length <= 200 ? { accountId } : {}) };
}

/** A dev3 account as image generation sees it: no key, no token. */
export interface HarnessImageGenAccount extends NamedAccount {
	id: string;
	/**
	 * Absent: usable. `no-subscription`: only an API key or another provider. `other-sign-in`: a ChatGPT sign-in for the OpenAI
	 * API, or one that does not say whose it is. `free-plan`: ChatGPT Free has no access. `signed-out`: ran out for good.
	 */
	unusable?: "no-subscription" | "other-sign-in" | "free-plan" | "government" | "signed-out";
	/** Not a personal plan: the company or school that owns the workspace may be billed. */
	workspace?: true;
}

export interface HarnessImageGenView {
	enabled: boolean;
	accounts: HarnessImageGenAccount[];
	/** The stored pick, else the first usable subscription, shown and not stored. */
	selectedId: string | null;
	/** The account is stored, not just suggested. */
	explicit: boolean;
	/** The user's pick is gone or no longer usable: generation refuses until they pick again. */
	lost: boolean;
}

export function imageGenView(setting: HarnessImageGenSetting | undefined, accounts: readonly HarnessImageGenAccount[]): HarnessImageGenView {
	const usable = accounts.filter((account) => !account.unusable);
	const picked = setting?.accountId;
	const lost = picked !== undefined && !usable.some((account) => account.id === picked);
	return {
		enabled: setting?.enabled !== false,
		accounts: [...accounts],
		selectedId: picked ?? usable[0]?.id ?? null,
		explicit: picked !== undefined,
		lost,
	};
}

/**
 * Why no image came back. `unknown`: the request left and its answer never came, so it may have counted against the plan.
 * `duplicate`: the same request already ran, or may have, and dev3 did not send it a second time.
 */
export const IMAGE_GEN_FAILURES = ["off", "account", "invalid", "limit", "signed-out", "rejected", "failed", "unknown", "cancelled", "duplicate"] as const;
export type HarnessImageGenFailure = (typeof IMAGE_GEN_FAILURES)[number];

export interface HarnessGeneratedImage {
	/** Its file in dev3's media library, by id. */
	id: string;
	mimeType: string;
	bytes: number;
	width?: number;
	height?: number;
}

/** A source image as it was sent: the name the model gave, and the hash of the exact bytes read for this request. */
export interface HarnessImageGenInput {
	name: string;
	sha256: string;
}

/** The two limits of a subscription that are about images. Any other limit is not this tool's to explain. */
export const IMAGE_GEN_LIMITS = ["image_gen", "imagegen_premium"] as const;
export type HarnessImageGenLimit = (typeof IMAGE_GEN_LIMITS)[number];

/** What the service says of the image it made. Absent: it did not say. */
export interface HarnessImageGenOrigin {
	transparentBackground?: boolean;
	generationId?: string;
}

/** Whose subscription a request went out on. `account` is its stored name, for one that was removed; the first results have no id. */
export interface ImageGenPayer {
	account: string;
	accountId?: string;
}

/** An `image_gen` result as its card shows it. */
export type HarnessImageGenResult =
	| ({ state: "done"; image: HarnessGeneratedImage; inputs: HarnessImageGenInput[]; /** The account is a workspace's, not a personal plan. */ workspace?: true; /** Kept from an earlier identical request: nothing was sent. */ replayed?: true } & ImageGenPayer & HarnessImageGenOrigin)
	| ({ state: "failed"; reason: HarnessImageGenFailure; limitId?: HarnessImageGenLimit; resetsAt?: number; /** Whether a request reached the service. */ sent: boolean } & Partial<ImageGenPayer>);

export const GENERATED_IMAGE_ID = /^img-[0-9a-f]{24}$/;

/** A result's details from the worker or a stored session, every field checked: they go to the renderer as they are. */
export function parseImageGenResult(value: unknown): HarnessImageGenResult | undefined {
	const result = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
	const count = (n: unknown): number | undefined => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : undefined);
	const account = typeof result.account === "string" ? result.account.slice(0, 200) : undefined;
	const accountId = typeof result.accountId === "string" ? { accountId: result.accountId.slice(0, 200) } : {};
	if (result.state === "done") {
		const image = (result.image && typeof result.image === "object" ? result.image : {}) as Record<string, unknown>;
		if (typeof image.id !== "string" || !GENERATED_IMAGE_ID.test(image.id) || typeof image.mimeType !== "string") return undefined;
		const width = count(image.width);
		const height = count(image.height);
		return {
			state: "done",
			image: { id: image.id, mimeType: image.mimeType.slice(0, 40), bytes: count(image.bytes) ?? 0, ...(width && height ? { width, height } : {}) },
			inputs: (Array.isArray(result.inputs) ? result.inputs : []).slice(0, MAX_IMAGE_GEN_SOURCES).flatMap((input: { name?: unknown; sha256?: unknown } | null) =>
				typeof input?.name === "string" && typeof input.sha256 === "string" && /^[0-9a-f]{64}$/.test(input.sha256) ? [{ name: input.name.slice(0, 1_000), sha256: input.sha256 }] : [],
			),
			account: account ?? "",
			...accountId,
			...(typeof result.transparentBackground === "boolean" ? { transparentBackground: result.transparentBackground } : {}),
			...(typeof result.generationId === "string" ? { generationId: result.generationId.slice(0, 200) } : {}),
			...(result.workspace === true ? { workspace: true as const } : {}),
			...(result.replayed === true ? { replayed: true as const } : {}),
		};
	}
	if (result.state !== "failed" || !IMAGE_GEN_FAILURES.includes(result.reason as HarnessImageGenFailure)) return undefined;
	const resetsAt = count(result.resetsAt);
	const limitId = IMAGE_GEN_LIMITS.find((id) => id === result.limitId);
	return { state: "failed", reason: result.reason as HarnessImageGenFailure, sent: result.sent === true, ...(account ? { account, ...accountId } : {}), ...(limitId ? { limitId } : {}), ...(resetsAt ? { resetsAt } : {}) };
}
