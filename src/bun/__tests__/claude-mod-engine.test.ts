/**
 * The generated mod on Claude Code's own engine, which refuses code that plain stubs accept. `claude plugin validate`
 * and `plugin test` start no session and call no model; HOME is disposable. Skipped where no recent Claude is installed.
 */
import { execFileSync, spawn as nodeSpawn } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, describe, expect, it, vi } from "vitest";
import { isCliVersionAtLeast, parseCliVersion } from "../../shared/agent-model-cli-requirements";
import { CLAUDE_TOOLS } from "../../shared/claude-mod-tools";
import { CLAUDE_MOD_MIN_VERSION, writeClaudeMod } from "../../shared/claude-mod";
import { claudeModRefusal } from "../claude-mod-preflight";

// Vitest runs without Bun's own spawn; the launch check must still ask the real Claude here.
vi.mock("../spawn", () => ({
	spawn: ([program, ...args]: string[], { env }: { env: NodeJS.ProcessEnv }) => {
		const child = nodeSpawn(program!, args, { env, stdio: ["ignore", "pipe", "pipe"] });
		return { stdout: Readable.toWeb(child.stdout), stderr: Readable.toWeb(child.stderr), exited: new Promise((resolve) => child.on("close", resolve)), kill: () => child.kill("SIGKILL") };
	},
}));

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

	it("is refused by the launch check when one event is hooked twice, though Claude lists it as enabled", async () => {
		const broken = join(home, "broken-mod");
		cpSync(mod, broken, { recursive: true });
		const module = join(broken, "hooks/register.js");
		writeFileSync(module, readFileSync(module, "utf8").replace('\ton("session.start"', '\ton("session.start", async ($, e, next) => next(e));\n$&'));
		expect(JSON.parse(claude("--plugin-dir", broken, "plugin", "list", "--json"))).toContainEqual(expect.objectContaining({ installPath: broken, enabled: true }));
		expect(await claudeModRefusal("claude", mod, env)).toBeNull();
		expect(await claudeModRefusal("claude", broken, env)).toBe("broken");
	}, 60_000);

	it("submits the user's words as theirs and a peer's as the plugin's, and touches neither the prompt box nor a command", () => {
		mkdirSync(join(mod, "hooks"), { recursive: true });
		copyFileSync(join(__dirname, "fixtures/claude-mod-engine.txt"), join(mod, "hooks/register.test.ts"));
		expect(claude("plugin", "test", mod)).toMatch(/2 pass\s+0 fail/);
	}, 60_000);

	it("still takes messages with the pilot's tools in it, which run nothing Claude or Bash would refuse", () => {
		const withTools = writeClaudeMod({ dev3Home: home, cli: "/x/dev3", tools: CLAUDE_TOOLS });
		expect(claude("plugin", "validate", withTools)).toContain("Validation passed");
		copyFileSync(join(__dirname, "fixtures/claude-mod-engine.txt"), join(withTools, "hooks/register.test.ts"));
		copyFileSync(join(__dirname, "fixtures/claude-mod-tools-engine.txt"), join(withTools, "hooks/tools.test.ts"));
		expect(claude("plugin", "test", withTools)).toMatch(/8 pass\s+0 fail/);
	}, 60_000);
});
