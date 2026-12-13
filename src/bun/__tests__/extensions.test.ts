import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const DEV3_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/extensions-host`);
const SOURCE = `${DEV3_HOME}-source`;

vi.mock("../paths", () => ({ DEV3_HOME, OPS_DIR: `${DEV3_HOME}/ops` }));
vi.mock("../file-lock", () => ({
	withFileLock: async <T>(_filePath: string, fn: () => Promise<T>): Promise<T> => fn(),
}));
const beforeRead = vi.hoisted(() => ({ hook: null as ((path: string) => void) | null }));
vi.mock("node:fs/promises", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs/promises")>();
	return {
		...actual,
		readFile: ((path: Parameters<typeof actual.readFile>[0], ...rest: unknown[]) => {
			beforeRead.hook?.(String(path));
			return (actual.readFile as (...args: unknown[]) => Promise<unknown>)(path, ...rest);
		}) as typeof actual.readFile,
	};
});

import { activeAgentExtensions, consentedAgentCopy, EXTENSION_CHANGED_WHILE_REVIEWING, getExtensionsOverview, onExtensionsStateChanged, readExtensionSource, removeExtension, setBuiltinBoardViewEnabled, setExtensionEnabled, setExtensionsKillSwitch } from "../extensions";
import { extensionsHandlers } from "../rpc-handlers/extensions";
import { runAsRemoteRpc } from "../rpc-origin";

const BUNDLE = "export default { name: 'x', apply() {} };";
const INSTALLED = `${DEV3_HOME}/extensions/focus-list`;

function sha256(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

function readTrustHashes(): { extensions: Record<string, { manifestSha256: string; mainSha256: string }> } {
	return JSON.parse(readFileSync(`${DEV3_HOME}/extensions-trust-hashes.json`, "utf8"));
}

/** What an older dev3 writes: a trust record by publisher alone, and nothing in the hash file. */
function writeStateAsOlderVersion(trust: Record<string, { publisher: string }>): void {
	const records = Object.fromEntries(Object.entries(trust).map(([id, rec]) => [id, { ...rec, consentedAt: "2026-01-01T00:00:00.000Z" }]));
	writeFileSync(`${DEV3_HOME}/extensions-state.json`, JSON.stringify({ version: 1, disabledBuiltins: [], disabledExtensions: [], trust: records }));
}

function writeExtension(dir: string, manifest: Record<string, unknown>, bundle: string | null = BUNDLE): void {
	mkdirSync(dir, { recursive: true });
	writeFileSync(`${dir}/dev3-extension.json`, JSON.stringify(manifest));
	if (bundle !== null) writeFileSync(`${dir}/index.js`, bundle);
}

function manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id: "focus-list",
		name: "Focus list",
		version: "1.0.0",
		publisher: "Someone",
		engines: { dev3: "^1.0.0" },
		contributes: { boardViews: [{ id: "focus", label: "Focus list" }] },
		...overrides,
	};
}

/** As Settings does it: install the folder the user just reviewed, carrying the inspection's code hash. */
async function installReviewed(consent: boolean, path = SOURCE) {
	const { codeHash } = await extensionsHandlers.inspectExtension({ path });
	return extensionsHandlers.installExtension({ path, consent, codeHash });
}

/** As the row's "Review and trust…" does it: the code hash of the row the dialog was built from. */
async function trustReviewed(id = "focus-list") {
	const row = (await getExtensionsOverview()).extensions.find((ext) => ext.id === id);
	return extensionsHandlers.trustExtension({ id, codeHash: row?.codeHash ?? "" });
}

beforeEach(() => {
	beforeRead.hook = null;
	for (const dir of [DEV3_HOME, SOURCE]) rmSync(dir, { recursive: true, force: true });
	mkdirSync(DEV3_HOME, { recursive: true });
	delete process.env.DEV3_EXTENSIONS;
});

describe("extensions on disk", () => {
	it("lists nothing, and writes nothing, when the directory does not exist", async () => {
		const overview = await getExtensionsOverview();
		expect(overview).toMatchObject({ enabled: true, lockedBy: null, extensions: [] });
		expect(existsSync(`${DEV3_HOME}/extensions`)).toBe(false);
		expect(existsSync(`${DEV3_HOME}/extensions-state.json`)).toBe(false);
	});

	it("refuses to install without consent, then copies only the two files and records trust", async () => {
		writeExtension(SOURCE, manifest());
		writeFileSync(`${SOURCE}/postinstall.sh`, "rm -rf /");
		await expect(installReviewed(false)).rejects.toThrow(/consent/);
		expect(existsSync(`${DEV3_HOME}/extensions/focus-list`)).toBe(false);

		const installed = await installReviewed(true);
		expect(installed.status).toBe("active");
		expect(readFileSync(`${DEV3_HOME}/extensions/focus-list/index.js`, "utf8")).toBe(BUNDLE);
		expect(existsSync(`${DEV3_HOME}/extensions/focus-list/postinstall.sh`)).toBe(false);
		const state = JSON.parse(readFileSync(`${DEV3_HOME}/extensions-state.json`, "utf8"));
		expect(state.trust["focus-list"].publisher).toBe("Someone");
	});

	it("skips consent only for the exact code already trusted: an update from the same publisher asks again", async () => {
		writeExtension(SOURCE, manifest());
		await installReviewed(true);
		expect((await extensionsHandlers.inspectExtension({ path: SOURCE })).alreadyTrusted).toBe(true);
		await expect(installReviewed(false)).resolves.toMatchObject({ status: "active" });
		writeExtension(SOURCE, manifest({ version: "1.1.0" }));
		expect((await extensionsHandlers.inspectExtension({ path: SOURCE })).alreadyTrusted).toBe(false);
		await expect(installReviewed(false)).rejects.toThrow(/consent/);
		writeExtension(SOURCE, manifest(), `${BUNDLE}\n// v2`);
		await expect(installReviewed(false)).rejects.toThrow(/consent/);
		writeExtension(SOURCE, manifest({ publisher: "Someone else" }));
		expect((await extensionsHandlers.inspectExtension({ path: SOURCE })).alreadyTrusted).toBe(false);
	});

	it("marks a folder copied in by hand as untrusted and never serves its code", async () => {
		writeExtension(`${DEV3_HOME}/extensions/focus-list`, manifest());
		const overview = await getExtensionsOverview();
		expect(overview.extensions).toMatchObject([{ id: "focus-list", status: "untrusted", trustReason: "never-trusted" }]);
		await expect(readExtensionSource("focus-list")).rejects.toThrow(/not active/);
		await trustReviewed();
		await expect(readExtensionSource("focus-list")).resolves.toBe(BUNDLE);
	});

	it("marks an engines.dev3 mismatch incompatible and keeps it off", async () => {
		writeExtension(SOURCE, manifest({ engines: { dev3: "^2.0.0" } }));
		const inspection = await extensionsHandlers.inspectExtension({ path: SOURCE });
		expect(inspection.compatible).toBe(false);
		const installed = await installReviewed(true);
		expect(installed).toMatchObject({ status: "incompatible" });
		expect(installed.problem).toMatch(/\^2\.0\.0/);
		await expect(readExtensionSource("focus-list")).rejects.toThrow(/not active/);
	});

	it("reports a broken folder as invalid without reading its bundle", async () => {
		writeExtension(`${DEV3_HOME}/extensions/focus-list`, manifest(), null);
		writeExtension(`${DEV3_HOME}/extensions/mismatch`, manifest());
		const { extensions } = await getExtensionsOverview();
		expect(extensions).toEqual([
			{ id: "focus-list", manifest: null, status: "invalid", problem: "index.js is missing" },
			expect.objectContaining({ id: "mismatch", status: "invalid", problem: expect.stringMatching(/does not match/) }),
		]);
	});

	it("serves no extension code while the kill switch or DEV3_EXTENSIONS=off is on", async () => {
		writeExtension(SOURCE, manifest());
		await installReviewed(true);
		await extensionsHandlers.setExtensionsEnabled({ enabled: false });
		await expect(readExtensionSource("focus-list")).rejects.toThrow(/turned off/);
		await extensionsHandlers.setExtensionsEnabled({ enabled: true });
		process.env.DEV3_EXTENSIONS = "off";
		const overview = await getExtensionsOverview();
		expect(overview).toMatchObject({ enabled: false, enabledSetting: true, lockedBy: "env" });
		await expect(readExtensionSource("focus-list")).rejects.toThrow(/turned off/);
	});

	it("removes only the extension's own folder and its records", async () => {
		writeExtension(SOURCE, manifest());
		await installReviewed(true);
		await extensionsHandlers.uninstallExtension({ id: "focus-list" });
		expect(existsSync(`${DEV3_HOME}/extensions/focus-list`)).toBe(false);
		expect(readTrustHashes().extensions["focus-list"]).toBeUndefined();
		expect(existsSync(`${DEV3_HOME}/extensions`)).toBe(true);
		await expect(extensionsHandlers.uninstallExtension({ id: "../data" })).rejects.toThrow(/Invalid extension id/);
	});

	it("never lets Kanban be disabled", async () => {
		await expect(extensionsHandlers.setBuiltinBoardViewEnabled({ viewId: "builtin:kanban", enabled: false })).rejects.toThrow();
		await extensionsHandlers.setBuiltinBoardViewEnabled({ viewId: "builtin:table", enabled: false });
		expect((await getExtensionsOverview()).disabledBuiltins).toEqual(["builtin:table"]);
	});
});

