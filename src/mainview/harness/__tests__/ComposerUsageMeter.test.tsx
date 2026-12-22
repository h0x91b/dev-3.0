import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { HarnessUsage } from "../../../shared/harness-conversation";
import { I18nProvider } from "../../i18n";
import ComposerUsageMeter from "../ComposerUsageMeter";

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

function renderMeter(value: HarnessUsage | null, contextWindow: number | undefined) {
	render(
		<I18nProvider>
			<div className="dev3-ui" data-composer-card>
				<ComposerUsageMeter usage={value} usageError={null} contextWindow={contextWindow} onOpen={() => {}} openSignal={0} />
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

	it("names the token limits of a model on dev3's own window and turns red near its compaction point", async () => {
		const limits = { window: 600_000, cleanupAt: 350_000, compactAt: 400_000 };
		const meter = renderMeter(usage(360_000, { limits }), 600_000);
		expect(meter).toHaveTextContent("40% context left");
		expect(pie(meter)).toHaveClass("stroke-danger");
		await openPanel(meter);
		expect(screen.getByTestId("harness-usage-limits")).toHaveTextContent(/350k.*400k/);
	});

	it("is not red below 90% of the compaction point, and shows no limits of another window", async () => {
		const limits = { window: 600_000, cleanupAt: 350_000, compactAt: 400_000 };
		const meter = renderMeter(usage(200_000, { limits }), 272_000);
		expect(pie(meter)).not.toHaveClass("stroke-danger");
		await openPanel(meter);
		expect(screen.queryByTestId("harness-usage-limits")).toBeNull();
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
