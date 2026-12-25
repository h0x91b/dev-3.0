/**
 * Debug → Feature Flags. What must hold: the values shown are the ones bun gates
 * code on (re-read while the window is open), the id shown is the one PostHog
 * evaluates this renderer as (copyable, masked in streamer mode), a disagreement
 * with the host's stored id is surfaced rather than hidden, and Refresh reports
 * whether an answer actually arrived.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import { I18nProvider } from "../i18n";

const { state } = vi.hoisted(() => ({
	state: {
		flags: { "remote-terminal-latency": false } as Record<string, boolean>,
		storedId: "01234567-89ab-cdef",
		evaluatingId: "01234567-89ab-cdef",
		answered: true,
	},
}));

vi.mock("../rpc", () => ({
	api: {
		request: {
			getFeatureFlags: vi.fn(() => Promise.resolve(state.flags)),
			// The host's own copy of the id — normally identical to the evaluating one.
			resolveAnalyticsDistinctId: vi.fn(() => Promise.resolve({ distinctId: state.storedId })),
		},
	},
	isElectrobun: true,
}));

const { reload } = vi.hoisted(() => ({ reload: vi.fn(() => Promise.resolve(state.answered)) }));

vi.mock("../feature-flags", () => ({
	refreshFeatureFlagsNow: reload,
	evaluatingDistinctId: () => state.evaluatingId,
}));

import FeatureFlagsModal from "../components/FeatureFlagsModal";

function renderModal(onClose = vi.fn()) {
	return render(
		<I18nProvider>
			<FeatureFlagsModal onClose={onClose} />
		</I18nProvider>,
	);
}

beforeEach(() => {
	state.flags = { "remote-terminal-latency": false };
	state.storedId = "01234567-89ab-cdef";
	state.evaluatingId = "01234567-89ab-cdef";
	state.answered = true;
	vi.clearAllMocks();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("FeatureFlagsModal", () => {
	// The bug this window exists to catch: the host handing over its id can fail,
	// and then targeting the displayed id silently matches nobody.
	it("surfaces a disagreement between the evaluating id and the host's stored one", async () => {
		state.evaluatingId = "renderer-minted-id";
		state.storedId = "host-stored-id";
		renderModal();

		await screen.findByText("renderer-minted-id");
		await waitFor(() => expect(screen.getByText(/host-stored-id/)).toBeInTheDocument());
	});

	it("masks the distinct id in streamer mode", async () => {
		renderModal();
		const id = await screen.findByText("01234567-89ab-cdef");
		expect(id).toHaveClass("streamer-private");
	});

	it("asks PostHog for fresh values instead of waiting out the timer", async () => {
		const user = userEvent.setup();
		renderModal();

		await user.click(await screen.findByRole("button", { name: "Refresh now" }));
		expect(reload).toHaveBeenCalled();
	});
});
