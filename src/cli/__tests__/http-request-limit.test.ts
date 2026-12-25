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

	it("never restarts the same process twice, even when the limit did not arrive", () => {
		const same = target({ env: { [HTTP_LIMIT_RESTARTED_ENV]: "77" } });
		restartWithHttpRequestLimit(["remote"], same);
		expect(same.execve).not.toHaveBeenCalled();
		const inherited = target({ env: { [HTTP_LIMIT_RESTARTED_ENV]: "12" } });
		restartWithHttpRequestLimit(["remote"], inherited);
		expect(inherited.execve).toHaveBeenCalledOnce();
	});
});
