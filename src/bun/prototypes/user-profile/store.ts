import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicWriteFile } from "../../atomic-write";
import { withFileLock } from "../../file-lock";
import { type Claim, emptyProfile, parseClaim, type ProfileState } from "./profile";

export class ProfileUnreadableError extends Error {
	constructor(cause: unknown) {
		super("The profile file cannot be read, so no agent gets it until it is reset", { cause });
		this.name = "ProfileUnreadableError";
	}
}

/** A hand-edited or damaged file must not smuggle a value past the vocabulary, so every claim is checked again. */
function parseState(text: string): ProfileState {
	const state = JSON.parse(text) as ProfileState;
	if (state?.version !== 1 || typeof state.enabled !== "boolean") throw new Error("unknown profile version");
	const claims: Claim[] = [...state.entries, ...state.proposals, ...state.muted];
	for (const { kind, domain, attribute, value } of claims) {
		if (!parseClaim({ kind, domain, attribute, value })) throw new Error("record outside the vocabulary");
	}
	for (const entry of state.entries) {
		if (!["stated", "confirmed"].includes(entry.basis) || !Number.isFinite(entry.expiresAt)) throw new Error("damaged record");
	}
	if (!Array.isArray(state.refusals)) throw new Error("damaged refusals");
	return state;
}

export interface ProfileStore {
	path: string;
	load(): Promise<ProfileState>;
	update<T>(change: (state: ProfileState) => { state: ProfileState; result: T }): Promise<T>;
	/** Writes an empty profile without reading the old one, so a damaged file can always be erased. */
	reset(enabled: boolean): Promise<void>;
}

/** `root` is always explicit: the prototype has no default path, so it cannot find a real dev3 home by accident. */
export function openProfileStore(root: string): ProfileStore {
	const path = join(root, "user-profile.json");
	const load = async () => {
		let text: string;
		try {
			text = await readFile(path, "utf8");
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "ENOENT") return emptyProfile();
			throw new ProfileUnreadableError(err);
		}
		try {
			return parseState(text);
		} catch (err) {
			throw new ProfileUnreadableError(err);
		}
	};
	const locked = async <T>(fn: () => Promise<T>) => {
		await mkdir(root, { recursive: true, mode: 0o700 });
		return withFileLock(path, fn);
	};
	const save = (state: ProfileState) => atomicWriteFile(path, `${JSON.stringify(state, null, "\t")}\n`);
	return {
		path,
		load,
		update: (change) => locked(async () => {
			const before = await load();
			const { state, result } = change(before);
			if (state !== before) await save(state);
			return result;
		}),
		reset: (enabled) => locked(() => save(emptyProfile(enabled))),
	};
}
