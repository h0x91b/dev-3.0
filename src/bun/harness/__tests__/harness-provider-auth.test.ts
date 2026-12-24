import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { providerAuthState, renewSignIn } from "../provider-auth";
import { MAX_RENEWALS, RENEWALS_FILE, renewalsOf } from "../renewal-lineage";

let agentDir = "";
beforeEach(() => {
	agentDir = mkdtempSync(join(tmpdir(), "dev3-provider-auth-"));
});
afterEach(() => rmSync(agentDir, { recursive: true, force: true }));

/** Each call is a worker of its own: only the file connects them. */
const noteRenewal = (dir: string, before: string, after: string) => renewalsOf(dir).note(before, after);
const renewedTo = (dir: string, before: string, after: string) => renewalsOf(dir).led(before, after);

interface Credential { type: "oauth"; access: string; refresh: string; expires: number }

/** One account's stored sign-in; `renew` is a chat in a worker of its own, rejected with `access`. */
function account(access: string) {
	let stored: Credential = { type: "oauth", access, refresh: "refresh-1", expires: Date.now() + 9e8 };
	let renewals = 0;
	/** What a reader of the new token would find noted at the moment it is stored. */
	let notedWhenStored: boolean | null = null;
	const oauth = {
		next: "new-token",
		async refresh() {
			renewals += 1;
			return { ...stored, access: this.next, refresh: "refresh-2" };
		},
	};
	const runtime = { credentials: { read: async () => stored }, getProvider: () => ({ auth: { oauth } }) };
	const pi = {
		refreshStoredOAuthCredential: async (_store: unknown, _provider: string, flow: typeof oauth, needsRefresh: (current: Credential) => boolean) => {
			if (!needsRefresh(stored)) return stored;
			const before = stored.access;
			const next = await (flow.refresh as (current: Credential) => Promise<Credential>)(stored);
			notedWhenStored = renewedTo(agentDir, before, next.access);
			stored = next;
			return stored;
		},
	};
	const inWorker = () => {
		const state = providerAuthState(agentDir);
		return (rejected: string) => renewSignIn(pi as never, runtime as never, state, "anthropic", rejected, new AbortController().signal);
	};
	return {
		inWorker,
		renew: (rejected: string) => inWorker()(rejected),
		signInAs: (token: string) => void (stored = { ...stored, access: token }),
		renewals: () => renewals,
		notedWhenStored: () => notedWhenStored,
	};
}

describe("renewing a sign-in from several workers", () => {
	it("takes a token another worker renewed as the same sign-in, without renewing again", async () => {
		const world = account("old-token");
		expect(await world.renew("old-token")).toMatchObject({ ok: true, by: "refresh" });
		expect(await world.renew("old-token")).toMatchObject({ ok: true, by: "store", credential: { access: "new-token" } });
		expect(world.renewals()).toBe(1);
	});

	it("notes the renewal before the new token can be seen", async () => {
		const world = account("old-token");
		await world.renew("old-token");
		expect(world.notedWhenStored()).toBe(true);
	});

	it("still stops when the stored token came from another sign-in", async () => {
		const world = account("old-token");
		await world.renew("old-token");
		world.signInAs("somebody-else");
		expect(await world.renew("old-token")).toEqual({ ok: false, why: "changed" });
	});
});

describe("without a usable record", () => {
	it.each<[string, () => void]>([
		["missing", () => rmSync(join(agentDir, RENEWALS_FILE))],
		["damaged", () => writeFileSync(join(agentDir, RENEWALS_FILE), "{")],
	])("a %s one stops the late chat as before, and the renewed sign-in keeps working", async (_kind, spoil) => {
		const world = account("old-token");
		await world.renew("old-token");
		spoil();
		expect(await world.renew("old-token")).toEqual({ ok: false, why: "changed" });
		expect(world.renewals()).toBe(1);
	});

	it("one that cannot be written still serves every chat of the worker that renewed", async () => {
		mkdirSync(join(agentDir, RENEWALS_FILE));
		const world = account("old-token");
		const renew = world.inWorker();
		expect(await renew("old-token")).toMatchObject({ ok: true, by: "refresh", credential: { access: "new-token" } });
		expect(await renew("old-token")).toMatchObject({ ok: true, by: "store" });
		expect(await world.renew("old-token")).toEqual({ ok: false, why: "changed" });
		expect(readdirSync(agentDir)).toEqual([RENEWALS_FILE]);
	});
});

describe("the renewal notes", () => {
	it("follow a chain of renewals forward only", () => {
		noteRenewal(agentDir, "a", "b");
		noteRenewal(agentDir, "b", "c");
		expect([renewedTo(agentDir, "a", "c"), renewedTo(agentDir, "c", "a"), renewedTo(agentDir, "a", "d")]).toEqual([true, false, false]);
	});

	it("hold no token, are private to the user and leave no temp file", () => {
		noteRenewal(agentDir, "secret-before", "secret-after");
		expect(readFileSync(join(agentDir, RENEWALS_FILE), "utf8")).not.toMatch(/secret/);
		if (process.platform !== "win32") expect(statSync(join(agentDir, RENEWALS_FILE)).mode & 0o777).toBe(0o600);
		expect(readdirSync(agentDir)).toEqual([RENEWALS_FILE]);
	});

	it("keep the newest pairs only", () => {
		for (let i = 0; i <= MAX_RENEWALS; i++) noteRenewal(agentDir, `t${i}`, `t${i + 1}`);
		expect(renewedTo(agentDir, "t0", "t1")).toBe(false);
		expect(renewedTo(agentDir, "t1", `t${MAX_RENEWALS + 1}`)).toBe(true);
	});

	it.each(["not json", "null", '{"renewals":[["a"],[1,2],null]}'])("read a damaged file (%s) as no renewal, and note over it", (text) => {
		writeFileSync(join(agentDir, RENEWALS_FILE), text);
		expect(renewedTo(agentDir, "a", "b")).toBe(false);
		noteRenewal(agentDir, "a", "b");
		expect(renewedTo(agentDir, "a", "b")).toBe(true);
	});

	it("never fail the renewal when the folder cannot be written", () => {
		expect(() => noteRenewal(join(agentDir, "gone"), "a", "b")).not.toThrow();
		chmodSync(agentDir, 0o000);
		try {
			expect(() => noteRenewal(agentDir, "a", "b")).not.toThrow();
		} finally {
			chmodSync(agentDir, 0o700);
		}
	});
});
