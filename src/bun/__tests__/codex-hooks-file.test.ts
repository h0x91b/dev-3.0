import { describe, expect, it } from "vitest";
import { load } from "js-toml";
import {
	buildDev3CodexHooksBlock,
	CODEX_HOOK_TRUST_BYPASS_FLAG,
	ensureCodexConfig,
	supportsCodexHookTrustBypass,
} from "../codex-config";

const WINDOWS_DIALECT = {
	cli: '"C:\\Users\\user\\.dev3.0\\bin\\dev3.exe"',
	posixShell: false,
};

interface ParsedHooks {
	hooks?: Record<string, Array<{ matcher?: string; hooks?: Array<Record<string, unknown>> }>>;
}

const parse = (toml: string) => load(toml) as ParsedHooks;

describe("the Codex hooks block dev3 writes into config.toml", () => {
	it("carries a Windows CLI path back out byte-for-byte, never through a command line", () => {
		// The whole point of the file route. A raw `C:\Users` inside a TOML basic
		// string is the escape `\U`, which killed the config outright before.
		const block = buildDev3CodexHooksBlock({ dialect: WINDOWS_DIALECT });
		expect(parse(block).hooks?.Stop?.[0]?.hooks?.[0]?.command).toBe(
			'"C:\\Users\\user\\.dev3.0\\bin\\dev3.exe" hook codex',
		);
		// A regression fence for the bug this replaced: nothing about the hooks may
		// travel as `-c hooks={...}` again.
		expect(block).not.toContain("-c ");
		expect(block).not.toContain("hooks={");
	});
});

describe("patching the user's config.toml", () => {
	const patch = (content: string | null) =>
		ensureCodexConfig(content, "/Users/user/.dev3.0/worktrees", "/Users/user/.dev3.0/sockets");

	it("replaces the previous block instead of stacking a second one", () => {
		const stale = patch(null).replace('hook codex"', 'hook codex --old"');
		const fresh = patch(stale);
		expect(fresh).not.toContain("--old");
		expect(fresh.match(/\[\[hooks\.Stop\]\]/g)).toHaveLength(1);
	});
});

describe("detecting the hook-trust bypass", () => {
	it("says no for a codex that only has the neighbouring dangerous flag, or a longer flag starting the same", () => {
		// Passing a flag an older codex does not know exits 2 and the session never
		// starts, so a prefix match here would be worse than having no hooks.
		expect(supportsCodexHookTrustBypass("      --dangerously-bypass-approvals-and-sandbox")).toBe(
			false,
		);
		expect(supportsCodexHookTrustBypass("")).toBe(false);
		expect(supportsCodexHookTrustBypass(`${CODEX_HOOK_TRUST_BYPASS_FLAG}-v2`)).toBe(false);
	});
});
