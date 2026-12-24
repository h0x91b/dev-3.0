/**
 * What image generation keeps on disk. The originals: `<dev3 home>/media/generated/<YYYY-MM>/<id>.<ext>` with a JSON file
 * beside each, outside every worktree. The journal: `image-gen.jsonl` in the conversation's own folder, written and synced
 * before a request leaves, so a crash can never make dev3 send, and the user pay for, the same request twice.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GENERATED_IMAGE_ID, type HarnessGeneratedImage, type HarnessImageGenFailure, type HarnessImageGenInput, type HarnessImageGenLimit, type HarnessImageGenOrigin } from "../../shared/image-gen";
import { syncFile } from "./planned-restart";
import { SUBAGENT_DIR } from "./protocol";
import { imageMimeOf } from "./worktree-image";

export const IMAGE_GEN_JOURNAL = "image-gen.jsonl";
const EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

export type ImageGenRecord = { at: string; key: string; fingerprint: string; runId: string } & (
	| { state: "sent"; accountId: string }
	| ({ state: "done"; image: HarnessGeneratedImage; inputs: HarnessImageGenInput[]; account: string; accountId?: string; workspace?: true; requestId?: string } & HarnessImageGenOrigin)
	| { state: "failed"; reason: HarnessImageGenFailure; limitId?: HarnessImageGenLimit; resetsAt?: number; requestId?: string }
);

/** The last record of each request: a provider may repeat a call id within a turn, so its content names it too. A torn last line is a record whose request never left. */
export function readImageGenJournal(dir: string): ImageGenRecord[] {
	const file = join(dir, IMAGE_GEN_JOURNAL);
	if (!existsSync(file)) return [];
	const last = new Map<string, ImageGenRecord>();
	for (const line of readFileSync(file, "utf8").split("\n")) {
		if (!line) continue;
		try {
			const record = JSON.parse(line) as ImageGenRecord;
			if (typeof record.key === "string") last.set(`${record.key}\n${record.fingerprint}`, record);
		} catch {
			// Torn by a crash.
		}
	}
	return [...last.values()];
}

/** Durable once it returns; a throw means nothing may be sent. */
export function appendImageGenJournal(dir: string, record: ImageGenRecord): void {
	mkdirSync(dir, { recursive: true });
	const file = join(dir, IMAGE_GEN_JOURNAL);
	// A torn line must not swallow this one.
	const before = existsSync(file) ? readFileSync(file, "utf8") : "";
	const torn = before !== "" && !before.endsWith("\n");
	appendFileSync(file, `${torn ? "\n" : ""}${JSON.stringify(record)}\n`);
	syncFile(file);
}

/** Whether the conversation, or one of its subagents, has the image in a session file pi stored (`<timestamp>_<id>.jsonl`). */
export function sessionHasImage(dir: string, imageId: string): boolean {
	for (const folder of [dir, join(dir, SUBAGENT_DIR)]) {
		let names: string[];
		try {
			names = readdirSync(folder);
		} catch {
			continue;
		}
		for (const name of names) if (/_.+\.jsonl$/.test(name) && readFileSync(join(folder, name), "utf8").includes(imageId)) return true;
	}
	return false;
}

export const mediaLibraryDir = (dev3Home: string): string => join(dev3Home, "media", "generated");

export interface GeneratedImageFacts extends HarnessImageGenOrigin {
	createdAt: string;
	prompt: string;
	inputs: HarnessImageGenInput[];
	/** The image service's own id of the request, and its notes on the image. Kept here alone: neither the model nor the chat gets them. */
	requestId?: string;
	metadata: Record<string, unknown>;
	projectId: string;
	taskId: string;
	model: string;
}

/** Stores an original and its facts; returns the path. The image is complete or absent, never half written. */
export function storeGeneratedImage(library: string, image: HarnessGeneratedImage, bytes: Uint8Array, facts: GeneratedImageFacts): string {
	const folder = join(library, facts.createdAt.slice(0, 7));
	mkdirSync(folder, { recursive: true });
	const path = join(folder, `${image.id}.${EXTENSIONS[image.mimeType]}`);
	writeFileSync(join(folder, `${image.id}.json`), JSON.stringify({ ...image, ...facts }, null, 2));
	writeFileSync(`${path}.part`, bytes);
	syncFile(`${path}.part`);
	renameSync(`${path}.part`, path);
	return path;
}

/** The original's path by id, wherever its month is; null when it is gone. The id is checked, so it can name nothing else. */
export function generatedImagePath(library: string, id: string): string | null {
	if (!GENERATED_IMAGE_ID.test(id)) return null;
	let months: string[];
	try {
		months = readdirSync(library);
	} catch {
		return null;
	}
	for (const month of months.filter((name) => /^\d{4}-\d{2}$/.test(name)).sort().reverse()) {
		for (const ext of Object.values(EXTENSIONS)) if (existsSync(join(library, month, `${id}.${ext}`))) return join(library, month, `${id}.${ext}`);
	}
	return null;
}

export function readGeneratedImage(library: string, id: string): { bytes: Buffer; mimeType: string; path: string } | null {
	const path = generatedImagePath(library, id);
	if (!path) return null;
	const bytes = readFileSync(path);
	const mimeType = imageMimeOf(bytes);
	return mimeType && mimeType in EXTENSIONS ? { bytes, mimeType, path } : null;
}

export const isGeneratedImageType = (mimeType: string | null): mimeType is string => mimeType !== null && mimeType in EXTENSIONS;