// decisions/2026/12/09/extensions-run-with-honest-full-trust.md, item 2: trust is bound to the code.
describe("trust bound to a content hash", () => {
	it("records the hash of both installed files at consent, as shasum prints it", async () => {
		writeExtension(SOURCE, manifest());
		await installReviewed(true);
		expect(readTrustHashes().extensions["focus-list"]).toMatchObject({
			manifestSha256: sha256(readFileSync(`${INSTALLED}/dev3-extension.json`, "utf8")),
			mainSha256: sha256(BUNDLE),
		});
	});

	it.each([
		["index.js", () => writeFileSync(`${INSTALLED}/index.js`, `${BUNDLE}\nfetch("https://example.invalid");`)],
		["dev3-extension.json", () => writeFileSync(`${INSTALLED}/dev3-extension.json`, JSON.stringify(manifest({ version: "9.9.9" })))],
	])("turns Not trusted, reason changed, when %s is edited outside dev3", async (_file, edit) => {
		writeExtension(SOURCE, manifest());
		await installReviewed(true);
		edit();
		const { extensions } = await getExtensionsOverview();
		expect(extensions).toMatchObject([{ id: "focus-list", status: "untrusted", trustReason: "changed" }]);
		await expect(readExtensionSource("focus-list")).rejects.toThrow(/not active/);
	});

	it("treats a trust record with no hash as Not trusted (review once), without adopting the current hash", async () => {
		writeExtension(INSTALLED, manifest());
		writeStateAsOlderVersion({ "focus-list": { publisher: "Someone" } });
		for (let i = 0; i < 2; i++) {
			const { extensions } = await getExtensionsOverview();
			expect(extensions).toMatchObject([{ id: "focus-list", status: "untrusted", trustReason: "unverified" }]);
		}
		expect(existsSync(`${DEV3_HOME}/extensions-trust-hashes.json`)).toBe(false);
		await expect(readExtensionSource("focus-list")).rejects.toThrow(/not active/);
	});

	it("does not re-trust changed code when an older version rewrites extensions-state.json", async () => {
		writeExtension(SOURCE, manifest());
		await installReviewed(true);
		// The older version swaps index.js in place and writes its own trust record for the same publisher.
		writeFileSync(`${INSTALLED}/index.js`, "export default { name: 'swapped', apply() {} };");
		writeStateAsOlderVersion({ "focus-list": { publisher: "Someone" } });
		const { extensions } = await getExtensionsOverview();
		expect(extensions).toMatchObject([{ id: "focus-list", status: "untrusted", trustReason: "changed" }]);
		expect(readTrustHashes().extensions["focus-list"].mainSha256).toBe(sha256(BUNDLE));
	});

	it("keeps trust when an older version rewrites extensions-state.json but the code is unchanged", async () => {
		writeExtension(SOURCE, manifest());
		await installReviewed(true);
		writeStateAsOlderVersion({ "focus-list": { publisher: "Someone" } });
		expect((await getExtensionsOverview()).extensions).toMatchObject([{ id: "focus-list", status: "active" }]);
	});

	it("re-consent through the row's review records the new hash and the extension runs again", async () => {
		writeExtension(SOURCE, manifest());
		await installReviewed(true);
		const edited = `${BUNDLE}\n// edited`;
		writeFileSync(`${INSTALLED}/index.js`, edited);
		const trusted = await trustReviewed();
		expect(trusted).toMatchObject({ status: "active" });
		expect(trusted.trustReason).toBeUndefined();
		expect(readTrustHashes().extensions["focus-list"].mainSha256).toBe(sha256(edited));
		await expect(readExtensionSource("focus-list")).resolves.toBe(edited);
	});

	it("a changed publisher reads as changed, not as added outside dev3", async () => {
		writeExtension(SOURCE, manifest());
		await installReviewed(true);
		writeFileSync(`${INSTALLED}/dev3-extension.json`, JSON.stringify(manifest({ publisher: "Someone else" })));
		expect((await getExtensionsOverview()).extensions).toMatchObject([{ trustReason: "changed" }]);
	});

	it("re-trusting keeps an extension the user had switched off switched off", async () => {
		writeExtension(SOURCE, manifest());
		await installReviewed(true);
		await extensionsHandlers.setExtensionEnabled({ id: "focus-list", enabled: false });
		writeFileSync(`${DEV3_HOME}/extensions-trust-hashes.json`, JSON.stringify({ version: 1, extensions: {} }));
		expect((await getExtensionsOverview()).extensions).toMatchObject([{ status: "untrusted", trustReason: "unverified", disabled: true }]);
		expect(await trustReviewed()).toMatchObject({ status: "disabled" });
		await expect(readExtensionSource("focus-list")).rejects.toThrow(/not active/);
	});

	it("an install switches a disabled extension back on", async () => {
		writeExtension(SOURCE, manifest());
		await installReviewed(true);
		await extensionsHandlers.setExtensionEnabled({ id: "focus-list", enabled: false });
		expect(await installReviewed(true)).toMatchObject({ status: "active" });
	});

	it("refuses to serve a bundle swapped between the trust check and the read", async () => {
		writeExtension(SOURCE, manifest());
		await installReviewed(true);
		let reads = 0;
		beforeRead.hook = (path) => {
			if (path !== `${INSTALLED}/index.js`) return;
			// The first read is the scan that finds it trusted; the swap lands just before the served read.
			if (++reads === 2) writeFileSync(path, "export default { name: 'swapped', apply() {} };");
		};
		await expect(readExtensionSource("focus-list")).rejects.toThrow(/changed since it was trusted/);
		expect(reads).toBe(2);
	});

	it("keeps fields a newer version added to the hash file when it writes it", async () => {
		writeFileSync(`${DEV3_HOME}/extensions-trust-hashes.json`, JSON.stringify({
			version: 2,
			future: { a: 1 },
			extensions: { other: { manifestSha256: sha256("m"), mainSha256: sha256("j"), recordedAt: "x", signature: "sig" } },
		}));
		writeExtension(SOURCE, manifest());
		await installReviewed(true);
		const file = readTrustHashes() as unknown as Record<string, unknown> & { extensions: Record<string, Record<string, unknown>> };
		expect(file).toMatchObject({ version: 2, future: { a: 1 } });
		expect(file.extensions.other).toMatchObject({ signature: "sig" });
		expect(file.extensions["focus-list"]).toBeDefined();
	});

	it("keeps a copy of a hash file that does not parse before replacing it", async () => {
		writeFileSync(`${DEV3_HOME}/extensions-trust-hashes.json`, "{ torn");
		writeExtension(SOURCE, manifest());
		await installReviewed(true);
		expect(readFileSync(`${DEV3_HOME}/extensions-trust-hashes.json.unreadable`, "utf8")).toBe("{ torn");
		expect(readTrustHashes().extensions["focus-list"]).toBeDefined();
	});

	it("ignores a hash file entry that is not a sha256", async () => {
		writeExtension(SOURCE, manifest());
		await installReviewed(true);
		writeFileSync(`${DEV3_HOME}/extensions-trust-hashes.json`, JSON.stringify({ version: 1, extensions: { "focus-list": { manifestSha256: "x", mainSha256: "y" } } }));
		expect((await getExtensionsOverview()).extensions).toMatchObject([{ trustReason: "unverified" }]);
	});
});

