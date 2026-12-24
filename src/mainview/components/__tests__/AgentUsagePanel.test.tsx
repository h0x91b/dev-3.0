import { render, screen, waitFor, within } from "@testing-library/react";
import { startAutoClock } from "../../../../test-auto-clock";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n";
import AgentUsagePanel from "../AgentUsagePanel";
import { AGENT_ACCOUNTS_CHANGED_EVENT } from "../AgentAccountIndicator";
import type { AgentAccountsState } from "../../../shared/agent-accounts";
import type { AgentRateLimitsReport } from "../../../shared/rate-limits";

vi.mock("../../rpc", () => ({
	api: { request: { setActiveAgentAccount: vi.fn() } },
}));

vi.mock("../../toast", () => ({
	toast: { success: vi.fn(), error: vi.fn() },
}));

import { api } from "../../rpc";
import { toast } from "../../toast";

const setActive = api.request.setActiveAgentAccount as ReturnType<typeof vi.fn>;
const toastSuccess = toast.success as ReturnType<typeof vi.fn>;
const toastError = toast.error as ReturnType<typeof vi.fn>;

function accounts(): AgentAccountsState {
	return {
		claude: {
			accounts: [
				{ id: "work", kind: "claude", label: "Work Claude", identity: null, auth: "oauth", api: null, createdAt: 0 },
				{ id: "home", kind: "claude", label: "Home Claude", identity: null, auth: "oauth", api: null, createdAt: 0 },
			],
			activeId: "work",
			systemConfigDir: "/home/me/.claude", systemIdentity: null,
		},
		codex: { accounts: [], activeId: null, currentIdentity: null },
		omp: { accounts: [], activeId: null },
		pi: { accounts: [], activeId: null },
		agy: { supported: true, accounts: [], activeId: null },
	};
}

/** Two accounts on one email, told apart only by their workspace — the shape
 *  that made three rows announce the same name. */
function sameEmailAccounts(): AgentAccountsState {
	const identity = (organization: string) => ({
		email: "dev@corp.com",
		organization,
		plan: "max",
		planLabel: "Max 5x",
		accountId: null,
	});
	return {
		claude: {
			accounts: [
				{ id: "a", kind: "claude", label: "dev@corp.com", identity: identity("Alpha"), auth: "oauth", api: null, createdAt: 0 },
				{ id: "b", kind: "claude", label: "dev@corp.com", identity: identity("Beta"), auth: "oauth", api: null, createdAt: 0 },
			],
			activeId: null,
			systemConfigDir: "/home/me/.claude", systemIdentity: null,
		},
		codex: { accounts: [], activeId: null, currentIdentity: null },
		omp: { accounts: [], activeId: null },
		pi: { accounts: [], activeId: null },
		agy: { supported: true, accounts: [], activeId: null },
	};
}

function report(): AgentRateLimitsReport {
	const now = Date.now();
	return {
		generatedAt: now,
		snapshots: [
			{
				source: "claude",
				accountId: "work",
				capturedAt: now,
				windows: [{ id: "five_hour", usedPercent: 42, resetsAt: now + 3_600_000, windowMinutes: 300 }],
				creditsBalance: null,
				monthlyCredits: null,
				planType: null,
			},
		],
	};
}

function renderPanel(state: AgentAccountsState | null = accounts(), interactive = true) {
	return render(
		<I18nProvider>
			<AgentUsagePanel report={report()} accounts={state} interactive={interactive} onOpenSettings={() => {}} />
		</I18nProvider>,
	);
}

/** The panel's own scroll body — the element the dwell timer hangs off. */
function panelBody(): HTMLElement {
	return screen.getByText("Pick the default for new launches.").parentElement?.parentElement as HTMLElement;
}

beforeEach(() => {
	setActive.mockReset();
	setActive.mockResolvedValue(undefined);
	toastSuccess.mockReset();
	toastError.mockReset();
});

