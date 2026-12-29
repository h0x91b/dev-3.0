import { createHash } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { atomicWriteFile } from "./atomic-write";
import { openExtensionZip, ZIP_WITHOUT_EXTENSION, type ExtensionZip } from "./extension-zip";
import { withFileLock } from "./file-lock";
import { createLogger } from "./logger";
import { DEV3_HOME } from "./paths";
import {
	EXTENSION_CHANGED_ERROR,
	EXTENSION_AGENT_FILE,
	EXTENSION_API_VERSION,
	EXTENSION_MAIN_FILE,
	EXTENSION_MANIFEST_FILE,
	EXTENSION_MAX_BUNDLE_BYTES,
	EXTENSION_MAX_MANIFEST_BYTES,
	EXTENSION_MAX_ZIP_BYTES,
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
	type ExtensionSource,
	type ExtensionTrustHashesFile,
	type ExtensionsOverview,
	type ExtensionsStateFile,
	type InstalledExtension,
} from "../shared/extensions";
import type { FolderExtension } from "../shared/types";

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

/** One digest of every file, for the renderer to tell one version of the code from another. */
function codeHash(hashes: ExtensionCodeHashes): string {
	const parts = [hashes.manifestSha256, hashes.mainSha256 ?? "", ...(hashes.agentSha256 ? [hashes.agentSha256] : [])];
	return sha256(Buffer.from(parts.join(":")));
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
	const changed = await withFileLock(filePath, async () => {
		const { file, unreadable } = await readTrustHashes();
		// The next write replaces it, so keep a copy of what could not be read for whoever repairs it.
		if (unreadable) await copyFile(filePath, `${filePath}.unreadable`);
		const before = agentPins(file);
		change(file);
		await mkdir(DEV3_HOME, { recursive: true });
		await atomicWriteFile(filePath, JSON.stringify(normalizeTrustHashes(file), null, 2));
		return agentPins(file) !== before;
	});
	if (changed) notifyAgentSetChanged();
}

const stateListeners = new Set<() => void>();

/**
 * Called after a write that can change which agent parts a turn loads: enable, consent, the kill switch, remove, a
 * new agent pin. A board-view toggle is not one (review 2594 D2). Returns the unsubscribe.
 */
export function onExtensionsStateChanged(listener: () => void): () => void {
	stateListeners.add(listener);
	return () => stateListeners.delete(listener);
}

function notifyAgentSetChanged(): void {
	for (const listener of stateListeners) {
		try {
			listener();
		} catch {
			// A listener's failure never fails the user's toggle.
		}
	}
}

const agentPins = (file: ExtensionTrustHashesFile): string =>
	JSON.stringify(Object.entries(file.extensions).map(([id, pin]) => [id, pin.agentSha256 ?? null]).sort());

const agentRelevantState = (state: ExtensionsStateFile): string =>
	JSON.stringify([state.enabled ?? true, [...state.disabledExtensions].sort(), Object.entries(state.trust).sort(([a], [b]) => a.localeCompare(b))]);