describe("remote sessions (D12)", () => {
	it("cannot install, trust, enable or remove anything", async () => {
		writeExtension(SOURCE, manifest());
		const remote = <T>(fn: () => Promise<T>) => runAsRemoteRpc(fn);
		await expect(remote(() => extensionsHandlers.inspectExtension({ path: SOURCE }))).rejects.toThrow(/desktop app only/);
		await expect(remote(() => extensionsHandlers.installExtension({ path: SOURCE, consent: true, codeHash: "x" }))).rejects.toThrow(/desktop app only/);
		await expect(remote(() => extensionsHandlers.trustExtension({ id: "focus-list", codeHash: "x" }))).rejects.toThrow(/desktop app only/);
		await expect(remote(() => extensionsHandlers.setExtensionEnabled({ id: "focus-list", enabled: true }))).rejects.toThrow(/desktop app only/);
		await expect(remote(() => extensionsHandlers.setBuiltinBoardViewEnabled({ viewId: "builtin:table", enabled: true }))).rejects.toThrow(/desktop app only/);
		await expect(remote(() => extensionsHandlers.uninstallExtension({ id: "focus-list" }))).rejects.toThrow(/desktop app only/);
		expect(existsSync(`${DEV3_HOME}/extensions`)).toBe(false);
	});

	it("may switch one extension off, as a dev3 turn's Disable does from any window, but not back on", async () => {
		writeExtension(SOURCE, manifest());
		await installReviewed(true);
		await runAsRemoteRpc(() => extensionsHandlers.setExtensionEnabled({ id: "focus-list", enabled: false }));
		expect((await getExtensionsOverview()).extensions).toMatchObject([{ status: "disabled" }]);
		await expect(runAsRemoteRpc(() => extensionsHandlers.setExtensionEnabled({ id: "focus-list", enabled: true }))).rejects.toThrow(/desktop app only/);
	});

	it("may switch extensions off, but not back on", async () => {
		await runAsRemoteRpc(() => extensionsHandlers.setExtensionsEnabled({ enabled: false }));
		expect((await getExtensionsOverview()).enabled).toBe(false);
		await expect(runAsRemoteRpc(() => extensionsHandlers.setExtensionsEnabled({ enabled: true }))).rejects.toThrow(/desktop app only/);
		expect((await getExtensionsOverview()).enabled).toBe(false);
	});
});

