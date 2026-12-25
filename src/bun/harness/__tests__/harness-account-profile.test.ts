/**
 * The email of a Claude sign-in, whose opaque token names none: looked up from the provider's profile
 * and kept in dev3's own file. Fake tokens and a fake fetch only.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fillProfiles, forgetProfiles, readProfiles } from "../account-profile";
import { createHarnessAccountDir, harnessAccountDir, registerHarnessAccount } from "../accounts";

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
});