describe("AgentUsagePanel", () => {
	it("lists every account, with usage on the one that has a reading", async () => {
		renderPanel();
		expect(screen.getByText("Work Claude")).toBeTruthy();
		expect(screen.getByText("Home Claude")).toBeTruthy();
		expect(screen.getByText("42% used")).toBeTruthy();
		expect(screen.getAllByText("no recent data").length).toBeGreaterThan(0);
	});

	it("says a live account reported no limits instead of 'no recent data' (h0x91b/dev-3.0#1948)", () => {
		const now = Date.now();
		const base = report();
		const withEnterprise: AgentRateLimitsReport = {
			...base,
			snapshots: [
				...base.snapshots,
				{ source: "claude", accountId: "home", capturedAt: now - 3 * 60_000, windows: [], creditsBalance: null, monthlyCredits: null, planType: null },
			],
		};
		render(
			<I18nProvider>
				<AgentUsagePanel report={withEnterprise} accounts={accounts()} interactive onOpenSettings={() => {}} />
			</I18nProvider>,
		);
		const home = screen.getByText("Home Claude").closest("button")!;
		expect(home.textContent).toContain("no usage limits reported");
		expect(home.textContent).toContain("3m");
		expect(home.textContent).not.toContain("no recent data");
		expect(home.textContent).not.toContain("% used");
		// The personal account's own limits are untouched.
		expect(screen.getByText("Work Claude").closest("button")!.textContent).toContain("42% used");
	});

	it("shows a gateway spend limit with its dollars", () => {
		const now = Date.now();
		const spend: AgentRateLimitsReport = {
			generatedAt: now,
			snapshots: [
				{
					source: "claude",
					accountId: "work",
					capturedAt: now,
					windows: [{ id: "spend_limit", usedPercent: 62.8, resetsAt: now + 86_400_000, windowMinutes: null }],
					creditsBalance: null,
					monthlyCredits: null,
					planType: null,
					spendLimit: { usedUsd: 314.12, limitUsd: 500, period: "monthly" },
				},
			],
		};
		render(
			<I18nProvider>
				<AgentUsagePanel report={spend} accounts={accounts()} interactive onOpenSettings={() => {}} />
			</I18nProvider>,
		);
		const work = screen.getByText("Work Claude").closest("button")!;
		expect(work.textContent).toContain("spend");
		expect(work.textContent).toContain("63% used");
		expect(work.textContent).toContain("~$314.12 of $500.00 monthly limit");
	});

	it("marks the current default and leaves it inert", async () => {
		renderPanel();
		const radios = screen.getAllByRole("radio");
		const current = radios.find((r) => r.getAttribute("aria-checked") === "true");
		expect(current?.textContent).toContain("Work Claude");
		await userEvent.click(current as HTMLElement);
		expect(setActive).not.toHaveBeenCalled();
	});

	it("switches the default account, announces it, and leaves a receipt", async () => {
		const onChanged = vi.fn();
		window.addEventListener(AGENT_ACCOUNTS_CHANGED_EVENT, onChanged);
		try {
			renderPanel();
			await userEvent.click(screen.getByRole("radio", { name: "Make Home Claude the default account" }));
			expect(setActive).toHaveBeenCalledWith({ kind: "claude", accountId: "home" });
			expect(onChanged).toHaveBeenCalledTimes(1);
			// The panel can be gone a frame later, so the toast is the only proof
			// the user gets that a durable setting moved.
			expect(toastSuccess).toHaveBeenCalledWith("Home Claude is now the default for new launches", {
				source: "settings",
			});
		} finally {
			window.removeEventListener(AGENT_ACCOUNTS_CHANGED_EVENT, onChanged);
		}
	});

	it("offers Auto as a default once two distinct logins exist, and shows it chosen", async () => {
		const signedIn = () => {
			const state = accounts();
			state.claude.accounts.forEach((a, i) => {
				a.identity = { email: null, organization: null, plan: null, planLabel: null, accountId: `uuid-${i}` };
			});
			return state;
		};
		renderPanel(signedIn());
		await userEvent.click(screen.getByRole("radio", { name: "Make Auto (balanced) the default account" }));
		expect(setActive).toHaveBeenCalledWith({ kind: "claude", accountId: "auto" });

		const state = signedIn();
		state.claude.autoDefault = true;
		renderPanel(state);
		const checked = screen.getAllByRole("radio").filter((r) => r.getAttribute("aria-checked") === "true");
		expect(checked[checked.length - 1]?.textContent).toContain("Auto (balanced)");
	});

	it("stays read-only for a pointer that has not settled in the panel", async () => {
		renderPanel(accounts(), false);
		// The row a hovering pointer would land on: live in a pinned panel, inert
		// here, because nothing has dwelled inside this one yet.
		const home = screen.getAllByRole("radio").find((r) => r.textContent?.includes("Home Claude"));
		expect(home?.getAttribute("aria-disabled")).toBe("true");
		await userEvent.click(home as HTMLElement);
		expect(setActive).not.toHaveBeenCalled();
	});

	it("arms its rows once the pointer has rested in the panel", async () => {
		startAutoClock();
		renderPanel(accounts(), false);
		const home = () => screen.getAllByRole("radio").find((r) => r.textContent?.includes("Home Claude"));
		// Still inert while the pointer could just be passing through.
		expect(home()?.getAttribute("aria-disabled")).toBe("true");
		await userEvent.hover(panelBody());
		await waitFor(() => expect(home()?.getAttribute("aria-disabled")).toBeNull());
		await userEvent.click(home() as HTMLElement);
		expect(setActive).toHaveBeenCalledWith({ kind: "claude", accountId: "home" });
	});

	it("disarms again when the pointer leaves", async () => {
		startAutoClock();
		renderPanel(accounts(), false);
		const home = () => screen.getAllByRole("radio").find((r) => r.textContent?.includes("Home Claude"));
		await userEvent.hover(panelBody());
		await waitFor(() => expect(home()?.getAttribute("aria-disabled")).toBeNull());
		await userEvent.unhover(panelBody());
		expect(home()?.getAttribute("aria-disabled")).toBe("true");
		await userEvent.click(home() as HTMLElement);
		expect(setActive).not.toHaveBeenCalled();
	});

	it("reports a failed switch instead of pretending it worked", async () => {
		setActive.mockRejectedValue(new Error("account file is locked"));
		renderPanel();
		await userEvent.click(screen.getByRole("radio", { name: "Make Home Claude the default account" }));
		expect(toastError).toHaveBeenCalledWith("account file is locked", { source: "settings" });
		expect(toastSuccess).not.toHaveBeenCalled();
	});

	it("names each row by more than the email two accounts share", async () => {
		renderPanel(sameEmailAccounts());
		const names = screen
			.getAllByRole("radio")
			.map((r) => r.getAttribute("aria-label"))
			.filter((name): name is string => !!name);
		expect(names).toContain("Make dev@corp.com · Alpha · Max 5x the default account");
		expect(names).toContain("Make dev@corp.com · Beta · Max 5x the default account");
		expect(new Set(names).size).toBe(names.length);
	});

	it("moves focus with the arrow keys without switching anything", async () => {
		renderPanel();
		const radios = screen.getAllByRole("radio");
		// One tab stop per group — the rest are reachable by arrow, not by Tab.
		expect(radios.filter((r) => r.getAttribute("tabindex") === "0").length).toBe(1);
		radios[0]?.focus();
		await userEvent.keyboard("{ArrowDown}");
		expect(document.activeElement).toBe(radios[1]);
		expect(setActive).not.toHaveBeenCalled();
	});

	it("switches back to the Claude system login", async () => {
		renderPanel();
		await userEvent.click(
			screen.getByRole("radio", { name: "Make Default login (/home/me/.claude) the default account" }),
		);
		expect(setActive).toHaveBeenCalledWith({ kind: "claude", accountId: null });
	});

	it("keeps the Codex unmanaged login informational — it cannot become a default", async () => {
		const state = accounts();
		state.codex.currentIdentity = {
			email: "dev@corp.com",
			organization: null,
			plan: "enterprise",
			planLabel: "Enterprise",
			accountId: "cdx",
		};
		renderPanel(state);
		const unmanaged = screen.getAllByRole("radio").find((r) => r.textContent?.includes("Unmanaged login"));
		expect(unmanaged).toBeTruthy();
		await userEvent.click(unmanaged as HTMLElement);
		expect(setActive).not.toHaveBeenCalled();
	});

	it("gives each pinned config dir its own row and keeps its usage off the system row", async () => {
		const now = Date.now();
		const pinnedReport: AgentRateLimitsReport = {
			generatedAt: now,
			snapshots: [
				{
					source: "claude",
					accountId: null,
					configDir: "/mnt/e/Projects/app/.claude",
					capturedAt: now,
					windows: [{ id: "five_hour", usedPercent: 77, resetsAt: null, windowMinutes: 300 }],
					creditsBalance: null,
					monthlyCredits: null,
					planType: null,
				},
			],
		};
		render(
			<I18nProvider>
				<AgentUsagePanel
					report={pinnedReport}
					accounts={accounts()}
					pinnedLogins={[
						{
							configDir: "/mnt/e/Projects/app/.claude",
							identity: { email: "pin@corp.com", organization: null, plan: null, planLabel: null, accountId: null },
							projectNames: ["app"],
							accountId: null,
						},
					]}
					interactive
					onOpenSettings={() => {}}
				/>
			</I18nProvider>,
		);
		const pinned = screen.getAllByRole("radio").find((r) => r.textContent?.includes("pin@corp.com"));
		expect(pinned?.textContent).toContain("Project login (…/app/.claude)");
		expect(pinned?.textContent).toContain("77% used");
		const system = screen.getAllByRole("radio").find((r) => r.textContent?.includes("Default login (/home/me/.claude)"));
		expect(system?.textContent).not.toContain("77%");
		await userEvent.click(pinned as HTMLElement);
		expect(setActive).not.toHaveBeenCalled();
	});

	it("shows no project row for a folder signed in to a managed account", () => {
		render(
			<I18nProvider>
				<AgentUsagePanel
					report={{ generatedAt: Date.now(), snapshots: [] }}
					accounts={accounts()}
					pinnedLogins={[{ configDir: "/p/app/.claude", identity: null, projectNames: ["app"], accountId: "home" }]}
					interactive
					onOpenSettings={() => {}}
				/>
			</I18nProvider>,
		);
		const rows = screen.getAllByRole("radio").map((r) => r.textContent ?? "");
		expect(rows.some((text) => text.includes("Home Claude"))).toBe(true);
		expect(rows.some((text) => text.includes("…/app/.claude"))).toBe(false);
	});

	it("still shows a reading from a dir no project pins any more, named by its dir", () => {
		const now = Date.now();
		render(
			<I18nProvider>
				<AgentUsagePanel
					report={{
						generatedAt: now,
						snapshots: [
							{
								source: "claude",
								accountId: null,
								configDir: "/old/proj/.claude",
								capturedAt: now,
								windows: [{ id: "five_hour", usedPercent: 13, resetsAt: null, windowMinutes: 300 }],
								creditsBalance: null,
								monthlyCredits: null,
								planType: null,
							},
						],
					}}
					accounts={accounts()}
					interactive
					onOpenSettings={() => {}}
				/>
			</I18nProvider>,
		);
		const orphan = screen.getAllByRole("radio").find((r) => r.textContent?.includes("13% used"));
		expect(orphan?.textContent).toContain("Project login (…/proj/.claude)");
	});

	it("drops an empty default login when nothing needs it", () => {
		const state = accounts();
		state.claude.accounts = [];
		render(
			<I18nProvider>
				<AgentUsagePanel
					report={report()}
					accounts={state}
					pinnedLogins={[{ configDir: "/p/app/.claude", identity: null, projectNames: ["app"], accountId: null }]}
					interactive
					onOpenSettings={() => {}}
				/>
			</I18nProvider>,
		);
		expect(screen.queryByText("Default login (/home/me/.claude)")).toBeNull();
		expect(screen.getByText("Project login (…/app/.claude)")).toBeTruthy();
	});

	it("drops a default login nobody is signed into, even when an old reading is filed under it", () => {
		const now = Date.now();
		const state = accounts();
		state.claude.accounts = [];
		render(
			<I18nProvider>
				<AgentUsagePanel
					report={{
						generatedAt: now,
						snapshots: [
							{
								source: "claude",
								accountId: null,
								capturedAt: now,
								windows: [{ id: "five_hour", usedPercent: 83, resetsAt: null, windowMinutes: 300 }],
								creditsBalance: null,
								monthlyCredits: null,
								planType: null,
							},
						],
					}}
					accounts={state}
					pinnedLogins={[{ configDir: "/p/app/.claude", identity: null, projectNames: ["app"], accountId: null }]}
					interactive
					onOpenSettings={() => {}}
				/>
			</I18nProvider>,
		);
		expect(screen.queryByText(/Default login/)).toBeNull();
		expect(screen.queryByText(/83% used/)).toBeNull();
	});

	it("puts a pinned dir's label on its own line so the identity keeps its room", () => {
		const state = accounts();
		state.claude.accounts = [];
		render(
			<I18nProvider>
				<AgentUsagePanel
					report={{ generatedAt: Date.now(), snapshots: [] }}
					accounts={state}
					pinnedLogins={[
						{
							configDir: "/p/app/.claude",
							identity: { email: "pin@corp.com", organization: null, plan: null, planLabel: null, accountId: null },
							projectNames: ["app"],
							accountId: null,
						},
					]}
					interactive
					onOpenSettings={() => {}}
				/>
			</I18nProvider>,
		);
		const chip = screen.getByText("Project login (…/app/.claude)");
		expect(chip.getAttribute("title")).toBe("/p/app/.claude");
		expect(chip.closest(".flex.items-center")).toBeNull();
	});

	it("keeps an empty default login beside managed accounts, where it is a real choice", () => {
		renderPanel();
		expect(screen.getAllByRole("radio").some((r) => r.textContent?.includes("Default login (/home/me/.claude)"))).toBe(true);
	});

	it("counts only the current project's sessions, every session outside a project, and opens the full list", async () => {
		const now = Date.now();
		const session = (taskId: string, taskTitle: string, projectId: string, contextPercent: number) => ({
			taskId,
			taskTitle,
			taskSeq: 1,
			projectName: projectId,
			projectId,
			capturedAt: now,
			model: null,
			effort: null,
			sessionName: null,
			thinking: null,
			contextPercent,
			contextWindowSize: null,
			totalTokens: null,
			cacheReadTokens: null,
			cacheWriteTokens: null,
			turnInputTokens: null,
			turnOutputTokens: null,
			cache: null,
			costUsd: null,
			durationMs: null,
			apiDurationMs: null,
			linesAdded: null,
			linesRemoved: null,
		});
		const withSessions = {
			...report(),
			sessions: [session("t1", "Alpha task", "p1", 91), session("t2", "Beta task", "p2", 92)],
		} as AgentRateLimitsReport;
		const onOpenSessions = vi.fn();
		const view = render(
			<I18nProvider>
				<AgentUsagePanel
					report={withSessions}
					accounts={accounts()}
					projectId="p1"
					interactive={false}
					onOpenSettings={() => {}}
					onOpenSessions={onOpenSessions}
				/>
			</I18nProvider>,
		);
		expect(screen.getByText("1 session")).toBeTruthy();
		expect(screen.getByText(/Alpha task/)).toBeTruthy();
		expect(screen.queryByText(/Beta task/)).toBeNull();
		// A navigation, so it works before the dwell arms the account rows.
		await userEvent.click(screen.getByRole("button", { name: "All sessions" }));
		expect(onOpenSessions).toHaveBeenCalledTimes(1);
		view.unmount();
		render(
			<I18nProvider>
				<AgentUsagePanel report={withSessions} accounts={accounts()} interactive onOpenSettings={() => {}} />
			</I18nProvider>,
		);
		expect(screen.getByText("2 sessions")).toBeTruthy();
		expect(screen.getByText(/Beta task/)).toBeTruthy();
	});
});

