import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n";
import { OPEN_SETTINGS_SECTION_EVENT } from "../../state";
import RateLimitIndicator from "../RateLimitIndicator";
import type { AgentRateLimitsReport } from "../../../shared/rate-limits";
import { parseCodexRateLimits } from "../../../shared/rate-limits";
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

function report(percent: number): AgentRateLimitsReport {
	return {
		generatedAt: Date.now(),
		snapshots: [
			{
				source: "claude",
				capturedAt: Date.now(),
				windows: [
					{ id: "five_hour", usedPercent: 5, resetsAt: Date.now() + 3_600_000, windowMinutes: 300 },
					{ id: "seven_day", usedPercent: percent, resetsAt: Date.now() + 86_400_000, windowMinutes: 10080 },
				],
				creditsBalance: null,
				monthlyCredits: null,
				planType: null,
			},
		],
	};
}

function renderIndicator() {
	return render(
		<I18nProvider>
			<RateLimitIndicator />
		</I18nProvider>,
	);
}

function getIndicator() {
	return screen.getByRole("button", { name: /Agent rate limits/ });
}

/** Per-account details live in the pill's own flyout panel. Hover opens it
 *  read-only; the CLICK pins it, and pinned is what makes its rows choosable. */
async function openUsagePanel() {
	await userEvent.click(getIndicator());
	return await screen.findByTestId("agent-usage-panel");
}

beforeEach(() => {
	mockedGet.mockReset();
	mockedAccounts.mockReset();
	mockedAccounts.mockResolvedValue(emptyAccounts());
});

