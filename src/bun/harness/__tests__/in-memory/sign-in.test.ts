import { describe, expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";

const output = scenariosInMemory(["sign-in"]);

describe("dev3 harness sign-in (H4d)", () => {
	interface SignIn {
		providers: { id: string; oauth: boolean; apiKey: boolean; subscription: boolean }[];
		keyPromptType: string;
		apiKeyPhase: string;
		storedKey: boolean;
		authProviders: string[];
		oauthUrlHost: string;
		declinedPhase: string;
		accountsChanged: number;
		abandonedDirLeft: boolean;
		callbackPort: number;
		callbackBoundWhileRunning: boolean;
		callbackFreedOnClose: boolean;
		registered: number;
		signInsAfterSignOut: unknown;
		rootEntries: string[];
		homeEntries: string[];
		agentDirEntries: string[];
	}

	it("offers the bundled runtime's own sign-ins: subscriptions for Claude, ChatGPT and Copilot, Gemini by key", () => {
		const { providers } = output<SignIn>("sign-in");
		const byId = new Map(providers.map((p) => [p.id, p]));
		for (const id of ["anthropic", "openai-codex", "github-copilot"]) expect(byId.get(id), id).toMatchObject({ oauth: true, subscription: true });
		expect(byId.get("google")).toMatchObject({ oauth: false, apiKey: true });
		expect(providers[0].id).toBe("anthropic");
	});

	it("stores an API key in the new account's own auth.json and registers the account only then", () => {
		const result = output<SignIn>("sign-in");
		expect(result.keyPromptType).toBe("secret");
		expect(result.apiKeyPhase).toBe("succeeded");
		expect(result.storedKey).toBe(true);
		expect(result.authProviders).toEqual(["anthropic"]);
		expect(result.registered).toBe(1);
		expect(result.accountsChanged).toBe(1);
	});

	it("relays an OAuth flow's link and code prompt, and a declined prompt ends it without signing in", () => {
		const result = output<SignIn>("sign-in");
		expect(result.oauthUrlHost).toMatch(/claude\.(ai|com)$/);
		expect(result.declinedPhase).toBe("choose");
	});

	it("discards a new account that never signed in, and signs a provider out", () => {
		const result = output<SignIn>("sign-in");
		expect(result.abandonedDirLeft).toBe(false);
		expect(result.signInsAfterSignOut).toEqual([]);
		expect(result.rootEntries.filter((e) => e !== "device-id" && e !== "accounts.json")).toHaveLength(1);
	});

	it("closing a session mid-sign-in frees the flow's local callback port", () => {
		const result = output<SignIn>("sign-in");
		expect(result.callbackPort).toBeGreaterThan(0);
		expect(result.callbackBoundWhileRunning).toBe(true);
		expect(result.callbackFreedOnClose).toBe(true);
	});

	it("touches nothing outside its own root: no ~/.pi, no terminal-agent accounts, no other agent dir", () => {
		const result = output<SignIn>("sign-in");
		expect(result.homeEntries).toEqual([]);
		expect(result.agentDirEntries).toEqual(["auth.json", "models.json"]);
		expect(result.rootEntries).not.toContain("pi-accounts.json");
	});
});