describe("AgentUsagePanel — ~/.codex beside a managed Codex account (#1964)", () => {
	const dana = { email: "dana@example.test", organization: "Synthetic Co", plan: "team", planLabel: "Team", accountId: "ws-1", userId: "user-dana" };

	function codexState(current: AgentAccountsState["codex"]["currentIdentity"]): AgentAccountsState {
		return {
			claude: { accounts: [], activeId: null, systemConfigDir: "/home/me/.claude", systemIdentity: null },
			codex: {
				accounts: [{ id: "managed", kind: "codex", label: "Dana", identity: dana, auth: "oauth", api: null, createdAt: 0 }],
				activeId: "managed",
				currentIdentity: current,
			},
			omp: { accounts: [], activeId: null },
			pi: { accounts: [], activeId: null },
			agy: { supported: true, accounts: [], activeId: null },
		};
	}

	function defaultLoginReport(): AgentRateLimitsReport {
		const now = Date.now();
		return {
			generatedAt: now,
			snapshots: [
				{
					source: "codex",
					accountId: null,
					capturedAt: now,
					windows: [{ id: "primary", usedPercent: 37, resetsAt: now + 3_600_000, windowMinutes: 300 }],
					creditsBalance: null,
					monthlyCredits: null,
					planType: "team",
				},
			],
		};
	}

	function renderCodex(state: AgentAccountsState) {
		return render(
			<I18nProvider>
				<AgentUsagePanel report={defaultLoginReport()} accounts={state} interactive onOpenSettings={() => {}} />
			</I18nProvider>,
		);
	}

	it("formats a raw Codex credits balance as a number", () => {
		const base = defaultLoginReport();
		const withCredits = { ...base, snapshots: [{ ...base.snapshots[0], creditsBalance: "38357.4391350000" }] };
		render(
			<I18nProvider>
				<AgentUsagePanel report={withCredits} accounts={codexState({ ...dana })} interactive onOpenSettings={() => {}} />
			</I18nProvider>,
		);
		expect(screen.getByText(/credits: 38,357\.44/)).toBeTruthy();
	});

	it("folds the same person's default-login reading into the managed row", () => {
		renderCodex(codexState({ ...dana, organization: null }));
		const radios = screen.getAllByRole("radio");
		expect(radios).toHaveLength(1);
		expect(radios[0].textContent).toContain("Default");
		expect(radios[0].textContent).toContain("37% used");
		expect(screen.queryByText("Unmanaged login")).toBeNull();
	});

	it("keeps another person in the same workspace as its own unmanaged row", () => {
		renderCodex(codexState({ ...dana, email: "lee@example.test", userId: "user-lee" }));
		const radios = screen.getAllByRole("radio");
		const unmanaged = radios.find((r) => r.textContent?.includes("Unmanaged login"));
		expect(unmanaged?.textContent).toContain("37% used");
		expect(radios.find((r) => r.textContent?.includes("Default"))?.textContent).not.toContain("37% used");
		// Two genuine logins are something Auto can balance.
		expect(radios.some((r) => r.textContent?.includes("Auto (balanced)"))).toBe(true);
	});

	it("still shows two rows when ~/.codex itself is the default (residual, not the #1964 setup)", () => {
		// With no managed default, the unmanaged row says what launches use and is
		// kept; the twin managed row stays as the switchable choice. Same quota on both.
		const state = codexState({ ...dana });
		state.codex.activeId = null;
		renderCodex(state);
		const radios = screen.getAllByRole("radio");
		expect(radios).toHaveLength(2);
		const unmanaged = radios.find((r) => r.textContent?.includes("Unmanaged login"));
		const managed = radios.find((r) => r !== unmanaged);
		expect(unmanaged?.textContent).toContain("Default");
		expect(unmanaged?.textContent).toContain("37% used");
		expect(managed?.textContent).toContain("37% used");
		expect(radios.some((r) => r.textContent?.includes("Auto (balanced)"))).toBe(false);
	});

	it("attributes a ~/.codex reading by who is signed in now, not who produced it (known limit)", () => {
		// The rollout carries no identity: a reading taken before a re-login into the
		// managed person's account is still folded into that account's row.
		const before = defaultLoginReport();
		before.snapshots[0].capturedAt = Date.now() - 6 * 3_600_000;
		render(
			<I18nProvider>
				<AgentUsagePanel report={before} accounts={codexState({ ...dana })} interactive onOpenSettings={() => {}} />
			</I18nProvider>,
		);
		const radios = screen.getAllByRole("radio");
		expect(radios).toHaveLength(1);
		expect(radios[0].textContent).toContain("37% used");
	});

	it("never merges a default login whose person is unknown", () => {
		renderCodex(codexState({ ...dana, email: null, userId: undefined }));
		const unmanaged = screen.getAllByRole("radio").find((r) => r.textContent?.includes("Unmanaged login"));
		expect(unmanaged?.textContent).toContain("37% used");
	});
});

