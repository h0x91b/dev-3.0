/**
 * Requests and answers copied as data from the Codex client's own tests (codex-rs at 1c4499ba49), so dev3's contract is checked
 * against what that project expects and not against dev3's own mock. `source` names the lines. Nothing of theirs is executed.
 */
import type { ImagesReply } from "./fake-images";

const API = "codex-api/src/endpoint/images.rs";
const E2E = "app-server/tests/suite/v2/imagegen_extension.rs";

/** imagegen_extension.rs:55-63, one-pixel PNG: the answer, and the source of every edit. */
export const TINY_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";

export interface ContractCase {
	name: string;
	source: string;
	prompt: string;
	transparentBackground?: boolean;
	edit?: true;
	reply: ImagesReply;
}

const ok = (value: unknown, headers?: Record<string, string>): ImagesReply => ({ status: 200, headers, body: JSON.stringify(value) });
const WHALE_METADATA = { entries: [{ name: "first", value: 1.5 }], futureKey: { nestedKey: [false, 0, null] } };
const whale = (background: string | undefined, metadata: unknown = WHALE_METADATA) =>
	ok({ created: 1, ...(background ? { background } : {}), data: [{ b64_json: TINY_PNG, generation_id: "gen-image-123", image_metadata: metadata }, { b64_json: "ignored" }] }, { "x-codex-imagegen-request-id": "req-imagegen-123", "x-request-id": "req-outer-456" });
const hat = ok({ created: 1, background: "transparent", data: [{ b64_json: TINY_PNG, generation_id: "gen-transparent", image_metadata: { futureKey: { nestedKey: [0, false, null] } } }] });
const limited = (limitId: string, resets_at: number | null): ImagesReply => {
	const window = `x-${limitId.replace("_", "-")}-primary`;
	return {
		status: 429,
		headers: { "x-codex-active-limit": limitId, [`${window}-used-percent`]: "100", [`${window}-window-minutes`]: "1440", [`${window}-reset-at`]: "1786154400" },
		body: JSON.stringify({ error: { type: "usage_limit_reached", message: "image limit reached", resets_at, plan_type: "plus" } }),
	};
};
/** Written as text: at 512 levels the point is what a parser does with it. */
const nested = (depth: number): ImagesReply => ({
	status: 200,
	body: `{"created": 1, "data": [{"image_metadata": {"nested": ${'{"child":'.repeat(depth)}null${"}".repeat(depth)}}, "b64_json": "${TINY_PNG}", "generation_id": "gen-first"}]}`,
});
const failed: ImagesReply = { status: 500, headers: { "x-codex-imagegen-request-id": "req-imagegen-failed-123" }, body: "image backend failed" };

export const CONTRACT: ContractCase[] = [
	{ name: "generate-transparent", source: `${E2E}:78-327`, prompt: "paint a blue whale", transparentBackground: true, reply: whale("transparent") },
	{ name: "generate-opaque", source: `${E2E}:78-327`, prompt: "paint a blue whale", transparentBackground: false, reply: whale("opaque") },
	{ name: "generate-omitted", source: `${E2E}:78-327`, prompt: "paint a blue whale", reply: whale("opaque") },
	{ name: "background-auto", source: `${E2E}:641-701`, prompt: "paint a blue whale", reply: whale("auto") },
	{ name: "edit-transparent", source: `${E2E}:1030-1087`, prompt: "add a red hat", transparentBackground: true, edit: true, reply: hat },
	{ name: "edit-opaque", source: `${E2E}:1030-1087`, prompt: "add a red hat", transparentBackground: false, edit: true, reply: hat },
	{ name: "edit-omitted", source: `${E2E}:1030-1087`, prompt: "add a red hat", edit: true, reply: hat },
	{ name: "failure-generate", source: `${E2E}:776-898`, prompt: "paint a blue whale", reply: failed },
	{ name: "failure-edit", source: `${E2E}:776-898`, prompt: "paint a blue whale", edit: true, reply: failed },
	{ name: "limit-image_gen", source: `${E2E}:900-1028`, prompt: "paint a blue whale", reply: limited("image_gen", 1_786_150_800) },
	{ name: "limit-imagegen_premium", source: `${E2E}:900-1028`, prompt: "paint a blue whale", reply: limited("imagegen_premium", null) },
	// The answer's envelope as recorded there; its picture is the word REDACT, so a real one stands in.
	{ name: "recorded-envelope", source: `${API}:195-292`, prompt: "a red fox in a field", reply: ok({
		created: 1778832973, background: "opaque", data: [{ b64_json: TINY_PNG }], output_format: "png", quality: "future-quality", size: "1024x1536",
		usage: { input_tokens: 1474, input_tokens_details: { image_tokens: 1457, text_tokens: 17 }, output_tokens: 1372, output_tokens_details: { image_tokens: 1372, text_tokens: 0 }, total_tokens: 2846 },
	}, { "x-codex-imagegen-request-id": "req-imagegen-123", "x-request-id": "req-outer-456" }) },
	...([["list", []], ["null", null], ["scalar", 0], ["empty", {}], ["oversized", { value: "x".repeat(1024 * 1024) }]] as const).map(([name, metadata]) => ({ name: `metadata-${name}`, source: `${API}:295-351`, prompt: "test", reply: whale(undefined, metadata) })),
	...[23, 24, 120, 512].map((depth) => ({ name: `metadata-depth-${depth}`, source: `${API}:353-373`, prompt: "test", reply: nested(depth) })),
	{ name: "no-data", source: `${API}:422-453`, prompt: "a red fox in a field", reply: ok({ created: 1778832973 }) },
	// ext/image-generation/src/tests.rs:55-86: a full window with no reset, one that is not full, and a limit that is not about images.
	{ name: "limit-without-reset", source: "ext/image-generation/src/tests.rs:55-86", prompt: "test", reply: { status: 429, headers: { "x-codex-active-limit": "imagegen_premium", "x-imagegen-premium-primary-used-percent": "100", "x-imagegen-premium-secondary-used-percent": "50", "x-imagegen-premium-secondary-reset-at": "3000" }, body: '{"error":{"type":"usage_limit_reached"}}' } },
	{ name: "limit-other", source: "ext/image-generation/src/tests.rs:55-86", prompt: "test", reply: { status: 429, headers: { "x-codex-active-limit": "premium", "x-premium-primary-used-percent": "100" }, body: '{"error":{"type":"usage_limit_reached","message":"plan limit reached"}}' } },
];
