import { createHash } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { atomicWriteFile } from "./atomic-write";
import { withFileLock } from "./file-lock";
import { createLogger } from "./logger";
import { DEV3_HOME } from "./paths";
import {
	EXTENSION_API_VERSION,
	EXTENSION_MAIN_FILE,
	EXTENSION_MANIFEST_FILE,
	EXTENSION_MAX_BUNDLE_BYTES,
	TOGGLEABLE_BUILTIN_VIEWS,
	extensionTrustVerdict,
	extensionsEnvLock,
	isValidExtensionId,
	normalizeExtensionsState,
	normalizeTrustHashes,
	satisfiesRange,
	validateExtensionManifest,
	type ExtensionCodeHashes,
	type ExtensionInspection,
	type ExtensionManifest,
	type ExtensionTrustHashesFile,
	type ExtensionsOverview,
	type ExtensionsStateFile,
	type InstalledExtension,
} from "../shared/extensions";

// All three are NEW siblings under ~/.dev3.0 (AGENTS.md on-disk rules 2 and 5): nothing
// here renames or migrates anything. Older versions read and rewrite the state file but
// never touch the hash file, which is why the hashes live apart from it.
const log = createLogger("extensions");

export function extensionsDir(): string {
	return `${DEV3_HOME}/extensions`;
}
function stateFilePath(): string {
	return `${DEV3_HOME}/extensions-state.json`;
}
function trustHashesFilePath(): string {
	return `${DEV3_HOME}/extensions-trust-hashes.json`;
}

