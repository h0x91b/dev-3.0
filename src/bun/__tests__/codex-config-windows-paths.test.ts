import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { load } from "js-toml";
import { resetCodexVersionProbe, ensureCodexConfig, ensureCodexConfigFile, repairWindowsPathEscapes } from "../codex-config";

const WIN_WORKTREES = "C:\\Users\\user\\.dev3.0\\worktrees";
const WIN_SOCKETS = "C:\\Users\\user\\.dev3.0\\sockets";

/**
 * The whole point of this file is that it also runs on windows-latest. Asserting
 * on the string we wrote is what let the unparsable config ship, so every check
 * here decodes the output with a real TOML parser instead.
 */
describe("codex config with Windows paths", () => {
	it("produces a config a real TOML parser accepts, idempotently", () => {
		const out = ensureCodexConfig(null, WIN_WORKTREES, WIN_SOCKETS, [
			"C:\\Users\\user\\.dev3.0\\worktrees\\proj\\abcd1234\\worktree",
		]);

		const parsed = load(out) as Record<string, any>;
		expect(Object.keys(parsed.projects)).toContain(WIN_WORKTREES);
		expect(Object.keys(parsed.projects)).toContain(
			"C:\\Users\\user\\.dev3.0\\worktrees\\proj\\abcd1234\\worktree",
		);
		expect(parsed.projects[WIN_WORKTREES].trust_level).toBe("trusted");

		// Idempotent: a second pass adds no duplicate project entry.
		expect(ensureCodexConfig(out, WIN_WORKTREES, WIN_SOCKETS, [
			"C:\\Users\\user\\.dev3.0\\worktrees\\proj\\abcd1234\\worktree",
		])).toBe(out);
	});
});

const BROKEN_CONFIG = [
	"# my own notes, do not touch",
	'model = "gpt-5"',
	"",
	"[projects.\"C:\\Users\\user/.dev3.0/worktrees\"]",
	'trust_level = "trusted"',
	"",
	"[permissions.dev3.filesystem]",
	'":minimal" = "read"',
	'"C:\\Users\\user\\.codex\\skills" = "read"',
	'"C:\\Users\\user\\.dev3.0" = "write"',
	"",
	"[my_own_section]",
	'note = "kept verbatim"',
	"",
].join("\n");

describe("repairing an already-broken config", () => {
	it("repairs dev3's own entries and leaves everything else byte-identical", () => {
		expect(() => load(BROKEN_CONFIG)).toThrow(); // the fixture really is unparsable
		const repaired = repairWindowsPathEscapes(BROKEN_CONFIG);
		expect(repaired).not.toBeNull();

		const parsed = load(repaired as string) as Record<string, any>;
		expect(parsed.model).toBe("gpt-5");
		expect(parsed.my_own_section.note).toBe("kept verbatim");
		expect(Object.keys(parsed.projects)[0]).toBe("C:\\Users\\user/.dev3.0/worktrees");
		expect(parsed.permissions.dev3.filesystem["C:\\Users\\user\\.codex\\skills"]).toBe("read");

		expect(repaired).toContain("# my own notes, do not touch");
		expect(repaired).toContain("[my_own_section]");
		expect((repaired as string).split("\n").length).toBe(BROKEN_CONFIG.split("\n").length);
	});

	it("leaves a file broken for any other reason, or a user's own Windows path, alone", () => {
		const notOurBug = 'model = "gpt-5"\n[unclosed\n';
		expect(repairWindowsPathEscapes(notOurBug)).toBeNull();
		expect(ensureCodexConfig(notOurBug, WIN_WORKTREES, WIN_SOCKETS, [])).toBe(notOurBug);
		// Nor a user's own Windows path outside dev3's shapes.
		const userLine = 'my_tool_path = "C:\\Users\\user\\tools"';
		expect(repairWindowsPathEscapes(userLine)).toBeNull();
	});
});

describe("ensureCodexConfigFile against a real home directory", () => {
	beforeEach(() => resetCodexVersionProbe());
	afterEach(() => vi.restoreAllMocks());
	it("preserves the config when the version cannot be detected", async () => {
		vi.spyOn(Bun, "spawn").mockImplementation(() => { throw new Error("ENOENT"); });
		const home = mkdtempSync(join(tmpdir(), "dev3-codex-home-"));
		mkdirSync(join(home, ".codex"), { recursive: true });
		const configPath = join(home, ".codex", "config.toml");
		writeFileSync(configPath, BROKEN_CONFIG);
		await ensureCodexConfigFile(home);
		expect(readFileSync(configPath, "utf-8")).toBe(BROKEN_CONFIG);
		expect(existsSync(`${configPath}.dev3-backup`)).toBe(false);
	});
});
