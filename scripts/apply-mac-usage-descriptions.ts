/**
 * Electrobun `postBuild` step on macOS: write MAC_USAGE_DESCRIPTIONS into the
 * bundle's Info.plist. postBuild runs before Electrobun signs the bundle, so the
 * signature covers the edited plist. See src/bun/mac-usage-descriptions.ts.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAC_USAGE_DESCRIPTIONS } from "../electrobun.config";
import {
	applyUsageDescriptions,
	escapePlistString,
	readUsageDescription,
} from "../src/bun/mac-usage-descriptions";

const buildDir = process.env.ELECTROBUN_BUILD_DIR;
if (!buildDir || !existsSync(buildDir)) {
	throw new Error(
		`ELECTROBUN_BUILD_DIR is missing (${buildDir ?? "unset"}). ` +
			"Cause: this script ran outside electrobun's postBuild hook. " +
			"Fix: invoke it through `scripts.postBuild` in electrobun.config.ts.",
	);
}

// The bundle is named per channel (dev-3.0.app, dev-3.0-canary.app, …), not ELECTROBUN_APP_NAME.
const bundles = readdirSync(buildDir).filter((name) => name.endsWith(".app"));
if (bundles.length !== 1) throw new Error(`Expected exactly one .app bundle under ${buildDir}; found ${bundles.length}.`);
const infoPlistPath = join(buildDir, bundles[0], "Contents", "Info.plist");
if (!existsSync(infoPlistPath)) throw new Error(`No Info.plist at ${infoPlistPath}; the macOS bundle layout changed.`);

const updated = applyUsageDescriptions(readFileSync(infoPlistPath, "utf8"), MAC_USAGE_DESCRIPTIONS);
writeFileSync(infoPlistPath, updated);

const written = readFileSync(infoPlistPath, "utf8");
for (const [key, text] of Object.entries(MAC_USAGE_DESCRIPTIONS)) {
	if (readUsageDescription(written, key) !== escapePlistString(text)) {
		throw new Error(`${infoPlistPath} does not carry the expected ${key} after the write.`);
	}
}
console.log(`[mac-usage-descriptions] ${Object.keys(MAC_USAGE_DESCRIPTIONS).join(", ")} set in ${infoPlistPath}`);

export {};
