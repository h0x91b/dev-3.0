import { afterEach, expect, it, vi } from "vitest";
import { sendAttentionReport } from "../attention-report";
import posthog from "../posthog";
import { api } from "../rpc";
import { _resetTelemetryRuntimeStateForTests, setRuntimeTelemetryOptOut } from "../telemetry";

vi.mock("../posthog", () => ({ default: { capture: vi.fn(), get_distinct_id: () => "anon" } }));
vi.mock("../rpc", () => ({ api: { request: { takeAttentionEvents: vi.fn() } } }));

afterEach(_resetTelemetryRuntimeStateForTests);

it("sends nothing once telemetry is switched off, even while the host is answering", async () => {
	const event = { name: "attention_day" as const, at: 0, appVersion: "1.2.3", properties: { questions: "1" } };
	const take = vi.mocked(api.request.takeAttentionEvents).mockResolvedValue([event]);
	await sendAttentionReport("canary");
	expect(posthog.capture).toHaveBeenCalledExactlyOnceWith("attention_day", { questions: "1", app_version: "canary-1.2.3" }, { timestamp: new Date(0) });

	take.mockImplementation(async () => {
		setRuntimeTelemetryOptOut(true);
		return [event];
	});
	await sendAttentionReport("canary");
	await sendAttentionReport("canary");
	expect(take).toHaveBeenCalledTimes(2);
	expect(posthog.capture).toHaveBeenCalledTimes(1);
});
