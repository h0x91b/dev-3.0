import { expect, it } from "vitest";
import { dev3DefaultModel } from "../../shared/agent-live-models";

it("moves no account's default to a Claude 5.6 on Bedrock, which would change who is billed", () => {
	const model = (provider: string, id: string) => ({ provider, id, name: id, selector: `${provider}/${id}` });
	const gpt = model("openai-codex", "gpt-6.3-astra");
	const bedrock = ["openai.gpt-6.3-astra", "anthropic.claude-opus-5-5", "anthropic.claude-opus-5-6", "anthropic.claude-sonnet-5-6"].map((id) => model("amazon-bedrock", `global.${id}`));
	bedrock.push(model("amazon-bedrock", "us.anthropic.claude-opus-5-6"));
	const before = bedrock.filter(({ id }) => !id.includes("5-6"));
	expect(dev3DefaultModel([gpt, ...bedrock], null)?.id).toBe(dev3DefaultModel([gpt, ...before], null)?.id);
	expect(dev3DefaultModel(bedrock, null)?.id).toBe(dev3DefaultModel(before, null)?.id);
});
