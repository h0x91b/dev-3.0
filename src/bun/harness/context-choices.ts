/**
 * `context-choices.json` beside a chat's ledger: what the user changed in that chat's context, and what its newest
 * message went out with. A file of its own, so an older dev3 neither reads nor drops it.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { changeContextChoices, type HarnessContextChange, type HarnessContextChoices, type HarnessContextChoicesState, loadContextServer, NO_CONTEXT_CHOICES, parseContextChoices } from "../../shared/harness-context-choices";
import { atomicWriteFile } from "../atomic-write";
import { withFileLock } from "../file-lock";

export const CONTEXT_CHOICES_FILE = "context-choices.json";

/** Missing or damaged reads as nothing chosen: the chat then follows the shared settings. */
export function readContextChoices(dir: string): HarnessContextChoicesState {
	try {
		const raw = JSON.parse(readFileSync(join(dir, CONTEXT_CHOICES_FILE), "utf8")) as Partial<HarnessContextChoicesState> | null;
		return { chosen: parseContextChoices(raw?.chosen), applied: parseContextChoices(raw?.applied) };
	} catch {
		return { chosen: NO_CONTEXT_CHOICES, applied: NO_CONTEXT_CHOICES };
	}
}

async function update(dir: string, change: (state: HarnessContextChoicesState) => HarnessContextChoicesState): Promise<HarnessContextChoicesState> {
	mkdirSync(dir, { recursive: true });
	const file = join(dir, CONTEXT_CHOICES_FILE);
	return withFileLock(file, async () => {
		const before = readContextChoices(dir);
		const next = change(before);
		if (JSON.stringify(next) !== JSON.stringify(before)) await atomicWriteFile(file, JSON.stringify(next, null, 2));
		return next;
	});
}

export const saveContextChange = (dir: string, change: HarnessContextChange): Promise<HarnessContextChoicesState> => update(dir, (state) => changeContextChoices(state, change, randomUUID()));

export const saveServerLoad = (dir: string, server: string, approval: string): Promise<HarnessContextChoicesState> => update(dir, (state) => loadContextServer(state, server, approval));

/** A message went out with `sent`; a click made since then still waits. */
export const markChoicesApplied = (dir: string, sent: HarnessContextChoices): Promise<HarnessContextChoicesState> => update(dir, ({ chosen }) => ({ chosen, applied: sent }));

/** A new conversation holds no skill text and no tool record: those clicks were about the old one. */
export const forgetSessionChoices = (dir: string): Promise<HarnessContextChoicesState> =>
	update(dir, ({ chosen }) => {
		const kept = { ...chosen, skills: {}, tools: Object.fromEntries(Object.entries(chosen.tools).filter(([, tool]) => !tool.loaded)) };
		return { chosen: kept, applied: kept };
	});
