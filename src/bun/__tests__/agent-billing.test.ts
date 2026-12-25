import { claudeTranscriptBilling } from "../../shared/agent-billing";

const jsonl = (...entries: unknown[]) => entries.map((entry) => JSON.stringify(entry)).join("\n");
const assistantLine = { type: "assistant", message: { model: "claude-opus-5-5", usage: { input_tokens: 1 } } };

describe("claudeTranscriptBilling", () => {
	it("never reads a missing owner as API spend: older CLIs, setup tokens and API keys all lack it", () => {
		expect(claudeTranscriptBilling(jsonl(assistantLine))).toBeUndefined();
		expect(claudeTranscriptBilling(jsonl({ type: "session-owner", accountUuid: "", sessionId: "s" }))).toBeUndefined();
	});
});