function sha256(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

/** One digest of both files, for the renderer to tell one version of the code from another. */
function codeHash(hashes: ExtensionCodeHashes): string {
	return sha256(Buffer.from(`${hashes.manifestSha256}:${hashes.mainSha256}`));
}

export function isExtensionsEnvLocked(): boolean {
	return extensionsEnvLock(process.env.DEV3_EXTENSIONS);
}

export async function loadExtensionsState(): Promise<ExtensionsStateFile> {
	try {
		return normalizeExtensionsState(JSON.parse(await readFile(stateFilePath(), "utf8")));
	} catch {
		// Missing or torn: the defaults (everything on, nothing trusted) are the safe reading.
		return normalizeExtensionsState(null);
	}
}

type TrustHashesRead = { file: ExtensionTrustHashesFile; unreadable: boolean };

async function readTrustHashes(): Promise<TrustHashesRead> {
	let text: string;
	try {
		text = await readFile(trustHashesFilePath(), "utf8");
	} catch {
		return { file: normalizeTrustHashes(null), unreadable: false };
	}
	try {
		return { file: normalizeTrustHashes(JSON.parse(text)), unreadable: false };
	} catch {
		// Torn or hand-broken: no hash is recorded, so nothing is trusted until it is reviewed again.
		log.warn("Extension trust hashes file does not parse; every extension needs review", { path: trustHashesFilePath() });
		return { file: normalizeTrustHashes(null), unreadable: true };
	}
}

export async function loadTrustHashes(): Promise<ExtensionTrustHashesFile> {
	return (await readTrustHashes()).file;
}

async function updateTrustHashes(change: (file: ExtensionTrustHashesFile) => void): Promise<void> {
	const filePath = trustHashesFilePath();
	await withFileLock(filePath, async () => {
		const { file, unreadable } = await readTrustHashes();
		// The next write replaces it, so keep a copy of what could not be read for whoever repairs it.
		if (unreadable) await copyFile(filePath, `${filePath}.unreadable`);
		change(file);
		await mkdir(DEV3_HOME, { recursive: true });
		await atomicWriteFile(filePath, JSON.stringify(normalizeTrustHashes(file), null, 2));
	});
}

/** Read-modify-write under the file lock, so two windows toggling at once never lose a change. */
export async function updateExtensionsState(change: (state: ExtensionsStateFile) => void): Promise<ExtensionsStateFile> {
	const filePath = stateFilePath();
	return withFileLock(filePath, async () => {
		const state = await loadExtensionsState();
		change(state);
		const normalized = normalizeExtensionsState(state);
		await mkdir(DEV3_HOME, { recursive: true });
		await atomicWriteFile(filePath, JSON.stringify(normalized, null, 2));
		return normalized;
	});
}

/** Whether `range` (an `engines.dev3` value) admits this host's extension API. An unparsable range is a mismatch. */
export function isApiCompatible(range: string): boolean {
	return satisfiesRange(EXTENSION_API_VERSION, range);
}

interface ExtensionFolder {
	manifest: ExtensionManifest;
	/** The exact bytes hashed, so a copy or a served bundle is the code that was checked. */
	manifestBytes: Buffer;
	mainBytes: Buffer;
	hashes: ExtensionCodeHashes;
}

type ReadResult = ({ ok: true } & ExtensionFolder) | { ok: false; error: string };

/** Reads, validates and hashes a folder's two files — never imports or evaluates the bundle (D11). */
async function readExtensionFolder(dir: string, folderName?: string): Promise<ReadResult> {
	let manifestBytes: Buffer;
	try {
		manifestBytes = await readFile(join(dir, EXTENSION_MANIFEST_FILE));
	} catch {
		return { ok: false, error: `${EXTENSION_MANIFEST_FILE} is missing` };
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(manifestBytes.toString("utf8"));
	} catch {
		return { ok: false, error: `${EXTENSION_MANIFEST_FILE} is not valid JSON` };
	}
	const validation = validateExtensionManifest(parsed, folderName);
	if (!validation.ok) return validation;
	let mainBytes: Buffer;
	try {
		const info = await stat(join(dir, EXTENSION_MAIN_FILE));
		if (!info.isFile()) return { ok: false, error: `${EXTENSION_MAIN_FILE} is not a file` };
		if (info.size > EXTENSION_MAX_BUNDLE_BYTES) return { ok: false, error: `${EXTENSION_MAIN_FILE} is larger than 5 MB` };
		mainBytes = await readFile(join(dir, EXTENSION_MAIN_FILE));
	} catch {
		return { ok: false, error: `${EXTENSION_MAIN_FILE} is missing` };
	}
	if (mainBytes.length > EXTENSION_MAX_BUNDLE_BYTES) return { ok: false, error: `${EXTENSION_MAIN_FILE} is larger than 5 MB` };
	const hashes = { manifestSha256: sha256(manifestBytes), mainSha256: sha256(mainBytes) };
	return { ok: true, manifest: validation.manifest, manifestBytes, mainBytes, hashes };
}

function incompatibility(manifest: ExtensionManifest): string | undefined {
	return isApiCompatible(manifest.engines.dev3)
		? undefined
		: `needs dev3 extension API ${manifest.engines.dev3}, this app provides ${EXTENSION_API_VERSION}`;
}

interface TrustRecords {
	state: ExtensionsStateFile;
	hashes: ExtensionTrustHashesFile;
}

async function loadTrustRecords(state?: ExtensionsStateFile): Promise<TrustRecords> {
	return { state: state ?? (await loadExtensionsState()), hashes: await loadTrustHashes() };
}

async function describeFolder(folderName: string, records: TrustRecords): Promise<InstalledExtension> {
	const result = await readExtensionFolder(join(extensionsDir(), folderName), folderName);
	if (!result.ok) return { id: folderName, manifest: null, status: "invalid", problem: result.error };
	const { manifest } = result;
	const base = { id: manifest.id, manifest, codeHash: codeHash(result.hashes) };
	const verdict = extensionTrustVerdict(records.state, records.hashes, manifest, result.hashes);
	const disabled = records.state.disabledExtensions.includes(manifest.id);
	if (!verdict.trusted) return { ...base, status: "untrusted", trustReason: verdict.reason, ...(disabled ? { disabled } : {}) };
	const consentedAt = records.state.trust[manifest.id]?.consentedAt;
	const problem = incompatibility(manifest);
	if (problem) return { ...base, status: "incompatible", problem, consentedAt };
	return { ...base, status: disabled ? "disabled" : "active", consentedAt };
}

/** Every folder under `~/.dev3.0/extensions/`, sorted by id. Dotfiles and plain files are ignored. */
export async function scanExtensions(state?: ExtensionsStateFile): Promise<InstalledExtension[]> {
	const current = await loadTrustRecords(state);
	let entries: import("node:fs").Dirent[];
	try {
		entries = await readdir(extensionsDir(), { withFileTypes: true });
	} catch {
		return [];
	}
	const folders = entries.filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name).sort();
	return Promise.all(folders.map((name) => describeFolder(name, current)));
}

export async function getExtensionsOverview(): Promise<ExtensionsOverview> {
	const state = await loadExtensionsState();
	const lockedBy = isExtensionsEnvLocked() ? "env" : null;
	const enabledSetting = state.enabled !== false;
	return {
		enabled: enabledSetting && lockedBy === null,
		enabledSetting,
		lockedBy,
		apiVersion: EXTENSION_API_VERSION,
		disabledBuiltins: state.disabledBuiltins,
		extensions: await scanExtensions(state),
	};
}

export async function inspectExtensionFolder(path: string): Promise<ExtensionInspection> {
	const sourcePath = resolve(path);
	const result = await readExtensionFolder(sourcePath);
	if (!result.ok) throw new Error(result.error);
	return inspectionOf(result, sourcePath, await loadTrustRecords());
}

function inspectionOf(folder: ExtensionFolder, sourcePath: string, records: TrustRecords): ExtensionInspection {
	const problem = incompatibility(folder.manifest);
	return {
		manifest: folder.manifest,
		sourcePath,
		compatible: !problem,
		problem,
		alreadyTrusted: extensionTrustVerdict(records.state, records.hashes, folder.manifest, folder.hashes).trusted,
	};
}

/**
 * Records the user's consent for exactly this code: the publisher in the state file, the hashes beside it.
 * Only an install switches the extension on; re-trusting keeps the user's on/off choice.
 */
