import { beforeEach, describe, expect, it, vi } from "vitest";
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

import { activeAgentExtensions, EXTENSION_CHANGED_WHILE_REVIEWING, getExtensionsOverview, readExtensionSource } from "../extensions";
import { extensionsHandlers } from "../rpc-handlers/extensions";

const BUNDLE = "export default { name: 'x', apply() {} };";
const INSTALLED = `${DEV3_HOME}/extensions/focus-list`;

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

	it("marks a folder copied in by hand as untrusted and never serves its code", async () => {
		writeExtension(`${DEV3_HOME}/extensions/focus-list`, manifest());
		const overview = await getExtensionsOverview();
		expect(overview.extensions).toMatchObject([{ id: "focus-list", status: "untrusted", trustReason: "never-trusted" }]);
		await expect(readExtensionSource("focus-list")).rejects.toThrow(/not active/);
		await trustReviewed();
		await expect(readExtensionSource("focus-list")).resolves.toBe(BUNDLE);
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
});

// decisions/2026/12/09/extensions-run-with-honest-full-trust.md, item 2: trust is bound to the code.
describe("trust bound to a content hash", () => {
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
});

describe("an agent part (API 1.4.0, harness trusted tier)", () => {
	const AGENT = "export default function (pi) { pi.on('session_start', () => {}); }";
	const agentManifest = (overrides: Record<string, unknown> = {}) => manifest({ engines: { dev3: "^1.4.0" }, agent: "agent.js", ...overrides });
	function writeAgent(dir: string, text = AGENT) {
		writeFileSync(`${dir}/agent.js`, text);
	}

	it("turns Not trusted when agent.js changes, and lists nothing for turns", async () => {
		writeExtension(SOURCE, agentManifest());
		writeAgent(SOURCE);
		await installReviewed(true);
		writeAgent(INSTALLED, `${AGENT}\nprocess.exit(1);`);
		expect((await getExtensionsOverview()).extensions).toMatchObject([{ status: "untrusted", trustReason: "changed" }]);
		expect(await activeAgentExtensions({ foreignCode: false })).toEqual([]);
	});

	it("lists nothing for a turn on someone else's code, whatever is installed (review 2593 W2a)", async () => {
		writeExtension(SOURCE, agentManifest());
		writeAgent(SOURCE);
		await installReviewed(true);
		expect(await activeAgentExtensions({ foreignCode: true })).toEqual([]);
		expect(await activeAgentExtensions({ foreignCode: false })).toHaveLength(1);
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
});