describe("RateLimitIndicator", () => {
	it("colours and words the pill by the windows it shows, not by agy's hidden other-model buckets", async () => {
		const resetsAt = Date.now() + 3_600_000;
		mockedGet.mockResolvedValue({
			generatedAt: Date.now(),
			snapshots: [{
				source: "agy",
				accountId: "k1",
				capturedAt: Date.now(),
				activeAt: Date.now(),
				windows: [
					{ id: "gemini-5h", usedPercent: 10, resetsAt, windowMinutes: 300 },
					{ id: "gemini-weekly", usedPercent: 20, resetsAt, windowMinutes: 10080 },
					{ id: "3p-5h", usedPercent: 97, resetsAt, windowMinutes: 300 },
					{ id: "3p-weekly", usedPercent: 91, resetsAt, windowMinutes: 10080 },
				],
				creditsBalance: null,
				monthlyCredits: null,
				planType: null,
			}],
		});
		renderIndicator();
		const pill = await screen.findByRole("button", { name: /Agent rate limits/ });
		expect(pill.getAttribute("aria-label")).toContain("20% used");
		expect(pill.getAttribute("aria-label")).not.toContain("97%");
		expect(pill.className).toContain("text-fg-3");
		expect(pill.className).not.toContain("text-danger");
		expect(pill.textContent).toContain("5h10%");
		expect(pill.textContent).not.toContain("97%");
	});

	it("renders nothing while no rate-limit data exists", async () => {
		mockedGet.mockResolvedValue({ generatedAt: Date.now(), snapshots: [] });
		const { container } = renderIndicator();
		await act(async () => {});
		expect(container.querySelector("button")).toBeNull();
	});

	it("keeps a neutral pill as the panel's way in while opted-in Kimi providers have no reading", async () => {
		mockedGet.mockResolvedValue({
			generatedAt: Date.now(),
			snapshots: [],
			usageProviders: [{ id: "k1", label: "Kimi A", source: "kimi-code" }],
		});
		renderIndicator();
		await act(async () => {});
		const pill = screen.getByRole("button", { name: "Agent rate limits: no recent data. Open agent usage and accounts" });
		expect(pill.className).toContain("text-fg-3");
		expect(pill.textContent).toBe("");
		await userEvent.click(pill);
		const panel = await screen.findByTestId("agent-usage-panel");
		expect(within(panel).getByText("Kimi A")).toBeTruthy();
		expect(within(panel).getByText("no recent data")).toBeTruthy();
	});

	it("holds no empty pill up for a Kimi provider that has no API key", async () => {
		mockedGet.mockResolvedValue({
			generatedAt: Date.now(),
			snapshots: [],
			usageProviders: [{ id: "k1", label: "Kimi A", source: "kimi-code", missingKey: true }],
		});
		const { container } = renderIndicator();
		await act(async () => {});
		expect(container.querySelector("button")).toBeNull();
	});

	it("keeps the neutral pill when the only other reading is credits-only Codex", async () => {
		const credits = parseCodexRateLimits(
			{ primary: null, secondary: null, credits: { has_credits: true, unlimited: false, balance: "42.5" } },
			Date.now(),
		)!;
		mockedGet.mockResolvedValue({
			generatedAt: Date.now(),
			snapshots: [credits],
			usageProviders: [{ id: "k1", label: "Kimi A", source: "kimi-code" }],
		});
		renderIndicator();
		await act(async () => {});
		expect(screen.getByRole("button", { name: "Agent rate limits: no recent data. Open agent usage and accounts" })).toBeTruthy();
	});

	it("shows the worst window percentage from the latest active account", async () => {
		mockedGet.mockResolvedValue(report(42));
		renderIndicator();
		await act(async () => {});
		expect(screen.getByText("42%")).toBeTruthy();
		expect(getIndicator().className).toContain("text-fg-3");
	});

	it("compact mode keeps the mini bars but drops the percent text", async () => {
		mockedGet.mockResolvedValue(report(42));
		render(
			<I18nProvider>
				<RateLimitIndicator compact />
			</I18nProvider>,
		);
		await act(async () => {});
		const pill = getIndicator();
		expect(pill.querySelector("[aria-hidden='true']")).toBeTruthy();
		expect(screen.queryByText("42%")).toBeNull();
	});

	it("ignores a more-used window from an older account", async () => {
		const now = Date.now();
		mockedGet.mockResolvedValue({
			generatedAt: now,
			snapshots: [
				{
					source: "codex",
					accountId: "exhausted",
					capturedAt: now - 1_000,
					activeAt: now - 1_000,
					windows: [{ id: "primary", usedPercent: 100, resetsAt: now + 3_600_000, windowMinutes: 300 }],
					creditsBalance: null,
					monthlyCredits: null,
					planType: null,
				},
				{
					source: "claude",
					accountId: "latest",
					capturedAt: now,
					activeAt: now,
					windows: [{ id: "five_hour", usedPercent: 29, resetsAt: now + 3_600_000, windowMinutes: 300 }],
					creditsBalance: null,
					monthlyCredits: null,
					planType: null,
				},
			],
		});
		renderIndicator();
		await act(async () => {});

		expect(screen.getByText("29%")).toBeTruthy();
		expect(screen.queryByText("100%")).toBeNull();
		expect(getIndicator().className).toContain("text-fg-3");
	});

	it("keeps another account's limits on the pill when the newest reading reported none", async () => {
		const now = Date.now();
		const limits = report(42).snapshots[0];
		mockedGet.mockResolvedValue({
			generatedAt: now,
			snapshots: [
				{ ...limits, accountId: "max", capturedAt: now - 60_000, activeAt: now - 60_000 },
				{ source: "claude", accountId: "ent", capturedAt: now, activeAt: now, windows: [], creditsBalance: null, monthlyCredits: null, planType: null },
			],
		});
		renderIndicator();
		await act(async () => {});
		expect(screen.getByText("42%")).toBeTruthy();
	});

	it("stays hidden when the only reading reported no limits", async () => {
		const now = Date.now();
		mockedGet.mockResolvedValue({
			generatedAt: now,
			snapshots: [{ source: "claude", capturedAt: now, windows: [], creditsBalance: null, monthlyCredits: null, planType: null }],
		});
		const { container } = renderIndicator();
		await act(async () => {});
		expect(container.querySelector("button")).toBeNull();
	});

	it("shows unlimited latest accounts as 0% used", async () => {
		const now = Date.now();
		mockedGet.mockResolvedValue({
			generatedAt: now,
			snapshots: [
				{
					source: "claude",
					capturedAt: now - 1_000,
					activeAt: now - 1_000,
					windows: [{ id: "five_hour", usedPercent: 100, resetsAt: now + 3_600_000, windowMinutes: 300 }],
					creditsBalance: null,
					monthlyCredits: null,
					planType: null,
				},
				{
					source: "codex",
					capturedAt: now,
					activeAt: now,
					windows: [],
					creditsBalance: "unlimited",
					monthlyCredits: null,
					planType: "enterprise",
				},
			],
		});
		renderIndicator();
		await act(async () => {});

		expect(screen.getByText("∞ unlimited")).toBeTruthy();
		expect(screen.queryByText("0%")).toBeNull();
		expect(getIndicator().getAttribute("aria-label")).toContain("Codex ∞ unlimited");
		expect(getIndicator().className).toContain("text-fg-3");
	});

	it("labels the header percentage as used so it is not ambiguous", async () => {
		mockedGet.mockResolvedValue(report(42));
		renderIndicator();
		await act(async () => {});
		// The number and the "used" qualifier sit in the same badge.
		expect(screen.getByText("42%")).toBeTruthy();
		expect(screen.getByText("used")).toBeTruthy();
		expect(getIndicator().getAttribute("aria-label")).toContain("42% used");
	});

	it("opens the usage panel anchored to the indicator, not a centred dialog", async () => {
		mockedGet.mockResolvedValue(report(42));
		renderIndicator();
		await act(async () => {});
		const panel = await openUsagePanel();
		// Anchored + portaled: fixed-position panel, no full-screen backdrop over the app.
		expect(panel.className).toContain("fixed");
		expect(panel.textContent).toContain("Claude");
		expect(document.querySelector(".bg-black\\/50")).toBeNull();
	});

	it("keeps the account rows inert while the panel is only hovered", async () => {
		mockedGet.mockResolvedValue(report(42));
		mockedAccounts.mockResolvedValue({
			claude: {
				accounts: [
					{ id: "work", kind: "claude", label: "Work Claude", identity: null, auth: "oauth", api: null, createdAt: 0 },
				],
				activeId: null,
				systemConfigDir: "/home/me/.claude", systemIdentity: null,
			},
			codex: { accounts: [], activeId: null, currentIdentity: null },
		});
		renderIndicator();
		await act(async () => {});
		// Hover only — the gesture a pointer passing through the header makes.
		await userEvent.hover(getIndicator());
		const panel = await screen.findByTestId("agent-usage-panel");
		const rows = panel.querySelectorAll("[role='radio']");
		expect(rows.length).toBeGreaterThan(0);
		expect([...rows].every((row) => row.getAttribute("aria-disabled") === "true")).toBe(true);

		// Clicking the pill pins it, and the non-default row becomes choosable.
		await userEvent.click(getIndicator());
		const pinned = await screen.findByTestId("agent-usage-panel");
		const live = [...pinned.querySelectorAll("[role='radio']")].filter(
			(row) => row.getAttribute("aria-disabled") !== "true",
		);
		expect(live.length).toBe(1);
		expect(live[0]?.textContent).toContain("Work Claude");
	});

	it("opens agent accounts settings from the panel's account-settings button", async () => {
		mockedGet.mockResolvedValue(report(42));
		const onOpenSettings = vi.fn();
		window.addEventListener(OPEN_SETTINGS_SECTION_EVENT, onOpenSettings);
		try {
			renderIndicator();
			await act(async () => {});
			await openUsagePanel();
			await userEvent.click(screen.getByRole("button", { name: "Account settings" }));

			expect(onOpenSettings).toHaveBeenCalledTimes(1);
			expect((onOpenSettings.mock.calls[0]?.[0] as CustomEvent).detail).toBe("accounts");
		} finally {
			window.removeEventListener(OPEN_SETTINGS_SECTION_EVENT, onOpenSettings);
		}
	});

	it("spells out '<n>% used' on each Claude window row in the usage panel", async () => {
		mockedGet.mockResolvedValue(report(42));
		renderIndicator();
		await act(async () => {});
		await openUsagePanel();
		const panel = within(await screen.findByRole("dialog"));
		expect(panel.getByText("5h")).toBeTruthy();
		expect(panel.getByText("5% used")).toBeTruthy();
		expect(panel.getByText("7d")).toBeTruthy();
		expect(panel.getByText("42% used")).toBeTruthy();
	});

	it("spells out both the 5h and the weekly window on the pill, coloured by the fuller one", async () => {
		mockedGet.mockResolvedValue(report(97));
		renderIndicator();
		await act(async () => {});
		const pill = getIndicator();
		expect(pill.textContent).toContain("5h5%");
		expect(pill.textContent).toContain("7d97%");
		expect(pill.textContent!.indexOf("5h")).toBeLessThan(pill.textContent!.indexOf("7d"));
		expect(pill.className).toContain("text-danger");
	});

	it("renders a usage bar per window with severity-colored fill and clamped width", async () => {
		mockedGet.mockResolvedValue(report(97));
		renderIndicator();
		await act(async () => {});
		await openUsagePanel();
		const dialog = await screen.findByRole("dialog");
		const fills = dialog.querySelectorAll("[class*='rounded-full'] > span");
		expect(fills.length).toBe(2);
		expect((fills[0] as HTMLElement).className).toContain("bg-accent");
		expect((fills[0] as HTMLElement).style.width).toBe("5%");
		expect((fills[1] as HTMLElement).className).toContain("bg-danger");
		expect((fills[1] as HTMLElement).style.width).toBe("97%");
	});

	it("shows an unlimited-credits chip instead of usage bars for unlimited accounts", async () => {
		mockedGet.mockResolvedValue({
			generatedAt: Date.now(),
			snapshots: [
				{
					source: "codex",
					capturedAt: Date.now(),
					windows: [],
					creditsBalance: "unlimited",
					monthlyCredits: null,
					planType: "enterprise",
				},
			],
		});
		renderIndicator();
		await act(async () => {});
		await openUsagePanel();
		// One match in the pill label, one as the panel card chip.
		expect((await screen.findAllByText("∞ unlimited")).length).toBe(2);
		expect(screen.queryByText(/credits: unlimited/)).toBeNull();
	});

	it("renders one mini bar per window inside the header pill, 5h on top", async () => {
		mockedGet.mockResolvedValue(report(42));
		renderIndicator();
		await act(async () => {});
		const fills = getIndicator().querySelectorAll('span[aria-hidden="true"] > span > span');
		expect(fills.length).toBe(2);
		expect((fills[0] as HTMLElement).style.width).toBe("5%");
		expect((fills[1] as HTMLElement).style.width).toBe("42%");
		expect((fills[1] as HTMLElement).className).toContain("bg-accent");
	});

	it("shows a per-account 'captured just now' note for a fresh reading", async () => {
		mockedGet.mockResolvedValue(report(42));
		renderIndicator();
		await act(async () => {});
		await openUsagePanel();
		// Provenance rides the last quota line as a "· now" suffix; the full
		// sentence is its title.
		expect(await screen.findByTitle("captured just now")).toBeTruthy();
	});

	it("flags a stale reading with its age and the warning tint", async () => {
		const now = Date.now();
		mockedGet.mockResolvedValue({
			generatedAt: now,
			snapshots: [
				{
					source: "claude",
					accountId: "old",
					capturedAt: now - 20 * 60_000,
					activeAt: now - 20 * 60_000,
					windows: [{ id: "seven_day", usedPercent: 30, resetsAt: now + 86_400_000, windowMinutes: 10080 }],
					creditsBalance: null,
					monthlyCredits: null,
					planType: null,
				},
			],
		});
		renderIndicator();
		await act(async () => {});
		await openUsagePanel();
		const note = await screen.findByTitle("captured 20m ago");
		expect(note.className).toContain("text-warning");
	});

	it("colours each window's bar by its own usage, for the latest account only", async () => {
		const now = Date.now();
		mockedGet.mockResolvedValue({
			generatedAt: now,
			snapshots: [
				{
					source: "claude",
					accountId: "a",
					capturedAt: now,
					activeAt: now,
					windows: [
						{ id: "seven_day", usedPercent: 97, resetsAt: now + 86_400_000, windowMinutes: 10080 },
						{ id: "five_hour", usedPercent: 85, resetsAt: now + 3_600_000, windowMinutes: 300 },
					],
					creditsBalance: null,
					monthlyCredits: null,
					planType: null,
				},
				{
					source: "codex",
					accountId: "older",
					capturedAt: now - 1_000,
					activeAt: now - 1_000,
					windows: [{ id: "primary", usedPercent: 10, resetsAt: now + 3_600_000, windowMinutes: 300 }],
					creditsBalance: null,
					monthlyCredits: null,
					planType: null,
				},
			],
		});
		renderIndicator();
		await act(async () => {});
		const fills = getIndicator().querySelectorAll('span[aria-hidden="true"] > span > span');
		expect(fills.length).toBe(2);
		expect((fills[0] as HTMLElement).style.width).toBe("85%");
		expect((fills[0] as HTMLElement).className).toContain("bg-warning");
		expect((fills[1] as HTMLElement).style.width).toBe("97%");
		expect((fills[1] as HTMLElement).className).toContain("bg-danger");
	});

	it("renders an unlimited account's pill bar as one full success line", async () => {
		const now = Date.now();
		const snapshot = (accountId: string, percent: number) => ({
			source: "codex" as const,
			accountId,
			capturedAt: now,
			activeAt: now,
			windows: [{ id: "primary", usedPercent: percent, resetsAt: now + 3_600_000, windowMinutes: 300 }],
			creditsBalance: null,
			monthlyCredits: null,
			planType: null,
		});
		mockedGet.mockResolvedValue({
			generatedAt: now,
			snapshots: [
				{
					source: "codex",
					accountId: "unl",
					capturedAt: now,
					activeAt: now,
					windows: [],
					creditsBalance: "unlimited",
					monthlyCredits: null,
					planType: "enterprise",
				},
				snapshot("a", 10),
				snapshot("b", 20),
				snapshot("c", 30),
				snapshot("d", 40),
			],
		});
		renderIndicator();
		await act(async () => {});
		const pill = getIndicator();
		const fills = pill.querySelectorAll('span[aria-hidden="true"] > span > span');
		expect(fills.length).toBe(1);
		expect((fills[0] as HTMLElement).style.width).toBe("100%");
		expect((fills[0] as HTMLElement).className).toContain("bg-success");
	});

	it("escalates to the warning token at ≥80%", async () => {
		mockedGet.mockResolvedValue(report(83));
		renderIndicator();
		await act(async () => {});
		expect(getIndicator().className).toContain("text-warning");
	});

	it("escalates to the danger token at ≥95%", async () => {
		mockedGet.mockResolvedValue(report(97));
		renderIndicator();
		await act(async () => {});
		expect(getIndicator().className).toContain("text-danger");
	});

	it("updates from an agentRateLimitsUpdated push event", async () => {
		mockedGet.mockResolvedValue({ generatedAt: Date.now(), snapshots: [] });
		renderIndicator();
		await act(async () => {});
		act(() => {
			window.dispatchEvent(new CustomEvent("rpc:agentRateLimitsUpdated", { detail: report(66) }));
		});
		expect(screen.getByText("66%")).toBeTruthy();
	});

	it("stays hidden when the backend request fails", async () => {
		mockedGet.mockRejectedValue(new Error("no backend"));
		const { container } = renderIndicator();
		await act(async () => {});
		expect(container.querySelector("button")).toBeNull();
	});

	it("shows a monthly-only Codex limit and its detailed credit usage", async () => {
		mockedGet.mockResolvedValue({
			generatedAt: Date.now(),
			snapshots: [
				{
					source: "codex",
					capturedAt: Date.now(),
					windows: [{ id: "monthly_credits", usedPercent: 97, resetsAt: Date.now() + 86_400_000, windowMinutes: null }],
					creditsBalance: null,
					monthlyCredits: { limit: 8824, used: 329.532, remainingPercent: 3, resetsAt: Date.now() + 86_400_000 },
					planType: "enterprise_cbp_usage_based",
				},
			],
		});
		renderIndicator();
		await act(async () => {});

		expect(screen.getByText("97%")).toBeTruthy();
		expect(getIndicator().getAttribute("aria-label")).toContain("monthly credits");
		await openUsagePanel();
		expect(await screen.findByText(/329.53 \/ 8,824/)).toBeTruthy();
	});

	it("shows the system-login account identity and plan in the usage panel", async () => {
		mockedGet.mockResolvedValue(report(42));
		mockedAccounts.mockResolvedValue({
			claude: {
				accounts: [],
				activeId: null,
				systemConfigDir: "/home/me/.claude", systemIdentity: {
					email: "alice@example.com",
					organization: null,
					plan: "default_claude_max_5x",
					planLabel: "Max 5x",
					accountId: "uuid-1",
				},
			},
			codex: { accounts: [], activeId: null, currentIdentity: null },
		});
		renderIndicator();
		await act(async () => {});
		await openUsagePanel();
		expect(await screen.findByText("alice@example.com")).toBeTruthy();
		expect(screen.getByText("Max 5x")).toBeTruthy();
	});

	it("shows the active managed account label for its source", async () => {
		mockedGet.mockResolvedValue(report(42));
		mockedAccounts.mockResolvedValue({
			claude: {
				accounts: [
					{
						id: "acc-1",
						kind: "claude",
						label: "Work account",
						identity: {
							email: "work@corp.com",
							organization: "Corp",
							plan: "default_claude_pro",
							planLabel: "Pro",
							accountId: "uuid-2",
						},
						auth: "oauth",
						api: null,
						createdAt: 0,
					},
				],
				activeId: "acc-1",
				systemConfigDir: "/home/me/.claude", systemIdentity: null,
			},
			codex: { accounts: [], activeId: null, currentIdentity: null },
		});
		renderIndicator();
		await act(async () => {});
		await openUsagePanel();
		expect(await screen.findByText("Work account")).toBeTruthy();
		expect(screen.getByText("Pro")).toBeTruthy();
	});

	it("shows each recently attributed account instead of collapsing to the default", async () => {
		const capturedAt = Date.now();
		const snapshot = (source: "claude" | "codex", accountId: string, percent: number) => ({
			source,
			accountId,
			capturedAt,
			activeAt: capturedAt,
			windows: [{ id: source === "claude" ? "five_hour" : "primary", usedPercent: percent, resetsAt: capturedAt + 3_600_000, windowMinutes: 300 }],
			creditsBalance: null,
			monthlyCredits: null,
			planType: null,
		});
		mockedGet.mockResolvedValue({
			generatedAt: capturedAt,
			snapshots: [snapshot("claude", "claude-1", 42), snapshot("claude", "claude-2", 17), snapshot("codex", "codex-1", 28)],
		});
		mockedAccounts.mockResolvedValue({
			claude: {
				accounts: [
					{ id: "claude-1", kind: "claude", label: "Work Claude", identity: null, auth: "oauth", api: null, createdAt: 0 },
					{ id: "claude-2", kind: "claude", label: "Personal Claude", identity: null, auth: "oauth", api: null, createdAt: 0 },
				],
				activeId: "claude-1",
				systemConfigDir: "/home/me/.claude", systemIdentity: null,
			},
			codex: {
				accounts: [{ id: "codex-1", kind: "codex", label: "Enterprise Codex", identity: null, auth: "oauth", api: null, createdAt: 0 }],
				activeId: "codex-1",
				currentIdentity: null,
			},
		});

		renderIndicator();
		await act(async () => {});
		await openUsagePanel();
		expect(await screen.findByText("Work Claude")).toBeTruthy();
		expect(screen.getByText("Personal Claude")).toBeTruthy();
		expect(screen.getByText("Enterprise Codex")).toBeTruthy();
	});

	it("shows the workspace/organization name so same-email accounts are distinguishable", async () => {
		mockedGet.mockResolvedValue(report(42));
		mockedAccounts.mockResolvedValue({
			claude: {
				accounts: [],
				activeId: null,
				systemConfigDir: "/home/me/.claude", systemIdentity: {
					email: "dev@example.com",
					organization: "Acme Workspace",
					plan: "default_claude_max_5x",
					planLabel: "Max 5x",
					accountId: "uuid-1",
				},
			},
			codex: { accounts: [], activeId: null, currentIdentity: null },
		});
		renderIndicator();
		await act(async () => {});
		await openUsagePanel();
		expect(await screen.findByText("dev@example.com")).toBeTruthy();
		expect(screen.getByText("· Acme Workspace")).toBeTruthy();
	});

	it("collapses an 'email (workspace)' auto-label into a single 'email · workspace' row", async () => {
		mockedGet.mockResolvedValue({
			generatedAt: Date.now(),
			snapshots: [
				{
					source: "codex",
					capturedAt: Date.now(),
					windows: [{ id: "monthly_credits", usedPercent: 10, resetsAt: Date.now() + 86_400_000, windowMinutes: null }],
					creditsBalance: null,
					monthlyCredits: { limit: 8824, used: 100, remainingPercent: 98, resetsAt: Date.now() + 86_400_000 },
					planType: "enterprise_cbp_usage_based",
				},
			],
		});
		mockedAccounts.mockResolvedValue({
			claude: { accounts: [], activeId: null, systemConfigDir: "/home/me/.claude", systemIdentity: null },
			codex: {
				accounts: [
					{
						id: "acc-cdx",
						kind: "codex",
						label: "dev@example.com (Acme)",
						identity: { email: "dev@example.com", organization: "Acme", plan: "enterprise", planLabel: "Enterprise", accountId: "acc-cdx" },
						auth: "oauth",
						api: null,
						createdAt: 0,
					},
				],
				activeId: "acc-cdx",
				currentIdentity: null,
			},
		});
		renderIndicator();
		await act(async () => {});
		await openUsagePanel();
		// The verbose "email (workspace)" parenthetical is collapsed to email …
		expect(await screen.findByText("dev@example.com")).toBeTruthy();
		expect(screen.queryByText("dev@example.com (Acme)")).toBeNull();
		// … and the workspace shows exactly once as the chip.
		expect(screen.getAllByText("· Acme")).toHaveLength(1);
	});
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

	it("follows the selected account once a managed account overrides the pin", async () => {
		const state = emptyAccounts();
		state.claude.accounts = [
			{ id: "work", kind: "claude", label: "Work", identity: null, auth: "oauth", api: null, createdAt: 0 },
		];
		state.claude.activeId = "work";
		mockedAccounts.mockResolvedValue(state);
		renderIn("app-id");
		expect(await screen.findByRole("button", { name: /12% used/ })).toBeTruthy();
	});

	it("shows every login with no project in scope", async () => {
		renderIn(null);
		await userEvent.click(await screen.findByRole("button", { name: /Agent rate limits/ }));
		expect(await screen.findByText("Project login (…/other/.claude)")).toBeTruthy();
		expect(screen.getByText("Project login (…/app/.claude)")).toBeTruthy();
		expect(screen.getByText(/91% used/)).toBeTruthy();
	});
});
