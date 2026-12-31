/**
 * The ChatGPT sign-in a dev3 account borrows from Codex on this computer. The account dir holds only a note of it: the
 * short-lived access token is read from Codex's own file each time and never written anywhere. The refresh token works
 * once and stays Codex's: nothing here returns it, and nothing renews. Worker and host load this, so no logger.
 * Decision: `decisions/2026/12/31/borrow-the-codex-sign-in.md`.
 */
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { codexLoginKey, parseCodexIdentity } from "../../shared/agent-accounts";
import { BORROW_OFFER_MS, type BorrowedSignIn, claimsOwner, type HarnessSignIn, jwtClaims } from "../../shared/harness-accounts";
import { CODEX_PROVIDER, chatgptAccountId } from "./chatgpt-catalog";
import { shortHash } from "./profile-store";
import { unchangedRead } from "./unchanged-read";

const BORROWED_FILE = "dev3-borrowed.json";
/** Which token the provider refused, as a hash. Apart from the note: a worker writes it, only the host removes the note. */
const REFUSED_FILE = "dev3-borrowed-refused.json";
/** A token with less left is not sent any more, as for dev3's own sign-ins (`provider-auth.ts`). */
const EXPIRY_MARGIN_MS = 5 * 60_000;

interface Note {
	from: "codex";
	home: string;
	/** Hash of the person and the workspace: another person's sign-in in Codex is never used in its place. */
	owner: string;
}

interface CodexToken {
	access: string;
	expires: number;
	owner: string;
}

/** What may be kept in memory of a token: everything but itself. */
interface TokenFacts extends Omit<CodexToken, "access"> {
	hash: string;
	signIn: HarnessSignIn;
	subscription: string | null;
}

export const codexHome = (): string => process.env.CODEX_HOME?.trim() || join(homedir(), ".codex");
const codexFiles = (home: string) => [join(home, "auth.json"), join(home, "config.toml")] as const;

const text = (file: string): string | null => {
	try {
		return readFileSync(file, "utf8");
	} catch {
		return null;
	}
};

const json = (file: string): Record<string, unknown> | null => {
	try {
		const value: unknown = JSON.parse(text(file) ?? "null");
		return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
	} catch {
		return null;
	}
};

