/** dev3 accounts as image generation sees them. Only what a view may show leaves this file, apart from `imageGenSignIn`. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chatgptTeam } from "../../shared/harness-accounts";
import type { HarnessImageGenAccount } from "../../shared/image-gen";
import { borrowedCredential } from "./borrowed-codex";
import { harnessAccountDir, listHarnessAccounts } from "./accounts";
import { chatgptAccountId, CODEX_PROVIDER, OPENAI_PROVIDER } from "./chatgpt-catalog";
import type { ImageGenSignIn } from "./image-gen-api";

/** A token with less left than this is renewed before a request. */
const EXPIRY_MARGIN_MS = 5 * 60_000;

interface Credential {
	type?: unknown;
	access?: unknown;
	refresh?: unknown;
	expires?: unknown;
}

function credentials(root: string, accountId: string): Record<string, Credential | undefined> {
	const borrowed = borrowedCredential(harnessAccountDir(root, accountId));
	if (borrowed) return { [CODEX_PROVIDER]: borrowed };
	try {
		return (JSON.parse(readFileSync(join(harnessAccountDir(root, accountId), "auth.json"), "utf8")) ?? {}) as Record<string, Credential | undefined>;
	} catch {
		return {};
	}
}

const oauth = (credential: Credential | undefined): Credential | null => (credential?.type === "oauth" && typeof credential.access === "string" ? credential : null);
const endsBefore = (credential: Credential, at: number): boolean => typeof credential.expires === "number" && credential.expires <= at;

/** What the token itself says of its account; empty when it cannot be read. */
function claimsOf(access: unknown): { chatgpt_plan_type?: unknown; chatgpt_account_is_fedramp?: unknown } {
	try {
		const claims = JSON.parse(Buffer.from(String(access).split(".")[1], "base64url").toString("utf8")) as Record<string, object | undefined>;
		return claims["https://api.openai.com/auth"] ?? {};
	} catch {
		return {};
	}
}

/** The token's ChatGPT account, when it is fit for a header. */
function payer(access: unknown): string | null {
	const id = chatgptAccountId(String(access));
	return id && /^[\w-]{1,200}$/.test(id) ? id : null;
}

function standing(root: string, accountId: string, now: number): Pick<HarnessImageGenAccount, "unusable" | "workspace"> {
	const auth = credentials(root, accountId);
	const credential = oauth(auth[CODEX_PROVIDER]);
	// `openai` signed in with ChatGPT gets a token for the OpenAI API alone: the image service is not its audience.
	if (!credential) return { unusable: oauth(auth[OPENAI_PROVIDER]) ? "other-sign-in" : "no-subscription" };
	const { chatgpt_plan_type: plan, chatgpt_account_is_fedramp: government } = claimsOf(credential.access);
	if (plan === "free") return { unusable: "free-plan" };
	// Its requests belong on another host, which dev3 has never tried.
	if (government === true) return { unusable: "government" };
	if (!payer(credential.access)) return { unusable: "other-sign-in" };
	if (endsBefore(credential, now) && !credential.refresh) return { unusable: "signed-out" };
	// Any plan dev3 does not know is a workspace's: its owner may be billed.
	return chatgptTeam(plan)?.kind === "team" ? { workspace: true } : {};
}

export function imageGenAccounts(root: string, now = Date.now()): HarnessImageGenAccount[] {
	return listHarnessAccounts(root).accounts.map((account) => ({ id: account.id, label: account.label, ...(account.named ? { named: account.named } : {}), signIns: account.signIns, ...standing(root, account.id, now) }));
}

/** The account's sign-in as stored, or null when it cannot generate or has run out. Never an API key. */
export function imageGenSignIn(root: string, accountId: string, now = Date.now()): ImageGenSignIn | null {
	if (standing(root, accountId, now).unusable) return null;
	const credential = credentials(root, accountId)[CODEX_PROVIDER] as Credential;
	const chatgptId = payer(credential.access);
	return chatgptId && !endsBefore(credential, now) ? { token: credential.access as string, accountId: chatgptId } : null;
}

/** The sign-in to send with, renewed first when it is about to run out. `renew` is the account worker's: only pi writes auth.json. */
export async function freshImageGenSignIn(root: string, accountId: string, renew: () => Promise<unknown>, now = Date.now()): Promise<ImageGenSignIn | null> {
	const credential = oauth(credentials(root, accountId)[CODEX_PROVIDER]);
	if (credential && endsBefore(credential, now + EXPIRY_MARGIN_MS)) await renew().catch(() => undefined);
	return imageGenSignIn(root, accountId, now);
}
