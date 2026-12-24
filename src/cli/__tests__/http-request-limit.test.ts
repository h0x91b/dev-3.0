import { describe, expect, it, vi } from "vitest";
import { restartWithHttpRequestLimit, type RestartTarget } from "../http-request-limit";
import { HTTP_LIMIT_RESTARTED_ENV, HTTP_REQUEST_LIMIT, HTTP_REQUEST_LIMIT_ENV } from "../../shared/http-request-limit";

function target(overrides: Partial<RestartTarget> = {}): RestartTarget {
	return { platform: "linux", pid: 77, env: { HOME: "/home/me" }, execPath: "/opt/dev3/dev3", execve: vi.fn(), ...overrides };
}

describe("restartWithHttpRequestLimit", () => {
	it("replaces the process with itself, keeping its environment", () => {
		const t = target();
		restartWithHttpRequestLimit(["remote", "--no-detach"], t);
		expect(t.execve).toHaveBeenCalledWith("/opt/dev3/dev3", ["/opt/dev3/dev3", "remote", "--no-detach"], {
			HOME: "/home/me",
			[HTTP_REQUEST_LIMIT_ENV]: String(HTTP_REQUEST_LIMIT),
			[HTTP_LIMIT_RESTARTED_ENV]: "77",
		});
	});

	it("does not restart a second time", () => {
		const t = target({ env: { [HTTP_REQUEST_LIMIT_ENV]: String(HTTP_REQUEST_LIMIT) } });
		restartWithHttpRequestLimit(["remote"], t);
		expect(t.execve).not.toHaveBeenCalled();
	});

	it("never restarts the same process twice, even when the limit did not arrive", () => {
		const same = target({ env: { [HTTP_LIMIT_RESTARTED_ENV]: "77" } });
		restartWithHttpRequestLimit(["remote"], same);
		expect(same.execve).not.toHaveBeenCalled();
		const inherited = target({ env: { [HTTP_LIMIT_RESTARTED_ENV]: "12" } });
		restartWithHttpRequestLimit(["remote"], inherited);
		expect(inherited.execve).toHaveBeenCalledOnce();
	});

	it("replaces a limit left by an older version", () => {
		const t = target({ env: { [HTTP_REQUEST_LIMIT_ENV]: "300" } });
		restartWithHttpRequestLimit(["remote"], t);
		expect(t.execve).toHaveBeenCalledOnce();
	});

	it("goes on without a restart on Windows and on a Bun without execve", () => {
		const windows = target({ platform: "win32" });
		restartWithHttpRequestLimit(["remote"], windows);
		expect(windows.execve).not.toHaveBeenCalled();
		expect(() => restartWithHttpRequestLimit(["remote"], target({ execve: undefined }))).not.toThrow();
	});

	it("goes on with the old limit when the restart is refused", () => {
		const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		const execve = vi.fn(() => { throw new Error("EPERM"); });
		expect(() => restartWithHttpRequestLimit(["remote"], target({ execve }))).not.toThrow();
		expect(stderr).toHaveBeenCalledWith(expect.stringContaining("EPERM"));
		stderr.mockRestore();
	});
});
