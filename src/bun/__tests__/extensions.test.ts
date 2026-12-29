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
import { createZip } from "../zip";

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

// decisions/2026/12/29/an-extension-zip-is-read-never-unpacked.md
describe("an extension from a zip", () => {
	const ZIP = `${DEV3_HOME}-source.zip`;
	const text = (name: string, content: string) => ({ name, data: new TextEncoder().encode(content) });
	const files = (folder = "", bundle = BUNDLE) => [text(`${folder}dev3-extension.json`, JSON.stringify(manifest())), text(`${folder}index.js`, bundle)];
	const dropped = (zip: Uint8Array) => ({ droppedZip: { name: "focus-list.zip", base64: Buffer.from(zip).toString("base64") } });

	/** The offsets of an entry's local and central headers, to forge what `createZip` would never write. */
	function headers(zip: Buffer, name: string): { local: number; central: number } {
		const local = zip.indexOf(name) - 30;
		return { local, central: zip.lastIndexOf(name) - 46 };
	}
	function forge(entries: { name: string; data: Uint8Array }[], change: (zip: Buffer) => void): Buffer {
		const zip = Buffer.from(createZip(entries));
		change(zip);
		return zip;
	}
	function renamed(from: string, to: string): Buffer {
		return forge([...files(), text(from, "x")], (zip) => {
			const { local, central } = headers(zip, from);
			zip.write(to, local + 30);
			zip.write(to, central + 46);
		});
	}

	it("installs the one folder in a macOS zip, only the named files, and only with consent for exactly these bytes", async () => {
		const zip = createZip([...files("focus-list/"), text("focus-list/postinstall.sh", "rm"), text("__MACOSX/focus-list/._index.js", "x"), text(".DS_Store", "x")]);
		writeFileSync(ZIP, zip);
		for (const source of [{ path: ZIP }, dropped(zip)]) {
			rmSync(DEV3_HOME, { recursive: true, force: true });
			const { codeHash, alreadyTrusted } = await extensionsHandlers.inspectExtension(source);
			expect(alreadyTrusted).toBe(false);
			await expect(extensionsHandlers.installExtension({ ...source, consent: false, codeHash })).rejects.toThrow(/consent/);
			expect(existsSync(INSTALLED)).toBe(false);
			expect((await extensionsHandlers.installExtension({ ...source, consent: true, codeHash })).status).toBe("active");
			expect(readFileSync(`${INSTALLED}/index.js`, "utf8")).toBe(BUNDLE);
			expect(existsSync(`${INSTALLED}/postinstall.sh`)).toBe(false);
		}

		// An update asks again, and a zip swapped behind the open dialog is refused.
		const { codeHash } = await extensionsHandlers.inspectExtension({ path: ZIP });
		writeFileSync(ZIP, createZip(files("", `${BUNDLE}//2`)));
		await expect(extensionsHandlers.installExtension({ path: ZIP, consent: true, codeHash })).rejects.toThrow(EXTENSION_CHANGED_WHILE_REVIEWING);
		const update = await extensionsHandlers.inspectExtension({ path: ZIP });
		expect(update.alreadyTrusted).toBe(false);
		await expect(extensionsHandlers.installExtension({ path: ZIP, consent: false, codeHash: update.codeHash })).rejects.toThrow(/consent/);
	});

	it.each<[string, () => Uint8Array, RegExp]>([
		["a path above the target", () => renamed("aa/evil.js", "../evil.js"), /unsafe path/],
		["an absolute path", () => renamed("aetc/evil", "/etc/evil"), /unsafe path/],
		["a Windows path", () => renamed("aa-evil.js", "..\\evil.js"), /unsafe path/],
		["a symlink", () => forge(files(), (zip) => zip.writeUInt32LE((0o120777 << 16) >>> 0, headers(zip, "index.js").central + 38)), /a link/],
		["two extensions", () => createZip([...files("one/"), ...files("two/")]), /more than one extension/],
		["an extension beside other things", () => createZip([...files("one/"), text("other/readme.md", "x")]), /its one folder/],
		["too many files", () => createZip([...files(), ...Array.from({ length: 500 }, (_, i) => text(`f${i}`, "x"))]), /more than 500 files/],
		["a bomb", () => forge(files(), (zip) => zip.writeUInt32LE(60 * 1024 * 1024, headers(zip, "index.js").central + 24)), /unpacks to more than/],
		["a bomb that lies about its size", () => forge(files("", "x".repeat(6 * 1024 * 1024)), (zip) => zip.writeUInt32LE(10, headers(zip, "index.js").central + 24)), /damaged/],
		["the same file twice", () => createZip([...files(), text("INDEX.js", "x")]), /twice/],
		["something else renamed to zip", () => new TextEncoder().encode("not a zip"), /not a zip/],
	])("refuses a zip with %s and writes nothing", async (_what, make, reason) => {
		const zip = make();
		await expect(extensionsHandlers.inspectExtension(dropped(zip))).rejects.toThrow(reason);
		await expect(extensionsHandlers.installExtension({ ...dropped(zip), consent: true, codeHash: "" })).rejects.toThrow(reason);
		expect(existsSync(`${DEV3_HOME}/extensions`)).toBe(false);
	});
});
