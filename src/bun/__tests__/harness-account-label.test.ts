import { describe, expect, it } from "vitest";
import { type AccountLabelWords, accountLabel } from "../../shared/harness-account-label";
import { chatgptTeam, type HarnessSignIn } from "../../shared/harness-accounts";

const words: AccountLabelWords = { apiKey: (p) => `${p} API key`, awsProfile: (p) => `AWS profile ${p}`, personal: "Personal", team: (n) => `${n} (team)`, unnamedTeam: "Team workspace", unknown: "no email or team known", signInAgain: "sign in again to show the email", borrowed: "from Codex", ownName: (n) => `“${n}”` };

const chatgpt: HarnessSignIn = { provider: "openai", type: "oauth", email: "gpt@home.test", team: { kind: "personal" } };
const claude: HarnessSignIn = { provider: "anthropic", type: "oauth", email: "me@acme.test", team: { kind: "team", name: "Acme" } };

describe("accountLabel", () => {
	it("marks every email, team, AWS profile and typed name as private, and nothing else", () => {
		const parts = (signIns: HarnessSignIn[]) => accountLabel(words, { label: "Claude", signIns }).signIns.flat();
		expect(parts([claude]).filter((part) => part.private).map((part) => part.text)).toEqual(["me@acme.test", "Acme (team)"]);
		expect(parts([chatgpt]).filter((part) => !part.private).map((part) => part.text)).toEqual(["ChatGPT (OpenAI)", "Personal"]);
		expect(parts([{ provider: "amazon-bedrock", type: "api_key", awsProfile: "acme-prod" }])).toEqual([{ text: "Amazon Bedrock" }, { text: "AWS profile acme-prod", private: true }]);
	});
});

describe("whose sign-in it is, from auth.json alone", () => {
	it("counts a plan it does not know as a team's, never as personal: a team may be billed", () => {
		expect(chatgptTeam("some_new_plan")).toEqual({ kind: "team" });
		expect(chatgptTeam(undefined)).toBeNull();
	});
});
