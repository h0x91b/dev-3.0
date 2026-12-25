import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { type AccountLabelWords, accountLabel, accountLabelText, isAutomaticAccountName, type NamedAccount } from "../../shared/harness-account-label";
import { chatgptTeam, harnessProviderName, type HarnessSignIn, parseHarnessSignIns } from "../../shared/harness-accounts";

const words: AccountLabelWords = { apiKey: (p) => `${p} API key`, awsProfile: (p) => `AWS profile ${p}`, personal: "Personal", team: (n) => `${n} (team)`, unnamedTeam: "Team workspace", unknown: "no email or team known", ownName: (n) => `“${n}”` };
const text = (account: NamedAccount, provider?: string) => accountLabelText(words, account, provider);

const chatgpt: HarnessSignIn = { provider: "openai", type: "oauth", email: "gpt@home.test", team: { kind: "personal" } };
const claude: HarnessSignIn = { provider: "anthropic", type: "oauth", email: "me@acme.test", team: { kind: "team", name: "Acme" } };

describe("accountLabel", () => {
	it("names the sign-in that serves the model, never the automatic name of the account's first one", () => {
		const both = { label: "ChatGPT", signIns: [chatgpt, claude] };
		expect(text(both, "anthropic")).toBe("Claude · me@acme.test · Acme (team)");
		expect(text(both, "openai")).toBe("ChatGPT (OpenAI) · gpt@home.test · Personal");
		// ChatGPT's two keys serve the same models.
		expect(text(both, "openai-codex")).toBe("ChatGPT (OpenAI) · gpt@home.test · Personal");
		expect(text(both)).toBe("ChatGPT (OpenAI) · gpt@home.test · Personal + Claude · me@acme.test · Acme (team)");
	});

	it("tells one person's own plan and team apart", () => {
		const home = { ...claude, team: { kind: "personal" as const } };
		expect(text({ label: "Claude", signIns: [home] }, "anthropic")).toBe("Claude · me@acme.test · Personal");
		expect(text({ label: "Claude", signIns: [claude] }, "anthropic")).toBe("Claude · me@acme.test · Acme (team)");
	});

	it("keeps a typed name beside the facts, also one that reads like an automatic name", () => {
		expect(text({ label: "Work", signIns: [claude] }, "anthropic")).toBe("Claude · me@acme.test · Acme (team) · “Work”");
		expect(text({ label: "ChatGPT", named: "user", signIns: [claude] }, "anthropic")).toBe("Claude · me@acme.test · Acme (team) · “ChatGPT”");
		expect(text({ label: "Anything", named: "auto", signIns: [claude] }, "anthropic")).toBe("Claude · me@acme.test · Acme (team)");
		expect(text({ label: "me@acme.test", signIns: [claude] }, "anthropic")).toBe("Claude · me@acme.test · Acme (team)");
	});

	it("says that nothing is known of the owner instead of a bare provider word", () => {
		expect(text({ label: "Claude", signIns: [{ provider: "anthropic", type: "oauth" }] }, "anthropic")).toBe("Claude · no email or team known");
		expect(text({ label: "Anthropic API key", signIns: [{ provider: "anthropic", type: "api_key" }] }, "anthropic")).toBe("Claude API key · no email or team known");
		// Signed out since: the automatic name says nothing about the model's provider.
		expect(text({ label: "ChatGPT", signIns: [] }, "anthropic")).toBe("Claude · no email or team known");
		expect(text({ label: "ChatGPT", signIns: [] })).toBe("ChatGPT");
		expect(text({ label: "me@acme.test" }, "anthropic")).toBe("Claude · “me@acme.test”");
	});

	it("marks every email, team, AWS profile and typed name as private, and nothing else", () => {
		const parts = (signIns: HarnessSignIn[]) => accountLabel(words, { label: "Claude", signIns }).signIns.flat();
		expect(parts([claude]).filter((part) => part.private).map((part) => part.text)).toEqual(["me@acme.test", "Acme (team)"]);
		expect(parts([chatgpt]).filter((part) => !part.private).map((part) => part.text)).toEqual(["ChatGPT (OpenAI)", "Personal"]);
		expect(parts([{ provider: "amazon-bedrock", type: "api_key", awsProfile: "acme-prod" }])).toEqual([{ text: "Amazon Bedrock" }, { text: "AWS profile acme-prod", private: true }]);
	});

	it("knows every name pi's providers give an account, and calls each provider by a name", () => {
		// In a process of its own: pi's modules do not load in the test runner's sandbox.
		const script = `import { builtinProviders } from "@earendil-works/pi-ai/providers/all"; console.log(JSON.stringify(builtinProviders().map(({ id, auth }) => ({ id, key: auth?.apiKey?.name }))))`;
		const providers = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" })) as { id: string; key?: string }[];
		expect(providers.length).toBeGreaterThan(20);
		for (const provider of providers) {
			if (provider.key) expect(isAutomaticAccountName(provider.key), provider.id).toBe(true);
			if (provider.id !== "radius") expect(harnessProviderName(provider.id), provider.id).not.toBe(provider.id);
		}
		expect(isAutomaticAccountName("Amazon Bedrock · prod")).toBe(true);
		expect(isAutomaticAccountName("Work")).toBe(false);
	});
});

describe("whose sign-in it is, from auth.json alone", () => {
	const jwt = (claims: object) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;

	it("reads ChatGPT's email and plan, Copilot's company and Bedrock's profile", () => {
		const token = (plan: string) => jwt({ "https://api.openai.com/profile": { email: "me@acme.test" }, "https://api.openai.com/auth": { chatgpt_plan_type: plan } });
		expect(
			parseHarnessSignIns({
				"openai-codex": { type: "oauth", access: token("team") },
				openai: { type: "oauth", access: token("plus") },
				"github-copilot": { type: "oauth", access: "opaque", enterpriseUrl: "acme.ghe.test" },
				"amazon-bedrock": { type: "api_key", env: { AWS_PROFILE: "acme-prod", AWS_REGION: "x" } },
				anthropic: { type: "oauth", access: "sk-ant-oat-fake" },
			}),
		).toEqual([
			{ provider: "openai-codex", type: "oauth", email: "me@acme.test", team: { kind: "team" }, planLabel: "Team" },
			{ provider: "openai", type: "oauth", email: "me@acme.test", team: { kind: "personal" }, planLabel: "Plus" },
			{ provider: "github-copilot", type: "oauth", team: { kind: "team", name: "acme.ghe.test" } },
			{ provider: "amazon-bedrock", type: "api_key", awsProfile: "acme-prod" },
			{ provider: "anthropic", type: "oauth" },
		]);
	});

	it("counts a plan it does not know as a team's, never as personal: a team may be billed", () => {
		expect(chatgptTeam("some_new_plan")).toEqual({ kind: "team" });
		expect(chatgptTeam(undefined)).toBeNull();
	});
});
