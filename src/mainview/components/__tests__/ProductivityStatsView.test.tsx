import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProductivityStatEvent } from "../../../shared/types";
import { I18nProvider } from "../../i18n";
import ProductivityStatsView from "../ProductivityStatsView";

vi.mock("../../rpc", () => ({
	api: { request: { getProductivityStats: vi.fn(), getAgentUsage: vi.fn(), getAgents: vi.fn() } },
}));

import { api } from "../../rpc";
const mockGet = api.request.getProductivityStats as unknown as ReturnType<typeof vi.fn>;
const mockUsage = api.request.getAgentUsage as unknown as ReturnType<typeof vi.fn>;
const mockAgents = api.request.getAgents as unknown as ReturnType<typeof vi.fn>;

const DAY = 86_400_000;

function ev(over: Partial<ProductivityStatEvent> = {}): ProductivityStatEvent {
	return {
		taskId: "t" + Math.round(Math.random() * 1e9),
		seq: 1,
		projectId: "p1",
		projectName: "Proj A",
		projectKind: "git",
		title: "task",
		status: "completed",
		createdAt: new Date(Date.now() - 3 * DAY).toISOString(),
		movedAt: new Date(Date.now() - 1 * DAY).toISOString(),
		lifecycleStartedAt: new Date(Date.now() - 2 * DAY).toISOString(),
		insertions: 10,
		deletions: 2,
		files: 1,
		liveStats: false,
		agentId: "claude",
		configId: "config-auto-opus",
		groupId: null,
		variantIndex: null,
		statusEnteredAt: null,
		focusMs: 0,
		focusByHour: {},
		movements: [],
		movementsDropped: 0,
		hibernated: false,
		...over,
	};
}

function renderView() {
	return render(
		<I18nProvider>
			<ProductivityStatsView navigate={vi.fn()} goBack={vi.fn()} canGoBack={false} />
		</I18nProvider>,
	);
}

describe("ProductivityStatsView", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
		// Default: no agent usage on disk (the two usage counters stay hidden).
		mockUsage.mockResolvedValue({ days: [], generatedAt: new Date().toISOString(), hasUnpricedModels: false });
		mockAgents.mockResolvedValue([]);
	});

	it("splits real API key spend from plan-covered and unknown-billing cost, never adding unknown to either", async () => {
		mockGet.mockResolvedValue({ events: [ev()], generatedAt: new Date().toISOString() });
		const now = new Date();
		const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
		mockUsage.mockResolvedValue({
			days: [
				{
					date: `${now.getFullYear()}-01-01`,
					startMs: midnight,
					source: "claude",
					inputTokens: 1_000_000,
					outputTokens: 500_000,
					cacheCreationInputTokens: 0,
					cacheReadInputTokens: 0,
					costUsd: 17.5,
					apiCostUsd: 2.25,
					subscriptionCostUsd: 12,
					unclassifiedCostUsd: 3.25,
					fullyPriced: true,
				},
			],
			generatedAt: new Date().toISOString(),
			hasUnpricedModels: false,
		});
		renderView();
		expect(await screen.findByText("Tokens used")).toBeInTheDocument();
		const figure = (label: string) => screen.getByText(label).previousElementSibling?.textContent;
		await waitFor(() => expect(figure("API key spend")).toBe("$2.25"));
		expect(figure("~Covered by subscriptions")).toBe("$12.00");
		expect(figure("~Billing unknown")).toBe("$3.25");
		expect(screen.queryByText("$17.50")).not.toBeInTheDocument();
	});
});

