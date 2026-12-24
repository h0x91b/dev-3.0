import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../rpc", () => ({
	api: { request: { consumeRunningPeerNotice: vi.fn() } },
}));
vi.mock("../toast", () => ({
	toast: { warning: vi.fn() },
}));

import { api } from "../rpc";
import { toast } from "../toast";
import { maybeShowRunningPeerNotice } from "../utils/runningPeerNotice";

const consume = api.request.consumeRunningPeerNotice as unknown as ReturnType<typeof vi.fn>;
const warning = toast.warning as unknown as ReturnType<typeof vi.fn>;
const t = ((key: string, vars?: Record<string, string>) => `${key} ${JSON.stringify(vars ?? {})}`) as never;

beforeEach(() => {
	consume.mockReset();
	warning.mockReset();
	vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("running peer notice", () => {
	it("says nothing when this is the only instance", async () => {
		consume.mockResolvedValue([]);
		await maybeShowRunningPeerNotice(t);
		expect(warning).not.toHaveBeenCalled();
	});

	it("names one other build by version and pid, and keeps the warning up until dismissed", async () => {
		consume.mockResolvedValue([{ pid: 51327, reason: "other-build", version: "1.64.0 (3f2a9c1)" }]);
		await maybeShowRunningPeerNotice(t);
		expect(warning).toHaveBeenCalledTimes(1);
		expect(warning.mock.calls[0][0]).toBe('app.otherInstanceRunning {"pid":"51327","version":"1.64.0 (3f2a9c1)"}');
		expect(warning.mock.calls[0][1]).toEqual({ background: true, durationMs: Infinity });
	});

	it("calls another install an install, not a build", async () => {
		consume.mockResolvedValue([{ pid: 600, reason: "other-install", version: "1.65.2 (30fdc30)" }]);
		await maybeShowRunningPeerNotice(t);
		expect(warning.mock.calls[0][0]).toBe('app.otherInstallRunning {"pid":"600"}');
	});

	it("names an older build without a version", async () => {
		consume.mockResolvedValue([{ pid: 602, reason: "older-build" }]);
		await maybeShowRunningPeerNotice(t);
		expect(warning.mock.calls[0][0]).toBe('app.otherInstanceRunningOlder {"pid":"602"}');
	});

	it("merges several peers into one toast", async () => {
		consume.mockResolvedValue([
			{ pid: 51327, reason: "other-build", version: "1.64.0 (3f2a9c1)" },
			{ pid: 600, reason: "other-install" },
			{ pid: 602, reason: "older-build" },
		]);
		await maybeShowRunningPeerNotice(t);
		expect(warning).toHaveBeenCalledTimes(1);
		expect(warning.mock.calls[0][0]).toBe('app.otherInstancesRunning {"pids":"51327, 600, 602"}');
	});

	it("stays quiet when the host cannot be asked", async () => {
		consume.mockRejectedValue(new Error("rpc down"));
		await expect(maybeShowRunningPeerNotice(t)).resolves.toBeUndefined();
		expect(warning).not.toHaveBeenCalled();
	});
});
