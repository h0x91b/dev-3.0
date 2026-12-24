/**
 * One request to an Images service, in the shape the Codex client uses (codex-rs at 1c4499ba49; each rule's source line is in
 * decisions/2026/12/24/image-gen-on-chatgpt-subscription.md). One POST, never a second one.
 */
import { type HarnessImageGenFailure, type HarnessImageGenLimit, IMAGE_GEN_LIMITS } from "../../shared/image-gen";

export const IMAGE_MODEL = "gpt-image-2";
/** Say who is calling. dev3 never presents itself as another client: no Codex originator, version or session metadata. */
export const IMAGE_GEN_ORIGINATOR = "dev3";
export const IMAGE_GEN_USER_AGENT = "dev3-imagegen";
/** Where a ChatGPT sign-in's requests go (codex-rs `model-provider-info/src/lib.rs:89`). */
export const IMAGE_SERVICE_URL = "https://chatgpt.com/backend-api/codex";
export const IMAGE_GEN_TIMEOUT_MS = 5 * 60_000;
const MAX_RESPONSE_BYTES = 64 * 1024 * 1024;
const MAX_METADATA_BYTES = 1024 * 1024;
const MAX_METADATA_DEPTH = 24;

/** The picked account's own sign-in, both from one access token. */
export interface ImageGenSignIn {
	token: string;
	accountId: string;
}

export interface ImagesRequest {
	prompt: string;
	transparentBackground: boolean;
	/** Data URLs. Any: an edit. */
	images: string[];
	/** dev3's own id of the turn that asks, a UUID. */
	turnId: string;
}

export type ImagesAnswer = { /** The image service's own id of the request, for a support question. */ requestId?: string } & (
	| { ok: true; data: string; transparentBackground?: boolean; generationId?: string; metadata: Record<string, unknown> }
	| { ok: false; reason: Extract<HarnessImageGenFailure, "limit" | "signed-out" | "rejected" | "failed" | "unknown" | "cancelled">; detail: string; limitId?: HarnessImageGenLimit; resetsAt?: number }
);

/** Everything that would leave for one image, apart from the address. */
export function imagesHttpRequest(signIn: ImageGenSignIn, request: ImagesRequest): { path: string; headers: Record<string, string>; body: string } {
	const edit = request.images.length > 0;
	return {
		path: `/images/${edit ? "edits" : "generations"}`,
		headers: {
			authorization: `Bearer ${signIn.token}`,
			"chatgpt-account-id": signIn.accountId,
			"content-type": "application/json",
			"user-agent": IMAGE_GEN_USER_AGENT,
			originator: IMAGE_GEN_ORIGINATOR,
			"x-codex-image-turn-id": request.turnId,
			connection: "close",
		},
		body: JSON.stringify({
			...(edit ? { images: request.images.map((image_url) => ({ image_url })) } : {}),
			prompt: request.prompt,
			background: request.transparentBackground ? "transparent" : "opaque",
			model: IMAGE_MODEL,
			quality: "auto",
			size: "auto",
		}),
	};
}

/** The one real address, or a test's own `http://127.0.0.1:<port>` or `http://[::1]:<port>`: a sign-in goes nowhere else. */
export function imageServiceUrl(value: string): string {
	if (value === IMAGE_SERVICE_URL) return value;
	const url = new URL(value);
	if (url.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(url.hostname) || !url.port || url.username || url.password || url.search || url.hash) {
		throw new Error("Image generation talks only to the ChatGPT service");
	}
	return url.href.replace(/\/+$/, "");
}

const words = (value: unknown, secrets: string[]): string => (typeof value === "string" ? secrets.reduce((text, secret) => text.split(secret).join("[hidden]"), value).replace(/\s+/g, " ").trim().slice(0, 300) : "");
const epoch = (value: unknown): number | undefined => (typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined);
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

function fits(value: unknown, depth: number): boolean {
	return depth <= MAX_METADATA_DEPTH && (!value || typeof value !== "object" || Object.values(value).every((item) => fits(item, depth + 1)));
}

/** The service's own notes on an image; empty when they are not an object, too large or too deep. They never cost the user the image. */
function imageMetadata(value: unknown): Record<string, unknown> {
	return isObject(value) && Object.values(value).every((item) => fits(item, 1)) && Buffer.byteLength(JSON.stringify(value)) <= MAX_METADATA_BYTES ? value : {};
}

