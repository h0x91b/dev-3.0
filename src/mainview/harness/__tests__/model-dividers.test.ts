import { expect, it } from "vitest";
import type { HarnessTranscriptMessage } from "../../../shared/harness-conversation";
import { accountDividers } from "../model-dividers";

it("names the new payer on the first reply that shows, not on a failed one before it", () => {
	const reply = (at: string, text?: string) => ({ id: at, role: "assistant", at, blocks: text ? [{ kind: "text", text }] : [] }) as unknown as HarnessTranscriptMessage;
	const accounts = Object.fromEntries(["a", "b", "b2"].map((run) => [run, { accountId: run[0], label: run, provider: null }]));
	const dividers = accountDividers([reply("1", "hi"), reply("3"), reply("5", "back")], new Map([["a", "0"], ["b", "2"], ["b2", "4"]]), accounts);
	expect([...dividers].map(([index, account]) => [index, account.accountId])).toEqual([[2, "b"]]);
});
