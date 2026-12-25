import { describe, it, expect } from "vitest";
import { ensureCodexConfig } from "../codex-config";

describe("legacy section cleanup via ensureCodexConfig", () => {
	const WORKTREES_PATH = "/Users/testuser/.dev3.0/worktrees";
	const SOCKETS_PATH = "/Users/testuser/.dev3.0/sockets";

	describe("old [permissions.network] cleanup", () => {
		it("removes old-style [permissions.network] with dev3 sockets", () => {
			const existing = `model = "gpt-5.4"

[permissions.network]
enabled = true
allow_unix_sockets = ["${SOCKETS_PATH}"]

[projects."/Users/testuser/my-project"]
trust_level = "trusted"
`;
			const result = ensureCodexConfig(existing, WORKTREES_PATH, SOCKETS_PATH);
			expect(result).not.toMatch(/^\[permissions\.network\]$/m);
			expect(result).toContain("[permissions.dev3.network]");
			expect(result).toContain('[projects."/Users/testuser/my-project"]');
		});

		it("does not touch [permissions.network] without dev3 socket path", () => {
			const config = `model = "gpt-5.4"

[permissions.network]
enabled = true
allow_unix_sockets = ["/tmp/my-own.sock"]
`;
			const result = ensureCodexConfig(config, WORKTREES_PATH, SOCKETS_PATH);
			expect(result).toContain("[permissions.network]");
			expect(result).toContain('allow_unix_sockets = ["/tmp/my-own.sock"]');
		});
	});
});
