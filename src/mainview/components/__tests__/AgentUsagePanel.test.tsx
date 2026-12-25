import { render, screen, within } from "@testing-library/react";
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

beforeEach(() => {
	setActive.mockReset();
	setActive.mockResolvedValue(undefined);
	toastSuccess.mockReset();
	toastError.mockReset();
});

describe("AgentUsagePanel", () => {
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
});

describe("AgentUsagePanel Antigravity group", () => {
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
});
