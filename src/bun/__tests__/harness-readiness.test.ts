import { describe, expect, it } from "vitest";
import { harnessReadinessFrom, type ProbeEnv } from "../harness-readiness";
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
});

