/** A dev3 Agent account's subscription limits: read per account for the limits report. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readAllAccountLimits } from "../account-limits";
import { createHarnessAccountDir, harnessAccountDir, registerHarnessAccount } from "../accounts";
import { USAGE_LIMITS_EVENT } from "../protocol";
import { usageSink } from "../usage-readings";

let tmp = "";
let root = "";

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "dev3-harness-limits-"));
	root = join(tmp, "harness-accounts");
});

afterEach(() => {
	rmSync(tmp, { recursive: true, force: true });
});

function account(): string {
	const id = createHarnessAccountDir(root);
	registerHarnessAccount(id, "Claude", root);
	return id;
}

const FIVE_HOUR = { id: "five_hour", usedPercent: 42, resetsAt: null, windowMinutes: 300 };

const file = (id: string) => join(harnessAccountDir(root, id), "dev3-limits.json");

describe("dev3 Agent account limits", () => {
	it("reads each account's own Claude reading, and leaves out one that has none", () => {
		const personal = account();
		const work = account();
		account();
		writeFileSync(file(personal), JSON.stringify({ capturedAt: 1_000, windows: [FIVE_HOUR] }));
		writeFileSync(file(work), JSON.stringify({ capturedAt: 1_500, windows: [{ ...FIVE_HOUR, usedPercent: 9 }] }));
		expect(readAllAccountLimits(root).map(({ accountId, capturedAt, windows }) => [accountId, capturedAt, windows[0].usedPercent])).toEqual([
			[personal, 1_000, 42],
			[work, 1_500, 9],
		]);
	});

	it("keeps each provider's reading apart, so ChatGPT's figures never pass for Claude's", () => {
		const both = account();
		const chatgpt = account();
		for (const id of [both, chatgpt]) {
			writeFileSync(join(harnessAccountDir(root, id), "auth.json"), JSON.stringify({ anthropic: { type: "oauth", access: "t" }, "openai-codex": { type: "oauth", access: "t" } }));
			usageSink(id, { root, tracking: () => true, changed: () => {} })({ type: USAGE_LIMITS_EVENT, provider: "openai-codex", windows: [{ ...FIVE_HOUR, id: "primary", usedPercent: 7 }] });
		}
		usageSink(both, { root, tracking: () => true, changed: () => {} })({ type: USAGE_LIMITS_EVENT, provider: "anthropic", windows: [FIVE_HOUR] });
		expect(readAllAccountLimits(root)).toMatchObject([
			{ source: "codex", providerId: "openai-codex", accountId: both, windows: [{ usedPercent: 7 }] },
			{ source: "claude", providerId: "anthropic", accountId: both, windows: [FIVE_HOUR] },
			{ source: "codex", providerId: "openai-codex", accountId: chatgpt, windows: [{ usedPercent: 7 }] },
		]);
	});

	it("reads a corrupt file as no reading", () => {
		writeFileSync(file(account()), '{"capturedAt":1,"windows":[{"id":"five_hour","usedPercent":"soon"}]}');
		expect(readAllAccountLimits(root)).toEqual([]);
	});
});
