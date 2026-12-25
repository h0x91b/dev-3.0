import { describe, it, expect } from "vitest";
import { ensureCodexConfig } from "../codex-config";
import { hookCliDialect } from "../../shared/dev3-cli-path";

describe("ensureCodexConfig", () => {
	const WORKTREES_PATH = "/Users/testuser/.dev3.0/worktrees";
	const SOCKETS_PATH = "/Users/testuser/.dev3.0/sockets";

	describe("when config does not exist", () => {
		it("creates trust, workspace default permissions, permissions.dev3 and dev3 profiles without narrowing non-dev3 Codex", () => {
			const worktreePath = "/Users/testuser/.dev3.0/worktrees/proj/abcd1234/worktree";
			const result = ensureCodexConfig(null, WORKTREES_PATH, SOCKETS_PATH, [worktreePath]);
			expect(result).toContain(`[projects."${WORKTREES_PATH}"]`);
			expect(result).toContain(`[projects."${worktreePath}"]`);
			expect(result).toContain('trust_level = "trusted"');
			expect(result).toContain('default_permissions = "workspace"');
			expect(result).toContain('[permissions.workspace.filesystem.":project_roots"]');
			expect(result).toContain("[permissions.workspace.network]");
			// Permission profile
			expect(result).toContain("[permissions.dev3.filesystem]");
			expect(result).toContain('":minimal" = "read"');
			expect(result).toContain('"/Users/testuser/.codex/skills" = "read"');
			expect(result).toContain('"/Users/testuser/.agents/skills" = "read"');
			expect(result).toContain('"/Users/testuser/.dev3.0" = "write"');
			expect(result).toContain('[permissions.dev3.filesystem.":project_roots"]');
			expect(result).toContain('"." = "write"');
			expect(result).toContain("[permissions.dev3.network]");
			expect(result).toContain("enabled = true");
			expect(result).toContain(`allow_unix_sockets = ["${SOCKETS_PATH}"]`);
			// Config profile
			expect(result).toContain("[profiles.dev3]");
			expect(result).toContain('web_search = "live"');
			expect(result).toContain("[profiles.dev3-light]");
			expect(result).toContain("[profiles.dev3-dark]");
			expect(result).not.toContain('tui.theme = "github"');
			expect(result).not.toContain('tui.theme = "dracula"');
			expect(result).toContain("[features]");
			expect(result).toContain("codex_hooks = true");
			// The generic workspace profile stays as wide as Codex's own default.
			const workspaceFs = result.slice(result.indexOf("[permissions.workspace.filesystem]"));
			const workspaceFsBlock = workspaceFs.slice(0, workspaceFs.indexOf("\n["));
			expect(workspaceFsBlock).toContain('":root" = "read"');
			expect(workspaceFsBlock).not.toContain('":minimal"');
		});
	});

	describe("when config exists with user settings", () => {
		it("preserves the user's own settings, projects and comments while adding dev3 entries", () => {
			const existing = `# My codex config
model = "gpt-5.4"
default_permissions = "workspace"

[projects."/Users/testuser/my-project"]
trust_level = "trusted"
sandbox_mode = "workspace-write"

# MCP servers
[mcp_servers.playwright]
command = "npx"
args = ["@playwright/mcp@latest"]

# Disabled for now
# [mcp_servers.vibe_kanban]
# command = "npx"
`;
			const result = ensureCodexConfig(existing, WORKTREES_PATH, SOCKETS_PATH);
			expect(result).toContain('default_permissions = "workspace"');
			expect(result).toContain('[projects."/Users/testuser/my-project"]');
			expect(result).toContain('sandbox_mode = "workspace-write"');
			expect(result).toContain(`[projects."${WORKTREES_PATH}"]`);
			expect(result).toContain("[permissions.dev3.network]");
			expect(result).toContain("[profiles.dev3]");
			expect(result).toContain("# My codex config");
			expect(result).toContain("# MCP servers");
			expect(result).toContain("# Disabled for now");
		});
	});
});

/**
 * The hook command is spelled per platform, so these run against BOTH dialects
 * on every runner instead of whichever one the host happens to be. Reading the
 * host's dialect is exactly what made these seven red on windows-latest while
 * macOS stayed green — same trap `joinLike` exists for.
 */
const POSIX_DIALECT = hookCliDialect({ platform: "darwin" });
const WINDOWS_DIALECT = hookCliDialect({
	platform: "win32",
	execDir: "C:\\Program Files\\dev3",
	homeDir: "C:\\Users\\dev",
	exists: () => false,
});

