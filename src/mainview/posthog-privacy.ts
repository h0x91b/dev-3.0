import type { CaptureResult } from "posthog-js";
import { redactPaths } from "../shared/redact-paths";

/**
 * posthog-js reads a clicked link's `href` outside its own masking options, and adds the
 * page address (`?project=<id>`) and title (a task or project name) to events by itself.
 * See decisions/2026/12/23/posthog-events-carry-no-urls.md.
 */
const ADDRESS_KEY = /(?:^\$?|_)(?:url|href|pathname|host|referrer|referring_domain)$/i;
const ENTRY_PAGE_KEY = /^\$(?:session_entry|initial)_/;
const CONTENT_KEYS = new Set(["title", "ph_keyword"]);

// The SDK escapes every quote inside an href, so an unescaped `"nth-child="` can only be the real next attribute.
const CHAIN_HREF = /(?:attr__)?href="[\s\S]*?"(?=nth-child="\d+")/g;

function carriesAddress(key: string): boolean {
	return ADDRESS_KEY.test(key) || ENTRY_PAGE_KEY.test(key) || CONTENT_KEYS.has(key);
}

/** Tags and positions only; a chain in a shape this does not know is dropped whole. */
function scrubElementsChain(chain: string): string | undefined {
	const scrubbed = chain.replace(CHAIN_HREF, "");
	return /href=|:\/\//i.test(scrubbed) ? undefined : scrubbed;
}

function scrub(value: unknown): unknown {
	if (typeof value === "string") return redactPaths(value);
	if (Array.isArray(value)) return value.map(scrub);
	if (Object.prototype.toString.call(value) !== "[object Object]") return value;
	return scrubProperties(value as Record<string, unknown>);
}

function scrubProperties(properties: Record<string, unknown>): Record<string, unknown> {
	const kept: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(properties)) {
		if (carriesAddress(key)) continue;
		if (key === "$elements_chain") {
			const chain = scrubElementsChain(String(value));
			if (chain !== undefined) kept[key] = chain;
			continue;
		}
		kept[redactPaths(key)] = scrub(value);
	}
	return kept;
}

/** posthog-js `before_send`: the last step every captured event passes, whichever SDK feature made it. */
export function scrubCapturedEvent(event: CaptureResult | null): CaptureResult | null {
	if (!event) return null;
	return {
		...event,
		properties: scrubProperties(event.properties),
		...(event.$set ? { $set: scrubProperties(event.$set) } : {}),
		...(event.$set_once ? { $set_once: scrubProperties(event.$set_once) } : {}),
	};
}
