import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HarnessTranscriptMessage, HarnessTurnStats } from "../../../shared/harness-conversation";
import { I18nProvider } from "../../i18n";
import { runLastMessages } from "../run-scope";
import { cachedPercent, formatClock, workMs } from "../turn-figures";
import { TurnStatus } from "../TurnStatus";

const stats = (over: Partial<HarnessTurnStats> = {}): HarnessTurnStats => ({
	elapsedMs: 42_000,
	waitedMs: 0,
	modelCalls: 2,
	toolCalls: 3,
	failedToolCalls: 1,
	tokens: { input: 1_000, output: 500, cacheRead: 9_000, cacheWrite: 0 },
	subagentTokens: 0,
	costUsd: 0.21,
	...over,
});

afterEach(() => vi.restoreAllMocks());

describe("turn figures (parity W2)", () => {
	it("times the agent's own work only, and reads 0:42, 12:05, 1:02:10", () => {
		expect(workMs({ elapsedMs: 52_000, waitedMs: 10_000 })).toBe(42_000);
		expect(workMs({ elapsedMs: 1_000, waitedMs: 5_000 })).toBe(0);
		expect([formatClock(42_400), formatClock(725_000), formatClock(3_730_000), formatClock(-5)]).toEqual(["0:42", "12:05", "1:02:10", "0:00"]);
	});

	it("names the cached share only when the provider reported a cache", () => {
		expect(cachedPercent(stats())).toBe(90);
		expect(cachedPercent(stats({ tokens: { input: 5_000, output: 10, cacheRead: 0, cacheWrite: 0 } }))).toBeNull();
	});

	it("foots each ended run under the last message it wrote, never the running one", () => {
		const at = (s: number) => `2026-12-20T10:00:${String(s).padStart(2, "0")}.000Z`;
		const messages: HarnessTranscriptMessage[] = [
			{ id: "u0", role: "user", text: "a", at: at(0) },
			{ id: "a0", role: "assistant", at: at(1), blocks: [] },
			{ id: "a0b", role: "assistant", at: at(2), blocks: [] },
			{ id: "u1", role: "user", text: "b", at: at(5) },
			{ id: "a1", role: "assistant", at: at(6), blocks: [] },
		];
		const starts = new Map([["run-1", at(5)], ["run-0", at(0)]]);
		expect([...runLastMessages(messages, starts, null)]).toEqual([[2, "run-0"], [4, "run-1"]]);
		expect([...runLastMessages(messages, starts, "run-1")]).toEqual([[2, "run-0"]]);
	});
});

describe("TurnStatus", () => {
	const renderStatus = () =>
		render(
			<I18nProvider>
				<TurnStatus label="Running bash…" stats={stats()} receivedAt={1_000} />
			</I18nProvider>,
		);

	it("ticks on from the host's push", () => {
		vi.spyOn(performance, "now").mockReturnValue(4_000);
		renderStatus();
		expect(screen.getByTestId("harness-working-figures")).toHaveTextContent(/^0:45·3 tools·11k tok·90% cached·\$0\.21$/);
	});

	it("announces the phase only: the seconds and figures stay out of the live region", () => {
		vi.spyOn(performance, "now").mockReturnValue(1_000);
		renderStatus();
		expect(screen.getByRole("status")).toHaveTextContent(/^Running bash…$/);
		expect(screen.getByTestId("harness-working-figures")).toHaveAttribute("aria-hidden", "true");
		// The figures a narrow column drops are still in the tooltip and read out in full.
		expect(screen.getByTestId("harness-working").title).toBe("Model calls: 2, tool calls: 3, failed: 1; input 1.0k, cached 9.0k, written to cache 0, output 500");
	});
});
