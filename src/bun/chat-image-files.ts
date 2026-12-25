/**
 * Where a task's dev3 Agent chats keep their pictures: its own folder, its further chats, and their subagents. Only
 * real folders and plain files count, so a link never leads out of the task's folder. Shared by the daily cleanup and `dev3 doctor`.
 */
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { SUBAGENT_DIR } from "./harness/protocol";
import { PICTURES_DIR } from "./harness/question-pictures";
import { STORED_IMAGES_DIR } from "./harness/stored-images";

export interface ChatImageFile {
	folder: string;
	name: string;
	bytes: number;
	kind: "image" | "question" | "leftover";
}

const IMAGE_NAME = /^[0-9a-f]{64}$/;
/** An image a crash left half written: no line of the chat names it. */
const LEFTOVER_NAME = /^[0-9a-f]{64}\.tmp-[0-9a-f-]{36}$/;
const QUESTION_NAME = /^[A-Za-z0-9_.:-]+-\d{1,2}$/;
const SESSION_NAME = /_.+\.jsonl$/;

function isRealDir(path: string): boolean {
	try {
		return lstatSync(path).isDirectory();
	} catch {
		return false;
	}
}

function plainFiles(folder: string): { name: string; bytes: number }[] {
	if (!isRealDir(folder)) return [];
	return readdirSync(folder).flatMap((name) => {
		try {
			const info = lstatSync(join(folder, name));
			return info.isFile() ? [{ name, bytes: info.size }] : [];
		} catch {
			return [];
		}
	});
}

/** The folder of each chat of a task: each has its own run lock. `taskDir` is `<project data>/harness/<task id>`. */
export function chatFolders(taskDir: string): string[] {
	if (!isRealDir(join(taskDir, "..")) || !isRealDir(taskDir)) return [];
	const more = join(taskDir, "chats");
	return [taskDir, ...(isRealDir(more) ? readdirSync(more).map((name) => join(more, name)).filter(isRealDir) : [])];
}

const withSubagents = (chat: string): string[] => [chat, join(chat, SUBAGENT_DIR)].filter(isRealDir);

export function chatImageFiles(chat: string): ChatImageFile[] {
	return withSubagents(chat).flatMap((dir) => {
		const images = join(dir, STORED_IMAGES_DIR);
		const pictures = join(dir, PICTURES_DIR);
		return [
			...plainFiles(images).flatMap(({ name, bytes }): ChatImageFile[] => {
				const kind = IMAGE_NAME.test(name) ? "image" : LEFTOVER_NAME.test(name) ? "leftover" : null;
				return kind ? [{ folder: images, name, bytes, kind }] : [];
			}),
			...plainFiles(pictures).flatMap(({ name, bytes }): ChatImageFile[] => (QUESTION_NAME.test(name) ? [{ folder: pictures, name, bytes, kind: "question" }] : [])),
		];
	});
}

/** The chat's session files, its subagents' included. */
export function chatSessionFiles(chat: string): { dir: string; file: string; bytes: number }[] {
	return withSubagents(chat).flatMap((dir) => plainFiles(dir).flatMap(({ name, bytes }) => (SESSION_NAME.test(name) ? [{ dir, file: join(dir, name), bytes }] : [])));
}
