import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { HarnessUsage } from "../../../shared/harness-conversation";
import type { AgentRateLimitSnapshot } from "../../../shared/rate-limits";
import { I18nProvider } from "../../i18n";
import ComposerUsageMeter, { type MeterModel } from "../ComposerUsageMeter";

const WINDOW = 200_000;
const usage = (contextTokens: number | null, extra: Partial<HarnessUsage> = {}): HarnessUsage => ({
	tokens: { input: 10_000, output: 500, cacheRead: 0, cacheWrite: 0 },
	contextTokens,
	model: null,
	costUsd: null,
	subscription: false,
	replies: 2,
	freedTokens: 0,
	contextFreed: 0,
	...extra,
});

function renderMeter(value: HarnessUsage | null, on: number | MeterModel | undefined, accountLimits: AgentRateLimitSnapshot | null = null) {
	const model = typeof on === "number" ? { contextWindow: on } : on;
	render(
		<I18nProvider>
			<div className="dev3-ui" data-composer-card>
				<ComposerUsageMeter usage={value} usageError={null} model={model} accountLimits={accountLimits} onOpen={() => {}} openSignal={0} />
			</div>
		</I18nProvider>,
	);
	return screen.getByTestId("harness-usage-meter");
}

const pie = (meter: HTMLElement) => meter.querySelector('circle[pathLength="100"]');
const gaugeArc = () => screen.getByTestId("harness-usage").querySelector(".usage-gauge-arc");

async function openPanel(meter: HTMLElement) {
	fireEvent.click(meter);
	await waitFor(() => expect(meter).toHaveAttribute("aria-expanded", "true"));
}

describe("ComposerUsageMeter context fill", () => {
	it.each([
		{ used: 0, left: 100 },
		{ used: 15, left: 85 },
		{ used: 50, left: 50 },
		{ used: 85, left: 15 },
		{ used: 100, left: 0 },
	])("fills the pie and the panel's arc with the $used% used while the words keep $left% left", async ({ used, left }) => {
		const meter = renderMeter(usage((WINDOW * used) / 100), WINDOW);
		expect(meter).toHaveTextContent(`${left}% context left`);
		expect(pie(meter)).toHaveAttribute("stroke-dasharray", `${used} 100`);
		expect(pie(meter)).toHaveAttribute("data-used", String(used));
		await openPanel(meter);
		expect(screen.getByTestId("harness-usage-context")).toHaveTextContent(`${left}%left`);
		// An empty window draws no arc at all: a round cap would leave a dot.
		if (used === 0) expect(gaugeArc()).toBeNull();
		else expect(gaugeArc()).toHaveAttribute("stroke-dasharray", `${used} 100`);
	});

	it("matches the user's case: 41k of 272k is a 15% sector beside 85% context left", () => {
		const meter = renderMeter(usage(41_000), 272_000);
		expect(meter).toHaveAccessibleName(/^Usage: 41k tok\s*,\s*85% context left$/);
		expect(pie(meter)).toHaveAttribute("stroke-dasharray", "15 100");
		expect(meter.querySelector("circle.stroke-danger")).toBeNull();
	});

	describe("GPT-6.3 Astra on ChatGPT: progress toward compaction", () => {
		const limits = { window: 600_000, cleanupAt: 350_000, compactAt: 400_000 };
		const astra = { contextWindow: 600_000, limits };
		const context = () => screen.getByTestId("harness-usage-context");

		it("matches the user's case: 189k is 47% of the way to 400k, with 211k to go, and the 600k window named apart", async () => {
			const meter = renderMeter(usage(189_000, { limits }), astra);
			expect(meter).toHaveAccessibleName(/^Usage: 189k tok\s*,\s*53% left until compaction$/);
			expect(pie(meter)).toHaveAttribute("stroke-dasharray", "47 100");
			await openPanel(meter);
			expect(gaugeArc()).toHaveAttribute("stroke-dasharray", "47 100");
			expect(context()).toHaveTextContent("53%left");
			expect(context()).toHaveTextContent(/189k\s*of 400k/);
			expect(context()).toHaveTextContent("211k until compaction");
			expect(screen.getByTestId("harness-usage-limits")).toHaveTextContent("Cleanup from 350k, compacts at 400k");
			expect(screen.getByTestId("harness-usage-window")).toHaveTextContent("Full window 600k");
			expect(context()).not.toHaveTextContent(/of 600k|free/);
		});

		it.each([
			{ tokens: 350_000, used: 88, left: 12, toGo: "50k", danger: false },
			{ tokens: 360_000, used: 90, left: 10, toGo: "40k", danger: true },
			{ tokens: 400_000, used: 100, left: 0, toGo: "0", danger: true },
			{ tokens: 450_000, used: 100, left: 0, toGo: "0", danger: true },
		])("at $tokens tokens the arc is $used%, $toGo is left and the count stays true", async ({ tokens, used, left, toGo, danger }) => {
			const meter = renderMeter(usage(tokens, { limits }), astra);
			expect(meter).toHaveTextContent(`${left}% left until compaction`);
			expect(pie(meter)).toHaveAttribute("stroke-dasharray", `${used} 100`);
			expect(pie(meter)?.classList.contains("stroke-danger")).toBe(danger);
			await openPanel(meter);
			expect(context()).toHaveTextContent(new RegExp(`${tokens / 1000}k\\s*of 400k\\s*${toGo} until compaction`));
		});

		it("measures against the model's own point before its first turn, and never by a point recorded on another window", () => {
			expect(renderMeter(usage(189_000), astra)).toHaveTextContent("53% left until compaction");
			cleanup();
			const capped = { contextWindow: 272_000, limits: { window: 272_000, cleanupAt: 217_600, compactAt: 255_616 } };
			expect(renderMeter(usage(189_000, { limits }), capped)).toHaveTextContent("26% left until compaction");
		});

		it("takes the next turn's point over the one the last turn ran with on the same window", async () => {
			const meter = renderMeter(usage(150_000, { limits }), { ...astra, limits: { ...limits, cleanupAt: 200_000, compactAt: 300_000 } });
			expect(meter).toHaveTextContent("50% left until compaction");
			await openPanel(meter);
			expect(screen.getByTestId("harness-usage-limits")).toHaveTextContent("Cleanup from 200k, compacts at 300k");
		});

		it("measures against the window when compaction is off", async () => {
			const off = { ...limits, compactAt: null };
			const meter = renderMeter(usage(300_000, { limits: off }), { ...astra, limits: off });
			expect(meter).toHaveTextContent("50% context left");
			await openPanel(meter);
			expect(context()).toHaveTextContent(/300k\s*of 600k/);
			expect(screen.getByTestId("harness-usage-limits")).toHaveTextContent("Cleanup from 350k");
			expect(screen.queryByTestId("harness-usage-window")).toBeNull();
		});

		it("leaves another model on its window, even one as large as the last Astra turn's", async () => {
			const meter = renderMeter(usage(189_000, { limits }), 600_000);
			expect(meter).toHaveTextContent("68% context left");
			await openPanel(meter);
			expect(context()).toHaveTextContent("411k free");
			expect(screen.queryByTestId("harness-usage-limits")).toBeNull();
		});
	});

	it("keeps the red warning on what is used, now with an almost full sector", async () => {
		const meter = renderMeter(usage(184_000), WINDOW);
		expect(meter).toHaveTextContent("8% context left");
		expect(pie(meter)).toHaveAttribute("stroke-dasharray", "92 100");
		expect(pie(meter)).toHaveClass("stroke-danger");
		await openPanel(meter);
		expect(gaugeArc()).toHaveClass("stroke-danger");
	});

	it("fills an estimate after the agent's edits by what is used, marked with ~", () => {
		const meter = renderMeter(usage(60_000, { contextFreed: 20_000 }), WINDOW);
		expect(meter).toHaveTextContent("~80% context left");
		expect(pie(meter)).toHaveAttribute("stroke-dasharray", "20 100");
	});

	it("keeps only the number inside the ring, with its caption under the ring", async () => {
		await openPanel(renderMeter(usage(WINDOW * 0.69), WINDOW));
		const ring = screen.getByTestId("harness-usage-context").querySelector("[data-gauge]")?.parentElement as HTMLElement;
		expect(ring).toHaveClass("place-items-center");
		expect(ring).toHaveTextContent(/^31%$/);
		expect(ring.nextElementSibling).toHaveTextContent(/^left$/);
	});

	it.each([
		{ state: "after a compaction", value: usage(null), contextWindow: WINDOW },
		{ state: "without a known window", value: usage(41_000), contextWindow: undefined },
		{ state: "before the first read", value: null, contextWindow: WINDOW },
	])("draws a dashed outline and no fill $state", ({ value, contextWindow }) => {
		const meter = renderMeter(value, contextWindow);
		expect(meter.querySelector('[data-ring="unknown"]')).not.toBeNull();
		expect(pie(meter)).toBeNull();
	});
});

