import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AgentAccountsState, ClaudePickLaunches, ProjectClaudeBackend, ProjectClaudeLogin } from "../../../shared/agent-accounts";
import type { AgentRateLimitSnapshot, AgentRateLimitsReport } from "../../../shared/rate-limits";
import type { AssessedAccount, AutoAccountPreview } from "../../../shared/account-routing";
import type { CodingAgent } from "../../../shared/types";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			listAgentAccounts: vi.fn(),
			setActiveAgentAccount: vi.fn(),
			getAgentRateLimits: vi.fn(),
			getProjectClaudeLogin: vi.fn(),
			getClaudePickLaunches: vi.fn(),
			previewAutoAccount: vi.fn(),
		},
	},
}));

vi.mock("../../confirm", () => ({
	confirm: vi.fn().mockResolvedValue(true),
}));

import { api } from "../../rpc";
import { confirm } from "../../confirm";
import { I18nProvider } from "../../i18n";
import AgentAccountIndicator, { agentAccountKindFor } from "../AgentAccountIndicator";

const mockedApi = vi.mocked(api, true);
const mockedConfirm = vi.mocked(confirm);

const claudeAgent: CodingAgent = {
	id: "builtin-claude",
	name: "Claude",
	baseCommand: "claude",
	configurations: [],
};

const agyAgent: CodingAgent = {
	id: "builtin-agy",
	name: "Antigravity",
	baseCommand: "agy",
	configurations: [],
};

const piAgent: CodingAgent = {
	id: "builtin-pi",
	name: "Pi",
	baseCommand: "pi",
	configurations: [],
};

const codexAgent: CodingAgent = {
	id: "builtin-codex",
	name: "Codex",
	baseCommand: "codex",
	configurations: [],
};

function makeState(overrides?: Partial<AgentAccountsState>): AgentAccountsState {
	return {
		claude: {
			accounts: [
				{
					id: "cl-1",
					kind: "claude",
					label: "work@example.com",
					identity: {
						email: "work@example.com",
						organization: null,
						plan: "default_claude_max_5x",
						planLabel: "Max 5x",
						accountId: "uuid-1",
					},
					auth: "oauth" as const,
					api: null,
					createdAt: 1,
				},
			],
			activeId: "cl-1",
			systemConfigDir: "/home/me/.claude", systemIdentity: {
				email: "main@example.com",
				organization: null,
				plan: null,
				planLabel: null,
				accountId: "uuid-0",
			},
		},
		codex: { accounts: [], activeId: null, currentIdentity: null },
		omp: { accounts: [], activeId: null },
		pi: { accounts: [], activeId: null },
		agy: { supported: true, accounts: [], activeId: null },
		...overrides,
	};
}

function renderIndicator(
	agent: CodingAgent | null = claudeAgent,
	opts?: {
		value?: string | null;
		onSelect?: (accountId: string | null | undefined) => void;
		onAddAccount?: () => void;
		projectId?: string;
		configId?: string;
		model?: string;
	},
) {
	return render(
		<I18nProvider>
			<AgentAccountIndicator
				agent={agent}
				configId={opts?.configId}
				value={opts?.value}
				onSelect={opts?.onSelect}
				onAddAccount={opts?.onAddAccount}
				projectId={opts?.projectId}
				model={opts?.model}
			/>
		</I18nProvider>,
	);
}

function makeSnapshot(overrides: Partial<AgentRateLimitSnapshot>): AgentRateLimitSnapshot {
	return {
		source: "claude",
		accountId: null,
		capturedAt: Date.now(),
		windows: [],
		creditsBalance: null,
		monthlyCredits: null,
		planType: null,
		...overrides,
	};
}

function makeReport(snapshots: AgentRateLimitSnapshot[]): AgentRateLimitsReport {
	return { snapshots, generatedAt: Date.now() };
}

/** The project env's backend the fake launcher reports; the server reads it from the project env. */
let projectBackend: ProjectClaudeBackend | null = null;

/** A stand-in for the launcher's resolver, read off the mocked accounts and project login without
 *  counting calls: an account signed in to the project's folder runs there, and no pick keeps the env. */
