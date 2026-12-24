import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessRecovery } from "../../../shared/harness-conversation";
import { I18nProvider } from "../../i18n";
import { api } from "../../rpc";
import { RetryWait } from "../RetryWait";

vi.mock("../../rpc", () => ({ api: { request: { retryHarnessTurn: vi.fn(), stopHarnessRetry: vi.fn() } } }));

const request = vi.mocked(api.request);
const NOW = new Date("2026-12-24T12:31:00").getTime();

describe("the wait before dev3 tries again", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(NOW);
	});
	afterEach(() => vi.useRealTimers());

	const show = (wait: NonNullable<HarnessRecovery["wait"]>, over: Partial<HarnessRecovery> = {}) => {
		const refresh = vi.fn(async () => {});
		render(<I18nProvider><RetryWait projectId="p" taskId="t" recovery={{ runId: "r", action: "retry", reason: "provider", retries: 3, wait, ...over }} wait={wait} blocked={false} refresh={refresh} /></I18nProvider>);
		return refresh;
	};
	const press = async (name: string) => act(async () => screen.getByRole("button", { name }).click());

	it("counts down calmly: a status, not an alert", () => {
		show({ due: NOW + 90_000, offline: true });
		expect(screen.queryByRole("alert")).toBeNull();
		expect(screen.getByRole("status")).toHaveTextContent("Can’t reach the AI service");
		expect(screen.getByText("Trying again in 1:30")).toHaveAttribute("aria-live", "off");
		act(() => void vi.advanceTimersByTime(31_000));
		expect(screen.getByText("Trying again in 0:59")).toBeInTheDocument();
		act(() => void vi.advanceTimersByTime(60_000));
		expect(screen.getByText("Trying again…")).toBeInTheDocument();
	});

	it("names the time when it is far off, and the provider's own reason", () => {
		show({ due: NOW + 3 * 3_600_000, offline: false }, { failure: { kind: "rate-limit", provider: "anthropic", credential: "oauth", phase: "before-reply" } });
		expect(screen.getByText("Trying again at 15:31")).toBeInTheDocument();
		expect(screen.getByRole("heading")).toHaveTextContent("is limiting requests");
	});

	it("names the day too when it is not today", () => {
		show({ due: NOW + 3 * 86_400_000, offline: false });
		expect(screen.getByText(/^Trying again at Dec 27.*12:31$/)).toBeInTheDocument();
	});

	it("tries now and stops for this run, and says when that changed nothing", async () => {
		request.retryHarnessTurn.mockResolvedValue({ retried: true });
		request.stopHarnessRetry.mockResolvedValue({ stopped: false });
		const refresh = show({ due: NOW + 90_000, offline: false });
		expect(screen.getByRole("heading")).toHaveTextContent("The AI service has a problem");
		await press("Try now");
		expect(request.retryHarnessTurn).toHaveBeenCalledWith({ projectId: "p", taskId: "t", runId: "r" });
		expect(refresh).toHaveBeenCalledOnce();
		await press("Stop trying");
		expect(request.stopHarnessRetry).toHaveBeenCalledWith({ projectId: "p", taskId: "t", runId: "r" });
		expect(screen.getByText(/didn’t change anything/)).toBeInTheDocument();
	});
});