describe("AgentUsagePanel Kimi group", () => {
	const kimiSnap = (providerId: string, usedPercent: number) => ({
		source: "kimi" as const,
		providerId,
		capturedAt: Date.now(),
		windows: [
			{ id: "five_hour", usedPercent, resetsAt: Date.now() + 3_600_000, windowMinutes: 300 },
			{ id: "monthly", usedPercent: 7, resetsAt: Date.now() + 86_400_000, windowMinutes: null },
		],
		creditsBalance: null,
		monthlyCredits: null,
		planType: null,
	});
	const renderKimi = (over: Partial<AgentRateLimitsReport>) =>
		render(
			<I18nProvider>
				<AgentUsagePanel report={{ ...report(), ...over }} accounts={accounts()} interactive onOpenSettings={() => {}} />
			</I18nProvider>,
		);

	it("shows one row per opted-in provider, with its limits", () => {
		const base = report();
		renderKimi({
			usageProviders: [
				{ id: "k1", label: "Kimi A", source: "kimi-code" },
				{ id: "k2", label: "Kimi B", source: "kimi-code" },
			],
			snapshots: [...base.snapshots, kimiSnap("k1", 64)],
		});
		const a = screen.getByText("Kimi A").closest(".rounded-md")!;
		expect(a.textContent).toContain("64% used");
		expect(a.textContent).toContain("1mo");
		expect(screen.getByText("Kimi B").closest(".rounded-md")!.textContent).toContain("no recent data");
	});

	it("tells a keyless provider's row to add a key instead of waiting for data", () => {
		renderKimi({ usageProviders: [{ id: "k1", label: "Kimi A", source: "kimi-code", missingKey: true }] });
		const row = screen.getByText("Kimi A").closest(".rounded-md")!;
		expect(row.textContent).toContain("no API key");
		expect(row.textContent).toContain("Settings → API models");
		expect(row.textContent).not.toContain("no recent data");
	});

	it("leaves a reading of a provider that is no longer tracked without a row", () => {
		const base = report();
		renderKimi({ usageProviders: [], snapshots: [...base.snapshots, kimiSnap("gone", 90)] });
		expect(screen.queryByText("Kimi")).toBeNull();
	});

	it("never offers to make a Kimi row the default", async () => {
		renderKimi({ usageProviders: [{ id: "k1", label: "Kimi A", source: "kimi-code" }] });
		await userEvent.click(screen.getByText("Kimi A"));
		expect(setActive).not.toHaveBeenCalled();
	});

	it("is a plain group of readings, not a radio group", () => {
		renderKimi({ usageProviders: [{ id: "k1", label: "Kimi A", source: "kimi-code" }] });
		const group = screen.getByRole("group", { name: "Kimi" });
		expect(group.querySelector('[role="radio"], button, [aria-checked]')).toBeNull();
		expect(group.querySelector('[aria-label*="default account"]')).toBeNull();
		expect(screen.getAllByRole("radiogroup").map((g) => g.getAttribute("aria-label"))).not.toContain("Kimi");
	});
});