async function fakePickLaunches(): Promise<ClaudePickLaunches> {
	const state = (await mockedApi.request.listAgentAccounts.getMockImplementation()?.()) as AgentAccountsState;
	const login = (await mockedApi.request.getProjectClaudeLogin.getMockImplementation()?.({ projectId: "p1", purpose: "launch" })) as ProjectClaudeLogin;
	const pinned = !!login?.configDir;
	const accounts: ClaudePickLaunches["accounts"] = {};
	for (const account of state.claude.accounts) {
		const here = pinned && account.auth !== "api" && !!account.identity?.accountId && account.identity.accountId === login.identity?.accountId;
		accounts[account.id] = { projectFolder: here, backend: null };
	}
	return { none: { projectFolder: pinned, backend: pinned ? projectBackend : null }, accounts };
}

beforeEach(() => {
	vi.clearAllMocks();
	projectBackend = null;
	mockedApi.request.getClaudePickLaunches.mockImplementation(fakePickLaunches);
	mockedApi.request.listAgentAccounts.mockResolvedValue(makeState());
	mockedApi.request.setActiveAgentAccount.mockResolvedValue(undefined as any);
	mockedApi.request.getAgentRateLimits.mockResolvedValue(makeReport([]));
	mockedApi.request.getProjectClaudeLogin.mockResolvedValue({ configDir: null, identity: null });
	mockedConfirm.mockResolvedValue(true);
	mockedApi.request.previewAutoAccount.mockResolvedValue(null);
});

function assessed(id: string | null, status: AssessedAccount["status"] = "eligible"): AssessedAccount {
	return {
		id, label: id ?? "system", status, tier: "known", shortEff: 20, weeklyEff: 40, pace: 1,
		shortResetsAt: null, weeklyResetsAt: null, stale: false, reservedShort: 0, activeReservations: 0,
	};
}

function preview(overrides: Partial<AutoAccountPreview> = {}): AutoAccountPreview {
	return {
		picked: true,
		accountId: "cl-1",
		label: "work@example.com",
		reason: { code: "lowest-short", short: 20, nextShort: 70 },
		assessed: [assessed("cl-1"), assessed(null)],
		...overrides,
	};
}

describe("Auto (balanced)", () => {
	it("offers Auto once two subscription logins exist and selects it per launch", async () => {
		mockedApi.request.previewAutoAccount.mockResolvedValue(preview());
		const onSelect = vi.fn();
		const user = userEvent.setup();
		renderIndicator(claudeAgent, { value: undefined, onSelect, projectId: "p1" });

		await user.click(await screen.findByTestId("agent-account-trigger"));
		const row = await screen.findByRole("menuitemradio", { name: /Auto \(balanced\)/ });
		expect(row).toHaveTextContent("Least-used 5h window: 20% vs 70%");
		await user.click(row);

		expect(onSelect).toHaveBeenCalledWith("auto");
		expect(mockedApi.request.previewAutoAccount).toHaveBeenCalledWith({ kind: "claude", projectId: "p1" });
		expect(mockedApi.request.setActiveAgentAccount).not.toHaveBeenCalled();
	});
});

describe("API tag on the pill", () => {
	function stateWithApiAccount(overrides: Record<string, unknown> = {}) {
		const base = makeState();
		return makeState({
			claude: {
				...base.claude,
				accounts: [
					...base.claude.accounts,
					{
						id: "api-1",
						kind: "claude",
						label: "OpenRouter",
						identity: null,
						auth: "api",
						api: { baseUrl: "https://openrouter.ai/api", model: null, slotModels: {}, hasApiKey: true, envKeys: [] },
						createdAt: 2,
					},
				],
				activeId: "api-1",
				...overrides,
			},
		});
	}

	const apiTag = (pill: HTMLElement) => within(pill).queryByText("API");

	it("shows no API tag while Auto names a subscription account, even if the active account is API", async () => {
		mockedApi.request.listAgentAccounts.mockResolvedValue(stateWithApiAccount());
		mockedApi.request.previewAutoAccount.mockResolvedValue(preview());
		renderIndicator(claudeAgent, { value: "auto", onSelect: vi.fn() });

		await screen.findByTitle("Auto · work@example.com");
		expect(apiTag(screen.getByTestId("agent-account-trigger"))).toBeNull();
	});
});

