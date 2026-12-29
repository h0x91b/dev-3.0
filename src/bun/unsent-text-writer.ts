/**
 * The unsent text's writes, off the main thread: a rename held it for seconds on a busy disk
 * (decisions/2026/12/29/limits-and-unsent-text-written-off-thread.md). A change counts here at once, so every read in
 * this process sees it; `landed` says when it is on disk. One folder's changes land one at a time, in order.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createLogger } from "./logger";

const log = createLogger("unsent-text");

interface Change {
	/** Null: the file goes. */
	content: string | null;
	waiting: { resolve: () => void; reject: (error: unknown) => void }[];
}
interface Folder {
	/** By file name. A newer change of a file takes the place of one not begun, so many close together are one write. */
	changes: Map<string, Change>;
	running: Change | null;
	active: boolean;
	/** Set while the whole folder still has to go: nothing of it on disk counts. */
	wipe: object | null;
	/** Written on the spot meanwhile: a write under way must not land over it. */
	flushed: boolean;
}

const codeOf = (error: unknown) => String((error as { code?: string })?.code ?? "failed");
const tempOf = (dir: string, name: string) => join(dir, `${name}.${randomUUID()}.tmp`);

export class UnsentTextWriter {
	private readonly folders = new Map<string, Folder>();

	/** `content` null removes the file. The write starts in this tick, unless this folder has one under way. */
	put(dir: string, name: string, content: string | null): void {
		const folder = this.folder(dir);
		const known = folder.changes.get(name);
		folder.changes.set(name, { content, waiting: known && known !== folder.running ? known.waiting : [] });
		this.start(dir, folder);
	}

	wipe(dir: string): void {
		const folder = this.folder(dir);
		for (const change of folder.changes.values()) if (change !== folder.running) for (const { resolve } of change.waiting) resolve();
		folder.changes.clear();
		folder.wipe = {};
		this.start(dir, folder);
	}

	/** Resolves once what this process holds of the file is on disk; rejects when it could not be written. */
	landed(dir: string, name: string): Promise<void> {
		const change = this.folders.get(dir)?.changes.get(name);
		return change ? new Promise((resolve, reject) => change.waiting.push({ resolve, reject })) : Promise.resolve();
	}

	read(dir: string, name: string): string | null {
		const folder = this.folders.get(dir);
		const change = folder?.changes.get(name);
		if (change) return change.content;
		if (folder?.wipe) return null;
		try {
			return readFileSync(join(dir, name), "utf8");
		} catch {
			return null;
		}
	}

	has(dir: string, name: string): boolean {
		const folder = this.folders.get(dir);
		const change = folder?.changes.get(name);
		if (change) return change.content !== null;
		return !folder?.wipe && !!statSync(join(dir, name), { throwIfNoEntry: false });
	}

	names(dir: string): string[] {
		const folder = this.folders.get(dir);
		const names = new Set(folder?.wipe ? [] : namesOnDisk(dir));
		for (const [name, { content }] of folder?.changes ?? []) {
			if (content === null) names.delete(name);
			else names.add(name);
		}
		return [...names];
	}

	/** The folders in `root` with something in them, those not on disk yet included. */
	foldersIn(root: string, isFolder: (name: string) => boolean): string[] {
		const names = new Set(namesOnDisk(root));
		for (const dir of this.folders.keys()) names.add(dir.slice(root.length + 1));
		return [...names].filter((name) => isFolder(name) && (!this.folders.has(join(root, name)) || this.names(join(root, name)).length > 0));
	}

	/** dev3 ends now: whatever has not landed is written on the spot. */
	flushSync(): void {
		for (const [dir, folder] of this.folders) {
			folder.flushed = true;
			try {
				if (folder.wipe) rmSync(dir, { recursive: true, force: true });
				folder.wipe = null;
			} catch (error) {
				log.warn("Could not remove a closed task's unsent text", { error: codeOf(error) });
			}
			for (const [name, change] of [...folder.changes]) {
				try {
					if (change.content === null) rmSync(join(dir, name), { force: true });
					else {
						const temp = tempOf(dir, name);
						mkdirSync(dir, { recursive: true, mode: 0o700 });
						writeFileSync(temp, change.content, { mode: 0o600 });
						renameSync(temp, join(dir, name));
					}
					this.end(folder, name, change);
				} catch (error) {
					this.end(folder, name, change, error);
				}
			}
		}
	}

	private folder(dir: string): Folder {
		let folder = this.folders.get(dir);
		if (!folder) this.folders.set(dir, (folder = { changes: new Map(), running: null, active: false, wipe: null, flushed: false }));
		return folder;
	}

	private end(folder: Folder, name: string, change: Change, error?: unknown): void {
		// A write that failed is forgotten: the disk is right again, and the page keeps its text and tries once more.
		if (folder.changes.get(name) === change) folder.changes.delete(name);
		if (error !== undefined) {
			log.warn("Could not write unsent text", { error: codeOf(error) });
			// What stays on disk may still name the attachments that were to go after it.
			for (const [other, { content }] of [...folder.changes]) if (content === null && other.endsWith(".blob")) folder.changes.delete(other);
		}
		for (const { resolve, reject } of change.waiting.splice(0)) error === undefined ? resolve() : reject(error);
	}

	private start(dir: string, folder: Folder): void {
		if (folder.active) return;
		folder.active = true;
		void this.run(dir, folder);
	}

	private async run(dir: string, folder: Folder): Promise<void> {
		while (folder.wipe || folder.changes.size) {
			folder.flushed = false;
			const { wipe } = folder;
			if (wipe) {
				await rm(dir, { recursive: true, force: true }).catch((error) => log.warn("Could not remove a closed task's unsent text", { error: codeOf(error) }));
				if (folder.wipe === wipe) folder.wipe = null;
				continue;
			}
			const [name, change] = folder.changes.entries().next().value!;
			folder.running = change;
			try {
				if (change.content === null) await rm(join(dir, name), { force: true });
				else await this.replace(dir, name, change.content, folder);
				this.end(folder, name, change);
			} catch (error) {
				this.end(folder, name, change, error);
			}
			folder.running = null;
		}
		// In the tick that found nothing left, or a change made in between would be forgotten with the folder.
		this.folders.delete(dir);
	}

	private async replace(dir: string, name: string, content: string, folder: Folder): Promise<void> {
		await mkdir(dir, { recursive: true, mode: 0o700 });
		const temp = tempOf(dir, name);
		try {
			await writeFile(temp, content, { mode: 0o600 });
			if (folder.flushed) await rm(temp, { force: true });
			else await rename(temp, join(dir, name));
		} catch (error) {
			await rm(temp, { force: true }).catch(() => {});
			throw error;
		}
	}
}

function namesOnDisk(dir: string): string[] {
	try {
		return readdirSync(dir);
	} catch {
		return [];
	}
}
