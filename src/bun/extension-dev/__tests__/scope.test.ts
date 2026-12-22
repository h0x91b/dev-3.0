import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { assertExtensionDevScope, createExtensionDevRoot, extensionDevEnv, extensionDevOrigin, removeExtensionDevRoot } from "../scope";

const made: string[] = [];
function root(): string {
	const dir = createExtensionDevRoot();
	made.push(dir);
	return dir;
}
afterEach(() => {
	for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the throwaway root of dev3 extension dev", () => {
	it("points every home and data path inside the root, and drops accounts and the caller's dev3", () => {
		const dir = root();
		const env = extensionDevEnv(dir, { PATH: "/bin", HOME: "/Users/me", ANTHROPIC_API_KEY: "k", GH_TOKEN: "t", DEV3_HOME: "/Users/me/.dev3.0", DEV3_CLI_SOCKET: "/s", CLAUDE_CONFIG_DIR: "/c" });
		expect(env.PATH).toBe("/bin");
		for (const key of ["HOME", "DEV3_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "DEV3_LOG_DIR", "TMUX_TMPDIR"]) expect(env[key], key).toMatch(new RegExp(`^${dir.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}`));
		for (const key of ["ANTHROPIC_API_KEY", "GH_TOKEN", "DEV3_CLI_SOCKET", "CLAUDE_CONFIG_DIR"]) expect(env).not.toHaveProperty(key);
		expect(env).toMatchObject({ DEV3_TELEMETRY: "off", DO_NOT_TRACK: "1", DEV3_REMOTE_HOST: "127.0.0.1", DEV3_REMOTE_NO_TUNNEL: "1" });
	});

	it("serves every run on a host name of its own, because cookies do not tell ports apart", () => {
		const names = [extensionDevOrigin(4000), extensionDevOrigin(4000)].map((origin) => new URL(origin).hostname);
		for (const name of names) expect(name).toMatch(/^ext-[0-9a-f]{12}\.localhost$/);
		expect(names[0]).not.toBe(names[1]);
	});

	it("refuses to run with any store outside the root, or in a folder it did not make", () => {
		const dir = root();
		const env = extensionDevEnv(dir, {});
		expect(() => assertExtensionDevScope(dir, env, env.HOME)).not.toThrow();
		expect(() => assertExtensionDevScope(dir, { ...env, DEV3_HOME: "/Users/me/.dev3.0" }, env.HOME)).toThrow(/DEV3_HOME/);
		expect(() => assertExtensionDevScope(dir, env, "/Users/me")).toThrow(/HOME/);
		rmSync(join(dir, ".dev3-extension-dev"));
		expect(() => assertExtensionDevScope(dir, env, env.HOME)).toThrow(/not an extension dev root/);
	});

	it("deletes its own root and nothing else", () => {
		const dir = root();
		removeExtensionDevRoot(dir);
		expect(existsSync(dir)).toBe(false);
		const foreign = mkdtempSync(join(process.env.DEV3_TEST_ROOT!, "dev3-ext-"));
		mkdirSync(join(foreign, "keep"));
		writeFileSync(join(foreign, "keep", "a"), "");
		removeExtensionDevRoot(foreign);
		expect(existsSync(join(foreign, "keep", "a"))).toBe(true);
	});
});