// A Claude preset whose command override launches Codex: its accounts come from Codex's registry.
const claudeWithCodexPreset: CodingAgent = {
	...claudeAgent,
	configurations: [{ id: "via-codex", name: "Via Codex", baseCommandOverride: "codex" }],
};

describe("agentAccountKindFor", () => {
	it("resolves the registry like the launch does: preset override, then declared family", () => {
		expect(agentAccountKindFor(claudeWithCodexPreset, "via-codex")).toBe("codex");
		expect(agentAccountKindFor(claudeWithCodexPreset, null)).toBe("claude");
		expect(agentAccountKindFor({ ...codexAgent, baseCommand: "my-wrapper", agentFamily: "claude" })).toBe("claude");
		expect(agentAccountKindFor({ ...claudeAgent, agentFamily: "none" })).toBeNull();
		expect(agentAccountKindFor(null)).toBeNull();
	});
});

describe("AgentAccountIndicator", () => {
	it("pi: lists its own accounts, not omp's, and picks per launch", async () => {
		const account = (id: string, kind: "omp" | "pi", label: string) => ({
			id,
			kind,
			label,
			identity: { email: null, organization: null, plan: null, planLabel: "openrouter", accountId: null },
			auth: "oauth" as const,
			api: null,
			createdAt: 0,
		});
		mockedApi.request.listAgentAccounts.mockResolvedValue(
			makeState({
				omp: { activeId: null, accounts: [account("omp-1", "omp", "omp work")] },
				pi: { activeId: null, accounts: [account("pi-1", "pi", "Personal OpenRouter")] },
			}),
		);
		const onSelect = vi.fn();
		const user = userEvent.setup();
		renderIndicator(piAgent, { onSelect });

		const trigger = await screen.findByTestId("agent-account-trigger");
		expect(trigger.textContent).toContain("pi default (~/.pi/agent)");
		await user.click(trigger);
		expect(screen.queryByText("omp work")).toBeNull();
		await user.click(screen.getByText("Personal OpenRouter"));
		expect(onSelect).toHaveBeenCalledWith("pi-1");
	});

	describe("agy: the 'will fail' warning follows the launch model's quota family", () => {
		const openWith = async (model: string, windows: { id: string; usedPercent: number }[]) => {
			mockedApi.request.listAgentAccounts.mockResolvedValue(
				makeState({
					agy: {
						supported: true,
						activeId: null,
						accounts: [
							{
								id: "g-1",
								kind: "agy" as const,
								label: "a@example.com",
								identity: { email: "a@example.com", organization: null, plan: null, planLabel: null, accountId: null },
								auth: "oauth" as const,
								api: null,
								createdAt: 0,
							},
						],
					},
				}),
			);
			mockedApi.request.getAgentRateLimits.mockResolvedValue(
				makeReport([
					makeSnapshot({
						source: "agy",
						accountId: "hash-a",
						accountLabel: "A@EXAMPLE.COM",
						windows: windows.map((w) => ({ ...w, resetsAt: null, windowMinutes: 300 })),
					}),
				]),
			);
			const user = userEvent.setup();
			renderIndicator(agyAgent, { onSelect: vi.fn(), model });
			await user.click(await screen.findByTestId("agent-account-trigger"));
			await screen.findByText("100% used");
		};

		it("warns on a third-party launch when its own window is spent", async () => {
			await openWith("claude-sonnet-5", [
				{ id: "3p-5h", usedPercent: 100 },
				{ id: "gemini-5h", usedPercent: 15 },
			]);
			expect(screen.getByText(/this launch will fail/)).toBeTruthy();
		});
	});

	it("drops a per-launch account carried over from another harness", async () => {
		const user = userEvent.setup();
		// "cl-1" belongs to Claude; the row was switched to Codex afterwards.
		renderIndicator(codexAgent, { value: "cl-1", onSelect: vi.fn() });

		const trigger = await screen.findByTestId("agent-account-trigger");
		// Falls back to Codex's own default (its unmanaged login), never to a blank
		// selection or a Claude label on a Codex launch.
		expect(trigger.textContent).toContain("Unmanaged login");
		await user.click(trigger);
		expect(screen.getByRole("menuitemradio", { checked: true }).textContent).toContain("Unmanaged login");
	});

	it("opens the popover and switches the active account", async () => {
		const base = makeState();
		mockedApi.request.listAgentAccounts.mockResolvedValue(
			makeState({ claude: { ...base.claude, activeId: null } }),
		);
		const user = userEvent.setup();
		renderIndicator();

		await user.click(await screen.findByTestId("agent-account-trigger"));
		await user.click(screen.getByText("work@example.com"));

		await waitFor(() => {
			expect(mockedApi.request.setActiveAgentAccount).toHaveBeenCalledWith({
				kind: "claude",
				accountId: "cl-1",
			});
		});
		// The switch re-lists accounts (via the window event) to refresh the label.
		expect(mockedApi.request.listAgentAccounts.mock.calls.length).toBeGreaterThan(1);
	});

	it("local per-launch mode: picks via onSelect without mutating the global default", async () => {
		const onSelect = vi.fn();
		const user = userEvent.setup();
		// value=null → system login selected, so the managed account row is clickable.
		renderIndicator(claudeAgent, { value: null, onSelect });

		await user.click(await screen.findByTestId("agent-account-trigger"));
		await user.click(screen.getByText("work@example.com"));

		expect(onSelect).toHaveBeenCalledWith("cl-1");
		expect(mockedApi.request.setActiveAgentAccount).not.toHaveBeenCalled();
		expect(mockedConfirm).not.toHaveBeenCalled();
	});
});