describe("AgentUsagePanel Antigravity group", () => {
	const agySnap = (accountId: string, email: string, used: number) => ({
		source: "agy" as const,
		accountId,
		accountLabel: email,
		capturedAt: Date.now(),
		windows: [{ id: "gemini-weekly", usedPercent: used, resetsAt: Date.now() + 3 * 86_400_000, windowMinutes: 10080 }],
		creditsBalance: null,
		monthlyCredits: null,
		planType: "Pro",
	});
	const agyAccount = (id: string, email: string | null) => ({
		id,
		kind: "agy" as const,
		label: email ?? "unsigned",
		identity: email ? { email, organization: null, plan: null, planLabel: null, accountId: null } : null,
		auth: "oauth" as const,
		api: null,
		createdAt: 0,
	});
	const agyState = (agyAccounts: ReturnType<typeof agyAccount>[], activeId: string | null = null, autoDefault = false): AgentAccountsState => ({
		...accounts(),
		agy: { supported: true, accounts: agyAccounts, activeId, ...(autoDefault ? { autoDefault } : {}) },
	});
	const renderAgy = (snapshots: AgentRateLimitsReport["snapshots"], state: AgentAccountsState = accounts()) =>
		render(
			<I18nProvider>
				<AgentUsagePanel report={{ ...report(), snapshots: [...report().snapshots, ...snapshots] }} accounts={state} interactive onOpenSettings={() => {}} />
			</I18nProvider>,
		);
	const agyGroup = () => screen.getByRole("radiogroup", { name: "Antigravity" });

	it("shows one row per managed account with bars read by email, the system login without bars", () => {
		renderAgy(
			[agySnap("hash-1", "ME@example.com", 25), agySnap("hash-2", "other@example.com", 90)],
			agyState([agyAccount("g1", "me@example.com"), agyAccount("g2", "other@example.com")], "g1"),
		);
		const group = agyGroup();
		expect(group.querySelectorAll('[role="radio"]')).toHaveLength(4); // Auto, system, two accounts
		const mine = within(group).getByText("me@example.com").closest("button")!;
		expect(mine.textContent).toContain("25% used");
		expect(mine.textContent).toContain("7d");
		expect(mine.textContent).toContain("Default");
		const other = within(group).getByText("other@example.com").closest("button")!;
		expect(other.textContent).toContain("90% used");
		const system = within(group).getByText("agy default (system login)").closest("button")!;
		expect(system.textContent).toContain("no recent data");
		expect(system.textContent).not.toContain("% used");
		expect(within(group).getByText("Auto (balanced)")).toBeTruthy();
	});

	it("keeps the plan badge of a managed account from its matched dump", () => {
		renderAgy([agySnap("hash-1", "me@example.com", 25)], agyState([agyAccount("g1", "me@example.com")], "g1"));
		expect(within(agyGroup()).getByText("me@example.com").closest("button")!.textContent).toContain("Pro");
	});

	it("shows agy readings as plain information while no managed agy account exists", () => {
		renderAgy([agySnap("hash-1", "me@example.com", 25)], agyState([]));
		const group = screen.getByRole("group", { name: "Antigravity" });
		expect(group.querySelector('[role="radio"], button')).toBeNull();
		expect(group.textContent).toContain("me@example.com");
		expect(group.textContent).toContain("Pro");
		expect(group.textContent).not.toContain("Unmanaged login");
		expect(screen.queryByRole("radiogroup", { name: "Antigravity" })).toBeNull();
		expect(setActive).not.toHaveBeenCalled();
	});

	it("shows the system login as the default when no account is", () => {
		renderAgy([], agyState([agyAccount("g1", "me@example.com")], null));
		const system = within(agyGroup()).getByText("agy default (system login)").closest("button")!;
		expect(system.textContent).toContain("Default");
		expect(system.getAttribute("aria-checked")).toBe("true");
	});

	it("picks the default on click: a managed account, the system login and Auto", async () => {
		renderAgy([], agyState([agyAccount("g1", "me@example.com"), agyAccount("g2", "other@example.com")], "g1"));
		const group = agyGroup();
		await userEvent.click(within(group).getByText("other@example.com"));
		expect(setActive).toHaveBeenLastCalledWith({ kind: "agy", accountId: "g2" });
		await userEvent.click(within(group).getByText("agy default (system login)"));
		expect(setActive).toHaveBeenLastCalledWith({ kind: "agy", accountId: null });
		await userEvent.click(within(group).getByText("Auto (balanced)"));
		expect(setActive).toHaveBeenLastCalledWith({ kind: "agy", accountId: "auto" });
	});

	it("draws no Auto row for a single signed-in account, and none for an unsigned one", () => {
		renderAgy([], agyState([agyAccount("g1", "me@example.com"), agyAccount("g2", null)], "g1"));
		expect(within(agyGroup()).queryByText("Auto (balanced)")).toBeNull();
	});

	it("draws no Auto row for two accounts on one email", () => {
		renderAgy([], agyState([agyAccount("g1", "me@example.com"), agyAccount("g2", "ME@example.com")], "g1"));
		expect(within(agyGroup()).queryByText("Auto (balanced)")).toBeNull();
	});

	it("names an unmatched dump without an email once, not as both name and chip", () => {
		renderAgy([{ ...agySnap("hash-y", "x@example.com", 10), accountLabel: undefined }], agyState([agyAccount("g1", "me@example.com")], "g1"));
		const row = within(agyGroup()).getByText("Unmanaged login").closest("button")!;
		expect(row.textContent?.match(/Unmanaged login/g)).toHaveLength(1);
	});

	it("keeps a dump that matches no managed account, as an unmanaged login", () => {
		renderAgy(
			[agySnap("hash-x", "stranger@example.com", 60)],
			agyState([agyAccount("g1", "me@example.com")], "g1"),
		);
		const stranger = within(agyGroup()).getByText("stranger@example.com").closest("button")!;
		expect(stranger.textContent).toContain("60% used");
		expect(stranger.textContent).toContain("Unmanaged login");
		expect(stranger.getAttribute("aria-label")).toBeNull();
	});

	it("spells all four buckets in order, the other models' ones included", () => {
		const windows = ["gemini-5h", "gemini-weekly", "3p-5h", "3p-weekly"].map((id, i) => ({
			id,
			usedPercent: 10 * (i + 1),
			resetsAt: Date.now() + 3_600_000,
			windowMinutes: id.endsWith("5h") ? 300 : 10080,
		}));
		renderAgy([{ ...agySnap("k1", "me@example.com", 0), windows }], agyState([agyAccount("g1", "me@example.com")], "g1"));
		const text = screen.getByText("me@example.com").closest("button")!.textContent!;
		const at = ["5h", "7d", "other 5h", "other 7d"].map((label) => text.indexOf(label));
		expect(at.every((i) => i >= 0)).toBe(true);
		expect([...at].sort((a, b) => a - b)).toEqual(at);
	});

	it("draws no group before there is an account or a reading", () => {
		renderAgy([]);
		expect(screen.queryByRole("radiogroup", { name: "Antigravity" })).toBeNull();
	});
});
