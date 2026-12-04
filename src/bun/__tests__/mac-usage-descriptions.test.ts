import { describe, expect, it } from "vitest";
import { applyUsageDescriptions, escapePlistString, readUsageDescription } from "../mac-usage-descriptions";

/** The shape Electrobun 1.18.1 writes when an entitlement is `true`: a generic description. */
const ELECTROBUN_INFO_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
    <key>CFBundleIdentifier</key>
    <string>dev3.electrobun.dev</string>
    <key>NSMicrophoneUsageDescription</key>
    <string>This app requires access for audio input</string>
    <key>CFBundleURLTypes</key>
    <array>
        <dict>
            <key>CFBundleURLName</key>
            <string>dev3.electrobun.dev</string>
        </dict>
    </array>
</dict>
</plist>`;

const MIC = { NSMicrophoneUsageDescription: "Required for voice dictation in AI coding assistants" };

describe("applyUsageDescriptions", () => {
	it("replaces Electrobun's generic description and leaves every other key alone", () => {
		const result = applyUsageDescriptions(ELECTROBUN_INFO_PLIST, MIC);

		expect(readUsageDescription(result, "NSMicrophoneUsageDescription")).toBe(MIC.NSMicrophoneUsageDescription);
		expect(result).not.toContain("This app requires access for audio input");
		expect(result.match(/NSMicrophoneUsageDescription/g)).toHaveLength(1);
		expect(result.replace(/<key>NSMicrophoneUsageDescription<\/key>\s*<string>[^<]*<\/string>/, "")).toBe(
			ELECTROBUN_INFO_PLIST.replace(/<key>NSMicrophoneUsageDescription<\/key>\s*<string>[^<]*<\/string>/, ""),
		);
	});

	it("adds the key to the top-level dict when Electrobun wrote none", () => {
		const without = ELECTROBUN_INFO_PLIST.replace(/\s*<key>NSMicrophoneUsageDescription<\/key>\s*<string>[^<]*<\/string>/, "");

		const result = applyUsageDescriptions(without, MIC);

		expect(readUsageDescription(result, "NSMicrophoneUsageDescription")).toBe(MIC.NSMicrophoneUsageDescription);
		expect(result.indexOf("NSMicrophoneUsageDescription")).toBeGreaterThan(result.indexOf("CFBundleURLTypes"));
		expect(result.trimEnd().endsWith("</dict>\n</plist>")).toBe(true);
	});

	it("escapes XML so a description cannot break the plist", () => {
		const result = applyUsageDescriptions(ELECTROBUN_INFO_PLIST, { NSMicrophoneUsageDescription: `Voice & "dictation" <AI>` });

		expect(readUsageDescription(result, "NSMicrophoneUsageDescription")).toBe(
			escapePlistString(`Voice & "dictation" <AI>`),
		);
		expect(result).toContain("Voice &amp; &quot;dictation&quot; &lt;AI&gt;");
	});

	it("refuses a plist with no dict instead of writing garbage", () => {
		expect(() => applyUsageDescriptions("<plist/>", MIC)).toThrow(/no top-level <dict>/);
	});
});
