import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { ARTIFACTS_BY_ENV_NOTICE } from "../../shared/agent-skill-content";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("installAgentSkills", () => {
	let tempHome = "";

	beforeEach(() => {
		tempHome = mkdtempSync(join(tmpdir(), "dev3-agent-skills-"));
		vi.resetModules();
		vi.stubEnv("DEV3_COMPACT_AGENT_SKILLS", undefined);
		// The developer running the suite may pin their own config dir; never write into it.
		vi.stubEnv("CLAUDE_CONFIG_DIR", undefined);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
		vi.doUnmock("node:fs");
		rmSync(tempHome, { recursive: true, force: true });
	});

	async function loadModule() {
		const ensureCodexConfigFile = vi.fn();

		vi.doMock("node:os", async (importOriginal) => {
			const actual = await importOriginal<typeof import("node:os")>();
			return { ...actual, homedir: () => tempHome };
		});
		vi.doMock("../logger", () => ({
			createLogger: () => ({
				info: vi.fn(),
				warn: vi.fn(),
			}),
		}));
		vi.doMock("../codex-config", () => ({
			ensureCodexConfigFile,
		}));

		const mod = await import("../agent-skills");
		return { ...mod, ensureCodexConfigFile };
	}

	it("replaces an older coordinator skill for every agent on the next install", async () => {
		const { installAgentSkills, getCoordinatorSkillContent, MANAGED_SKILL_FILES } = await loadModule();
		const files = MANAGED_SKILL_FILES.filter((file) => file.includes("/skills/dev3-coordinator/")).map((file) => join(tempHome, file));
		expect(files.length).toBeGreaterThanOrEqual(7);
		for (const file of files) {
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, "A worker's no-self-close brief doesn't bind you.", "utf-8");
		}
		await installAgentSkills();
		for (const file of files) expect(readFileSync(file, "utf-8"), file).toBe(getCoordinatorSkillContent());
	});

	it("installs Claude skills and settings into CLAUDE_CONFIG_DIR as well as ~/.claude when it is set", async () => {
		const pinned = join(tempHome, "pinned-claude");
		vi.stubEnv("CLAUDE_CONFIG_DIR", pinned);
		const { installAgentSkills, MANAGED_SKILL_FILES } = await loadModule();
		await installAgentSkills();

		for (const rel of MANAGED_SKILL_FILES.filter((f) => f.startsWith(".claude/"))) {
			expect(existsSync(join(pinned, rel.slice(".claude/".length)))).toBe(true);
		}
		expect(existsSync(join(pinned, "skills/dev3/PROTOCOL.md"))).toBe(true);
		const settings = JSON.parse(readFileSync(join(pinned, "settings.json"), "utf-8"));
		expect(settings.permissions.allow.some((rule: string) => rule.includes("dev3"))).toBe(true);
		// ~/.claude stays current too: managed accounts symlink it, unpinned launches read it.
		expect(existsSync(join(tempHome, ".claude/skills/dev3/SKILL.md"))).toBe(true);
		// Other agents' dirs are unaffected by a Claude-only variable.
		expect(existsSync(join(tempHome, ".codex/skills/dev3/SKILL.md"))).toBe(true);
	});

	it("leaves a settings.json that does not parse untouched", async () => {
		const dir = join(tempHome, "pinned-claude");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "settings.json"), "{ broken", "utf-8");
		const { installClaudeConfigDir } = await loadModule();
		installClaudeConfigDir(dir, tempHome);

		expect(readFileSync(join(dir, "settings.json"), "utf-8")).toBe("{ broken");
		expect(existsSync(join(dir, "skills/dev3/SKILL.md"))).toBe(true);
	});

	it.each([
		["off", undefined],
		["on", "1"],
	])("leaves Claude's skill intact when .agents/skills/dev3 aliases it (compact %s)", async (_label, flag) => {
		vi.stubEnv("DEV3_COMPACT_AGENT_SKILLS", flag);
		const claudeSkillDir = join(tempHome, ".claude/skills/dev3");
		mkdirSync(claudeSkillDir, { recursive: true });
		mkdirSync(join(tempHome, ".agents/skills"), { recursive: true });
		symlinkSync(claudeSkillDir, join(tempHome, ".agents/skills/dev3"), "junction");

		const mod = await loadModule();
		await mod.installAgentSkills();

		expect(readFileSync(join(claudeSkillDir, "SKILL.md"), "utf-8")).toBe(mod.getClaudeSkillContent());
		expect(readFileSync(join(claudeSkillDir, "PROTOCOL.md"), "utf-8")).toBe(`${ARTIFACTS_BY_ENV_NOTICE}\n\n${mod.CLAUDE_SKILL_BODY}`);
		expect(readFileSync(join(tempHome, ".cursor/skills/dev3/SKILL.md"), "utf-8")).toBe(
			mod.buildGenericSkillContent(undefined, flag === "1"),
		);
	});
});
