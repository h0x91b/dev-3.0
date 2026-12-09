/**
 * macOS privacy prompts read their text from `Ns*UsageDescription` keys in the
 * bundle's Info.plist. Electrobun derives those from the entitlement values, so a
 * readable description forced the entitlement itself to be a string — which the
 * hardened runtime reads as "not granted". The entitlement stays `true`; the text
 * is written here, in `postBuild`, before Electrobun signs the bundle.
 * See decisions/2026/12/04/mac-mic-entitlement-boolean-usage-text-in-postbuild.md.
 */

export function escapePlistString(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&apos;");
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Sets each key to its string value: replaced where Electrobun already wrote one, appended to the top-level dict otherwise. */
export function applyUsageDescriptions(infoPlist: string, descriptions: Record<string, string>): string {
	let result = infoPlist;
	for (const [key, text] of Object.entries(descriptions)) {
		const entry = `<key>${key}</key>\n    <string>${escapePlistString(text)}</string>`;
		const existing = new RegExp(`<key>${escapeRegExp(key)}</key>\\s*<string>[^<]*</string>`);
		if (existing.test(result)) {
			result = result.replace(existing, () => entry);
			continue;
		}
		const topLevelEnd = result.lastIndexOf("</dict>");
		if (topLevelEnd === -1) throw new Error(`Info.plist has no top-level <dict>; cannot set ${key}.`);
		result = `${result.slice(0, topLevelEnd)}    ${entry}\n${result.slice(topLevelEnd)}`;
	}
	return result;
}

/** The escaped string a key holds, or null — used to prove the write landed. */
export function readUsageDescription(infoPlist: string, key: string): string | null {
	const match = new RegExp(`<key>${escapeRegExp(key)}</key>\\s*<string>([^<]*)</string>`).exec(infoPlist);
	return match ? match[1] : null;
}
