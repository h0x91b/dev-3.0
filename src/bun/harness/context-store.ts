/** `context.json` beside a conversation's ledger: the newest turn's {@link HarnessContextManifest}, replaced each turn. */
import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { type HarnessContextManifest, parseHarnessContextManifest } from "../../shared/harness-context";
import { atomicWriteFile } from "../atomic-write";

export const CONTEXT_FILE = "context.json";

export async function writeContextManifest(dir: string, manifest: HarnessContextManifest): Promise<void> {
	await atomicWriteFile(join(dir, CONTEXT_FILE), JSON.stringify(manifest));
}

/** A restart's new conversation has loaded nothing yet: the old one's list goes with it. */
export async function clearContextManifest(dir: string): Promise<void> {
	await rm(join(dir, CONTEXT_FILE), { force: true });
}

/** Null before the first turn, and for a file this version cannot read. */
export function readContextManifest(dir: string): HarnessContextManifest | null {
	try {
		return parseHarnessContextManifest(JSON.parse(readFileSync(join(dir, CONTEXT_FILE), "utf8")));
	} catch {
		return null;
	}
}
