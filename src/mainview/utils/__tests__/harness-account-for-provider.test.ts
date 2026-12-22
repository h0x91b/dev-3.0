import { describe, expect, it } from "vitest";
import { harnessAccountForProvider } from "../../../shared/harness-accounts";

const bedrock = { id: "bedrock", signIns: [{ provider: "amazon-bedrock" }] };
const max = { id: "max", signIns: [{ provider: "anthropic" }] };
const pro = { id: "pro", signIns: [{ provider: "openai-codex" }, { provider: "anthropic" }] };
const empty = { id: "empty", signIns: [] };

describe("harnessAccountForProvider", () => {
	it("prefers the default account when it serves the provider", () => {
		expect(harnessAccountForProvider({ accounts: [bedrock, max, pro], defaultId: "pro" }, "anthropic", "bedrock")).toBe(pro);
	});

	it("takes the first serving account when the default does not serve the provider", () => {
		expect(harnessAccountForProvider({ accounts: [bedrock, empty, max, pro], defaultId: "bedrock" }, "anthropic", "bedrock")).toBe(max);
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
