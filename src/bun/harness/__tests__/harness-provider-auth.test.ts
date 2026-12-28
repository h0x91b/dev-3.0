import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { guardProviderAuth, providerAuthState, renewSignIn } from "../provider-auth";
import { RENEWALS_FILE, renewalsOf } from "../renewal-lineage";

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

	it("still stops when the stored token came from another sign-in", async () => {
		const world = account("old-token");
		await world.renew("old-token");
		world.signInAs("somebody-else");
		expect(await world.renew("old-token")).toEqual({ ok: false, why: "changed" });
	});
});

it("asks to sign in to AWS again when its SSO session ended, which the AWS client says without a status", async () => {
	const errorMessage = "The SSO session token associated with profile=work was not found or is invalid. To refresh this SSO session run 'aws sso login' with the corresponding profile.";
	const runtime = {
		credentials: { read: async () => undefined },
		streamSimple: async function* () { yield { type: "error", reason: "error", error: { stopReason: "error", errorMessage } }; } as unknown,
	};
	let end = () => {};
	const ended = new Promise<void>((resolve) => (end = resolve));
	const pi = { isVirtualModel: () => false, createAssistantMessageEventStream: () => ({ push: () => {}, end }) };
	const { last } = guardProviderAuth(pi as never, runtime as never, providerAuthState(agentDir));
	(runtime.streamSimple as (model: object, context: object) => void)({ provider: "amazon-bedrock", api: "bedrock-converse-stream", id: "m" }, {});
	await ended;
	expect(last()).toMatchObject({ kind: "sign-in", provider: "amazon-bedrock" });
});

describe("the renewal notes", () => {
	it("hold no token, are private to the user and leave no temp file", () => {
		noteRenewal(agentDir, "secret-before", "secret-after");
		expect(readFileSync(join(agentDir, RENEWALS_FILE), "utf8")).not.toMatch(/secret/);
		if (process.platform !== "win32") expect(statSync(join(agentDir, RENEWALS_FILE)).mode & 0o777).toBe(0o600);
		expect(readdirSync(agentDir)).toEqual([RENEWALS_FILE]);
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

describe("an AWS session that ended", () => {
	/** What one Bedrock request that fails with `errorMessage` is noted as. */
	const failureFor = async (errorMessage: string) => {
		const message = { role: "assistant", content: [], stopReason: "error", errorMessage };
		const ended = Promise.withResolvers<void>();
		const runtime = {
			credentials: { read: async () => undefined },
			streamSimple: () => (async function* () { yield { type: "error", reason: "error", error: message }; })(),
		};
		const pi = { isVirtualModel: () => false, createAssistantMessageEventStream: () => ({ push: () => {}, end: () => ended.resolve() }) };
		const guard = guardProviderAuth(pi as never, runtime as never, providerAuthState(agentDir));
		runtime.streamSimple.call(runtime, ...([{ provider: "amazon-bedrock", api: "bedrock-converse-stream", id: "m" }, {}, {}] as unknown as []));
		await ended.promise;
		return guard.last();
	};

	// The first four are the AWS SDK's own, from profiles with an expired, missing or closed session.
	it.each([
		"The SSO session associated with this profile has expired. To refresh this SSO session run aws sso login with the corresponding profile.",
		"The SSO session token associated with profile=x was not found or is invalid. To refresh this SSO session run 'aws sso login' with the corresponding profile.",
		"Value not present for 'clientId' in SSO Token. Cannot refresh. To refresh this SSO session run 'aws sso login' with the corresponding profile.",
		"Session token not found or invalid",
	])("is told from other failures: %s", async (text) => expect(await failureFor(text)).toMatchObject({ kind: "sign-in", session: "aws-sso", phase: "before-reply" }));

	it("is not what a denied model or a profile without credentials is", async () => {
		expect(await failureFor("Could not load credentials from any providers")).toBeUndefined();
		expect(await failureFor("AccessDeniedException: explicit deny in a service control policy")).not.toMatchObject({ session: "aws-sso" });
	});
});
