/**
 * Retention for staged native host images: old, not among the newest, and unused by
 * any live session. Deleting is self-healing (the next launch re-stages the image).
 */

import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmSync, unlinkSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { isValidImageTag } from "./image-manifest";
import { packagedHostRuntimeCarrier } from "./packaged-image";
import { PACKAGED_HOST_IMAGE_MANIFEST_FILE, PACKAGED_HOST_IMAGE_SCHEMA_VERSION } from "./packaged-image-manifest";
import { classifyOwnership, type OwnershipVerdict } from "../ownership";
import { hostImagesRootDir, isValidSessionId, sessionsRootDir } from "../paths";
import { isProcessAlive } from "../process-identity";
import { inspectRecordFile, readToken, type NativeSessionRecord, type RecordProblem } from "../record";

export const KEEP_NEWEST_IMAGES = 2;
export const KEEP_RECENT_MS = 7 * 24 * 60 * 60 * 1000;
export const STALE_STAGING_MS = 24 * 60 * 60 * 1000;

const STAGING_PREFIX = ".staging-";
// `<bun>-p<protocol>-<digest12>`: isValidImageTag alone also admits `foo` or `notes`.
const PACKAGED_TAG_SUFFIX = /-p\d+-[0-9a-f]{12}$/;

function isPackagedImageTag(name: string): boolean {
	return isValidImageTag(name) && PACKAGED_TAG_SUFFIX.test(name);
}

export interface PruneInput {
	root: string;
	now: number;
	/** `host.executable` of every session whose host may still be running. */
	liveExecutables: readonly string[];
	removeDir?: (path: string) => void;
}

export interface PruneReport {
	deleted: string[];
	deletedStaging: string[];
	failed: { name: string; error: string }[];
	kept: number;
}

const RUNTIME_CARRIER_NAMES = [packagedHostRuntimeCarrier("darwin"), packagedHostRuntimeCarrier("win32")];

/**
 * Unlink the runtime carrier first: a locked executable (Windows) then fails the delete
 * with the image still whole, instead of leaving one that staging refuses forever.
 */
export function removeImageDirectory(path: string): void {
	for (const name of RUNTIME_CARRIER_NAMES) {
		try {
			unlinkSync(join(path, name));
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
		}
	}
	rmSync(path, { recursive: true, force: true });
}

function pathForms(path: string): string[] {
	const forms = [resolve(path)];
	try {
		forms.push(realpathSync(path));
	} catch {
		// A missing path has only its lexical form.
	}
	return forms.map((form) => (process.platform === "win32" ? form.toLowerCase() : form));
}

function isInside(file: string, dirForms: readonly string[]): boolean {
	return pathForms(file).some((candidate) => dirForms.some((dir) => candidate.startsWith(dir + sep)));
}

function directoryMtime(path: string): number | null {
	try {
		const info = lstatSync(path);
		return info.isDirectory() ? info.mtimeMs : null;
	} catch {
		return null;
	}
}

/**
 * Cheap existence checks only. A manifest of another positive-integer schema version is not
 * judged: a newer dev3 may have renamed its fields, so only the age, newest-2 and live rules apply.
 */
function isIncompleteImage(imageDir: string): boolean {
	try {
		const manifest: unknown = JSON.parse(readFileSync(join(imageDir, PACKAGED_HOST_IMAGE_MANIFEST_FILE), "utf8"));
		if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) return true;
		const fields = manifest as { imageSchemaVersion?: unknown; runtimeCarrier?: unknown; artifact?: { entrypoint?: unknown } };
		const schema = fields.imageSchemaVersion;
		if (typeof schema !== "number" || !Number.isInteger(schema) || schema < 1) return true;
		if (schema !== PACKAGED_HOST_IMAGE_SCHEMA_VERSION) return false;
		const names = [fields.runtimeCarrier, fields.artifact?.entrypoint];
		return !names.every((name) => typeof name === "string" && name !== "" && existsSync(join(imageDir, name)));
	} catch {
		return true;
	}
}

interface ImageState {
	name: string;
	mtime: number;
	incomplete: boolean;
}

