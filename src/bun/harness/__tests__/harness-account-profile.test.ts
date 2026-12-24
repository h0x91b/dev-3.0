/**
 * The email of a Claude sign-in, whose opaque token names none: looked up from the provider's profile
 * and kept in dev3's own file. Fake tokens and a fake fetch only.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fillProfiles, forgetProfiles, readProfiles } from "../account-profile";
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
		expect(await fillProfiles(id, dir, new Set(), fetchImpl as unknown as typeof fetch)).toBe(true);
		const [url, init] = fetchImpl.mock.calls[0];
		expect(url).toBe("https://api.anthropic.com/api/oauth/profile");
		expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer sk-ant-oat-fake");
		expect(listHarnessAccounts(root).accounts[0].signIns).toEqual([{ provider: "anthropic", type: "oauth", email: "me@example.com" }]);
		expect(harnessComposerAccounts(root).accounts[0].signIns[0].email).toBe("me@example.com");
	});

	it("tells two Claude accounts apart", async () => {
		const personal = account(CLAUDE);
		const work = account(CLAUDE);
		await fillProfiles(personal.id, personal.dir, new Set(), profileFetch("me@home.example") as unknown as typeof fetch);
		await fillProfiles(work.id, work.dir, new Set(), profileFetch("me@work.example") as unknown as typeof fetch);
		expect(harnessComposerAccounts(root).accounts.map((a) => a.signIns[0].email)).toEqual(["me@home.example", "me@work.example"]);
	});

	it("tries a failing lookup once per run and keeps nothing", async () => {
		const { id, dir } = account(CLAUDE);
		const attempted = new Set<string>();
		const fetchImpl = profileFetch(null, 401);
		expect(await fillProfiles(id, dir, attempted, fetchImpl as unknown as typeof fetch)).toBe(false);
		expect(await fillProfiles(id, dir, attempted, fetchImpl as unknown as typeof fetch)).toBe(false);
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		expect(readProfiles(dir)).toEqual({});
	});

	it("never sends an API key, nor a token to a provider it has no lookup for", async () => {
		const { id, dir } = account({ anthropic: { type: "api_key", key: "sk-fake" }, "github-copilot": { type: "oauth", access: "gho-fake" } });
		const fetchImpl = profileFetch("me@example.com");
		expect(await fillProfiles(id, dir, new Set(), fetchImpl as unknown as typeof fetch)).toBe(false);
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it("skips a sign-in whose email is already known, and forgets it for a new sign-in", async () => {
		const { id, dir } = account(CLAUDE);
		await fillProfiles(id, dir, new Set(), profileFetch("me@example.com") as unknown as typeof fetch);
		const again = profileFetch("other@example.com");
		await fillProfiles(id, dir, new Set(), again as unknown as typeof fetch);
		expect(again).not.toHaveBeenCalled();
		forgetProfiles(dir);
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
		expect(await fillProfiles(id, dir, attempted, fetchImpl as unknown as typeof fetch)).toBe(false);
		expect(await fillProfiles(id, dir, attempted, fetchImpl as unknown as typeof fetch)).toBe(false);
		expect(fetchImpl).not.toHaveBeenCalled();
		expect(readProfiles(dir)).toEqual({});
		// pi's refresh, on the account's next use, rewrites auth.json with a new token and expiry.
		writeFileSync(join(dir, "auth.json"), JSON.stringify({ anthropic: { type: "oauth", access: "sk-ant-oat-fresh", refresh: "r2", expires: Date.now() + 3_600_000 } }));
		expect(await fillProfiles(id, dir, attempted, fetchImpl as unknown as typeof fetch)).toBe(true);
		expect(readProfiles(dir)).toMatchObject({ anthropic: { email: "me@example.com", team: null, planLabel: null } });
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});

	it("tries a token that failed again once pi writes a new one (review 2838 point 1)", async () => {
		const { id, dir } = account(CLAUDE);
		const attempted = new Set<string>();
		await fillProfiles(id, dir, attempted, profileFetch(null, 401) as unknown as typeof fetch);
		writeFileSync(join(dir, "auth.json"), JSON.stringify({ anthropic: { type: "oauth", access: "sk-ant-oat-fresh", refresh: "r2", expires: Date.now() + 3_600_000 } }));
		const fetchImpl = profileFetch("me@example.com");
		expect(await fillProfiles(id, dir, attempted, fetchImpl as unknown as typeof fetch)).toBe(true);
		expect(fetchImpl).toHaveBeenCalledTimes(1);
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

	it("an email the token carries wins over a stored one", async () => {
		const { dir } = account({ other: { type: "oauth", access: "opaque", email: "token@example.com" } });
		writeFileSync(join(dir, "dev3-profile.json"), JSON.stringify({ emails: { other: "stored@example.com" } }));
		expect(listHarnessAccounts(root).accounts[0].signIns[0].email).toBe("token@example.com");
	});

	describe("the team behind a Claude sign-in", () => {
		const answer = (organization: unknown) => vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ account: { email: "me@acme.test" }, organization })));
		const teamFrom = async (organization: unknown) => {
			const { id, dir } = account(CLAUDE);
			await fillProfiles(id, dir, new Set(), answer(organization) as unknown as typeof fetch);
			return listHarnessAccounts(root).accounts.find((each) => each.id === id)!.signIns[0].team;
		};

		it("tells a personal plan from a team, and leaves it out when the answer does not say", async () => {
			expect(await teamFrom({ name: "Acme", organization_type: "claude_team" })).toEqual({ kind: "team", name: "Acme" });
			expect(await teamFrom({ name: "My things", organization_type: "claude_max" })).toEqual({ kind: "personal" });
			expect(await teamFrom({ name: "me@acme.test's Organization" })).toEqual({ kind: "personal" });
			expect(await teamFrom(undefined)).toBeUndefined();
		});

		it("asks once more about an account whose email alone was stored, and never again after the answer", async () => {
			const { id, dir } = account(CLAUDE);
			writeFileSync(join(dir, "dev3-profile.json"), JSON.stringify({ emails: { anthropic: "me@acme.test" } }));
			const fetchImpl = answer({ name: "Acme", organization_type: "claude_enterprise" });
			expect(await fillProfiles(id, dir, new Set(), fetchImpl as unknown as typeof fetch)).toBe(true);
			// A later run of the app starts with nothing attempted.
			expect(await fillProfiles(id, dir, new Set(), fetchImpl as unknown as typeof fetch)).toBe(false);
			expect(fetchImpl).toHaveBeenCalledTimes(1);
			expect(listHarnessAccounts(root).accounts[0].signIns).toEqual([{ provider: "anthropic", type: "oauth", email: "me@acme.test", team: { kind: "team", name: "Acme" } }]);
		});

		it("reads a person's plan, and never takes the organization's tier for a team seat's", async () => {
			const planFrom = async (organization: unknown) => {
				const { id, dir } = account(CLAUDE);
				await fillProfiles(id, dir, new Set(), answer(organization) as unknown as typeof fetch);
				return listHarnessAccounts(root).accounts.find((each) => each.id === id)!.signIns[0].planLabel;
			};
			expect(await planFrom({ organization_type: "claude_max", rate_limit_tier: "default_claude_max_5x" })).toBe("Max 5x");
			expect(await planFrom({ name: "me@acme.test's Organization", rate_limit_tier: "default_claude_max_20x" })).toBe("Max 20x");
			for (const organization_type of ["claude_team", "claude_enterprise", undefined]) expect(await planFrom({ name: "Acme", organization_type, rate_limit_tier: "default_claude_max_5x" })).toBeUndefined();
			expect(await planFrom({ rate_limit_tier: "default_claude_max_5x" })).toBeUndefined();
			expect(await planFrom({ organization_type: "claude_pro" })).toBe("Pro");
		});

		it("asks again a day later, as a plan changes under the same sign-in, and keeps what it knew when nobody answers", async () => {
			const { id, dir } = account(CLAUDE);
			const pro = answer({ organization_type: "claude_pro" });
			await fillProfiles(id, dir, new Set(), pro as unknown as typeof fetch);
			const file = join(dir, "dev3-profile.json");
			const stored = JSON.parse(readFileSync(file, "utf8"));
			writeFileSync(file, JSON.stringify({ ...stored, checked: { anthropic: Date.now() - 25 * 3_600_000 } }));
			await fillProfiles(id, dir, new Set(), profileFetch(null, 500) as unknown as typeof fetch);
			expect(listHarnessAccounts(root).accounts[0].signIns[0]).toMatchObject({ team: { kind: "personal" }, planLabel: "Pro" });
			await fillProfiles(id, dir, new Set(), answer({ organization_type: "claude_max", rate_limit_tier: "default_claude_max_20x" }) as unknown as typeof fetch);
			expect(listHarnessAccounts(root).accounts[0].signIns[0].planLabel).toBe("Max 20x");
		});

		it("keeps the stored email when that request fails, and does not repeat it in the same run", async () => {
			const { id, dir } = account(CLAUDE);
			writeFileSync(join(dir, "dev3-profile.json"), JSON.stringify({ emails: { anthropic: "me@acme.test" } }));
			const attempted = new Set<string>();
			const fetchImpl = profileFetch(null, 500);
			await fillProfiles(id, dir, attempted, fetchImpl as unknown as typeof fetch);
			await fillProfiles(id, dir, attempted, fetchImpl as unknown as typeof fetch);
			expect(fetchImpl).toHaveBeenCalledTimes(1);
			expect(readProfiles(dir)).toEqual({ anthropic: { email: "me@acme.test" } });
		});

		it("writes a file an older dev3 still reads the emails from", async () => {
			const { id, dir } = account(CLAUDE);
			await fillProfiles(id, dir, new Set(), answer({ name: "Acme", organization_type: "claude_team" }) as unknown as typeof fetch);
			expect(JSON.parse(readFileSync(join(dir, "dev3-profile.json"), "utf8")).emails).toEqual({ anthropic: "me@acme.test" });
		});
	});
});