/** Which image limit is used up, and until when: the body's own time, else the latest reset among the windows that are full. */
function imageLimit(headers: Headers, error: Record<string, unknown>): { limitId: HarnessImageGenLimit; resetsAt?: number } | null {
	if (error.type !== "usage_limit_reached" || error.code === "spend_limit_reached") return null;
	const active = headers.get("x-codex-active-limit")?.trim().toLowerCase().replaceAll("-", "_");
	const limitId = IMAGE_GEN_LIMITS.find((id) => id === active);
	if (!limitId) return null;
	const family = `x-${limitId.replaceAll("_", "-")}`;
	const full = ["primary", "secondary"].flatMap((window) => {
		const reset = epoch(Number(headers.get(`${family}-${window}-reset-at`)));
		return reset && Number(headers.get(`${family}-${window}-used-percent`)) >= 100 ? [reset] : [];
	});
	const resetsAt = epoch(error.resets_at) ?? (full.length ? Math.max(...full) : undefined);
	return { limitId, ...(resetsAt ? { resetsAt } : {}) };
}

async function limitedText(response: Response): Promise<string | null> {
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of response.body ?? []) {
		size += chunk.byteLength;
		if (size > MAX_RESPONSE_BYTES) return null;
		chunks.push(chunk);
	}
	return Buffer.concat(chunks).toString("utf8");
}

export async function requestImage(baseUrl: string, signIn: ImageGenSignIn, request: ImagesRequest, signal: AbortSignal, timeoutMs = IMAGE_GEN_TIMEOUT_MS): Promise<ImagesAnswer> {
	const base = imageServiceUrl(baseUrl);
	const { path, headers, body: sent } = imagesHttpRequest(signIn, request);
	const timeout = AbortSignal.timeout(timeoutMs);
	const lost = (what: string): ImagesAnswer => (signal.aborted ? { ok: false, reason: "cancelled", detail: "" } : { ok: false, reason: "unknown", detail: timeout.aborted ? `no answer in ${Math.round(timeoutMs / 1000)} s` : what });
	let response: Response | undefined;
	let body: string | null;
	// Known as soon as the headers are in, also when the image itself is then lost.
	const requestId = () => {
		const id = response?.headers.get("x-codex-imagegen-request-id")?.trim().slice(0, 200);
		return id ? { requestId: id } : {};
	};
	try {
		// A redirect would carry the sign-in elsewhere, and a reused connection may be retried by the runtime itself.
		response = await fetch(`${base}${path}`, { method: "POST", redirect: "manual", keepalive: false, headers, body: sent, signal: AbortSignal.any([signal, timeout]) });
		body = await limitedText(response);
	} catch {
		return { ...requestId(), ...lost("the connection broke") };
	}
	return { ...requestId(), ...readAnswer(response, body, [signIn.token, signIn.accountId]) };
}

function readAnswer(response: Response, body: string | null, secrets: string[]): ImagesAnswer {
	if (body === null) return { ok: false, reason: "failed", detail: "the answer is too large" };
	let json: unknown;
	try {
		json = JSON.parse(body);
	} catch {
		// Judged by its status below.
	}
	const answer = isObject(json) ? json : {};
	if (response.ok) {
		// One image per call. Only its bytes are required: a paid image is not thrown away over a field dev3 can do without.
		const image = Array.isArray(answer.data) && isObject(answer.data[0]) ? answer.data[0] : {};
		if (typeof image.b64_json !== "string" || !image.b64_json.trim()) return { ok: false, reason: "failed", detail: "the service answered without an image" };
		return {
			ok: true,
			data: image.b64_json.trim(),
			...(answer.background === "transparent" || answer.background === "opaque" ? { transparentBackground: answer.background === "transparent" } : {}),
			...(typeof image.generation_id === "string" ? { generationId: image.generation_id.slice(0, 200) } : {}),
			metadata: imageMetadata(image.image_metadata),
		};
	}
	const error = isObject(answer.error) ? answer.error : {};
	const detail = words(error.message ?? answer.detail ?? (json === undefined ? body : undefined), secrets) || `HTTP ${response.status}`;
	const limit = response.status === 429 ? imageLimit(response.headers, error) : null;
	if (limit) return { ok: false, reason: "limit", detail, ...limit };
	if (response.status === 401 || response.status === 403) return { ok: false, reason: "signed-out", detail };
	if (response.status === 400 || response.status === 422) return { ok: false, reason: "rejected", detail };
	return { ok: false, reason: "failed", detail };
}
