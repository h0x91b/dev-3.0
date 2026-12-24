/**
 * The user's own subagents, in a file of their own that older builds never touch. It is read once a turn at most, and
 * parsed again only when it changed. A file dev3 cannot read is left as it is: nothing is written over it.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { checkKindInput, isKnownKind, type KindRules, type KindSaved, MAX_SUBAGENT_KINDS, parseStoredKind, type SubagentKind, type SubagentKindList, type UnknownSubagentKind } from "../../shared/harness-subagent-kinds";
import { withFileLock } from "../file-lock";
import { DEV3_HOME } from "../paths";

export const SUBAGENT_KINDS_FILE = "harness-subagent-kinds.json";
const defaultFile = () => join(DEV3_HOME, SUBAGENT_KINDS_FILE);

interface Stored {
	/** Every key of the file, so what a newer dev3 added survives this one's write. */
	file: Record<string, unknown>;
	records: Record<string, unknown>[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** Null: there is a file, and it is not one dev3 can read. */
function readStored(file: string): Stored | null {
	let text: string;
	try {
		text = readFileSync(file, "utf8");
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT" ? { file: {}, records: [] } : null;
	}
	try {
		const parsed: unknown = JSON.parse(text);
		if (!isRecord(parsed) || !Array.isArray(parsed.kinds) || !parsed.kinds.every((entry) => isRecord(entry) && parseStoredKind(entry))) return null;
		return { file: parsed, records: parsed.kinds };
	} catch {
		return null;
	}
}

function listOf(stored: Stored | null): SubagentKindList {
	if (!stored) return { status: "damaged" };
	const kinds: SubagentKind[] = [];
	const unknown: UnknownSubagentKind[] = [];
	for (const entry of stored.records) {
		const kind = parseStoredKind(entry);
		if (!kind) continue;
		if (isKnownKind(kind)) kinds.push(kind);
		else unknown.push(kind);
	}
	return { status: "ok", kinds, unknown };
}

let cached: { file: string; stamp: string; list: SubagentKindList } | null = null;

function stampOf(file: string): string {
	const stat = statSync(file, { throwIfNoEntry: false });
	return stat ? `${stat.ino}:${stat.size}:${stat.mtimeMs}` : "none";
}

/** Callers must not change what they get: it is shared until the file changes. */
export function readSubagentKinds(file = defaultFile()): SubagentKindList {
	const stamp = stampOf(file);
	if (cached?.file === file && cached.stamp === stamp) return cached.list;
	cached = { file, stamp, list: listOf(readStored(file)) };
	return cached.list;
}

function write(file: string, stored: Stored, records: Record<string, unknown>[]): void {
	const temp = `${file}.${randomUUID()}.tmp`;
	try {
		writeFileSync(temp, JSON.stringify({ ...stored.file, kinds: records }, null, 2), { mode: 0o600 });
		renameSync(temp, file);
	} catch (error) {
		rmSync(temp, { force: true });
		throw error;
	}
}

function locked<T>(file: string, change: () => T): Promise<T> {
	mkdirSync(dirname(file), { recursive: true });
	return withFileLock(file, async () => change());
}

/** Adds a kind, or with `edit` saves over the copy the user started from. */
export async function saveSubagentKind(value: unknown, { edit, ...rules }: Omit<KindRules, "others"> & { edit?: { id: string; revision: number } } = {}, file = defaultFile()): Promise<KindSaved> {
	return locked(file, (): KindSaved => {
		const stored = readStored(file);
		if (!stored) return { ok: false, reason: "damaged" };
		const index = edit ? stored.records.findIndex((entry) => entry.id === edit.id) : -1;
		const current = index < 0 ? null : parseStoredKind(stored.records[index]);
		if (edit) {
			if (!isKnownKind(current)) return { ok: false, reason: "gone" };
			if (current.revision !== edit.revision) return { ok: false, reason: "changed", kind: current };
		} else if (stored.records.length >= MAX_SUBAGENT_KINDS) return { ok: false, reason: "full" };
		const others = stored.records.filter((_, at) => at !== index).map((entry) => String(entry.name));
		const checked = checkKindInput(value, { ...rules, others });
		if (!checked.ok) return { ok: false, reason: "problems", problems: checked.problems };
		const kind: SubagentKind = { ...checked.input, id: edit?.id ?? randomUUID(), revision: (edit?.revision ?? 0) + 1, updatedAt: new Date().toISOString() };
		write(file, stored, index < 0 ? [...stored.records, { ...kind }] : stored.records.map((entry, at) => (at === index ? { ...entry, ...kind } : entry)));
		return { ok: true, kind };
	});
}

/** One that is already gone counts as removed. */
export async function removeSubagentKind(id: string, file = defaultFile()): Promise<{ ok: true } | { ok: false; reason: "damaged" }> {
	return locked(file, () => {
		const stored = readStored(file);
		if (!stored) return { ok: false as const, reason: "damaged" as const };
		const left = stored.records.filter((entry) => entry.id !== id);
		if (left.length < stored.records.length) write(file, stored, left);
		return { ok: true as const };
	});
}
