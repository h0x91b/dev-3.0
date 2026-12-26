import { expect, it } from "vitest";
import type { HarnessTranscriptMessage } from "../../../shared/harness-conversation";
import type { LedgerRecord } from "../ledger";
import { untoldDecision } from "../recovery";

it("never runs an approved call again: a crash before its result was stored makes the outcome unknown", () => {
	const at = "2026-12-26T12:00:00.000Z";
	const calls = [{ toolCallId: "c0", name: "bash", argsHash: "h", gated: true, summary: "bash: deploy" }];
	const ledger = (decision: string, end?: string) => [
		{ type: "run-start", runId: "r", at, instance: "old", pid: -1, decided: { decision, calls, at } },
		...(end ? [{ type: "run-end", runId: "r", at, outcome: end, piVersion: "" }] : []),
	] as LedgerRecord[];
	const told = { id: "a", at, role: "approval", decision: "run", parked: ["c0"], blocks: [] } as HarnessTranscriptMessage;
	expect(untoldDecision(ledger("run"), [])?.decision).toBe("unknown");
	expect(untoldDecision(ledger("run", "interrupted"), [])?.decision).toBe("unknown");
	expect(untoldDecision(ledger("deny"), [])?.decision).toBe("deny");
	expect(untoldDecision(ledger("run"), [told])).toBeUndefined();
	expect(untoldDecision(ledger("run", "settled"), [])).toBeUndefined();
});
