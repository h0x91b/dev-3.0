import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ConnectionQualityIndicator from "../ConnectionQualityIndicator";
import { CONNECTION_QUALITY_EVENT } from "../../connection-quality";
import type { QualityStats } from "../../../shared/connection-quality";
import { I18nProvider } from "../../i18n";

vi.mock("../../connection-quality", async () => {
	const actual = await vi.importActual<typeof import("../../connection-quality")>("../../connection-quality");
	return {
		...actual,
		startConnectionQualitySampling: vi.fn(() => null),
		getConnectionQuality: vi.fn(() => ({
			count: 0,
			lost: 0,
			p50: 0,
			p95: 0,
			jitter: 0,
			serverP50: null,
			networkP50: null,
			verdict: "good" as const,
			recent: [],
		})),
	};
});

function stats(over: Partial<QualityStats> = {}): QualityStats {
	return {
		count: 12,
		lost: 0,
		p50: 42,
		p95: 61,
		jitter: 6,
		serverP50: 2,
		networkP50: 40,
		verdict: "good",
		recent: [40, 44, 42, 41, 43],
		...over,
	};
}

function mount(variant: "bar" | "menu" = "bar") {
	return render(
		<I18nProvider>
			<ConnectionQualityIndicator variant={variant} />
		</I18nProvider>,
	);
}

function publish(next: QualityStats) {
	window.dispatchEvent(new CustomEvent(CONNECTION_QUALITY_EVENT, { detail: next }));
}

describe("ConnectionQualityIndicator", () => {
	beforeEach(() => {
		// The renderer test setup reports browser-remote by default, which is the
		// only mode this widget exists in.
		delete (window as any).__electrobunWebviewId;
	});

	it("masks the address it shows, which names the tunnel", async () => {
		const user = userEvent.setup();
		mount();
		publish(stats({ verdict: "bad", p50: 900 }));
		await user.hover(await screen.findByTestId("connection-quality-indicator"));
		const pop = await screen.findByTestId("connection-quality-popover");
		expect(pop.querySelector(".streamer-private")).not.toBeNull();
	});
});
