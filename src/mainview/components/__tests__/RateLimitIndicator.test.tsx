import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n";
import RateLimitIndicator from "../RateLimitIndicator";
import type { AgentAccountsState } from "../../../shared/agent-accounts";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			getAgentRateLimits: vi.fn(),
			listAgentAccounts: vi.fn(),
		},
	},
}));

import { api } from "../../rpc";

const mockedGet = api.request.getAgentRateLimits as ReturnType<typeof vi.fn>;
const mockedAccounts = api.request.listAgentAccounts as ReturnType<typeof vi.fn>;

function emptyAccounts(): AgentAccountsState {
	return {
		claude: { accounts: [], activeId: null, systemConfigDir: "/home/me/.claude", systemIdentity: null },
		codex: { accounts: [], activeId: null, currentIdentity: null },
		omp: { accounts: [], activeId: null },
		pi: { accounts: [], activeId: null },
		agy: { supported: true, accounts: [], activeId: null },
	};
}

function getIndicator() {
	return screen.getByRole("button", { name: /Agent rate limits/ });
}

beforeEach(() => {
	mockedGet.mockReset();
	mockedAccounts.mockReset();
	mockedAccounts.mockResolvedValue(emptyAccounts());
});

describe("RateLimitIndicator project scope", () => {
	const request = api.request as unknown as Record<string, ReturnType<typeof vi.fn>>;

	function claudeReading(percent: number, configDir?: string) {
		return {
			source: "claude" as const,
			accountId: null,
			...(configDir ? { configDir } : {}),
			capturedAt: Date.now(),
			windows: [{ id: "five_hour", usedPercent: percent, resetsAt: Date.now() + 3_600_000, windowMinutes: 300 }],
			creditsBalance: null,
			monthlyCredits: null,
			planType: null,
		};
	}

	beforeEach(() => {
		mockedAccounts.mockResolvedValue(emptyAccounts());
		mockedGet.mockResolvedValue({
			generatedAt: Date.now(),
			snapshots: [claudeReading(91, "/p/app/.claude"), claudeReading(12)],
		});
		request.getProjectClaudeLogin = vi.fn().mockResolvedValue({ configDir: "/p/app/.claude", identity: null });
		request.listPinnedClaudeLogins = vi.fn().mockResolvedValue([
			{ configDir: "/p/app/.claude", identity: null, projectNames: ["app"], accountId: null },
			{ configDir: "/p/other/.claude", identity: null, projectNames: ["other"], accountId: null },
		]);
	});

	function renderIn(projectId: string | null) {
		return render(
			<I18nProvider>
				<RateLimitIndicator projectId={projectId} />
			</I18nProvider>,
		);
	}

	it("shows only the pinned login's usage inside a project that pins one", async () => {
		renderIn("app-id");
		expect(await screen.findByRole("button", { name: /91% used/ })).toBeTruthy();
		expect(request.getProjectClaudeLogin).toHaveBeenCalledWith({ projectId: "app-id", purpose: "usage" });
		await userEvent.click(getIndicator());
		expect(await screen.findByText("Project login (…/app/.claude)")).toBeTruthy();
		expect(screen.queryByText("Project login (…/other/.claude)")).toBeNull();
		expect(screen.queryByText(/12% used/)).toBeNull();
	});

	it("shows the default login, not other projects' pins, inside a project without one", async () => {
		request.getProjectClaudeLogin.mockResolvedValue({ configDir: null, identity: null });
		renderIn("plain-id");
		expect(await screen.findByRole("button", { name: /12% used/ })).toBeTruthy();
		await userEvent.click(getIndicator());
		expect(screen.queryByText(/Project login/)).toBeNull();
		expect(screen.queryByText(/91% used/)).toBeNull();
	});
});
