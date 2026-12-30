/** A dev3 Agent account's subscription limits: read per account for the limits report. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

afterEach(() => vi.waitFor(() => rmSync(tmp, { recursive: true, force: true })));

function account(): string {
	const id = createHarnessAccountDir(root);
	registerHarnessAccount(id, "Claude", root);
	return id;
}

const FIVE_HOUR = { id: "five_hour", usedPercent: 42, resetsAt: null, windowMinutes: 300 };

describe("dev3 Agent account limits", () => {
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

	it("keeps a measured reading when a later answer names no limits, and says so only where none was ever named", () => {
		const id = account();
		writeFileSync(join(harnessAccountDir(root, id), "auth.json"), JSON.stringify({ anthropic: { type: "oauth", access: "t" }, openai: { type: "oauth", access: "t" } }));
		const sink = usageSink(id, { root, tracking: () => true, changed: () => {} });
		sink({ type: USAGE_LIMITS_EVENT, provider: "anthropic", windows: [FIVE_HOUR], answered: true });
		for (const provider of ["anthropic", "openai"]) sink({ type: USAGE_LIMITS_EVENT, provider, windows: [], answered: true });
		expect(readAllAccountLimits(root).sort((a, b) => a.providerId!.localeCompare(b.providerId!))).toMatchObject([
			{ providerId: "anthropic", windows: [FIVE_HOUR] },
			{ providerId: "openai", windows: [] },
		]);
	});
});