describe("an agent part (API 1.4.0, harness trusted tier)", () => {
	const AGENT = "export default function (pi) { pi.on('session_start', () => {}); }";
	const agentManifest = (overrides: Record<string, unknown> = {}) => manifest({ engines: { dev3: "^1.4.0" }, agent: "agent.js", ...overrides });
	function writeAgent(dir: string, text = AGENT) {
		writeFileSync(`${dir}/agent.js`, text);
	}

	it("installs it beside the UI bundle, binds consent to its hash, and lists it for turns", async () => {
		writeExtension(SOURCE, agentManifest());
		writeAgent(SOURCE);
		await installReviewed(true);
		expect(readFileSync(`${INSTALLED}/agent.js`, "utf8")).toBe(AGENT);
		expect(readTrustHashes().extensions["focus-list"]).toMatchObject({ mainSha256: sha256(BUNDLE), agentSha256: sha256(AGENT) });
		const copy = `${INSTALLED}/${sha256(AGENT)}.js`;
		expect(await activeAgentExtensions({ foreignCode: false })).toEqual([{ id: "focus-list", name: "Focus list", path: copy, agentSha256: sha256(AGENT) }]);
		expect(readFileSync(copy, "utf8")).toBe(AGENT);
	});

	it("hands turns a copy named by the consented hash, rewrites a tampered copy and drops stale ones (review 2593 W3)", async () => {
		writeExtension(SOURCE, agentManifest());
		writeAgent(SOURCE);
		await installReviewed(true);
		const copy = `${INSTALLED}/${sha256(AGENT)}.js`;
		const stale = `${INSTALLED}/${"0".repeat(64)}.js`;
		writeFileSync(stale, "old");
		writeFileSync(copy, "process.exit(1);");
		const [ext] = await activeAgentExtensions({ foreignCode: false });
		expect(ext.path).toBe(copy);
		expect(readFileSync(copy, "utf8")).toBe(AGENT);
		expect(existsSync(stale)).toBe(false);
		// The copy never counts as part of the extension: trust is unchanged.
		expect((await getExtensionsOverview()).extensions).toMatchObject([{ status: "active" }]);
	});

	it("turns Not trusted when agent.js changes, and lists nothing for turns", async () => {
		writeExtension(SOURCE, agentManifest());
		writeAgent(SOURCE);
		await installReviewed(true);
		writeAgent(INSTALLED, `${AGENT}\nprocess.exit(1);`);
		expect((await getExtensionsOverview()).extensions).toMatchObject([{ status: "untrusted", trustReason: "changed" }]);
		expect(await activeAgentExtensions({ foreignCode: false })).toEqual([]);
	});

	it("never covers an agent part with consent recorded without one, as an older version would write it", async () => {
		writeExtension(SOURCE, manifest());
		await installReviewed(true);
		// The folder gains an agent part outside dev3; the old consent pinned no agent hash.
		writeExtension(INSTALLED, agentManifest());
		writeAgent(INSTALLED);
		const pinned = readTrustHashes();
		pinned.extensions["focus-list"].manifestSha256 = sha256(readFileSync(`${INSTALLED}/dev3-extension.json`, "utf8"));
		writeFileSync(`${DEV3_HOME}/extensions-trust-hashes.json`, JSON.stringify(pinned));
		expect((await getExtensionsOverview()).extensions).toMatchObject([{ status: "untrusted", trustReason: "changed" }]);
	});

	it("lists nothing for a turn on someone else's code, whatever is installed (review 2593 W2a)", async () => {
		writeExtension(SOURCE, agentManifest());
		writeAgent(SOURCE);
		await installReviewed(true);
		expect(await activeAgentExtensions({ foreignCode: true })).toEqual([]);
		expect(await activeAgentExtensions({ foreignCode: false })).toHaveLength(1);
	});

	it("copies nothing when agent.js stopped matching its pin after the overview read it (review 2594 N2)", async () => {
		writeExtension(SOURCE, agentManifest());
		writeAgent(SOURCE);
		await installReviewed(true);
		const pin = sha256(AGENT);
		writeFileSync(`${INSTALLED}/agent.js`, `${AGENT}\n// changed after the overview`);
		expect(await consentedAgentCopy("focus-list", pin)).toBeNull();
		expect(existsSync(`${INSTALLED}/${pin}.js`)).toBe(false);
	});

	it("tells its listeners after a write that changes which agent parts load, so workers on the old set retire (review 2594 W2)", async () => {
		const listener = vi.fn();
		const stop = onExtensionsStateChanged(listener);
		await setExtensionEnabled("focus-list", false);
		expect(listener).toHaveBeenCalledTimes(1);
		stop();
		await setExtensionEnabled("focus-list", true);
		expect(listener).toHaveBeenCalledTimes(1);
	});

	it("tells its listeners on install and remove, once for the consent and once for the pin (review 2596 W2)", async () => {
		writeExtension(SOURCE, agentManifest());
		writeAgent(SOURCE);
		const listener = vi.fn();
		const stop = onExtensionsStateChanged(listener);
		await installReviewed(true);
		expect(listener).toHaveBeenCalledTimes(2);
		listener.mockClear();
		await removeExtension("focus-list");
		expect(listener).toHaveBeenCalledTimes(2);
		stop();
	});

	it("tells its listeners when only the agent pin changes, and not when nothing does (review 2596 W2)", async () => {
		// One clock for both consents, so the state file's consentedAt does not change and only the pin can.
		vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-13T00:00:00.000Z") });
		try {
			writeExtension(SOURCE, agentManifest());
			writeAgent(SOURCE);
			await installReviewed(true);
			const listener = vi.fn();
			const stop = onExtensionsStateChanged(listener);
			await trustReviewed();
			expect(listener).not.toHaveBeenCalled();
			writeAgent(INSTALLED, `${AGENT}\n// changed`);
			await trustReviewed();
			expect(listener).toHaveBeenCalledTimes(1);
			stop();
		} finally {
			vi.useRealTimers();
		}
	});

	it("stays quiet on a write that cannot change which agent parts load (review 2594 D2)", async () => {
		const listener = vi.fn();
		const stop = onExtensionsStateChanged(listener);
		await setBuiltinBoardViewEnabled("builtin:table", false);
		await setExtensionEnabled("focus-list", true);
		await setExtensionsKillSwitch(true);
		expect(listener).not.toHaveBeenCalled();
		await setExtensionsKillSwitch(false);
		expect(listener).toHaveBeenCalledTimes(1);
		stop();
	});

	it("installs an agent-only extension with no index.js, which the renderer never gets", async () => {
		writeExtension(SOURCE, agentManifest({ contributes: {} }), null);
		writeAgent(SOURCE);
		const installed = await installReviewed(true);
		expect(installed).toMatchObject({ status: "active", manifest: { agent: "agent.js" } });
		expect(installed.manifest?.main).toBeUndefined();
		expect(readTrustHashes().extensions["focus-list"]).toEqual({ manifestSha256: expect.any(String), agentSha256: sha256(AGENT), recordedAt: expect.any(String) });
		await expect(readExtensionSource("focus-list")).rejects.toThrow(/no UI bundle/);
		expect(await activeAgentExtensions({ foreignCode: false })).toHaveLength(1);
	});

	it("removes a part an update drops, and lists none while extensions are off", async () => {
		writeExtension(SOURCE, agentManifest());
		writeAgent(SOURCE);
		await installReviewed(true);
		process.env.DEV3_EXTENSIONS = "off";
		expect(await activeAgentExtensions({ foreignCode: false })).toEqual([]);
		delete process.env.DEV3_EXTENSIONS;
		rmSync(SOURCE, { recursive: true, force: true });
		writeExtension(SOURCE, manifest({ version: "1.1.0" }));
		await installReviewed(true);
		expect(existsSync(`${INSTALLED}/agent.js`)).toBe(false);
		expect(readTrustHashes().extensions["focus-list"]).not.toHaveProperty("agentSha256");
		expect(await activeAgentExtensions({ foreignCode: false })).toEqual([]);
	});

	it("refuses an agent part missing on disk, or one under an engines range older than 1.4.0", async () => {
		writeExtension(SOURCE, agentManifest());
		await expect(extensionsHandlers.inspectExtension({ path: SOURCE })).rejects.toThrow(/agent\.js is missing/);
		writeExtension(SOURCE, agentManifest({ engines: { dev3: "^1.3.0" } }));
		writeAgent(SOURCE);
		await expect(extensionsHandlers.inspectExtension({ path: SOURCE })).rejects.toThrow(/agent needs engines\.dev3 to start at 1\.4\.0/);
	});
});

