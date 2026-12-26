/**
 * The email of a Claude sign-in, whose opaque token names none: looked up from the provider's profile
 * and kept in dev3's own file. Fake tokens and a fake fetch only.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fillProfiles } from "../account-profile";
import { createHarnessAccountDir, harnessAccountDir, readHarnessSignIns, registerHarnessAccount } from "../accounts";
import { forgetProfiles, readProfiles, watchIdTokens } from "../profile-store";

let tmp = "";
let root = "";

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "dev3-harness-profile-"));
	root = join(tmp, "harness-accounts");
});

afterEach(() => {
	rmSync(tmp, { recursive: true, force: true });
});

function account(auth: Record<string, unknown>): { id: string; dir: string } {
	const id = createHarnessAccountDir(root);
	const dir = harnessAccountDir(root, id);
	writeFileSync(join(dir, "auth.json"), JSON.stringify(auth));
	registerHarnessAccount(id, "Claude", root);
	return { id, dir };
}

function profileFetch(email: unknown, status = 200) {
	return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ account: { email } }), { status }));
}

const CLAUDE = { anthropic: { type: "oauth", access: "sk-ant-oat-fake", refresh: "r", expires: Date.now() + 3_600_000 } };

describe("profile emails", () => {
	it("never sends an API key, nor a token to a provider it has no lookup for", async () => {
		const { id, dir } = account({ anthropic: { type: "api_key", key: "sk-fake" }, "github-copilot": { type: "oauth", access: "gho-fake" } });
		const fetchImpl = profileFetch("me@example.com");
		expect(await fillProfiles(id, dir, new Set(), fetchImpl as unknown as typeof fetch)).toBe(false);
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it("stores nothing from a lookup that ends after the sign-in changed (review 2838 point 2)", async () => {
		const { id, dir } = account(CLAUDE);
		let release: (response: Response) => void = () => {};
		const fetchImpl = vi.fn(() => new Promise<Response>((resolve) => (release = resolve)));
		const pending = fillProfiles(id, dir, new Set(), fetchImpl as unknown as typeof fetch);
		await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
		// Another person signs in to the same account while the old token's lookup is in flight.
		writeFileSync(join(dir, "auth.json"), JSON.stringify({ anthropic: { type: "oauth", access: "sk-ant-oat-other", refresh: "r", expires: Date.now() + 3_600_000 } }));
		forgetProfiles(dir);
		release(new Response(JSON.stringify({ account: { email: "previous@example.com" } })));
		expect(await pending).toBe(false);
		expect(readProfiles(dir)).toEqual({});
	});

	describe("the team behind a Claude sign-in", () => {
		const answer = (organization: unknown) => vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ account: { email: "me@acme.test" }, organization })));

		it("writes a file an older dev3 still reads the emails from", async () => {
			const { id, dir } = account(CLAUDE);
			await fillProfiles(id, dir, new Set(), answer({ name: "Acme", organization_type: "claude_team" }) as unknown as typeof fetch);
			expect(JSON.parse(readFileSync(join(dir, "dev3-profile.json"), "utf8")).emails).toEqual({ anthropic: "me@acme.test" });
		});
	});

	it("names a Sign in with ChatGPT account from its own token answers, and never by another person's", async () => {
		const jwt = (claims: Record<string, unknown>) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
		const token = (sub: string, n = 0) => jwt({ sub, n });
		const { id, dir } = account({ openai: { type: "oauth", access: token("mine") } });
		const signedIn = (access: string) => writeFileSync(join(dir, "auth.json"), JSON.stringify({ openai: { type: "oauth", access } }));
		const shown = () => readHarnessSignIns(root, id)[0];
		let answer: Record<string, unknown> = {};
		const real = globalThis.fetch;
		globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(answer))) as unknown as typeof fetch;
		try {
			watchIdTokens(dir);
			const ask = async (next: Record<string, unknown>, grant = "refresh_token", url = "https://auth.openai.com/api/accounts/oauth/token") => {
				answer = next;
				// pi reads the same answer after dev3 did.
				expect(await (await fetch(url, { method: "POST", body: new URLSearchParams({ grant_type: grant }) })).json()).toEqual(next);
			};
			await ask({ access_token: token("mine"), id_token: jwt({ sub: "mine", email: "elsewhere@example.com" }) }, "refresh_token", "https://example.com/token");
			await ask({ access_token: token("mine"), id_token: jwt({ sub: "other", email: "other@example.com" }) });
			expect(shown()).toEqual({ provider: "openai", type: "oauth", signInAgain: true });

			await ask({ access_token: token("mine", 1), id_token: jwt({ sub: "mine", email: "mine@example.com" }) });
			await ask({ access_token: token("mine", 2) });
			signedIn(token("mine", 2));
			forgetProfiles(dir);
			expect(shown()).toEqual({ provider: "openai", type: "oauth", email: "mine@example.com" });

			signedIn(token("other"));
			expect(shown()).toEqual({ provider: "openai", type: "oauth", signInAgain: true });
			// Asked, and OpenAI named nobody: another sign-in would not help.
			await ask({ access_token: token("other"), id_token: jwt({ sub: "other" }) }, "authorization_code");
			forgetProfiles(dir);
			expect(shown()).toEqual({ provider: "openai", type: "oauth" });
		} finally {
			globalThis.fetch = real;
		}
	});
});
