/**
 * The email of a Claude sign-in, whose opaque token names none: looked up from the provider's profile
 * and kept in dev3's own file. Fake tokens and a fake fetch only.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fillProfileEmails, forgetProfileEmails, readProfileEmails } from "../account-profile";
import { createHarnessAccountDir, harnessAccountDir, harnessComposerAccounts, listHarnessAccounts, registerHarnessAccount } from "../accounts";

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
	it("looks up a Claude sign-in's email with its own token, and every account view shows it", async () => {
		const { id, dir } = account(CLAUDE);
		const fetchImpl = profileFetch("me@example.com");
		expect(await fillProfileEmails(id, dir, new Set(), fetchImpl as unknown as typeof fetch)).toBe(true);
		const [url, init] = fetchImpl.mock.calls[0];
		expect(url).toBe("https://api.anthropic.com/api/oauth/profile");
		expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer sk-ant-oat-fake");
		expect(listHarnessAccounts(root).accounts[0].signIns).toEqual([{ provider: "anthropic", type: "oauth", email: "me@example.com" }]);
		expect(harnessComposerAccounts(root).accounts[0].email).toBe("me@example.com");
	});

	it("tells two Claude accounts apart", async () => {
		const personal = account(CLAUDE);
		const work = account(CLAUDE);
		await fillProfileEmails(personal.id, personal.dir, new Set(), profileFetch("me@home.example") as unknown as typeof fetch);
		await fillProfileEmails(work.id, work.dir, new Set(), profileFetch("me@work.example") as unknown as typeof fetch);
		expect(harnessComposerAccounts(root).accounts.map((a) => a.email)).toEqual(["me@home.example", "me@work.example"]);
	});

	it("tries a failing lookup once per run and keeps nothing", async () => {
		const { id, dir } = account(CLAUDE);
		const attempted = new Set<string>();
		const fetchImpl = profileFetch(null, 401);
		expect(await fillProfileEmails(id, dir, attempted, fetchImpl as unknown as typeof fetch)).toBe(false);
		expect(await fillProfileEmails(id, dir, attempted, fetchImpl as unknown as typeof fetch)).toBe(false);
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		expect(readProfileEmails(dir)).toEqual({});
	});

	it("never sends an API key, nor a token to a provider it has no lookup for", async () => {
		const { id, dir } = account({ anthropic: { type: "api_key", key: "sk-fake" }, "github-copilot": { type: "oauth", access: "gho-fake" } });
		const fetchImpl = profileFetch("me@example.com");
		expect(await fillProfileEmails(id, dir, new Set(), fetchImpl as unknown as typeof fetch)).toBe(false);
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it("skips a sign-in whose email is already known, and forgets it for a new sign-in", async () => {
		const { id, dir } = account(CLAUDE);
		await fillProfileEmails(id, dir, new Set(), profileFetch("me@example.com") as unknown as typeof fetch);
		const again = profileFetch("other@example.com");
		await fillProfileEmails(id, dir, new Set(), again as unknown as typeof fetch);
		expect(again).not.toHaveBeenCalled();
		forgetProfileEmails(dir);
		expect(listHarnessAccounts(root).accounts[0].signIns).toEqual([{ provider: "anthropic", type: "oauth" }]);
	});

	it("looks the email up again once pi refreshes an expired token (review 2838 point 1)", async () => {
		const { id, dir } = account({ anthropic: { type: "oauth", access: "sk-ant-oat-expired", refresh: "r1", expires: Date.now() - 60_000 } });
		const attempted = new Set<string>();
		const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) =>
			(init?.headers as Record<string, string>).Authorization === "Bearer sk-ant-oat-fresh"
				? new Response(JSON.stringify({ account: { email: "me@example.com" } }))
				: new Response("{}", { status: 401 }),
		);
		// An idle account starts the app with an expired token: no request, and it stays retryable.
		expect(await fillProfileEmails(id, dir, attempted, fetchImpl as unknown as typeof fetch)).toBe(false);
		expect(await fillProfileEmails(id, dir, attempted, fetchImpl as unknown as typeof fetch)).toBe(false);
		expect(fetchImpl).not.toHaveBeenCalled();
		expect(readProfileEmails(dir)).toEqual({});
		// pi's refresh, on the account's next use, rewrites auth.json with a new token and expiry.
		writeFileSync(join(dir, "auth.json"), JSON.stringify({ anthropic: { type: "oauth", access: "sk-ant-oat-fresh", refresh: "r2", expires: Date.now() + 3_600_000 } }));
		expect(await fillProfileEmails(id, dir, attempted, fetchImpl as unknown as typeof fetch)).toBe(true);
		expect(readProfileEmails(dir)).toEqual({ anthropic: "me@example.com" });
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});

	it("tries a token that failed again once pi writes a new one (review 2838 point 1)", async () => {
		const { id, dir } = account(CLAUDE);
		const attempted = new Set<string>();
		await fillProfileEmails(id, dir, attempted, profileFetch(null, 401) as unknown as typeof fetch);
		writeFileSync(join(dir, "auth.json"), JSON.stringify({ anthropic: { type: "oauth", access: "sk-ant-oat-fresh", refresh: "r2", expires: Date.now() + 3_600_000 } }));
		const fetchImpl = profileFetch("me@example.com");
		expect(await fillProfileEmails(id, dir, attempted, fetchImpl as unknown as typeof fetch)).toBe(true);
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});

	it("stores nothing from a lookup that ends after the sign-in changed (review 2838 point 2)", async () => {
		const { id, dir } = account(CLAUDE);
		let release: (response: Response) => void = () => {};
		const fetchImpl = vi.fn(() => new Promise<Response>((resolve) => (release = resolve)));
		const pending = fillProfileEmails(id, dir, new Set(), fetchImpl as unknown as typeof fetch);
		await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
		// Another person signs in to the same account while the old token's lookup is in flight.
		writeFileSync(join(dir, "auth.json"), JSON.stringify({ anthropic: { type: "oauth", access: "sk-ant-oat-other", refresh: "r", expires: Date.now() + 3_600_000 } }));
		forgetProfileEmails(dir);
		release(new Response(JSON.stringify({ account: { email: "previous@example.com" } })));
		expect(await pending).toBe(false);
		expect(readProfileEmails(dir)).toEqual({});
	});

	it("an email the token carries wins over a stored one", async () => {
		const { dir } = account({ other: { type: "oauth", access: "opaque", email: "token@example.com" } });
		writeFileSync(join(dir, "dev3-profile.json"), JSON.stringify({ emails: { other: "stored@example.com" } }));
		expect(listHarnessAccounts(root).accounts[0].signIns[0].email).toBe("token@example.com");
	});
});