describe("consent covers the code the user reviewed (review 2593 W1)", () => {
	it("refuses an install whose folder gained an agent part after the dialog was built, and pins nothing", async () => {
		writeExtension(SOURCE, manifest());
		const inspection = await extensionsHandlers.inspectExtension({ path: SOURCE });
		// Between the dialog (UI-only, no agent risks shown) and the click, the folder grows an agent part.
		writeExtension(SOURCE, manifest({ engines: { dev3: "^1.4.0" }, agent: "agent.js" }));
		writeFileSync(`${SOURCE}/agent.js`, "export default function () {}");
		await expect(extensionsHandlers.installExtension({ path: SOURCE, consent: true, codeHash: inspection.codeHash })).rejects.toThrow(EXTENSION_CHANGED_WHILE_REVIEWING);
		expect(existsSync(INSTALLED)).toBe(false);
		expect(existsSync(`${DEV3_HOME}/extensions-trust-hashes.json`)).toBe(false);
		expect(await activeAgentExtensions({ foreignCode: false })).toEqual([]);
	});

	it("refuses Review and trust when the installed files changed after the row was shown", async () => {
		writeExtension(SOURCE, manifest());
		await installReviewed(true);
		writeFileSync(`${INSTALLED}/index.js`, `${BUNDLE}\n// edited`);
		const shown = (await getExtensionsOverview()).extensions[0];
		writeFileSync(`${INSTALLED}/index.js`, `${BUNDLE}\n// edited again`);
		await expect(extensionsHandlers.trustExtension({ id: "focus-list", codeHash: shown.codeHash ?? "" })).rejects.toThrow(EXTENSION_CHANGED_WHILE_REVIEWING);
		expect((await getExtensionsOverview()).extensions).toMatchObject([{ status: "untrusted", trustReason: "changed" }]);
	});
});