/** Codex's ChatGPT access token; null for an API key, a sign-in Codex keeps elsewhere, or a token that does not say when it ends. */
function readCodexToken(home: string): CodexToken | null {
	const [authFile, configFile] = codexFiles(home);
	// The file is then a leftover: the sign-in Codex uses is in the system's keychain, or in memory.
	if (/^\s*cli_auth_credentials_store\s*=\s*["'](?:keyring|ephemeral)["']/m.test(text(configFile) ?? "")) return null;
	const auth = json(authFile);
	if (!auth || (auth.auth_mode ? auth.auth_mode !== "chatgpt" : !!auth.OPENAI_API_KEY)) return null;
	const access = (auth.tokens as { access_token?: unknown } | null | undefined)?.access_token;
	if (typeof access !== "string") return null;
	const claims = jwtClaims(access);
	const account = chatgptAccountId(access);
	if (!account || !claims || typeof claims.exp !== "number" || typeof claims.sub !== "string") return null;
	// Its requests belong on another host, which dev3 has never tried.
	if ((claims["https://api.openai.com/auth"] as { chatgpt_account_is_fedramp?: unknown }).chatgpt_account_is_fedramp === true) return null;
	return { access, expires: claims.exp * 1000, owner: shortHash(`${account}\n${claims.sub}`) };
}

const codexFacts = (home: string): TokenFacts | null =>
	unchangedRead(codexFiles(home), () => {
		const token = readCodexToken(home);
		if (!token) return null;
		const { access, expires, owner } = token;
		return { expires, owner, hash: shortHash(access), signIn: { provider: CODEX_PROVIDER, type: "oauth", ...claimsOwner(jwtClaims(access)) }, subscription: codexLoginKey(parseCodexIdentity({ tokens: { id_token: access } })) };
	});

/** When the sign-in Codex holds ends, if it lasts long enough to start on; null otherwise. */
export function codexSignInEnd(home = codexHome(), now = Date.now()): number | null {
	const facts = codexFacts(home);
	return facts && facts.expires - now >= BORROW_OFFER_MS ? facts.expires : null;
}

export function noteBorrow(agentDir: string, home = codexHome()): void {
	const facts = codexFacts(home);
	if (!facts) throw new Error("Codex has no ChatGPT sign-in dev3 can use");
	const target = join(agentDir, BORROWED_FILE);
	writeFileSync(`${target}.tmp`, JSON.stringify({ from: "codex", home, owner: facts.owner } satisfies Note), { mode: 0o600 });
	renameSync(`${target}.tmp`, target);
}

/** dev3 stops using it. Codex's own files are not touched. */
export function forgetBorrow(agentDir: string): void {
	for (const name of [BORROWED_FILE, REFUSED_FILE]) rmSync(join(agentDir, name), { force: true });
}

function readNote(agentDir: string): Note | null {
	const files = [join(agentDir, BORROWED_FILE), join(agentDir, "auth.json")] as const;
	return unchangedRead(files, () => {
		const note = json(files[0]);
		// A sign-in of the account's own takes its place.
		if (note?.from !== "codex" || typeof note.home !== "string" || typeof note.owner !== "string" || json(files[1])?.[CODEX_PROVIDER]) return null;
		return { from: "codex", home: note.home, owner: note.owner };
	});
}

const usable = (agentDir: string, note: Note, token: { expires: number; owner: string }, hash: string, now: number): boolean =>
	token.owner === note.owner && token.expires - now > EXPIRY_MARGIN_MS && json(join(agentDir, REFUSED_FILE))?.token !== hash;

export interface Borrowed {
	state: BorrowedSignIn;
	/** Absent once it has ended. */
	signIn?: HarnessSignIn;
	subscription?: string;
}

/** The account's borrowed sign-in as it stands now; null when it has none. */
export function borrowedOf(agentDir: string, now = Date.now()): Borrowed | null {
	const note = readNote(agentDir);
	if (!note) return null;
	const facts = codexFacts(note.home);
	if (!facts || !usable(agentDir, note, facts, facts.hash, now)) return { state: { from: "codex", endsAt: null } };
	const state: BorrowedSignIn = { from: "codex", endsAt: facts.expires };
	return { state, signIn: { ...facts.signIn, borrowed: state }, ...(facts.subscription ? { subscription: facts.subscription } : {}) };
}

export interface BorrowedCredential {
	type: "oauth";
	access: string;
	/** pi's shape wants one; dev3 has none to give. */
	refresh: "";
	expires: number;
}

/** What a request is sent with; one that has ended is already expired. Null when the account borrows nothing. */
export function borrowedCredential(agentDir: string, now = Date.now()): BorrowedCredential | null {
	const note = readNote(agentDir);
	if (!note) return null;
	const token = readCodexToken(note.home);
	return token && usable(agentDir, note, token, shortHash(token.access), now) ? { type: "oauth", access: token.access, refresh: "", expires: token.expires } : { type: "oauth", access: "", refresh: "", expires: 0 };
}

/** The provider refused this token whatever its date says: it is not used again, a newer one of Codex's is. */
export function noteRefusedBorrow(agentDir: string, provider: string, access: string): void {
	if (provider !== CODEX_PROVIDER || !access || !readNote(agentDir)) return;
	try {
		writeFileSync(join(agentDir, REFUSED_FILE), JSON.stringify({ token: shortHash(access) }), { mode: 0o600 });
	} catch {
		// The account is going away: nothing will ask with it again.
	}
}

interface CredentialStoreLike {
	read(provider: string, options?: unknown): Promise<unknown>;
	list(options?: unknown): Promise<readonly { providerId: string; type: string }[]>;
	modify(provider: string, change: (current: unknown) => Promise<unknown>, options?: unknown): Promise<unknown>;
	delete(provider: string, options?: unknown): Promise<void>;
}

/** The account's own store with the borrowed sign-in beside it. A renewal never runs on that one: it only reads Codex's file again. */
export function withBorrowed(own: CredentialStoreLike, agentDir: string): CredentialStoreLike {
	const borrowed = (provider: string) => (provider === CODEX_PROVIDER ? borrowedCredential(agentDir) : null);
	return {
		read: async (provider, options) => borrowed(provider) ?? own.read(provider, options),
		list: async (options) => {
			const listed = await own.list(options);
			return borrowed(CODEX_PROVIDER) ? [...listed.filter(({ providerId }) => providerId !== CODEX_PROVIDER), { providerId: CODEX_PROVIDER, type: "oauth" }] : listed;
		},
		modify: async (provider, change, options) => borrowed(provider) ?? own.modify(provider, change, options),
		delete: (provider, options) => own.delete(provider, options),
	};
}
