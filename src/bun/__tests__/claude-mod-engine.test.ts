/**
 * The generated mod on Claude Code's own engine, which refuses code that plain stubs accept. `claude plugin validate`
 * and `plugin test` start no session and call no model; HOME is disposable. Skipped where no recent Claude is installed.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { isCliVersionAtLeast, parseCliVersion } from "../../shared/agent-model-cli-requirements";
import { CLAUDE_MOD_MIN_VERSION, writeClaudeMod } from "../../shared/claude-mod";

const home = mkdtempSync(join(tmpdir(), "claude-mod-engine-"));
const env = { HOME: home, PATH: process.env.PATH, TMPDIR: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
const claude = (...args: string[]) => execFileSync("claude", args, { cwd: home, env: env as NodeJS.ProcessEnv, encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] });
const version = (() => {
	try {
		return parseCliVersion(claude("--version"));
	} catch {
		return null;
	}
})();
afterAll(() => rmSync(home, { recursive: true, force: true }));

describe.skipIf(!isCliVersionAtLeast(version, parseCliVersion(CLAUDE_MOD_MIN_VERSION)!))("the mod on the installed Claude", () => {
	const mod = writeClaudeMod({ dev3Home: home, cli: "/x/dev3" });

	it("is a valid plugin that Claude lists as loaded", () => {
		expect(claude("plugin", "validate", mod)).toContain("Validation passed");
		expect(JSON.parse(claude("--plugin-dir", mod, "plugin", "list", "--json"))).toContainEqual(expect.objectContaining({ installPath: mod, enabled: true }));
	}, 60_000);

	it("submits the user's words as theirs and a peer's as the plugin's, and touches neither the prompt box nor a command", () => {
		mkdirSync(join(mod, "hooks"), { recursive: true });
		copyFileSync(join(__dirname, "fixtures/claude-mod-engine.txt"), join(mod, "hooks/register.test.ts"));
		expect(claude("plugin", "test", mod)).toMatch(/2 pass\s+0 fail/);
	}, 60_000);
});
