import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { harnessReadinessFrom, type ProbeEnv, settledStockDefault, withDev3Readiness } from "../harness-readiness";
import type { AgentCheckResult } from "../../shared/types";

/**
 * The gate's whole value is that it blocks ONLY on evidence. A probe that reads
 * "no credentials" from a path it never checked, or from an unreadable file, would
 * lock a perfectly configured user out of the sandbox — worse than the dead task
 * the gate exists to prevent.
 */

function probeEnv(over: Partial<ProbeEnv> & { files?: Record<string, unknown> } = {}): ProbeEnv {
	const files = over.files ?? {};
	return {
		home: "/home/u",
		env: {},
		exists: (p) => p in files,
		readJson: (p) => files[p] ?? null,
		claudeAccountDirs: () => [],
		codexAccountDirs: () => [],
		...over,
	};
}

function agent(baseCommand: string, installed = true): AgentCheckResult {
	return { agentId: `builtin-${baseCommand}`, name: baseCommand, baseCommand, installed };
}

describe("harnessReadinessFrom", () => {
	it("blocks only when every installed CLI is provably signed out, passing an unprobeable or credentialed one", () => {
		const signedOut = harnessReadinessFrom([agent("claude"), agent("codex")], probeEnv());
		expect(signedOut.noneInstalled).toBe(false);
		expect(signedOut.usable).toEqual([]);
		// An unprobeable CLI passes rather than blocking on our own ignorance.
		expect(harnessReadinessFrom([agent("claude"), agent("some-new-agent")], probeEnv()).usable).toEqual(["builtin-some-new-agent"]);
		const p = probeEnv({ files: { "/home/u/.codex/auth.json": { tokens: {} } } });
		expect(harnessReadinessFrom([agent("claude"), agent("codex")], p).usable).toEqual(["builtin-codex"]);
	});

	it("lets a machine without any CLI start on a signed-in dev3 Agent, and only while it is on", () => {
		const root = mkdtempSync(join(tmpdir(), "dev3-readiness-"));
		try {
			const none = harnessReadinessFrom([agent("claude", false)], probeEnv());
			expect(withDev3Readiness(none, true, root).usable).toEqual([]);
			mkdirSync(join(root, "a1"));
			writeFileSync(join(root, "accounts.json"), JSON.stringify({ version: 1, defaultId: "a1", accounts: [{ id: "a1", label: "Key", createdAt: 1 }] }));
			writeFileSync(join(root, "a1", "auth.json"), JSON.stringify({ anthropic: { type: "api_key", key: "test" } }));
			expect(withDev3Readiness(none, true, root).usable).toEqual(["builtin-dev3"]);
			expect(withDev3Readiness(none, false, root).usable).toEqual([]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe("settledStockDefault", () => {
	const codexLogin = { "/home/u/.codex/auth.json": { tokens: {} } };
	const settle = (files: Record<string, unknown>, over: Partial<ProbeEnv> = {}, claudeInstalled = true) =>
		settledStockDefault("builtin-claude", harnessReadinessFrom([agent("claude", claudeInstalled), agent("codex")], probeEnv({ files, ...over })));

	it("moves off Claude only when it cannot run and another agent is known to be signed in", () => {
		expect(settle(codexLogin)).toBe("builtin-codex");
		expect(settle(codexLogin, {}, false)).toBe("builtin-codex");
		expect(settle({})).toBeNull();
	});

	it("keeps a Claude that runs without a claude.ai login", () => {
		expect(settle(codexLogin, { env: { CLAUDE_CODE_USE_BEDROCK: "1" } })).toBe("builtin-claude");
		expect(settle({ ...codexLogin, "/home/u/.claude/settings.json": { apiKeyHelper: "/bin/key" } })).toBe("builtin-claude");
		expect(settle({ ...codexLogin, "/acc/a1/api-profile.json": {} }, { claudeAccountDirs: () => ["/acc/a1"] })).toBe("builtin-claude");
	});
});
