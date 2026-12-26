/**
 * The pictures of an `ask_user` question. dev3 copies each one beside the conversation when the question is asked, so
 * the user chooses between, and later looks back at, exactly what they were shown. The agent names any image file it
 * could `read`; only the user sees the bytes, and what the agent hears back is whether each file is a usable image.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { currentConversation, type LedgerPicture, type LedgerRecord } from "./ledger";
import type { HarnessPictureRead } from "../../shared/harness-conversation";
import { removalOf, removedImageReason } from "./removed-images";
import { HARNESS_IMAGE_MAX_BYTES, imageMimeOf } from "./worktree-image";

export const PICTURES_DIR = "question-pictures";

export interface LoadedPicture extends LedgerPicture {
	bytes: Buffer;
}

const hashOf = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
// Never from what a caller names: `id` is matched against the ledger first, and dev3 made it.
const copyName = (id: string, index: number) => `${id}-${index + 1}`;
const copyPath = (dir: string, id: string, index: number) => join(dir, PICTURES_DIR, copyName(id, index));

/** Every picture, or why the question cannot be asked: one the user could not see makes the choice meaningless. */
export async function loadPictures(worktreePath: string | null, paths: readonly string[]): Promise<{ pictures: LoadedPicture[] } | { error: string }> {
	const pictures: LoadedPicture[] = [];
	for (const path of paths) {
		const file = resolve(worktreePath ?? "/", path);
		try {
			const info = await stat(file);
			if (!info.isFile()) return { error: `Not asked: ${path} is not a file` };
			if (info.size > HARNESS_IMAGE_MAX_BYTES) return { error: `Not asked: ${path} is larger than 4 MB. Make it smaller and ask again` };
			const bytes = await readFile(file);
			if (!imageMimeOf(bytes)) return { error: `Not asked: ${path} is not a PNG, JPEG, WebP, GIF, SVG or AVIF image` };
			pictures.push({ path, file, sha256: hashOf(bytes), bytes });
		} catch {
			return { error: `Not asked: ${path} could not be read. Check the path and ask again` };
		}
	}
	return { pictures };
}

export function storePictures(dir: string, id: string, pictures: readonly LoadedPicture[]): LedgerPicture[] {
	if (pictures.length) mkdirSync(join(dir, PICTURES_DIR), { recursive: true });
	return pictures.map(({ bytes, ...picture }, index) => {
		writeFileSync(copyPath(dir, id, index), bytes, { mode: 0o600 });
		return picture;
	});
}

function recorded(records: readonly LedgerRecord[], id: string): LedgerPicture[] {
	const asked = records.find((record) => record.type === "question-asked" && record.id === id);
	return asked?.type === "question-asked" ? (asked.pictures ?? []) : [];
}

/** Whether question `id` shows these very pictures: the same names over new images are a new question. */
export function samePictures(records: readonly LedgerRecord[], id: string, pictures: readonly LoadedPicture[]): boolean {
	const shown = recorded(currentConversation(records), id);
	return shown.length === pictures.length && shown.every((each, index) => each.sha256 === pictures[index].sha256);
}

/** The file of picture `index`, and where dev3's copy of what the user saw is, or why it is gone, when that file is not it any more. */
export function pictureChanged(dir: string, records: readonly LedgerRecord[], id: string, index: number): { path: string; changed?: string } | null {
	const picture = recorded(currentConversation(records), id)[index];
	if (!picture) return null;
	let same = false;
	try {
		same = statSync(picture.file).size <= HARNESS_IMAGE_MAX_BYTES && hashOf(readFileSync(picture.file)) === picture.sha256;
	} catch {
		// Gone: what the user saw is only in dev3's copy.
	}
	if (same) return { path: picture.path };
	const copy = copyPath(dir, id, index);
	const removal = removalOf(join(dir, PICTURES_DIR), copyName(id, index));
	return { path: picture.path, changed: existsSync(copy) ? copy : removal ? `gone, ${removedImageReason(removal)}` : "gone, dev3 has no copy of it" };
}

/** The file the agent named for picture `index`. */
export const questionPictureFile = (records: readonly LedgerRecord[], id: string, index: number): string | undefined => recorded(currentConversation(records), id)[index]?.file;

/** Picture `index` as a `data:` URL; null when the question has none there or the copy is gone, `removed` when dev3 took it. */
export async function readQuestionPicture(dir: string, records: readonly LedgerRecord[], id: unknown, index: unknown): Promise<HarnessPictureRead> {
	if (typeof id !== "string" || !Number.isInteger(index) || !recorded(currentConversation(records), id)[index as number]) return null;
	try {
		const bytes = await readFile(copyPath(dir, id, index as number));
		const mime = imageMimeOf(bytes);
		return mime ? `data:${mime};base64,${bytes.toString("base64")}` : null;
	} catch {
		return removalOf(join(dir, PICTURES_DIR), copyName(id, index as number)) ? { removed: true } : null;
	}
}
