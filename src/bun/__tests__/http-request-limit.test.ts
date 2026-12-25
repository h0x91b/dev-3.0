import { describe, expect, it, vi } from "vitest";
import { HTTP_LIMIT_RESTARTED_ENV } from "../../shared/http-request-limit";
import { restartPrelude, withRestartPrelude } from "../packaged-http-request-limit";

describe("packaged launch", () => {
	function runPrelude(env: Record<string, string>, execve = vi.fn()) {
		const consoleError = vi.fn();
		const fake = { env, pid: 77, execve, execPath: "/App/MacOS/bun", argv0: "./bun", argv: ["/App/MacOS/bun", "/App/Resources/main.js"] };
		new Function("process", "console", restartPrelude())(fake, { error: consoleError });
		return { execve, consoleError };
	}

	it("never restarts the same process twice, even when the limit did not arrive", () => {
		expect(runPrelude({ [HTTP_LIMIT_RESTARTED_ENV]: "77" }).execve).not.toHaveBeenCalled();
		expect(runPrelude({ [HTTP_LIMIT_RESTARTED_ENV]: "12" }).execve).toHaveBeenCalledOnce();
	});

	it("starts the app anyway when the restart fails", () => {
		const { consoleError } = runPrelude({}, vi.fn(() => { throw new Error("E2BIG"); }));
		expect(consoleError).toHaveBeenCalledOnce();
	});

	it("fails the build when Electrobun changes the head of main.js", () => {
		expect(() => withRestartPrelude("console.log(1)")).toThrow(/@bun/);
	});
});
