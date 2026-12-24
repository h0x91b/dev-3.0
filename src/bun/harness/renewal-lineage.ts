/**
 * Which access token a sign-in renewed to which, for every worker and dev3 process on the account: a chat rejected with
 * a token another one just renewed must know the new one is the same sign-in. SHA-256 hashes only, never a token.
 * Written under pi's `auth.json` lock, before the new token is stored: whoever sees that token finds its pair here.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const RENEWALS_FILE = "dev3-token-renewals.json";
/** Pairs kept, newest last. */
export const MAX_RENEWALS = 50;

type Pair = [from: string, to: string];

const hash = (token: string): string => createHash("sha256").update(token).digest("hex");
const isPair = (value: unknown): value is Pair => Array.isArray(value) && value.length === 2 && value.every((each) => typeof each === "string");

/** A missing or damaged file names no renewal. */
function readPairs(agentDir: string): Pair[] {
	try {
		const { renewals } = JSON.parse(readFileSync(join(agentDir, RENEWALS_FILE), "utf8")) as { renewals?: unknown };
		return Array.isArray(renewals) ? renewals.filter(isPair) : [];
	} catch {
		return [];
	}
}

export interface Renewals {
	/** Call under the `auth.json` lock. Never throws: the renewal it notes must be stored whatever happens here. */
	note(before: string, after: string): void;
	/** Whether `after` came from `before` through renewals dev3 noted. */
	led(before: string, after: string): boolean;
}

/** One worker's view of the account's renewals: its own stay in memory too, for a folder that takes no file. */
export function renewalsOf(agentDir: string): Renewals {
	const file = join(agentDir, RENEWALS_FILE);
	let own: Pair[] = [];
	return {
		note(before, after) {
			const pair: Pair = [hash(before), hash(after)];
			own = [...own, pair].slice(-MAX_RENEWALS);
			const temp = `${file}.${randomUUID()}.tmp`;
			try {
				writeFileSync(temp, JSON.stringify({ renewals: [...readPairs(agentDir), pair].slice(-MAX_RENEWALS) }), { mode: 0o600 });
				renameSync(temp, file);
			} catch {
				try {
					rmSync(temp, { force: true });
				} catch {}
			}
		},
		led(before, after) {
			const next = new Map([...readPairs(agentDir), ...own]);
			const wanted = hash(after);
			let each = next.get(hash(before));
			for (let i = 0; each && i < next.size; i++) {
				if (each === wanted) return true;
				each = next.get(each);
			}
			return false;
		},
	};
}
