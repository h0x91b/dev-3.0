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

	it("names each other build by pid and keeps the warning up until dismissed", async () => {
		consume.mockResolvedValue([
			{ pid: 51327, reason: "other-build", build: "1.64.0+old" },
			{ pid: 600, reason: "other-install" },
		]);
		await maybeShowRunningPeerNotice(t);
		expect(warning).toHaveBeenCalledTimes(2);
		expect(warning.mock.calls[0][0]).toBe('app.otherInstanceRunning {"pid":"51327","build":"1.64.0+old"}');
		expect(warning.mock.calls[1][0]).toBe('app.otherInstanceRunning {"pid":"600","build":"?"}');
		expect(warning.mock.calls[0][1]).toEqual({ durationMs: Infinity });
	});

	it("stays quiet when the host cannot be asked", async () => {
		consume.mockRejectedValue(new Error("rpc down"));
		await expect(maybeShowRunningPeerNotice(t)).resolves.toBeUndefined();
		expect(warning).not.toHaveBeenCalled();
	});
});