/** Read-modify-write under the file lock, so two windows toggling at once never lose a change. */
export async function updateExtensionsState(change: (state: ExtensionsStateFile) => void): Promise<ExtensionsStateFile> {
	const filePath = stateFilePath();
	return withFileLock(filePath, async () => {
		const state = await loadExtensionsState();
		const before = agentRelevantState(normalizeExtensionsState(state));
		change(state);
		const normalized = normalizeExtensionsState(state);
		await mkdir(DEV3_HOME, { recursive: true });
		await atomicWriteFile(filePath, JSON.stringify(normalized, null, 2));
		if (agentRelevantState(normalized) !== before) notifyAgentSetChanged();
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
	/** Absent when the manifest names no UI bundle. */
	mainBytes?: Buffer;
	/** Absent when the manifest names no agent part. */
	agentBytes?: Buffer;
	hashes: ExtensionCodeHashes;
}

type ReadResult = ({ ok: true } & ExtensionFolder) | { ok: false; error: string };

type FileRead = { ok: true; bytes: Buffer } | { ok: false; error: string };

/** One file of an extension, size-checked before it is read. */
async function readNamedFile(dir: string, name: string, maxBytes: number): Promise<FileRead> {
	const tooBig = { ok: false as const, error: `${name} is larger than ${maxBytes / 1024 / 1024} MB` };
	try {
		const info = await stat(join(dir, name));
		if (!info.isFile()) return { ok: false, error: `${name} is not a file` };
		if (info.size > maxBytes) return tooBig;
		const bytes = await readFile(join(dir, name));
		if (bytes.length > maxBytes) return tooBig;
		return { ok: true, bytes };
	} catch (error) {
		return { ok: false, error: (error as NodeJS.ErrnoException)?.code === "ENOENT" ? `${name} is missing` : `${name} cannot be read` };
	}
}

type ReadFile = (name: string, maxBytes: number) => FileRead | Promise<FileRead>;

function readExtensionFolder(dir: string, folderName?: string): Promise<ReadResult> {
	return readExtension((name, maxBytes) => readNamedFile(dir, name, maxBytes), folderName);
}

/** Reads, validates and hashes an extension's files, wherever they are — never imports or evaluates the code (D11). */
async function readExtension(readFileNamed: ReadFile, folderName?: string): Promise<ReadResult> {
	const read = await readFileNamed(EXTENSION_MANIFEST_FILE, EXTENSION_MAX_MANIFEST_BYTES);
	if (!read.ok) return read;
	const manifestBytes = read.bytes;
	let parsed: unknown;
	try {
		parsed = JSON.parse(manifestBytes.toString("utf8"));
	} catch {
		return { ok: false, error: `${EXTENSION_MANIFEST_FILE} is not valid JSON` };
	}
	const validation = validateExtensionManifest(parsed, folderName);
	if (!validation.ok) return validation;
	const { manifest } = validation;
	const main = manifest.main ? await readFileNamed(EXTENSION_MAIN_FILE, EXTENSION_MAX_BUNDLE_BYTES) : null;
	if (main && !main.ok) return main;
	const agent = manifest.agent ? await readFileNamed(EXTENSION_AGENT_FILE, EXTENSION_MAX_BUNDLE_BYTES) : null;
	if (agent && !agent.ok) return agent;
	const hashes: ExtensionCodeHashes = {
		manifestSha256: sha256(manifestBytes),
		...(main ? { mainSha256: sha256(main.bytes) } : {}),
		...(agent ? { agentSha256: sha256(agent.bytes) } : {}),
	};
	return { ok: true, manifest, manifestBytes, ...(main ? { mainBytes: main.bytes } : {}), ...(agent ? { agentBytes: agent.bytes } : {}), hashes };
}

/**
 * What the folder picker says about a folder before it is picked: the reading an install does, so its answer cannot
 * differ. Null for a folder or a zip without a manifest.
 */
export async function peekExtension(path: string): Promise<FolderExtension | null> {
	if (!isZipName(path) && !(await stat(join(path, EXTENSION_MANIFEST_FILE)).catch(() => null))) return null;
	const folder = await readSource({ path });
	if (!folder.ok) return folder.error === ZIP_WITHOUT_EXTENSION ? null : { problem: folder.error };
	const copy = await readExtensionFolder(join(extensionsDir(), folder.manifest.id), folder.manifest.id);
	return {
		manifest: folder.manifest,
		compatible: isApiCompatible(folder.manifest.engines.dev3),
		...(copy.ok ? { installed: { version: copy.manifest.version, sameCode: codeHash(copy.hashes) === codeHash(folder.hashes) } } : {}),
	};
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

export const isZipName = (name: string): boolean => /\.zip$/i.test(name);

function describeSource(source: ExtensionSource): Pick<ExtensionInspection, "sourcePath" | "sourceKind"> {
	if ("droppedZip" in source) return { sourcePath: source.droppedZip.name, sourceKind: "droppedZip" };
	if ("droppedFolder" in source) return { sourcePath: source.droppedFolder.name, sourceKind: "droppedFolder" };
	return { sourcePath: resolve(source.path), sourceKind: isZipName(source.path) ? "zip" : "folder" };
}

/** Base64 of at most `maxBytes`, refused by its length before it is decoded. */
function decodeDropped(name: string, base64: string, maxBytes: number): FileRead {
	if (typeof base64 !== "string" || base64.length > Math.ceil(maxBytes / 3) * 4) return { ok: false, error: `${name} is larger than ${maxBytes / 1024 / 1024} MB` };
	return { ok: true, bytes: Buffer.from(base64, "base64") };
}

async function readZip(zip: FileRead): Promise<ReadResult> {
	if (!zip.ok) return zip;
	let opened: ExtensionZip;
	try {
		opened = openExtensionZip(zip.bytes);
	} catch (error) {
		return { ok: false, error: error instanceof RangeError ? "the zip is damaged" : (error as Error).message };
	}
	return readExtension((name, maxBytes) => opened.read(name, maxBytes));
}

/** The one reading behind the picker's mark, the consent dialog and the install, whatever the source is. */
async function readSource(source: ExtensionSource): Promise<ReadResult> {
	if ("droppedZip" in source) return readZip(decodeDropped("the zip", source.droppedZip.base64, EXTENSION_MAX_ZIP_BYTES));
	if ("droppedFolder" in source) {
		const { files } = source.droppedFolder;
		return readExtension((name, maxBytes) => {
			const file = files.find((candidate) => candidate.name === name);
			return file ? decodeDropped(name, file.base64, maxBytes) : { ok: false, error: `${name} is missing` };
		});
	}
	const path = resolve(source.path);
	if (isZipName(path) && !(await stat(path).catch(() => null))?.isDirectory()) return readZip(await readNamedFile(dirname(path), basename(path), EXTENSION_MAX_ZIP_BYTES));
	return readExtensionFolder(path);
}

export async function inspectExtension(source: ExtensionSource): Promise<ExtensionInspection> {
	const result = await readSource(source);
	if (!result.ok) throw new Error(result.error);
	return inspectionOf(result, source, await loadTrustRecords());
}

function inspectionOf(folder: ExtensionFolder, source: ExtensionSource, records: TrustRecords): ExtensionInspection {
	const problem = incompatibility(folder.manifest);
	return {
		manifest: folder.manifest,
		...describeSource(source),
		compatible: !problem,
		problem,
		alreadyTrusted: extensionTrustVerdict(records.state, records.hashes, folder.manifest, folder.hashes).trusted,
		codeHash: codeHash(folder.hashes),
	};
}

export const EXTENSION_CHANGED_WHILE_REVIEWING = `The extension changed while you were reviewing it: open it again to see what it does now (${EXTENSION_CHANGED_ERROR})`;

/** Consent covers the code the user was shown: a folder whose files changed since then is refused, never pinned. */
function assertReviewed(folder: ExtensionFolder, reviewedCodeHash: string): void {
	if (codeHash(folder.hashes) !== reviewedCodeHash) throw new Error(EXTENSION_CHANGED_WHILE_REVIEWING);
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
 * Copies the manifest and the code files it names — and nothing else — into `~/.dev3.0/extensions/<id>/` and
 * records trust for that code. Consent is required unless this exact code is already trusted:
 * any change, an update from the same publisher included, asks again. A folder, a zip and a drop all come through here.
 */
export async function installExtension(source: ExtensionSource, consent: boolean, reviewedCodeHash: string): Promise<InstalledExtension> {
	const folder = await readSource(source);
	if (!folder.ok) throw new Error(folder.error);
	// The bytes checked here are the bytes written below: one read.
	assertReviewed(folder, reviewedCodeHash);
	const { manifest } = folder;
	if (!inspectionOf(folder, source, await loadTrustRecords()).alreadyTrusted && !consent) {
		throw new Error("Installing an extension needs the user's consent");
	}
	const targetDir = join(extensionsDir(), manifest.id);
	if (!("path" in source) || resolve(targetDir) !== resolve(source.path)) {
		await mkdir(targetDir, { recursive: true });
		await atomicWriteFile(join(targetDir, EXTENSION_MANIFEST_FILE), folder.manifestBytes);
		// A file this version does not name is removed, so an update that drops a part leaves none of it behind.
		for (const [name, bytes] of [
			[EXTENSION_MAIN_FILE, folder.mainBytes],
			[EXTENSION_AGENT_FILE, folder.agentBytes],
		] as const) {
			if (bytes) await atomicWriteFile(join(targetDir, name), bytes);
			else await rm(join(targetDir, name), { force: true });
		}
	}
	const state = await recordConsent(manifest, folder.hashes, true);
	return describeFolder(manifest.id, await loadTrustRecords(state));
}

/**
 * The row's "Review and trust…": consent for a folder dev3 does not trust as it is now — copied in
 * by hand, changed since it was trusted, or trusted before dev3 recorded code hashes.
 */
export async function trustInstalledExtension(id: string, reviewedCodeHash: string): Promise<InstalledExtension> {
	if (!isValidExtensionId(id)) throw new Error(`Invalid extension id: ${id}`);
	const folder = await readExtensionFolder(join(extensionsDir(), id), id);
	if (!folder.ok) throw new Error(folder.error);
	assertReviewed(folder, reviewedCodeHash);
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
	if (!ext.manifest?.main) throw new Error(`Extension ${id} has no UI bundle`);
	// Read once and checked again: the bytes served are the bytes whose hash matched, not a later swap.
	const bytes = await readFile(join(extensionsDir(), id, EXTENSION_MAIN_FILE));
	if (sha256(bytes) !== (await loadTrustHashes()).extensions[id]?.mainSha256) {
		throw new Error(`Extension ${id} changed since it was trusted`);
	}
	return bytes.toString("utf8");
}

/** An agent part a dev3 turn may load: the copy in the store, and the hash the user consented to. */
export interface ActiveAgentExtension {
	id: string;
	/** The manifest's name, for a turn that names the extension that failed it. */
	name: string;
	/** The consented bytes, copied to `<id>/<agentSha256>.js`: what a turn imports, never `agent.js` itself. */
	path: string;
	agentSha256: string;
}

/**
 * Every agent part a turn may load now: extensions on, the extension active (trusted, compatible, enabled) and its
 * agent file still the one consented to. A turn on someone else's code gets none; the argument is required so no
 * caller can forget to say which kind of turn it is.
 */
export async function activeAgentExtensions(turn: { foreignCode: boolean }): Promise<ActiveAgentExtension[]> {
	if (turn.foreignCode) return [];
	const overview = await getExtensionsOverview();
	if (!overview.enabled) return [];
	const pinned = (await loadTrustHashes()).extensions;
	const active: ActiveAgentExtension[] = [];
	for (const ext of overview.extensions) {
		const agentSha256 = pinned[ext.id]?.agentSha256;
		if (ext.status !== "active" || !ext.manifest?.agent || !agentSha256) continue;
		const path = await consentedAgentCopy(ext.id, agentSha256);
		if (path) active.push({ id: ext.id, name: ext.manifest.name, path, agentSha256 });
	}
	return active;
}

const AGENT_COPY = /^[0-9a-f]{64}\.js$/;

/**
 * `agent.js` read once, checked against its pin, and written to a file named by its hash (review 2593 W3): a turn
 * imports bytes that were checked, the worker checks them again, and a re-consented update is a new path, so pi's
 * module cache never serves the old one. Older copies go. Null when the file no longer matches the pin.
 */
export async function consentedAgentCopy(id: string, agentSha256: string): Promise<string | null> {
	const dir = join(extensionsDir(), id);
	const bytes = await readFile(join(dir, EXTENSION_AGENT_FILE)).catch(() => null);
	if (!bytes || sha256(bytes) !== agentSha256) return null;
	const target = join(dir, `${agentSha256}.js`);
	const existing = await readFile(target).catch(() => null);
	if (!existing || sha256(existing) !== agentSha256) await atomicWriteFile(target, bytes);
	for (const name of await readdir(dir)) {
		if (AGENT_COPY.test(name) && name !== `${agentSha256}.js`) await rm(join(dir, name), { force: true });
	}
	return target;
}
