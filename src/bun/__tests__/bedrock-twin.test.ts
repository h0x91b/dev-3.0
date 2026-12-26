import { expect, it } from "vitest";
import { bedrockTwin } from "../../shared/agent-live-models";

it("finds the same Claude on Bedrock under AWS's dated ids, and never another version", () => {
	const listed = ["us.anthropic.claude-haiku-4-5-20251001-v1:0", "global.anthropic.claude-haiku-4-5-20251001-v1:0", "global.anthropic.claude-opus-4-6-v1", "global.anthropic.claude-opus-4-5-20251101-v1:0"].map((id) => ({ provider: "amazon-bedrock", id }));
	expect(bedrockTwin({ id: "claude-haiku-4-5" }, listed)?.id).toBe("global.anthropic.claude-haiku-4-5-20251001-v1:0");
	expect(bedrockTwin({ id: "claude-opus-4-6" }, listed)?.id).toBe("global.anthropic.claude-opus-4-6-v1");
	expect(bedrockTwin({ id: "claude-opus-4-7" }, listed)).toBeNull();
});
