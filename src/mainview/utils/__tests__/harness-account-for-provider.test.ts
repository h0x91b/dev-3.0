import { describe, expect, it } from "vitest";
import { harnessAccountForProvider } from "../../../shared/harness-accounts";

const bedrock = { id: "bedrock", signIns: [{ provider: "amazon-bedrock", type: "api_key" as const }] };
const max = { id: "max", signIns: [{ provider: "anthropic", type: "oauth" as const }] };
const pro = { id: "pro", signIns: [{ provider: "openai-codex", type: "oauth" as const }, { provider: "anthropic", type: "oauth" as const }] };
const apiKey = { id: "api-key", signIns: [{ provider: "anthropic", type: "api_key" as const }] };
const empty = { id: "empty", signIns: [] };

describe("harnessAccountForProvider", () => {
	it("prefers the default account when it serves the provider", () => {
		expect(harnessAccountForProvider({ accounts: [bedrock, max, pro], defaultId: "pro" }, "anthropic", "bedrock")).toBe(pro);
	});

	it("takes the first serving account when the default does not serve the provider", () => {
		expect(harnessAccountForProvider({ accounts: [bedrock, empty, max, pro], defaultId: "bedrock" }, "anthropic", "bedrock")).toBe(max);
	});

	it("prefers a subscription sign-in over an earlier API-key one, so a favorite does not move a launch to per-token billing", () => {
		expect(harnessAccountForProvider({ accounts: [bedrock, apiKey, max], defaultId: "bedrock" }, "anthropic", "bedrock")).toBe(max);
	});

	it("takes an API-key account when no subscription serves the provider", () => {
		expect(harnessAccountForProvider({ accounts: [bedrock, apiKey], defaultId: null }, "anthropic", "bedrock")).toBe(apiKey);
	});

	it("keeps the default even when it signs in with an API key", () => {
		expect(harnessAccountForProvider({ accounts: [max, apiKey], defaultId: "api-key" }, "anthropic", "bedrock")).toBe(apiKey);
	});

	it("never returns the current account, even as the default", () => {
		expect(harnessAccountForProvider({ accounts: [max, pro], defaultId: "max" }, "anthropic", "max")).toBe(pro);
		expect(harnessAccountForProvider({ accounts: [max], defaultId: "max" }, "anthropic", "max")).toBeNull();
	});

	it("never matches a provider by a look-alike: a Bedrock sign-in does not serve anthropic", () => {
		expect(harnessAccountForProvider({ accounts: [bedrock, empty], defaultId: null }, "anthropic")).toBeNull();
	});

	it("is null before the accounts are read", () => {
		expect(harnessAccountForProvider(null, "anthropic")).toBeNull();
	});
});