/** Prune one staging root. Never throws; a failed delete is reported and skipped. */
export function pruneHostImageRoot(input: PruneInput): PruneReport {
	const report: PruneReport = { deleted: [], deletedStaging: [], failed: [], kept: 0 };
	const removeDir = input.removeDir ?? removeImageDirectory;
	let names: string[];
	try {
		names = readdirSync(input.root);
	} catch {
		return report;
	}

	const images: ImageState[] = names.filter(isPackagedImageTag).flatMap((name) => {
		const dir = join(input.root, name);
		const mtime = directoryMtime(dir);
		return mtime === null ? [] : [{ name, mtime, incomplete: isIncompleteImage(dir) }];
	});
	const byRecency = (a: ImageState, b: ImageState): number => b.mtime - a.mtime || a.name.localeCompare(b.name);
	const newest = new Set(
		images
			.filter((image) => !image.incomplete)
			.sort(byRecency)
			.slice(0, KEEP_NEWEST_IMAGES)
			.map((image) => image.name),
	);

	const attempt = (name: string, into: string[]): void => {
		try {
			removeDir(join(input.root, name));
			into.push(name);
		} catch (err) {
			report.failed.push({ name, error: String(err) });
		}
	};

	// Synchronous, so a launch in this process cannot refresh an mtime between decision and delete.
	for (const image of [...images].sort(byRecency)) {
		const live = input.liveExecutables.some((executable) => isInside(executable, pathForms(join(input.root, image.name))));
		const protectedImage = live || (!image.incomplete && (newest.has(image.name) || image.mtime > input.now - KEEP_RECENT_MS));
		if (protectedImage) report.kept += 1;
		else attempt(image.name, report.deleted);
	}

	for (const name of names) {
		if (!name.startsWith(STAGING_PREFIX)) continue;
		const mtime = directoryMtime(join(input.root, name));
		if (mtime === null) continue;
		if (mtime < input.now - STALE_STAGING_MS) attempt(name, report.deletedStaging);
		else report.kept += 1;
	}
	return report;
}

export interface PruneHostImagesOptions {
	now?: number;
	root?: string;
	isHostAlive?: (pid: number) => boolean;
	classify?: (record: NativeSessionRecord, token: string | null) => Promise<OwnershipVerdict>;
}

export type SessionsUnreadable = { sessionId?: string; problem: string; detail?: string };

function problemDetail(problem: RecordProblem): string | undefined {
	if (problem.kind === "unreadable-file") return problem.message;
	if (problem.kind === "foreign-schema") return `schemaVersion ${String(problem.schemaVersion)}`;
	return undefined;
}

/**
 * Executables of sessions that may still run (owned, reused, or "dead" with a live host
 * pid), or why a session could not be read: nothing can then be proven unused.
 */
async function readLiveExecutables(
	options: PruneHostImagesOptions,
): Promise<{ executables: string[] } | { unreadable: SessionsUnreadable }> {
	const isHostAlive = options.isHostAlive ?? isProcessAlive;
	const classify = options.classify ?? classifyOwnership;
	let entries;
	try {
		entries = readdirSync(sessionsRootDir(), { withFileTypes: true });
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		return code === "ENOENT"
			? { executables: [] }
			: { unreadable: { problem: `sessions-root-${code ?? "unreadable"}`, detail: String(err) } };
	}
	const executables: string[] = [];
	for (const entry of entries) {
		if (!entry.isDirectory() || !isValidSessionId(entry.name)) continue;
		const inspection = inspectRecordFile(entry.name);
		if (!inspection.ok) {
			if (inspection.problem.kind === "absent" || inspection.problem.kind === "missing") continue;
			return {
				unreadable: { sessionId: entry.name, problem: inspection.problem.kind, detail: problemDetail(inspection.problem) },
			};
		}
		try {
			const verdict = await classify(inspection.record, readToken(entry.name));
			if (verdict !== "dead" || isHostAlive(inspection.record.host.pid)) {
				executables.push(inspection.record.host.executable);
			}
		} catch (err) {
			return { unreadable: { sessionId: entry.name, problem: "classify-failed", detail: String(err) } };
		}
	}
	return { executables };
}

export type PruneResult =
	| { status: "busy" }
	| ({ status: "sessions-unreadable" } & SessionsUnreadable)
	| { status: "done"; report: PruneReport };

let inFlight: Promise<PruneResult> | null = null;

/** Prune the staging root; "busy" if one is already running, "sessions-unreadable" if any session cannot be read in full. */
export function pruneHostImages(options: PruneHostImagesOptions = {}): Promise<PruneResult> {
	if (inFlight) return Promise.resolve({ status: "busy" });
	const run = (async (): Promise<PruneResult> => {
		const live = await readLiveExecutables(options);
		if ("unreadable" in live) return { status: "sessions-unreadable", ...live.unreadable };
		return {
			status: "done",
			report: pruneHostImageRoot({
				root: options.root ?? hostImagesRootDir(),
				now: options.now ?? Date.now(),
				liveExecutables: live.executables,
			}),
		};
	})();
	inFlight = run.finally(() => {
		inFlight = null;
	});
	return inFlight;
}
