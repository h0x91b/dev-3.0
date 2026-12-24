import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BUN_DEFAULT_HTTP_REQUEST_LIMIT, HTTP_LIMIT_RESTARTED_ENV, HTTP_REQUEST_LIMIT, HTTP_REQUEST_LIMIT_ENV, takeHttpRequestLimit } from "../../shared/http-request-limit";
import { launchDotEnv, restartPrelude, withRestartPrelude } from "../packaged-http-request-limit";

const ROOT = resolve(import.meta.dirname, "../../..");

describe("takeHttpRequestLimit", () => {
	it("reports the launch value and takes the variable away from every child", () => {
		const env: Record<string, string | undefined> = { [HTTP_REQUEST_LIMIT_ENV]: "2048", [HTTP_LIMIT_RESTARTED_ENV]: "77", HOME: "/h" };
		expect(takeHttpRequestLimit(env)).toBe(2048);
		expect(env).toEqual({ HOME: "/h" });
	});

	it.each([undefined, "", "0", "65536", "abc", "12.5", "-1"])("reports Bun's default for %j, which Bun ignores", (value) => {
		expect(takeHttpRequestLimit({ [HTTP_REQUEST_LIMIT_ENV]: value })).toBe(BUN_DEFAULT_HTTP_REQUEST_LIMIT);
	});

	it.each(["src/bun/index.ts", "src/bun/headless-entry.ts"])("runs in %s before anything is spawned", (entry) => {
		const source = readFileSync(resolve(ROOT, entry), "utf8");
		const taken = source.indexOf("takeHttpRequestLimit(process.env)");
		expect(taken).toBeGreaterThan(0);
		expect(taken).toBeLessThan(source.indexOf("resetEnvFromDev3Pane(process.env)"));
	});
});

describe("packaged launch", () => {
	it("writes the .env line Bun reads from the launcher's cwd", () => {
		expect(launchDotEnv()).toBe(`BUN_CONFIG_MAX_HTTP_REQUESTS=${HTTP_REQUEST_LIMIT}\n`);
	});

	function runPrelude(env: Record<string, string>, execve = vi.fn()) {
		const consoleError = vi.fn();
		const fake = { env, pid: 77, execve, execPath: "/App/MacOS/bun", argv0: "./bun", argv: ["/App/MacOS/bun", "/App/Resources/main.js"] };
		new Function("process", "console", restartPrelude())(fake, { error: consoleError });
		return { execve, consoleError };
	}

	it("restarts main.js once with the limit and Electrobun's own argv0", () => {
		const { execve } = runPrelude({ HOME: "/h" });
		expect(execve).toHaveBeenCalledWith("/App/MacOS/bun", ["./bun", "/App/Resources/main.js"], {
			HOME: "/h",
			[HTTP_REQUEST_LIMIT_ENV]: String(HTTP_REQUEST_LIMIT),
			[HTTP_LIMIT_RESTARTED_ENV]: "77",
		});
		expect(runPrelude({ [HTTP_REQUEST_LIMIT_ENV]: String(HTTP_REQUEST_LIMIT) }).execve).not.toHaveBeenCalled();
	});

	it("never restarts the same process twice, even when the limit did not arrive", () => {
		expect(runPrelude({ [HTTP_LIMIT_RESTARTED_ENV]: "77" }).execve).not.toHaveBeenCalled();
		expect(runPrelude({ [HTTP_LIMIT_RESTARTED_ENV]: "12" }).execve).toHaveBeenCalledOnce();
	});

	it("starts the app anyway when the restart fails", () => {
		const { consoleError } = runPrelude({}, vi.fn(() => { throw new Error("E2BIG"); }));
		expect(consoleError).toHaveBeenCalledOnce();
	});

	it("fits the main.js of the installed Electrobun, once", () => {
		const mainJs = readFileSync(resolve(ROOT, "node_modules/electrobun/dist/main.js"), "utf8");
		const patched = withRestartPrelude(mainJs);
		expect(patched.startsWith(`// @bun\n${restartPrelude()}`)).toBe(true);
		expect(patched).toContain(mainJs.slice("// @bun\n".length));
		expect(withRestartPrelude(patched)).toBe(patched);
	});

	it("fails the build when Electrobun changes the head of main.js", () => {
		expect(() => withRestartPrelude("console.log(1)")).toThrow(/@bun/);
	});
});