async function recordConsent(manifest: ExtensionManifest, hashes: ExtensionCodeHashes, enable: boolean): Promise<ExtensionsStateFile> {
	const now = new Date().toISOString();
	const state = await updateExtensionsState((s) => {
		s.trust[manifest.id] = { publisher: manifest.publisher, consentedAt: now };
		if (enable) s.disabledExtensions = s.disabledExtensions.filter((id) => id !== manifest.id);
	});
	await updateTrustHashes((file) => {
		file.extensions[manifest.id] = { ...hashes, recordedAt: now };
	});
	return state;
}

/**
 * Copies the manifest and bundle — and nothing else — into `~/.dev3.0/extensions/<id>/` and
 * records trust for that code. Consent is required unless this exact code is already trusted:
 * any change, an update from the same publisher included, asks again.
 */
export async function installExtensionFromFolder(path: string, consent: boolean): Promise<InstalledExtension> {
	const sourcePath = resolve(path);
	const folder = await readExtensionFolder(sourcePath);
	if (!folder.ok) throw new Error(folder.error);
	const { manifest } = folder;
	if (!inspectionOf(folder, sourcePath, await loadTrustRecords()).alreadyTrusted && !consent) {
		throw new Error("Installing an extension needs the user's consent");
	}
	const targetDir = join(extensionsDir(), manifest.id);
	if (resolve(targetDir) !== sourcePath) {
		await mkdir(targetDir, { recursive: true });
		await atomicWriteFile(join(targetDir, EXTENSION_MANIFEST_FILE), folder.manifestBytes);
		await atomicWriteFile(join(targetDir, EXTENSION_MAIN_FILE), folder.mainBytes);
	}
	const state = await recordConsent(manifest, folder.hashes, true);
	return describeFolder(manifest.id, await loadTrustRecords(state));
}

/**
 * The row's "Review and trust…": consent for a folder dev3 does not trust as it is now — copied in
 * by hand, changed since it was trusted, or trusted before dev3 recorded code hashes.
 */
export async function trustInstalledExtension(id: string): Promise<InstalledExtension> {
	if (!isValidExtensionId(id)) throw new Error(`Invalid extension id: ${id}`);
	const folder = await readExtensionFolder(join(extensionsDir(), id), id);
	if (!folder.ok) throw new Error(folder.error);
	const state = await recordConsent(folder.manifest, folder.hashes, false);
	return describeFolder(id, await loadTrustRecords(state));
}

export async function setExtensionEnabled(id: string, enabled: boolean): Promise<void> {
	if (!isValidExtensionId(id)) throw new Error(`Invalid extension id: ${id}`);
	await updateExtensionsState((s) => {
		s.disabledExtensions = s.disabledExtensions.filter((x) => x !== id);
		if (!enabled) s.disabledExtensions.push(id);
	});
}

export async function setBuiltinBoardViewEnabled(viewId: string, enabled: boolean): Promise<void> {
	if (!(TOGGLEABLE_BUILTIN_VIEWS as readonly string[]).includes(viewId)) throw new Error(`${viewId} cannot be disabled`);
	await updateExtensionsState((s) => {
		s.disabledBuiltins = s.disabledBuiltins.filter((x) => x !== viewId);
		if (!enabled) s.disabledBuiltins.push(viewId);
	});
}

export async function setExtensionsKillSwitch(enabled: boolean): Promise<void> {
	await updateExtensionsState((s) => {
		if (enabled) delete s.enabled;
		else s.enabled = false;
	});
}

/** Deletes one extension's own folder — only ever on the user's explicit Remove. */
export async function removeExtension(id: string): Promise<void> {
	if (!isValidExtensionId(id) || basename(id) !== id) throw new Error(`Invalid extension id: ${id}`);
	await rm(join(extensionsDir(), id), { recursive: true, force: true });
	await updateExtensionsState((s) => {
		delete s.trust[id];
		s.disabledExtensions = s.disabledExtensions.filter((x) => x !== id);
	});
	await updateTrustHashes((file) => {
		delete file.extensions[id];
	});
}

/** The bundle text of an extension that may run right now; anything else is refused. */
export async function readExtensionSource(id: string): Promise<string> {
	if (!isValidExtensionId(id)) throw new Error(`Invalid extension id: ${id}`);
	const overview = await getExtensionsOverview();
	if (!overview.enabled) throw new Error("Extensions are turned off");
	const ext = overview.extensions.find((e) => e.id === id);
	if (!ext || ext.status !== "active") throw new Error(`Extension ${id} is not active`);
	// Read once and checked again: the bytes served are the bytes whose hash matched, not a later swap.
	const bytes = await readFile(join(extensionsDir(), id, EXTENSION_MAIN_FILE));
	if (sha256(bytes) !== (await loadTrustHashes()).extensions[id]?.mainSha256) {
		throw new Error(`Extension ${id} changed since it was trusted`);
	}
	return bytes.toString("utf8");
}
