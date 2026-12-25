import { describe, expect, it } from "vitest";
import { parsePiAuthLogins, parseClaudeIdentity, parseCodexIdentity } from "../../shared/agent-accounts";

function makeJwt(payload: Record<string, unknown>): string {
	const b64url = (obj: unknown) =>
		Buffer.from(JSON.stringify(obj)).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
	return `${b64url({ alg: "RS256" })}.${b64url(payload)}.signature`;
}

describe("parseClaudeIdentity", () => {
	it("parses oauthAccount fields", () => {
		const identity = parseClaudeIdentity({
			oauthAccount: {
				emailAddress: "dev@example.com",
				organizationName: "Acme",
				userRateLimitTier: "default_claude_max_5x",
				accountUuid: "uuid-1",
				organizationUuid: "org-uuid-1",
			},
		});
		expect(identity).toEqual({
			email: "dev@example.com",
			organization: "Acme",
			plan: "default_claude_max_5x",
			planLabel: "Max 5x",
			accountId: "uuid-1",
			organizationId: "org-uuid-1",
		});
	});
});

describe("parseCodexIdentity", () => {
	it("parses tokens + id_token claims", () => {
		const identity = parseCodexIdentity({
			auth_mode: "ChatGPT",
			tokens: {
				id_token: makeJwt({
					email: "codex@example.com",
					"https://api.openai.com/auth": {
						chatgpt_plan_type: "plus",
						chatgpt_account_id: "acc-1",
						chatgpt_user_id: "user-1",
						organizations: [{ id: "org-1", title: "Acme Org" }],
					},
				}),
				account_id: "acc-1",
			},
			last_refresh: "2026-07-01T00:00:00Z",
		});
		expect(identity).toEqual({
			email: "codex@example.com",
			organization: null,
			plan: "plus",
			planLabel: "Plus",
			accountId: "acc-1",
			userId: "user-1",
		});
	});
});

describe("parsePiAuthLogins", () => {
	it("lists providers with a credential type and drops every secret value", () => {
		const logins = parsePiAuthLogins({
			anthropic: { type: "oauth", access: "a", refresh: "r", expires: 1 },
			openrouter: { type: "api_key", key: "!security find-generic-password -ws openrouter" },
			weird: { type: "something-else" },
			broken: "not an object",
		});
		expect(logins).toEqual([
			{ provider: "anthropic", identityKey: null, orgName: null, authType: "oauth" },
			{ provider: "openrouter", identityKey: null, orgName: null, authType: "api_key" },
		]);
		expect(JSON.stringify(logins)).not.toContain("security");
	});
});
