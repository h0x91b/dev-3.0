import { describe, expect, it } from "vitest";
import { boardViewTelemetryId, extensionTrustVerdict, normalizeExtensionsState, normalizeTrustHashes, validateExtensionManifest } from "../../shared/extensions";

const valid = {
	id: "focus-list",
	name: "Focus list",
	version: "1.0.0",
	publisher: "Someone",
	engines: { dev3: "^1.0.0" },
	contributes: { boardViews: [{ id: "focus", label: "Focus list" }] },
	main: "index.js",
};

describe("validateExtensionManifest", () => {
	it("never refuses a manifest for its description: an installed extension must not turn invalid", () => {
		const described = (description: unknown) => {
			const result = validateExtensionManifest({ ...valid, description });
			return result.ok ? result.manifest.description : result.error;
		};
		expect(described(" Does it. ")).toBe("Does it.");
		expect(described("x".repeat(1000))).toHaveLength(280);
		expect(described({ en: "Does it" })).toBeUndefined();
	});

	it("rejects each malformed manifest with a specific error", () => {
		for (const [name, raw, error] of [
			["a non-object", "nope", /not a JSON object/],
			["a reserved id", { ...valid, id: "builtin" }, /reserved/],
			["an id with a path", { ...valid, id: "../evil" }, /id must be/],
			["no publisher", { ...valid, publisher: " " }, /publisher/],
			["a non-semver version", { ...valid, version: "one" }, /version/],
			["no engines.dev3", { ...valid, engines: {} }, /engines\.dev3/],
			["another main file", { ...valid, main: "../../steal.js" }, /main must be/],
			["no contributions", { ...valid, contributes: { boardViews: [] } }, /at least one board view, command or dev3 conversation item/],
			["no contributes", { ...valid, contributes: undefined }, /at least one board view, command or dev3 conversation item/],
			["a command list that is not a list", { ...valid, contributes: { commands: "copy" } }, /contributes\.commands must be a list/],
			["a command id with a colon", { ...valid, contributes: { commands: [{ id: "builtin:new-task" }] } }, /each command/],
			["a duplicate command", { ...valid, contributes: { commands: [{ id: "a" }, { id: "a" }] } }, /command "a" is listed twice/],
			["too many commands", { ...valid, contributes: { commands: Array.from({ length: 33 }, (_, i) => ({ id: `c${i}` })) } }, /more than 32 commands/],
			["a harness kind that is not a list", { ...valid, contributes: { harnessPanels: "plan" } }, /contributes\.harnessPanels must be a list/],
			["a harness item with a builtin id", { ...valid, contributes: { harnessToolRenderers: [{ id: "builtin:bash" }] } }, /each item in contributes\.harnessToolRenderers/],
			["a duplicate harness item", { ...valid, contributes: { harnessPanels: [{ id: "a" }, { id: "a" }] } }, /item "a" is listed twice in contributes\.harnessPanels/],
			["too many harness items", { ...valid, contributes: { harnessMarkdownBlocks: Array.from({ length: 17 }, (_, i) => ({ id: `b${i}` })) } }, /more than 16 items/],
			["a duplicate view", { ...valid, contributes: { boardViews: [{ id: "a", label: "A" }, { id: "a", label: "B" }] } }, /listed twice/],
			["a view id with a colon", { ...valid, contributes: { boardViews: [{ id: "builtin:kanban", label: "K" }] } }, /each board view/],
		] as Array<[string, unknown, RegExp]>) {
			const result = validateExtensionManifest(raw);
			expect(result.ok, name).toBe(false);
			if (!result.ok) expect(result.error, name).toMatch(error);
		}
	});
});

describe("telemetry bucketing of board views (telemetry rule 1)", () => {
	it("collapses every extension view to third_party, never its id or name", () => {
		for (const id of ["focus-list:focus", "acme-secret-project:board", "builtin-ish:x", "builtin:Evil Name", "builtin:a:b"]) {
			expect(boardViewTelemetryId(id)).toBe("third_party");
		}
	});
});

describe("extensions state file", () => {
	it("reads garbage as the safe default: everything on, nothing trusted", () => {
		expect(normalizeExtensionsState("garbage")).toEqual({ version: 1, disabledBuiltins: [], disabledExtensions: [], trust: {} });
	});
});

describe("the agent part (API 1.4.0)", () => {
	const H = (c: string) => c.repeat(64);

	it("trusts only matching agent hashes: an absent pin never covers a present file", () => {
		const state = normalizeExtensionsState({ trust: { "focus-list": { publisher: "Someone", consentedAt: "t" } } });
		const manifest = { ...(validateExtensionManifest(valid) as { manifest: Parameters<typeof extensionTrustVerdict>[2] }).manifest };
		const pins = (pin: object) => normalizeTrustHashes({ extensions: { "focus-list": { manifestSha256: H("a"), mainSha256: H("b"), ...pin } } });
		expect(extensionTrustVerdict(state, pins({ agentSha256: H("c") }), manifest, { manifestSha256: H("a"), mainSha256: H("b"), agentSha256: H("c") })).toEqual({ trusted: true });
		expect(extensionTrustVerdict(state, pins({}), manifest, { manifestSha256: H("a"), mainSha256: H("b"), agentSha256: H("c") })).toEqual({ trusted: false, reason: "changed" });
		expect(extensionTrustVerdict(state, pins({ agentSha256: H("c") }), manifest, { manifestSha256: H("a"), mainSha256: H("b") })).toEqual({ trusted: false, reason: "changed" });
	});
});