describe.each([
	["POSIX", POSIX_DIALECT],
	["Windows", WINDOWS_DIALECT],
])("ensureCodexConfig dev3 hook block on %s (idempotence and self-healing)", (_name, dialect) => {
	const WORKTREES_PATH = "/Users/testuser/.dev3.0/worktrees";
	const SOCKETS_PATH = "/Users/testuser/.dev3.0/sockets";
	const NEW = { codexVersion: "0.147.0", dialect };
	const ensure = (content: string | null) =>
		ensureCodexConfig(content, WORKTREES_PATH, SOCKETS_PATH, [], NEW);
	/** Handlers carrying a `hook codex…` subcommand, in any CLI spelling: one per event, plus the permission wait. */
	const dev3Handlers = (config: string) => (config.match(/hook codex/g) ?? []).length;
	const groups = (config: string) => (config.match(/^\[\[hooks\.[A-Za-z]+\]\]$/gm) ?? []).length;

	it("declares each status hook exactly once however often it runs, collapsing a block whose opening marker was lost", () => {
		let config = ensure(null);
		for (let i = 0; i < 3; i++) config = ensure(config);
		expect(dev3Handlers(config)).toBe(11);
		expect(groups(config)).toBe(10);
		{
		// Exactly the shape found in the wild (h0x91b/dev-3.0#1527): one block that
		// no longer starts with its marker, so the marker-based replace misses it and
		// every launch appends one more copy.
		const orphaned = ensure(null).replace("# >>> dev3 status hooks (generated — do not edit) >>>\n", "");
		expect(dev3Handlers(orphaned)).toBe(11);

		const healed = ensure(orphaned);
		expect(dev3Handlers(healed)).toBe(11);
		expect(groups(healed)).toBe(10);
		expect(ensure(healed)).toBe(healed);
		}
	});

	it("leaves the user's own hooks — even ones calling the dev3 CLI, or glued into a mixed group — and their content alone", () => {
		// Calling `dev3` is not what makes a group ours — the `hook codex`
		// subcommand is. A user's own board automation must survive every launch.
		const userConfig = [
			'model = "gpt-5"',
			"",
			"# my own notification hook — do not touch",
			"[[hooks.Stop]]",
			"",
			"[[hooks.Stop.hooks]]",
			'type = "command"',
			'command = "~/bin/notify-me.sh"',
			"timeout = 5",
			"",
			"[[hooks.Notification]]",
			"",
			"[[hooks.Notification.hooks]]",
			'type = "command"',
			'command = "~/.dev3.0/bin/dev3 task move --status in-progress"',
			"",
			'[hooks.state."/Users/testuser/.codex/config.toml:stop:0:0"]',
			'trusted_hash = "sha256:abc"',
			"",
		].join("\n");

		const config = ensure(ensure(userConfig));
		expect(config).toContain('command = "~/bin/notify-me.sh"');
		expect(config).toContain('command = "~/.dev3.0/bin/dev3 task move --status in-progress"');
		expect(config).toContain("# my own notification hook — do not touch");
		expect(config).toContain('trusted_hash = "sha256:abc"');
		expect(config).toContain('model = "gpt-5"');
		expect(dev3Handlers(config)).toBe(11);
		// Ours plus the user's two groups.
		expect(groups(config)).toBe(12);
		{
		const mixed = [
			'model = "gpt-5"',
			"",
			"[[hooks.Stop]]",
			"",
			"[[hooks.Stop.hooks]]",
			'type = "command"',
			'command = "~/.dev3.0/bin/dev3 hook codex"',
			"",
			"[[hooks.Stop.hooks]]",
			'type = "command"',
			'command = "~/bin/notify-me.sh"',
			"",
		].join("\n");

		const config = ensure(mixed);
		expect(config).toContain('command = "~/bin/notify-me.sh"');
		// The user's group survives untouched, so its dev3 handler is still counted.
		expect(dev3Handlers(config)).toBe(12);
		}
	});
});

// ── [tui] whimsy — Codex's Astra composer stars ──────────────────────────────
//
// The stars repaint behind the input every 150ms for as long as the composer is
// visible, so an idle pane streams ~187 KB every 20 seconds for decoration. dev3
// seeds the quiet default, and must never overrule a user who wants them back.

// ---------------------------------------------------------------------------
// An older dev3 wrote `default_permissions = "workspace"` with `":minimal" =
// "read"` into the user's global Codex config. That profile is narrower than
// Codex's own default and, on a Homebrew install, stops standalone Codex from
// starting a session at all. dev3 put it there, so dev3 takes it back out on
// the next launch — the fingerprint is exact, and a profile carrying anything
// else belongs to the user and is never touched.
// ---------------------------------------------------------------------------

const NARROWED = `default_permissions = "workspace"

[permissions.workspace.filesystem]
":minimal" = "read"

[permissions.workspace.filesystem.":workspace_roots"]
"." = "write"

[permissions.workspace.network]
enabled = true
`;

describe("repairing the profile an older dev3 narrowed", () => {
	const WORKTREES_PATH = "/Users/testuser/.dev3.0/worktrees";
	const SOCKETS_PATH = "/Users/testuser/.dev3.0/sockets";
	const patch = (config: string) => ensureCodexConfig(config, WORKTREES_PATH, SOCKETS_PATH, [], { codexVersion: "codex-cli 0.154.0" });

	it("widens only the exact profile dev3 wrote, keeps the rest, and is a no-op on the next launch", () => {
		const once = patch(NARROWED);
		expect(once).toContain('":root" = "read"');
		expect(once).toContain('[permissions.workspace.filesystem.":workspace_roots"]');
		expect(once).toContain("enabled = true");
		expect(once).toContain('default_permissions = "workspace"');
		expect(patch(once)).toBe(once);
		{
		const handWritten = NARROWED.replace('":minimal" = "read"', '":minimal" = "read"\n"/Users/testuser/notes" = "read"');
		const result = patch(handWritten);
		expect(result).not.toContain('":root" = "read"');
		expect(result).toContain('"/Users/testuser/notes" = "read"');
		const elsewhere = NARROWED.replace('default_permissions = "workspace"', 'default_permissions = "mine"');
		expect(patch(elsewhere)).not.toContain('":root" = "read"');
		}
	});
});

