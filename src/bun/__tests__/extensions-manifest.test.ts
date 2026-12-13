import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { agentImportRefusal } from "../harness/trusted-extensions";
import {
	EXTENSION_API_VERSION,
	contributesToHarness,
	extensionCommandId,
	extensionItemId,
	extensionViewId,
	HARNESS_SLOT_KINDS,
	boardViewTelemetryId,
	extensionsEnvLock,
	extensionTrustVerdict,
	normalizeExtensionsState,
	normalizeTrustHashes,
	satisfiesRange,
	validateExtensionManifest,
} from "../../shared/extensions";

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
	it("accepts a complete manifest, defaults main, and requires a matching install folder", () => {
		const { main: _main, ...withoutMain } = valid;
		const result = validateExtensionManifest(withoutMain, "focus-list");
		// A kind the manifest leaves out comes back empty.
		expect(result).toEqual({ ok: true, manifest: { ...valid, contributes: { ...valid.contributes, commands: [] } } });
		// The install folder must carry the manifest id.
		expect(validateExtensionManifest(valid, "other-name").ok).toBe(false);
	});

	it("accepts a commands-only manifest (API 1.2.0) and keeps only each command's id", () => {
		const result = validateExtensionManifest({ ...valid, engines: { dev3: "^1.2.0" }, contributes: { commands: [{ id: "copy-ids", title: "ignored" }] } }, "focus-list");
		expect(result.ok && result.manifest.contributes).toEqual({ boardViews: [], commands: [{ id: "copy-ids" }] });
	});

	it("requires an engines.dev3 range that starts at 1.2.0 once it declares commands", () => {
		const withCommands = (dev3: string) => validateExtensionManifest({ ...valid, engines: { dev3 }, contributes: { ...valid.contributes, commands: [{ id: "a" }] } });
		for (const range of ["^1.2.0", "^1.2", ">=1.2.0 <2.0.0", "~1.3.0", ">1.1", "1.2.x", "^1.2.0 || ^2.0.0"]) {
			expect(withCommands(range).ok, range).toBe(true);
		}
		for (const range of ["^1.0.0", "^1.1.0", ">=1.0.0", "*", "1.x", "<2.0.0", "^1.0.0 || ^1.2.0", "banana"]) {
			const result = withCommands(range);
			expect(result.ok, range).toBe(false);
			if (!result.ok) expect(result.error, range).toMatch(/contributes\.commands needs engines\.dev3 to start at 1\.2\.0/);
		}
		// Views alone keep accepting an older floor.
		expect(validateExtensionManifest(valid).ok).toBe(true);
	});

	it("accepts a harness-only manifest (API 1.3.0), keeps only each item's id and leaves an unused kind out", () => {
		const result = validateExtensionManifest({
			...valid,
			engines: { dev3: "^1.3.0" },
			contributes: { harnessMarkdownBlocks: [{ id: "csv", languages: ["csv"] }], harnessPanels: [{ id: "plan" }] },
		});
		expect(result.ok && result.manifest.contributes).toEqual({ boardViews: [], commands: [], harnessMarkdownBlocks: [{ id: "csv" }], harnessPanels: [{ id: "plan" }] });
		expect(result.ok && contributesToHarness(result.manifest)).toBe(true);
		expect(contributesToHarness({ ...valid, contributes: { boardViews: valid.contributes.boardViews } } as never)).toBe(false);
	});

	it("requires an engines.dev3 range that starts at 1.3.0 for every harness kind", () => {
		for (const kind of HARNESS_SLOT_KINDS) {
			const declaring = (dev3: string) => validateExtensionManifest({ ...valid, engines: { dev3 }, contributes: { [kind]: [{ id: "a" }] } });
			expect(declaring("^1.3.0").ok, kind).toBe(true);
			for (const range of ["^1.2.0", "^1.0.0", "*"]) {
				const result = declaring(range);
				expect(result.ok, `${kind} ${range}`).toBe(false);
				if (!result.ok) expect(result.error).toContain(`contributes.${kind} needs engines.dev3 to start at 1.3.0`);
			}
		}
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

describe("the example extension", () => {
	it("is a valid manifest for this API version, and its code registers every id it declares", () => {
		const dir = join(__dirname, "../../../examples/board-view-extension");
		const result = validateExtensionManifest(JSON.parse(readFileSync(join(dir, "dev3-extension.json"), "utf8")), "focus-list");
		const code = readFileSync(join(dir, "index.js"), "utf8");
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(satisfiesRange(EXTENSION_API_VERSION, result.manifest.engines.dev3)).toBe(true);
		expect(result.manifest.contributes.commands?.length).toBeGreaterThan(0);
		for (const view of result.manifest.contributes.boardViews) expect(code).toContain(`"${extensionViewId("focus-list", view.id)}"`);
		for (const command of result.manifest.contributes.commands ?? []) expect(code).toContain(`"${extensionCommandId("focus-list", command.id)}"`);
	});
});

describe("the harness example extension", () => {
	it("is a valid manifest for this API version, and its code registers every id it declares", () => {
		const dir = join(__dirname, "../../../examples/harness-extension");
		const result = validateExtensionManifest(JSON.parse(readFileSync(join(dir, "dev3-extension.json"), "utf8")), "conversation-extras");
		const code = readFileSync(join(dir, "index.js"), "utf8");
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(satisfiesRange(EXTENSION_API_VERSION, result.manifest.engines.dev3)).toBe(true);
		for (const kind of HARNESS_SLOT_KINDS) {
			expect(result.manifest.contributes[kind]?.length, kind).toBeGreaterThan(0);
			for (const item of result.manifest.contributes[kind] ?? []) expect(code).toContain(`"${extensionItemId("conversation-extras", item.id)}"`);
		}
	});
});

describe("the agent part example extension", () => {
	it("is a valid agent-only manifest for this API version, and imports only what an agent part may", () => {
		const dir = join(__dirname, "../../../examples/agent-extension");
		const result = validateExtensionManifest(JSON.parse(readFileSync(join(dir, "dev3-extension.json"), "utf8")), "todo-count");
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(satisfiesRange(EXTENSION_API_VERSION, result.manifest.engines.dev3)).toBe(true);
		expect(result.manifest).toMatchObject({ agent: "agent.js" });
		expect(result.manifest.main).toBeUndefined();
		const code = readFileSync(join(dir, "agent.js"), "utf8");
		const literalImports = (text: string) => [...text.matchAll(/(?:from |import\(|require\()"([^"]+)"/g)].map((m) => ({ path: m[1] }));
		expect(literalImports(code).map((i) => i.path)).toEqual(["node:fs", "node:path"]);
		expect(agentImportRefusal(code, literalImports)).toBeNull();
	});
});

describe("satisfiesRange (engines.dev3)", () => {
	it("matches caret, tilde, x-range, star, comparator and || ranges; refuses garbage", () => {
		for (const [version, range, expected] of [
			["1.4.2", "^1.0.0", true],
			["2.0.0", "^1.0.0", false],
			["1.0.0", ">=1.0.0 <2.0.0", true],
			["1.0.0", "~1.1.0", false],
			["1.0.0", "1.x", true],
			["1.0.0", "*", true],
			["1.0.0", "^0.9.0 || ^1.0.0", true],
			["0.2.0", "^0.1.0", false],
			["1.0.0", "banana", false],
		] as Array<[string, string, boolean]>) {
			expect(satisfiesRange(version, range), `${version} against ${range}`).toBe(expected);
		}
	});
});

describe("telemetry bucketing of board views (telemetry rule 1)", () => {
	it("keeps a built-in id", () => {
		expect(boardViewTelemetryId("builtin:kanban")).toBe("builtin:kanban");
		expect(boardViewTelemetryId("builtin:table")).toBe("builtin:table");
	});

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

	it("keeps only toggleable built-ins and well-formed trust records", () => {
		const state = normalizeExtensionsState({
			enabled: false,
			disabledBuiltins: ["builtin:kanban", "builtin:table"],
			trust: { "focus-list": { publisher: "P", consentedAt: "2026-11-01" }, "../x": { publisher: "P", consentedAt: "t" }, bad: { publisher: 1 } },
		});
		expect(state.enabled).toBe(false);
		expect(state.disabledBuiltins).toEqual(["builtin:table"]);
		expect(Object.keys(state.trust)).toEqual(["focus-list"]);
	});

	it("treats DEV3_EXTENSIONS=off and its spellings as the env kill switch", () => {
		expect(extensionsEnvLock("off")).toBe(true);
		expect(extensionsEnvLock(" OFF ")).toBe(true);
		expect(extensionsEnvLock("0")).toBe(true);
		expect(extensionsEnvLock("on")).toBe(false);
		expect(extensionsEnvLock(undefined)).toBe(false);
	});
});

describe("the agent part (API 1.4.0)", () => {
	const agentOnly = { ...valid, engines: { dev3: "^1.4.0" }, contributes: {}, main: undefined, agent: "agent.js" };
	const H = (c: string) => c.repeat(64);

	it("accepts an agent-only manifest with no UI bundle, and keeps main for one that has UI too", () => {
		const only = validateExtensionManifest(agentOnly);
		expect(only).toMatchObject({ ok: true, manifest: { agent: "agent.js" } });
		expect(only.ok && only.manifest.main).toBeUndefined();
		const both = validateExtensionManifest({ ...valid, engines: { dev3: "^1.4.0" }, agent: "agent.js" });
		expect(both).toMatchObject({ ok: true, manifest: { main: "index.js", agent: "agent.js" } });
		expect(validateExtensionManifest(valid)).toMatchObject({ ok: true, manifest: { main: "index.js" } });
		expect(validateExtensionManifest(valid).ok && "agent" in (validateExtensionManifest(valid) as { manifest: object }).manifest).toBe(false);
	});

	it("refuses another file name, an older engines range, and a manifest with neither UI nor agent", () => {
		expect(validateExtensionManifest({ ...agentOnly, agent: "../x.js" })).toEqual({ ok: false, error: 'agent must be "agent.js"' });
		expect(validateExtensionManifest({ ...agentOnly, engines: { dev3: "^1.3.0" } })).toMatchObject({ ok: false, error: expect.stringMatching(/agent needs engines\.dev3 to start at 1\.4\.0/) });
		expect(validateExtensionManifest({ ...agentOnly, agent: undefined })).toMatchObject({ ok: false, error: expect.stringMatching(/or the manifest must name an agent part/) });
	});

	it("keeps an agent hash in the trust file, drops a malformed one's whole entry, and keeps unknown fields", () => {
		const file = normalizeTrustHashes({
			version: 1,
			extensions: {
				both: { manifestSha256: H("a"), mainSha256: H("b"), agentSha256: H("c"), recordedAt: "t", piVersion: "1.7.0" },
				agent: { manifestSha256: H("a"), agentSha256: H("c") },
				bad: { manifestSha256: H("a"), mainSha256: H("b"), agentSha256: "nope" },
				none: { manifestSha256: H("a") },
			},
		});
		expect(file.extensions).toEqual({
			both: { manifestSha256: H("a"), mainSha256: H("b"), agentSha256: H("c"), recordedAt: "t", piVersion: "1.7.0" },
			agent: { manifestSha256: H("a"), agentSha256: H("c"), recordedAt: "" },
		});
	});

	it("trusts only matching agent hashes: an absent pin never covers a present file", () => {
		const state = normalizeExtensionsState({ trust: { "focus-list": { publisher: "Someone", consentedAt: "t" } } });
		const manifest = { ...(validateExtensionManifest(valid) as { manifest: Parameters<typeof extensionTrustVerdict>[2] }).manifest };
		const pins = (pin: object) => normalizeTrustHashes({ extensions: { "focus-list": { manifestSha256: H("a"), mainSha256: H("b"), ...pin } } });
		expect(extensionTrustVerdict(state, pins({ agentSha256: H("c") }), manifest, { manifestSha256: H("a"), mainSha256: H("b"), agentSha256: H("c") })).toEqual({ trusted: true });
		expect(extensionTrustVerdict(state, pins({}), manifest, { manifestSha256: H("a"), mainSha256: H("b"), agentSha256: H("c") })).toEqual({ trusted: false, reason: "changed" });
		expect(extensionTrustVerdict(state, pins({ agentSha256: H("c") }), manifest, { manifestSha256: H("a"), mainSha256: H("b") })).toEqual({ trusted: false, reason: "changed" });
	});
});