describe("ComposerUsageMeter account limits", () => {
	const limits = (fiveHour: number, sevenDay: number): AgentRateLimitSnapshot => ({
		source: "claude",
		accountId: "acc-1",
		capturedAt: Date.now(),
		windows: [
			{ id: "seven_day", usedPercent: sevenDay, resetsAt: Date.now() + 3 * 86_400_000, windowMinutes: 10_080 },
			{ id: "five_hour", usedPercent: fiveHour, resetsAt: Date.now() + 2 * 3_600_000, windowMinutes: 300 },
		],
		creditsBalance: null,
		monthlyCredits: null,
		planType: null,
	});

	it("names both windows on the meter and lists them with their resets in the panel", async () => {
		const meter = renderMeter(usage(20_000), WINDOW, limits(42, 18));
		expect(meter).toHaveAccessibleName(/Account limits: 5h 42% used, 7d 18% used/);
		await openPanel(meter);
		const section = screen.getByTestId("harness-usage-account-limits");
		expect(section).toHaveTextContent(/5h42% used · resets in 2h/);
		expect(section).toHaveTextContent(/7d18% used · resets in 3d/);
	});

	it("shows them before the first reply too: they belong to the account, not the session", () => {
		renderMeter(usage(null, { replies: 0 }), WINDOW, limits(42, 18));
		expect(screen.getByTestId("harness-usage")).toHaveTextContent("No replies yet");
		expect(screen.getByTestId("harness-usage-account-limits")).toBeInTheDocument();
	});

	it("spells out the fullest window in a narrow row only from the warning point", () => {
		renderMeter(usage(20_000), WINDOW, limits(79, 18));
		expect(screen.getByTestId("harness-meter-limits").querySelector(".text-warning-strong")).toBeNull();
		cleanup();
		renderMeter(usage(20_000), WINDOW, limits(18, 80));
		expect(screen.getByTestId("harness-meter-limits").querySelector(":scope > .text-warning-strong")).toHaveTextContent("7d 80%");
	});

	it("shows nothing for an account with no known limits", () => {
		renderMeter(usage(20_000), WINDOW);
		expect(screen.queryByTestId("harness-meter-limits")).toBeNull();
		expect(screen.queryByTestId("harness-usage-account-limits")).toBeNull();
	});
});