describe("project-pinned CLAUDE_CONFIG_DIR", () => {
	const projectLogin = {
		configDir: "/mnt/e/Projects/thumbs/.claude",
		identity: { email: "project@example.com", organization: null, plan: null, planLabel: null, accountId: "uuid-p" },
	};

	it("an account picked for the task replaces the pin, and the project row brings it back", async () => {
		mockedApi.request.getProjectClaudeLogin.mockResolvedValue(projectLogin);
		const onSelect = vi.fn();
		renderIndicator(claudeAgent, { projectId: "p1", onSelect, value: "cl-1" });
		const trigger = await screen.findByTestId("agent-account-trigger");
		await waitFor(() => expect(mockedApi.request.getProjectClaudeLogin).toHaveBeenCalled());
		expect(trigger.textContent).toContain("work@example.com");
		await userEvent.click(trigger);
		const projectRow = (await screen.findByText("Project login (…/thumbs/.claude)")).closest("[role='menuitemradio']") as HTMLElement;
		expect(projectRow.getAttribute("aria-checked")).toBe("false");
		await userEvent.click(projectRow);
		expect(onSelect).toHaveBeenCalledWith(undefined);
	});

	function projectFolderAccounts() {
		const base = makeState();
		const own = { ...base.claude.accounts[0], id: "cl-2", label: "other@example.com", identity: { ...base.claude.accounts[0].identity!, email: "other@example.com", accountId: "uuid-2" } };
		const here = { ...base.claude.accounts[0], label: "Project account", identity: { ...projectLogin.identity } };
		mockedApi.request.listAgentAccounts.mockResolvedValue(makeState({ claude: { ...base.claude, accounts: [here, own] } }));
		mockedApi.request.getProjectClaudeLogin.mockResolvedValue(projectLogin);
		return { here, own };
	}
	const projectRowEl = async () =>
		(await screen.findByText("Project login (…/thumbs/.claude)")).closest("[role='menuitemradio']") as HTMLElement;

	it("emits each row's own value: no pick for the project row, the id for another account", async () => {
		const { own } = projectFolderAccounts();
		const onSelect = vi.fn();
		renderIndicator(claudeAgent, { projectId: "p1", onSelect });
		const trigger = await screen.findByTestId("agent-account-trigger");
		await waitFor(() => expect(trigger.textContent).toContain("project@example.com"));
		await userEvent.click(trigger);
		await userEvent.click(await projectRowEl());
		expect(onSelect).toHaveBeenLastCalledWith(undefined);
		await userEvent.click(trigger);
		const otherRow = screen.getAllByRole("menuitemradio").find((row) => row.textContent?.includes("other@example.com")) as HTMLElement;
		await userEvent.click(otherRow);
		expect(onSelect).toHaveBeenLastCalledWith(own.id);
	});
});
