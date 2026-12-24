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
import { agentAccountKind } from "../../../shared/agent-accounts";
import AgentAccountIndicator, { agentAccountKindFor } from "../AgentAccountIndicator";
import ResumeAccountPicker from "../ResumeAccountPicker";
import { OPEN_SETTINGS_SECTION_EVENT } from "../../state";

const mockedApi = vi.mocked(api, true);
const mockedConfirm = vi.mocked(confirm);

const claudeAgent: CodingAgent = {
	id: "builtin-claude",
	name: "Claude",
	baseCommand: "claude",
	configurations: [],
};

const ompAgent: CodingAgent = {
	id: "builtin-omp",
	name: "Oh My Pi",
	baseCommand: "omp",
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

	it("hides Auto when only one login could be balanced", async () => {
		mockedApi.request.previewAutoAccount.mockResolvedValue(preview({ assessed: [assessed("cl-1"), assessed(null, "excluded")] }));
		const user = userEvent.setup();
		renderIndicator(claudeAgent, { value: undefined, onSelect: vi.fn() });

		await user.click(await screen.findByTestId("agent-account-trigger"));
		await waitFor(() => expect(mockedApi.request.previewAutoAccount).toHaveBeenCalled());
		expect(screen.queryByRole("menuitemradio", { name: /Auto \(balanced\)/ })).toBeNull();
	});

	it("names the account Auto would use on the pill while Auto is the choice", async () => {
		mockedApi.request.previewAutoAccount.mockResolvedValue(preview());
		renderIndicator(claudeAgent, { value: "auto", onSelect: vi.fn() });

		expect(await screen.findByTitle("Auto · work@example.com")).toHaveTextContent("Auto · work@example.com");
	});

	it("follows a default set to Auto, and marks excluded logins", async () => {
		mockedApi.request.listAgentAccounts.mockResolvedValue(makeState({
			claude: { ...makeState().claude, autoDefault: true },
		}));
		mockedApi.request.previewAutoAccount.mockResolvedValue(preview({ assessed: [assessed("cl-1"), assessed(null, "excluded"), assessed("x")] }));
		const user = userEvent.setup();
		renderIndicator(claudeAgent, { value: undefined, onSelect: vi.fn() });

		await user.click(await screen.findByTestId("agent-account-trigger"));
		expect(await screen.findByRole("menuitemradio", { name: /Auto \(balanced\)/ })).toHaveAttribute("aria-checked", "true");
		expect(screen.getByRole("menuitemradio", { name: /^work@example.com/ })).toHaveAttribute("aria-checked", "false");
		expect(screen.getByText("Excluded from Auto in this project")).toBeInTheDocument();
	});

	it("says a login switched off in Settings is excluded in all projects, not just this one", async () => {
		mockedApi.request.listAgentAccounts.mockResolvedValue(makeState({
			claude: { ...makeState().claude, autoDefault: true, autoExcluded: ["system:claude"] },
		}));
		mockedApi.request.previewAutoAccount.mockResolvedValue(preview({ assessed: [assessed("cl-1"), assessed(null, "excluded"), assessed("x")] }));
		const user = userEvent.setup();
		renderIndicator(claudeAgent, { value: undefined, onSelect: vi.fn() });

		await user.click(await screen.findByTestId("agent-account-trigger"));
		expect(await screen.findByText("Excluded from Auto in all projects")).toBeInTheDocument();
		expect(screen.queryByText("Excluded from Auto in this project")).toBeNull();
	});

	it("makes Auto the default from the global switcher", async () => {
		mockedApi.request.previewAutoAccount.mockResolvedValue(preview());
		const user = userEvent.setup();
		renderIndicator();

		await user.click(await screen.findByTestId("agent-account-trigger"));
		await user.click(await screen.findByRole("menuitemradio", { name: /Auto \(balanced\)/ }));

		await waitFor(() => expect(mockedApi.request.setActiveAgentAccount).toHaveBeenCalledWith({ kind: "claude", accountId: "auto" }));
	});

	it("never offers Auto for omp", async () => {
		const user = userEvent.setup();
		renderIndicator(ompAgent, { value: undefined, onSelect: vi.fn() });
		await user.click(await screen.findByTestId("agent-account-trigger"));
		expect(screen.queryByRole("menuitemradio", { name: /Auto \(balanced\)/ })).toBeNull();
		expect(mockedApi.request.previewAutoAccount).not.toHaveBeenCalled();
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

	it("follows an explicit pick, not the active account", async () => {
		mockedApi.request.listAgentAccounts.mockResolvedValue(stateWithApiAccount({ activeId: "cl-1" }));
		const first = renderIndicator(claudeAgent, { value: "api-1", onSelect: vi.fn() });
		await waitFor(() => expect(screen.getByTestId("agent-account-trigger").textContent).toContain("OpenRouter"));
		expect(apiTag(screen.getByTestId("agent-account-trigger"))).not.toBeNull();
		first.unmount();

		mockedApi.request.listAgentAccounts.mockResolvedValue(stateWithApiAccount({ activeId: "api-1" }));
		renderIndicator(claudeAgent, { value: "cl-1", onSelect: vi.fn() });
		await waitFor(() => expect(screen.getByTestId("agent-account-trigger").textContent).toContain("work@example.com"));
		expect(apiTag(screen.getByTestId("agent-account-trigger"))).toBeNull();
	});

	it("shows no API tag in the global switcher when the Auto default picks a subscription account", async () => {
		mockedApi.request.listAgentAccounts.mockResolvedValue(stateWithApiAccount({ autoDefault: true }));
		mockedApi.request.previewAutoAccount.mockResolvedValue(preview());
		renderIndicator();

		await screen.findByTitle("Auto · work@example.com");
		expect(apiTag(screen.getByTestId("agent-account-trigger"))).toBeNull();
	});
});

describe("agentAccountKind", () => {
	it("maps claude/codex commands (with paths and args) to their kind", () => {
		expect(agentAccountKind("claude")).toBe("claude");
		expect(agentAccountKind("/opt/homebrew/bin/claude --continue")).toBe("claude");
		expect(agentAccountKind("codex")).toBe("codex");
		expect(agentAccountKind("/opt/homebrew/bin/omp")).toBe("omp");
		expect(agentAccountKind("/opt/homebrew/bin/pi")).toBe("pi");
		expect(agentAccountKind("/opt/homebrew/bin/agy --continue")).toBe("agy");
		expect(agentAccountKind("gemini")).toBeNull();
		expect(agentAccountKind("")).toBeNull();
	});

	it("follows a declared family over the command, so a custom wrapper keeps its picker", () => {
		expect(agentAccountKind("/opt/bin/my-agy-wrapper", "agy")).toBe("agy");
		expect(agentAccountKind("claude", "none")).toBeNull();
		expect(agentAccountKind("my-wrapper")).toBeNull();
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
	it("offers the registry of the selected preset's command override, not the agent's base command", async () => {
		renderIndicator(claudeWithCodexPreset, { configId: "via-codex", value: undefined, onSelect: vi.fn() });
		const trigger = await screen.findByTestId("agent-account-trigger");
		expect(trigger.textContent).toContain("Unmanaged login");
		expect(trigger.textContent).not.toContain("work@example.com");
	});

	it("omp: lists its own accounts with their providers and picks per launch", async () => {
		mockedApi.request.listAgentAccounts.mockResolvedValue(
			makeState({
				omp: {
					activeId: null,
					accounts: [
						{
							id: "omp-1",
							kind: "omp",
							label: "Work ChatGPT",
							identity: { email: "dev@example.com", organization: null, plan: null, planLabel: "openai-codex", accountId: null },
							auth: "oauth",
							api: null,
							createdAt: 0,
						},
					],
				},
			}),
		);
		const onSelect = vi.fn();
		const user = userEvent.setup();
		renderIndicator(ompAgent, { onSelect });

		const trigger = await screen.findByTestId("agent-account-trigger");
		expect(trigger.textContent).toContain("omp default (~/.omp/agent)");
		await user.click(trigger);
		expect(screen.getByText("openai-codex")).toBeTruthy();
		await user.click(screen.getByText("Work ChatGPT"));
		expect(onSelect).toHaveBeenCalledWith("omp-1");
		expect(screen.queryByText("Work@example.com")).toBeNull();
	});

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

	it("agy: lists its own accounts beside the system login and picks per launch", async () => {
		const agyAccount = (id: string, email: string) => ({
			id,
			kind: "agy" as const,
			label: email,
			identity: { email, organization: null, plan: null, planLabel: null, accountId: null },
			auth: "oauth" as const,
			api: null,
			createdAt: 0,
		});
		mockedApi.request.listAgentAccounts.mockResolvedValue(
			makeState({ agy: { supported: true, activeId: null, accounts: [agyAccount("g-1", "a@example.com"), agyAccount("g-2", "b@example.com")] } }),
		);
		const onSelect = vi.fn();
		const user = userEvent.setup();
		renderIndicator(agyAgent, { onSelect });

		const trigger = await screen.findByTestId("agent-account-trigger");
		expect(trigger.textContent).toContain("agy default (system login)");
		await user.click(trigger);
		expect(screen.queryByText("work@example.com")).toBeNull();
		await user.click(screen.getByText("b@example.com"));
		expect(onSelect).toHaveBeenCalledWith("g-2");
	});

	it("agy: a custom wrapper declared as the agy family still gets the account picker", async () => {
		mockedApi.request.listAgentAccounts.mockResolvedValue(makeState({ agy: { supported: true, activeId: null, accounts: [] } }));
		renderIndicator({ ...agyAgent, id: "custom-agy", baseCommand: "/opt/bin/my-agy-wrapper", agentFamily: "agy" }, { onSelect: vi.fn() });
		expect((await screen.findByTestId("agent-account-trigger")).textContent).toContain("agy default (system login)");
	});

	it("agy: shows each account's usage rings, read by its email, not its id", async () => {
		const agyAccount = (id: string, email: string) => ({
			id,
			kind: "agy" as const,
			label: email,
			identity: { email, organization: null, plan: null, planLabel: null, accountId: null },
			auth: "oauth" as const,
			api: null,
			createdAt: 0,
		});
		mockedApi.request.listAgentAccounts.mockResolvedValue(
			makeState({ agy: { supported: true, activeId: null, accounts: [agyAccount("g-1", "a@example.com"), agyAccount("g-2", "b@example.com")] } }),
		);
		const reading = (email: string, used: number) =>
			makeSnapshot({
				source: "agy",
				accountId: `hash-of-${email}`,
				accountLabel: email.toUpperCase(),
				windows: [{ id: "gemini-5h", usedPercent: used, resetsAt: null, windowMinutes: 300 }],
			});
		mockedApi.request.getAgentRateLimits.mockResolvedValue(makeReport([reading("a@example.com", 37), reading("b@example.com", 82)]));
		const user = userEvent.setup();
		renderIndicator(agyAgent, { onSelect: vi.fn() });

		await user.click(await screen.findByTestId("agent-account-trigger"));
		expect(await screen.findByText("37% used")).toBeTruthy();
		expect(screen.getByText("82% used")).toBeTruthy();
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
			await screen.findByText("95% used");
		};

		it("does not warn on a Gemini launch when only the third-party window is spent", async () => {
			await openWith("gemini-3-pro", [
				{ id: "3p-5h", usedPercent: 95 },
				{ id: "gemini-5h", usedPercent: 15 },
			]);
			expect(screen.getByText("15% used")).toBeTruthy();
			expect(screen.queryByText(/this launch will fail/)).toBeNull();
		});

		it("warns on a third-party launch when its own window is spent", async () => {
			await openWith("claude-sonnet-5", [
				{ id: "3p-5h", usedPercent: 95 },
				{ id: "gemini-5h", usedPercent: 15 },
			]);
			expect(screen.getByText(/this launch will fail/)).toBeTruthy();
		});

		it("does not warn on a third-party launch when only the Gemini window is spent", async () => {
			await openWith("claude-sonnet-5", [
				{ id: "3p-5h", usedPercent: 15 },
				{ id: "gemini-5h", usedPercent: 95 },
			]);
			expect(screen.getByText("15% used")).toBeTruthy();
			expect(screen.queryByText(/this launch will fail/)).toBeNull();
		});

		it("warns on a Gemini launch when the Gemini window is spent", async () => {
			await openWith("gemini-3-pro", [
				{ id: "3p-5h", usedPercent: 15 },
				{ id: "gemini-5h", usedPercent: 95 },
			]);
			expect(screen.getByText(/this launch will fail/)).toBeTruthy();
		});
	});

	it("agy: previews Auto with the preset's model, so the right quota family is read", async () => {
		mockedApi.request.listAgentAccounts.mockResolvedValue(makeState({ agy: { supported: true, activeId: null, accounts: [] } }));
		const user = userEvent.setup();
		renderIndicator(agyAgent, { onSelect: vi.fn(), model: "claude-sonnet-5", projectId: "p1" });
		await user.click(await screen.findByTestId("agent-account-trigger"));
		await waitFor(() => expect(mockedApi.request.previewAutoAccount).toHaveBeenCalledWith({ kind: "agy", projectId: "p1", model: "claude-sonnet-5" }));
	});

	it("shows the active managed account label on the trigger", async () => {
		renderIndicator();
		const trigger = await screen.findByTestId("agent-account-trigger");
		expect(trigger.textContent).toContain("work@example.com");
	});

	// The single-account user is the whole point of this control: the usage
	// numbers live behind it, and they are how you choose a harness to launch.
	it("shows the lone system login, with its usage, when nothing is managed", async () => {
		mockedApi.request.listAgentAccounts.mockResolvedValue(
			makeState({
				claude: {
					accounts: [],
					activeId: null,
					systemConfigDir: "/home/me/.claude", systemIdentity: {
						email: "solo@example.com",
						organization: null,
						plan: null,
						planLabel: "Max 5x",
						accountId: "uuid-0",
					},
				},
			}),
		);
		mockedApi.request.getAgentRateLimits.mockResolvedValue(
			makeReport([
				makeSnapshot({
					accountId: null,
					windows: [{ id: "seven_day", usedPercent: 53, resetsAt: null, windowMinutes: 10080 }],
				}),
			]),
		);
		const user = userEvent.setup();
		renderIndicator();

		const trigger = await screen.findByTestId("agent-account-trigger");
		expect(trigger.textContent).toContain("solo@example.com");
		await user.click(trigger);
		expect(await screen.findByText("53% used")).toBeTruthy();
	});

	it("renders nothing for a provider without an account registry", () => {
		const { container } = renderIndicator({ ...claudeAgent, baseCommand: "gemini" });
		expect(mockedApi.request.listAgentAccounts).not.toHaveBeenCalled();
		expect(container.textContent).toBe("");
	});

	it("offers the add-account link only where leaving the surface is allowed", async () => {
		const onAddAccount = vi.fn();
		const user = userEvent.setup();
		const { unmount } = renderIndicator(claudeAgent, { value: null, onSelect: vi.fn(), onAddAccount });

		await user.click(await screen.findByTestId("agent-account-trigger"));
		await user.click(screen.getByTestId("agent-account-add"));
		expect(onAddAccount).toHaveBeenCalledTimes(1);
		// Taking the link closes the popover — the surface behind it is going away.
		expect(screen.queryByTestId("agent-account-add")).toBeNull();
		unmount();

		// A launch surface that cannot be left (the blocked-CLI approval dialog)
		// passes no handler and gets no link.
		renderIndicator(claudeAgent, { value: null, onSelect: vi.fn() });
		await user.click(await screen.findByTestId("agent-account-trigger"));
		expect(screen.queryByTestId("agent-account-add")).toBeNull();
	});

	it("hands focus back to the pill when the popover closes", async () => {
		const user = userEvent.setup();
		renderIndicator(claudeAgent, { value: null, onSelect: vi.fn() });

		const trigger = await screen.findByTestId("agent-account-trigger");
		await user.click(trigger);
		await user.keyboard("{Escape}");

		// Without this the keyboard user lands on <body>, outside the dialog's ring.
		expect(document.activeElement).toBe(trigger);
	});

	it("global mode: the add link deep-links to Settings → Accounts", async () => {
		const opened = vi.fn();
		window.addEventListener(OPEN_SETTINGS_SECTION_EVENT, opened);
		const user = userEvent.setup();
		renderIndicator();

		await user.click(await screen.findByTestId("agent-account-trigger"));
		await user.click(screen.getByTestId("agent-account-add"));
		window.removeEventListener(OPEN_SETTINGS_SECTION_EVENT, opened);

		expect(opened).toHaveBeenCalledTimes(1);
		expect((opened.mock.calls[0][0] as CustomEvent).detail).toBe("accounts");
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

	it("falls back to the system login email when no managed account is active", async () => {
		const base = makeState();
		mockedApi.request.listAgentAccounts.mockResolvedValue(
			makeState({ claude: { ...base.claude, activeId: null } }),
		);
		renderIndicator();
		const trigger = await screen.findByTestId("agent-account-trigger");
		expect(trigger.textContent).toContain("main@example.com");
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

	it("switches the default without a confirmation dialog (global mode)", async () => {
		const base = makeState();
		mockedApi.request.listAgentAccounts.mockResolvedValue(
			makeState({ claude: { ...base.claude, activeId: null } }),
		);
		const user = userEvent.setup();
		renderIndicator();

		await user.click(await screen.findByTestId("agent-account-trigger"));
		await user.click(screen.getByText("work@example.com"));

		await waitFor(() => expect(mockedApi.request.setActiveAgentAccount).toHaveBeenCalled());
		// Setting a default is no longer billing-destructive → no confirm.
		expect(mockedConfirm).not.toHaveBeenCalled();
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

	it("local per-launch mode: the system login row is selectable and yields null", async () => {
		const onSelect = vi.fn();
		const user = userEvent.setup();
		renderIndicator(claudeAgent, { value: "cl-1", onSelect });

		await user.click(await screen.findByTestId("agent-account-trigger"));
		await user.click(screen.getByText("Default login (/home/me/.claude)"));

		expect(onSelect).toHaveBeenCalledWith(null);
		expect(mockedApi.request.setActiveAgentAccount).not.toHaveBeenCalled();
	});

	it("lets the popover switch back to the system login", async () => {
		const user = userEvent.setup();
		renderIndicator();

		await user.click(await screen.findByTestId("agent-account-trigger"));
		await user.click(screen.getByText("Default login (/home/me/.claude)"));

		await waitFor(() => {
			expect(mockedApi.request.setActiveAgentAccount).toHaveBeenCalledWith({
				kind: "claude",
				accountId: null,
			});
		});
	});

	it("marks API profiles with an API chip and host in the popover", async () => {
		const base = makeState();
		mockedApi.request.listAgentAccounts.mockResolvedValue(
			makeState({
				claude: {
					...base.claude,
					accounts: [
						{
							id: "api-1",
							kind: "claude",
							label: "OpenRouter",
							identity: null,
							auth: "api",
							api: { baseUrl: "https://openrouter.ai/api", model: null, slotModels: {}, hasApiKey: true, envKeys: [] },
							createdAt: 1,
						},
					],
					activeId: "api-1",
				},
			}),
		);
		const user = userEvent.setup();
		renderIndicator();

		const trigger = await screen.findByTestId("agent-account-trigger");
		expect(trigger.textContent).toContain("OpenRouter");
		await user.click(trigger);
		expect(screen.getByText("openrouter.ai")).toBeTruthy();
		expect(screen.getAllByText("API").length).toBeGreaterThan(0);
	});

	it("shows per-window quota bars with severity-colored percents", async () => {
		mockedApi.request.getAgentRateLimits.mockResolvedValue(
			makeReport([
				makeSnapshot({
					accountId: null,
					windows: [
						{ id: "five_hour", usedPercent: 34, resetsAt: null, windowMinutes: 300 },
						{ id: "seven_day", usedPercent: 62, resetsAt: null, windowMinutes: 10080 },
					],
				}),
				makeSnapshot({
					accountId: "cl-1",
					windows: [{ id: "seven_day", usedPercent: 97, resetsAt: null, windowMinutes: 10080 }],
				}),
			]),
		);
		const user = userEvent.setup();
		renderIndicator(claudeAgent, { value: null, onSelect: vi.fn() });

		await user.click(await screen.findByTestId("agent-account-trigger"));

		// Every window renders its own bar line with no click: the percentages are
		// tiered by severity (62% neutral, 97% danger) and both rows are readable
		// side by side, which is the whole point of picking an account.
		const okPercent = await screen.findByText("62% used");
		expect(okPercent.className).toContain("text-fg-2");
		const dangerPercent = screen.getByText("97% used");
		expect(dangerPercent.className).toContain("text-danger");
		expect(screen.getByText("34% used")).toBeTruthy();
		expect(screen.getByText("5h")).toBeTruthy();
	});

	it("shows an unlimited chip and a no-data note per account", async () => {
		mockedApi.request.getAgentRateLimits.mockResolvedValue(
			makeReport([makeSnapshot({ accountId: null, creditsBalance: "unlimited" })]),
		);
		const user = userEvent.setup();
		renderIndicator(claudeAgent, { value: null, onSelect: vi.fn() });

		await user.click(await screen.findByTestId("agent-account-trigger"));

		// System login is unlimited; the managed account has no snapshot at all.
		expect(await screen.findByText("∞ unlimited")).toBeTruthy();
		expect(screen.getByText("no recent data")).toBeTruthy();
	});

	it("tells a live limit-less account apart from one with no data (h0x91b/dev-3.0#1948)", async () => {
		mockedApi.request.getAgentRateLimits.mockResolvedValue(
			makeReport([
				makeSnapshot({ accountId: null, capturedAt: Date.now() - 3 * 60 * 1000 }),
				makeSnapshot({
					accountId: "cl-1",
					windows: [{ id: "five_hour", usedPercent: 34, resetsAt: null, windowMinutes: 300 }],
				}),
			]),
		);
		const user = userEvent.setup();
		renderIndicator(claudeAgent, { value: null, onSelect: vi.fn() });

		await user.click(await screen.findByTestId("agent-account-trigger"));
		const note = await screen.findByText("no usage limits reported");
		expect(note.textContent).toContain("3m");
		expect(note.getAttribute("title")).toContain("/usage");
		expect(screen.queryByText("no recent data")).toBeNull();
		// Exactly one bar line: the personal account's, none for the limit-less one.
		expect(screen.getAllByText(/% used$/)).toHaveLength(1);
		expect(screen.getByText("34% used")).toBeTruthy();
	});

	it("shows a gateway spend limit without inventing missing dollars", async () => {
		mockedApi.request.getAgentRateLimits.mockResolvedValue(
			makeReport([
				makeSnapshot({
					accountId: null,
					windows: [{ id: "spend_limit", usedPercent: 40, resetsAt: null, windowMinutes: null }],
					spendLimit: { usedUsd: null, limitUsd: null, period: "monthly" },
				}),
			]),
		);
		const user = userEvent.setup();
		renderIndicator(claudeAgent, { value: null, onSelect: vi.fn() });

		await user.click(await screen.findByTestId("agent-account-trigger"));
		expect(await screen.findByText("40% used")).toBeTruthy();
		expect(screen.getByText("spend")).toBeTruthy();
		expect(screen.queryByText(/monthly limit/)).toBeNull();
	});

	it("dates each window on its own line once one is kept from an older reading", async () => {
		const now = Date.now();
		mockedApi.request.getAgentRateLimits.mockResolvedValue(
			makeReport([
				makeSnapshot({
					capturedAt: now,
					windows: [
						{ id: "five_hour", usedPercent: 0, resetsAt: null, windowMinutes: 300, measuredAt: now },
						{ id: "seven_day", usedPercent: 99, resetsAt: null, windowMinutes: 10080, measuredAt: now - 2 * 60 * 60 * 1000 },
					],
				}),
			]),
		);
		const user = userEvent.setup();
		renderIndicator(claudeAgent, { value: null, onSelect: vi.fn() });

		await user.click(await screen.findByTestId("agent-account-trigger"));
		const line = async (text: string) => (await screen.findByText(text)).parentElement?.textContent;
		expect(await line("0% used")).toContain("now");
		expect(await line("99% used")).toContain("2h");
	});

	it("shows reset countdowns and the captured note inline", async () => {
		mockedApi.request.getAgentRateLimits.mockResolvedValue(
			makeReport([
				makeSnapshot({
					accountId: null,
					capturedAt: Date.now() - 20 * 60 * 1000,
					windows: [{ id: "five_hour", usedPercent: 34, resetsAt: Date.now() + 2 * 60 * 60 * 1000, windowMinutes: 300 }],
				}),
			]),
		);
		const user = userEvent.setup();
		renderIndicator(claudeAgent, { value: null, onSelect: vi.fn() });

		await user.click(await screen.findByTestId("agent-account-trigger"));

		// No click and no hover: the quota line, its reset countdown and the
		// capture age all render in the row itself.
		expect((await screen.findAllByText("34% used")).length).toBe(1);
		expect(screen.getByText(/· resets in 2h/)).toBeTruthy();
		const age = screen.getByTitle("captured 20m ago");
		expect(age.textContent).toContain("20m");
		expect(age.className).toContain("text-warning");
	});

	it("renders the monthly credits line when the plan exposes it", async () => {
		mockedApi.request.getAgentRateLimits.mockResolvedValue(
			makeReport([
				makeSnapshot({
					accountId: null,
					windows: [],
					monthlyCredits: { limit: 1000, used: 250, remainingPercent: 75, resetsAt: null },
				}),
			]),
		);
		const user = userEvent.setup();
		renderIndicator(claudeAgent, { value: null, onSelect: vi.fn() });

		await user.click(await screen.findByTestId("agent-account-trigger"));
		expect(await screen.findByText("25% used")).toBeTruthy();
		expect(screen.getByText("monthly credits")).toBeTruthy();
	});

	it("shows no quota block for API profiles", async () => {
		const base = makeState();
		mockedApi.request.listAgentAccounts.mockResolvedValue(
			makeState({
				claude: {
					...base.claude,
					accounts: [
						{
							id: "api-1",
							kind: "claude",
							label: "OpenRouter",
							identity: null,
							auth: "api",
							api: { baseUrl: "https://openrouter.ai/api", model: null, slotModels: {}, hasApiKey: true, envKeys: [] },
							createdAt: 1,
						},
					],
					activeId: "api-1",
				},
			}),
		);
		mockedApi.request.getAgentRateLimits.mockResolvedValue(
			makeReport([makeSnapshot({ accountId: null, windows: [{ id: "five_hour", usedPercent: 34, resetsAt: null, windowMinutes: 300 }] })]),
		);
		const user = userEvent.setup();
		renderIndicator(claudeAgent, { value: "api-1", onSelect: vi.fn() });

		await user.click(await screen.findByTestId("agent-account-trigger"));
		await screen.findByText("34% used"); // system row has data…
		// …but the API row gets neither bars nor a misleading "no data" note.
		expect(screen.queryByText("no recent data")).toBeNull();
	});

	it("exposes the popover as a keyboard-reachable radio menu", async () => {
		const user = userEvent.setup();
		renderIndicator();

		const trigger = await screen.findByTestId("agent-account-trigger");
		expect(trigger.getAttribute("aria-expanded")).toBe("false");
		expect(trigger.getAttribute("aria-haspopup")).toBe("menu");

		await user.click(trigger);
		expect(trigger.getAttribute("aria-expanded")).toBe("true");

		const rows = screen.getAllByRole("menuitemradio");
		const active = rows.find((row) => row.getAttribute("aria-checked") === "true");
		expect(active?.textContent).toContain("work@example.com");
		// The row carrying the state stays focusable (it used to be natively disabled).
		expect(active).toBeTruthy();
		expect((active as HTMLButtonElement).disabled).toBe(false);
		expect(active?.getAttribute("aria-disabled")).toBeNull();
		expect(rows.filter((row) => row.getAttribute("aria-checked") === "false").length).toBe(1);
	});

	it("shows the readable Codex workspace name in the account popover", async () => {
		mockedApi.request.listAgentAccounts.mockResolvedValue(
			makeState({
				codex: {
					accounts: [
						{
							id: "codex-1",
							kind: "codex",
							label: "shared@example.com",
							identity: {
								email: "shared@example.com",
								organization: "Acme",
								plan: "enterprise_cbp_usage_based",
								planLabel: "Enterprise",
								accountId: "81b5a3a4-9199-40e2-bcde-a6d3ebc9d654",
							},
							auth: "oauth",
							api: null,
							createdAt: 1,
						},
					],
					activeId: "codex-1",
					currentIdentity: null,
				},
			}),
		);
		const user = userEvent.setup();
		renderIndicator(codexAgent);

		await user.click(await screen.findByTestId("agent-account-trigger"));
		expect(screen.getByText("ChatGPT workspace Acme")).toBeTruthy();
	});

	describe("unnamed Codex workspace id", () => {
		const codexAccount = (id: string, accountId: string, email = "shared@example.com") => ({
			id,
			kind: "codex" as const,
			label: id,
			identity: { email, organization: null, plan: "plus", planLabel: "Plus", accountId },
			auth: "oauth" as const,
			api: null,
			createdAt: 1,
		});
		const open = async (accounts: ReturnType<typeof codexAccount>[]) => {
			mockedApi.request.listAgentAccounts.mockResolvedValue(
				makeState({ codex: { accounts, activeId: accounts[0].id, currentIdentity: null } }),
			);
			const user = userEvent.setup();
			renderIndicator(codexAgent);
			await user.click(await screen.findByTestId("agent-account-trigger"));
		};

		it("is hidden when the email is unique", async () => {
			await open([codexAccount("codex-1", "ws-1")]);
			expect(screen.queryByText(/ChatGPT workspace/)).toBeNull();
		});

		it("is shown when two accounts share the email in different workspaces", async () => {
			await open([codexAccount("codex-1", "ws-1"), codexAccount("codex-2", "ws-2")]);
			expect(screen.getByText("ChatGPT workspace ws-1")).toBeTruthy();
			expect(screen.getByText("ChatGPT workspace ws-2")).toBeTruthy();
		});
	});
});

describe("project-pinned CLAUDE_CONFIG_DIR", () => {
	const projectLogin = {
		configDir: "/mnt/e/Projects/thumbs/.claude",
		identity: { email: "project@example.com", organization: null, plan: null, planLabel: null, accountId: "uuid-p" },
	};

	function withNoManagedDefault() {
		const base = makeState();
		mockedApi.request.listAgentAccounts.mockResolvedValue(
			makeState({ claude: { ...base.claude, accounts: [], activeId: null } }),
		);
	}

	it("shows the project's account, not ~/.claude's, when the project pins a config dir", async () => {
		withNoManagedDefault();
		mockedApi.request.getProjectClaudeLogin.mockResolvedValue(projectLogin);
		renderIndicator(claudeAgent, { projectId: "p1", onSelect: vi.fn() });
		const trigger = await screen.findByTestId("agent-account-trigger");
		await waitFor(() => expect(trigger.textContent).toContain("project@example.com"));
		expect(trigger.textContent).not.toContain("main@example.com");
		expect(mockedApi.request.getProjectClaudeLogin).toHaveBeenCalledWith({ projectId: "p1", purpose: "launch" });

		await userEvent.click(trigger);
		expect(await screen.findByText("Project login (…/thumbs/.claude)")).toBeTruthy();
		expect(screen.queryByText("Default login (/home/me/.claude)")).toBeNull();
	});

	it("shows the pinned dir's usage on that row, not ~/.claude's", async () => {
		withNoManagedDefault();
		mockedApi.request.getProjectClaudeLogin.mockResolvedValue(projectLogin);
		const snap = (usedPercent: number, configDir?: string): AgentRateLimitSnapshot => ({
			source: "claude",
			accountId: null,
			...(configDir ? { configDir } : {}),
			capturedAt: Date.now(),
			windows: [{ id: "five_hour", usedPercent, resetsAt: null, windowMinutes: 300 }],
			creditsBalance: null,
			monthlyCredits: null,
			planType: null,
		});
		mockedApi.request.getAgentRateLimits.mockResolvedValue(makeReport([snap(11), snap(66, projectLogin.configDir)]));
		renderIndicator(claudeAgent, { projectId: "p1", onSelect: vi.fn() });
		const trigger = await screen.findByTestId("agent-account-trigger");
		await waitFor(() => expect(trigger.textContent).toContain("project@example.com"));
		await userEvent.click(trigger);
		expect(await screen.findByText("66% used")).toBeTruthy();
		expect(screen.queryByText("11% used")).toBeNull();
	});

	it("keeps the pin over the default managed account, and offers it beside ~/.claude", async () => {
		mockedApi.request.getProjectClaudeLogin.mockResolvedValue(projectLogin);
		const onSelect = vi.fn();
		renderIndicator(claudeAgent, { projectId: "p1", onSelect });
		const trigger = await screen.findByTestId("agent-account-trigger");
		await waitFor(() => expect(trigger.textContent).toContain("project@example.com"));
		expect(trigger.textContent).not.toContain("work@example.com");
		await userEvent.click(trigger);
		const projectRow = (await screen.findByText("Project login (…/thumbs/.claude)")).closest("[role='menuitemradio']");
		expect(projectRow?.getAttribute("aria-checked")).toBe("true");
		expect(screen.getByText("Default login (/home/me/.claude)")).toBeTruthy();
	});

	it("hides Auto on a pinned project, since Auto never overrides the pin", async () => {
		mockedApi.request.getProjectClaudeLogin.mockResolvedValue(projectLogin);
		mockedApi.request.previewAutoAccount.mockResolvedValue(preview());
		renderIndicator(claudeAgent, { projectId: "p1", onSelect: vi.fn(), value: "auto" });
		const trigger = await screen.findByTestId("agent-account-trigger");
		await waitFor(() => expect(trigger.textContent).toContain("project@example.com"));
		await userEvent.click(trigger);
		await screen.findByText("Project login (…/thumbs/.claude)");
		expect(screen.queryByRole("menuitemradio", { name: /^Auto/ })).toBeNull();
	});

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

	it("folds the account signed in to the project's folder into the project row", async () => {
		const { here } = projectFolderAccounts();
		mockedApi.request.getAgentRateLimits.mockResolvedValue(
			makeReport([makeSnapshot({ accountId: here.id, windows: [{ id: "seven_day", usedPercent: 73, resetsAt: null, windowMinutes: 10080 }] })]),
		);
		renderIndicator(claudeAgent, { projectId: "p1", onSelect: vi.fn() });
		const trigger = await screen.findByTestId("agent-account-trigger");
		await waitFor(() => expect(trigger.textContent).toContain("project@example.com"));
		await userEvent.click(trigger);
		const projectRow = await projectRowEl();
		expect(screen.queryByText("Project account")).toBeNull();
		await waitFor(() => expect(projectRow.textContent).toContain("73% used"));
		const otherRow = screen.getAllByText("other@example.com").map((el) => el.closest("[role='menuitemradio']")).find(Boolean);
		expect(otherRow?.textContent).toContain("Runs in its own Claude folder");
	});

	it("checks the project row when the task saved the account the project's folder is signed in to", async () => {
		const { here } = projectFolderAccounts();
		renderIndicator(claudeAgent, { projectId: "p1", onSelect: vi.fn(), value: here.id });
		const trigger = await screen.findByTestId("agent-account-trigger");
		await waitFor(() => expect(mockedApi.request.getProjectClaudeLogin).toHaveBeenCalled());
		await userEvent.click(trigger);
		expect((await projectRowEl()).getAttribute("aria-checked")).toBe("true");
	});

	it("after the project's folder is signed in to another account, the saved one is its own row again", async () => {
		const { here, own } = projectFolderAccounts();
		mockedApi.request.getProjectClaudeLogin.mockResolvedValue({ ...projectLogin, identity: { ...own.identity! } });
		renderIndicator(claudeAgent, { projectId: "p1", onSelect: vi.fn(), value: here.id });
		const trigger = await screen.findByTestId("agent-account-trigger");
		await waitFor(() => expect(mockedApi.request.getProjectClaudeLogin).toHaveBeenCalled());
		await userEvent.click(trigger);
		expect((await projectRowEl()).getAttribute("aria-checked")).toBe("false");
		const rows = screen.getAllByRole("menuitemradio");
		expect(rows.filter((row) => row.textContent?.includes("other@example.com"))).toHaveLength(1);
		const savedRow = rows.find((row) => row.textContent?.includes("Project account"));
		expect(savedRow?.getAttribute("aria-checked")).toBe("true");
		expect(savedRow?.textContent).toContain("Runs in its own Claude folder");
	});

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

	it("keeps the folder's account as its own row when the project env runs Claude on Bedrock", async () => {
		const { here } = projectFolderAccounts();
		projectBackend = "bedrock";
		const onSelect = vi.fn();
		renderIndicator(claudeAgent, { projectId: "p1", onSelect });
		const trigger = await screen.findByTestId("agent-account-trigger");
		await waitFor(() => expect(trigger.textContent).toContain("project@example.com"));
		await userEvent.click(trigger);
		const projectRow = await projectRowEl();
		expect(projectRow.textContent).toContain("Runs on Bedrock, from the project settings");
		expect(projectRow.getAttribute("aria-checked")).toBe("true");
		const accountRow = screen.getAllByRole("menuitemradio").find((row) => row.textContent?.includes("Project account")) as HTMLElement;
		expect(accountRow.textContent).toContain("Runs in this project's Claude folder");
		await userEvent.click(accountRow);
		expect(onSelect).toHaveBeenLastCalledWith(here.id);
	});

	function systemOnProjectLogin() {
		const base = makeState();
		mockedApi.request.listAgentAccounts.mockResolvedValue(
			makeState({ claude: { ...base.claude, activeId: null, systemIdentity: { ...projectLogin.identity } } }),
		);
		mockedApi.request.getProjectClaudeLogin.mockResolvedValue(projectLogin);
	}
	const checkedRows = () => screen.getAllByRole("menuitemradio").filter((row) => row.getAttribute("aria-checked") === "true");

	it("keeps ~/.claude as its own row on the project's login, and a saved null checks that row", async () => {
		systemOnProjectLogin();
		const onSelect = vi.fn();
		renderIndicator(claudeAgent, { projectId: "p1", onSelect, value: null });
		const trigger = await screen.findByTestId("agent-account-trigger");
		await waitFor(() => expect(mockedApi.request.getProjectClaudeLogin).toHaveBeenCalled());
		await userEvent.click(trigger);
		expect((await projectRowEl()).getAttribute("aria-checked")).toBe("false");
		const systemRow = screen.getByText("Default login (/home/me/.claude)").closest("[role='menuitemradio']") as HTMLElement;
		expect(checkedRows()).toEqual([systemRow]);
		await userEvent.click(systemRow);
		expect(onSelect).toHaveBeenLastCalledWith(null);
	});

	it("checks only the project row when no managed account is the default", async () => {
		systemOnProjectLogin();
		renderIndicator(claudeAgent, { projectId: "p1", onSelect: vi.fn() });
		const trigger = await screen.findByTestId("agent-account-trigger");
		await waitFor(() => expect(trigger.textContent).toContain("project@example.com"));
		await userEvent.click(trigger);
		expect(checkedRows()).toEqual([await projectRowEl()]);
		expect(screen.queryByText("Unmanaged login")).toBeNull();
	});

	it("says a second account on the project's login also runs in the project's folder", async () => {
		const { here, own } = projectFolderAccounts();
		const twin = { ...here, id: "cl-3", label: "Second project account" };
		const base = makeState();
		mockedApi.request.listAgentAccounts.mockResolvedValue(makeState({ claude: { ...base.claude, accounts: [here, twin, own] } }));
		renderIndicator(claudeAgent, { projectId: "p1", onSelect: vi.fn() });
		const trigger = await screen.findByTestId("agent-account-trigger");
		await waitFor(() => expect(trigger.textContent).toContain("project@example.com"));
		await userEvent.click(trigger);
		await projectRowEl();
		const twinRow = screen.getByText("Second project account").closest("[role='menuitemradio']");
		expect(twinRow?.textContent).toContain("Runs in this project's Claude folder");
	});

	it("names a project env that only sets a gateway URL or a model without claiming credentials", async () => {
		projectFolderAccounts();
		projectBackend = "gateway";
		const view = renderIndicator(claudeAgent, { projectId: "p1", onSelect: vi.fn() });
		await userEvent.click(await screen.findByTestId("agent-account-trigger"));
		expect((await projectRowEl()).textContent).toContain("Runs through the gateway URL from the project settings");
		expect(screen.getByText("Project account")).toBeTruthy();
		view.unmount();
		projectBackend = "model";
		renderIndicator(claudeAgent, { projectId: "p1", onSelect: vi.fn() });
		await userEvent.click(await screen.findByTestId("agent-account-trigger"));
		expect((await projectRowEl()).textContent).toContain("Uses the model set in the project settings");
		expect(screen.getByText("Project account")).toBeTruthy();
	});

	it("keeps the folder's account as its own row in the resume picker, and picking it resumes on it", async () => {
		const { here } = projectFolderAccounts();
		const onChange = vi.fn();
		render(
			<I18nProvider>
				<ResumeAccountPicker panes={[{ agentId: claudeAgent.id, agentCmd: "claude" }]} agents={[claudeAgent]} value={undefined} onChange={onChange} projectId="p1" />
			</I18nProvider>,
		);
		const trigger = await screen.findByTestId("agent-account-trigger");
		await waitFor(() => expect(mockedApi.request.getProjectClaudeLogin).toHaveBeenCalled());
		await userEvent.click(trigger);
		await projectRowEl();
		const accountRow = screen.getByText("Project account").closest("[role='menuitemradio']") as HTMLElement;
		await userEvent.click(accountRow);
		expect(onChange).toHaveBeenLastCalledWith(here.id);
	});

	it("asks the launcher about the resumed conversation, and says the account runs in its own folder when it holds it", async () => {
		const { here } = projectFolderAccounts();
		mockedApi.request.getClaudePickLaunches.mockImplementation(async () => {
			const launches = await fakePickLaunches();
			return { ...launches, accounts: { ...launches.accounts, [here.id]: { projectFolder: false, backend: null } } };
		});
		render(
			<I18nProvider>
				<ResumeAccountPicker panes={[{ agentId: claudeAgent.id, agentCmd: "claude" }]} agents={[claudeAgent]} value={undefined} onChange={vi.fn()} projectId="p1" taskId="t1" />
			</I18nProvider>,
		);
		await userEvent.click(await screen.findByTestId("agent-account-trigger"));
		await projectRowEl();
		const accountRow = screen.getByText("Project account").closest("[role='menuitemradio']") as HTMLElement;
		await waitFor(() => expect(accountRow.textContent).toContain("Runs in its own Claude folder"));
		expect(mockedApi.request.getClaudePickLaunches).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", resume: true });
	});

	it("names no folder for an account the resume would refuse to switch to", async () => {
		const { here } = projectFolderAccounts();
		mockedApi.request.getClaudePickLaunches.mockImplementation(async () => {
			const launches = await fakePickLaunches();
			const { [here.id]: _refused, ...accounts } = launches.accounts;
			return { ...launches, accounts };
		});
		render(
			<I18nProvider>
				<ResumeAccountPicker panes={[{ agentId: claudeAgent.id, agentCmd: "claude" }]} agents={[claudeAgent]} value={undefined} onChange={vi.fn()} projectId="p1" taskId="t1" />
			</I18nProvider>,
		);
		await userEvent.click(await screen.findByTestId("agent-account-trigger"));
		await projectRowEl();
		await waitFor(() => expect(mockedApi.request.getClaudePickLaunches).toHaveBeenCalled());
		const accountRow = screen.getByText("Project account").closest("[role='menuitemradio']") as HTMLElement;
		expect(accountRow.textContent).not.toContain("Claude folder");
	});

	it("asks once when the project login answers before the account list", async () => {
		projectFolderAccounts();
		const state = await mockedApi.request.listAgentAccounts.getMockImplementation()?.();
		let release: () => void = () => {};
		const listed = new Promise<void>((resolve) => { release = resolve; });
		mockedApi.request.listAgentAccounts.mockImplementation(async () => { await listed; return state as AgentAccountsState; });
		renderIndicator(claudeAgent, { projectId: "p1", onSelect: vi.fn() });
		await waitFor(() => expect(mockedApi.request.getProjectClaudeLogin).toHaveBeenCalled());
		release();
		await userEvent.click(await screen.findByTestId("agent-account-trigger"));
		await projectRowEl();
		await waitFor(() => expect(mockedApi.request.getClaudePickLaunches).toHaveBeenCalled());
		expect(mockedApi.request.getClaudePickLaunches).toHaveBeenCalledTimes(1);
	});

	it("claims no folder on a resume it cannot name the task of", async () => {
		projectFolderAccounts();
		render(
			<I18nProvider>
				<ResumeAccountPicker panes={[{ agentId: claudeAgent.id, agentCmd: "claude" }]} agents={[claudeAgent]} value={undefined} onChange={vi.fn()} projectId="p1" />
			</I18nProvider>,
		);
		await userEvent.click(await screen.findByTestId("agent-account-trigger"));
		await projectRowEl();
		expect(screen.queryByText(/Claude folder/)).toBeNull();
		expect(mockedApi.request.getClaudePickLaunches).not.toHaveBeenCalled();
	});

	it("does not fold an account the launcher keeps out of the project folder, even on the folder's login", async () => {
		const { here } = projectFolderAccounts();
		mockedApi.request.getClaudePickLaunches.mockImplementation(async () => {
			const launches = await fakePickLaunches();
			return { ...launches, accounts: { ...launches.accounts, [here.id]: { projectFolder: false, backend: null } } };
		});
		renderIndicator(claudeAgent, { projectId: "p1", onSelect: vi.fn() });
		await userEvent.click(await screen.findByTestId("agent-account-trigger"));
		await projectRowEl();
		const accountRow = (await screen.findByText("Project account")).closest("[role='menuitemradio']") as HTMLElement;
		await waitFor(() => expect(accountRow.textContent).toContain("Runs in its own Claude folder"));
		expect(mockedApi.request.getClaudePickLaunches).toHaveBeenCalledWith({ projectId: "p1" });
	});

	it("keeps ~/.claude when it is signed in to someone else", async () => {
		projectFolderAccounts();
		renderIndicator(claudeAgent, { projectId: "p1", onSelect: vi.fn() });
		await userEvent.click(await screen.findByTestId("agent-account-trigger"));
		await projectRowEl();
		expect(screen.getByText("Default login (/home/me/.claude)")).toBeTruthy();
	});

	it("adds no folder note when the project pins nothing", async () => {
		renderIndicator(claudeAgent, { projectId: "p1", onSelect: vi.fn() });
		const trigger = await screen.findByTestId("agent-account-trigger");
		await waitFor(() => expect(mockedApi.request.getProjectClaudeLogin).toHaveBeenCalled());
		await userEvent.click(trigger);
		await screen.findAllByText("work@example.com");
		expect(screen.queryByText(/Claude folder/)).toBeNull();
	});

	it("keeps the system login when the project pins nothing", async () => {
		withNoManagedDefault();
		renderIndicator(claudeAgent, { projectId: "p1", onSelect: vi.fn() });
		const trigger = await screen.findByTestId("agent-account-trigger");
		await waitFor(() => expect(mockedApi.request.getProjectClaudeLogin).toHaveBeenCalled());
		expect(trigger.textContent).toContain("main@example.com");
	});

	it("does not ask without a project in scope (global Settings switcher)", async () => {
		renderIndicator(claudeAgent);
		await screen.findByTestId("agent-account-trigger");
		expect(mockedApi.request.getProjectClaudeLogin).not.toHaveBeenCalled();
	});
});
