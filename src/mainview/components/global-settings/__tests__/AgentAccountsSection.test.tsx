import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act } from "react";
import type { AccountLoginState, AgentAccountsState } from "../../../../shared/agent-accounts";
import { I18nProvider, useT } from "../../../i18n";
import AgentAccountsSection from "../AgentAccountsSection";

vi.mock("../../../rpc", () => ({
	isElectrobun: false,
	api: {
		request: {
			listAgentAccounts: vi.fn(),
			importAgentAccount: vi.fn(),
			addAgentApiProfile: vi.fn(),
			getAgentApiProfileDraft: vi.fn(),
			updateAgentApiProfile: vi.fn(),
			startAccountLogin: vi.fn(),
			beginAccountLogin: vi.fn(),
			getAccountLogin: vi.fn().mockResolvedValue(null),
			restartAccountLogin: vi.fn(),
			closeAccountLogin: vi.fn().mockResolvedValue(undefined),
			addClaudeAccountWithoutLogin: vi.fn(),
			getAccountLoginPtyUrl: vi.fn().mockResolvedValue("ws://localhost:1/?session=account-login-l1"),
			setActiveAgentAccount: vi.fn(),
			setAutoAccountExcluded: vi.fn(),
			removeAgentAccount: vi.fn(),
			renameAgentAccount: vi.fn(),
			getAgentAccountEnv: vi.fn(),
			setAgentAccountEnv: vi.fn(),
			listPinnedClaudeLogins: vi.fn().mockResolvedValue([]),
			listHarnessAccounts: vi.fn().mockResolvedValue({ accounts: [], defaultId: null }),
		},
	},
}));

vi.mock("../../../TerminalView", () => ({
	default: ({ ptyUrl }: { ptyUrl: string }) => <div data-testid="terminal-view">{ptyUrl}</div>,
}));

vi.mock("../../../confirm", () => ({
	confirm: vi.fn().mockResolvedValue(true),
}));

import { api } from "../../../rpc";
import { confirm } from "../../../confirm";
import { toast } from "../../../toast";

const mockedApi = vi.mocked(api, true);
const mockedConfirm = vi.mocked(confirm);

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
			activeId: null,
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

function Harness({ ownHarness }: { ownHarness?: boolean }) {
	const t = useT();
	return <AgentAccountsSection t={t} ownHarness={ownHarness} />;
}

function renderSection(ownHarness?: boolean) {
	return render(
		<I18nProvider>
			<Harness ownHarness={ownHarness} />
		</I18nProvider>,
	);
}

beforeEach(() => {
	vi.clearAllMocks();
	mockedApi.request.listAgentAccounts.mockResolvedValue(makeState());
	mockedApi.request.setActiveAgentAccount.mockResolvedValue(undefined as any);
	mockedApi.request.setAutoAccountExcluded.mockResolvedValue(undefined as any);
	mockedApi.request.removeAgentAccount.mockResolvedValue(undefined as any);
	mockedApi.request.renameAgentAccount.mockResolvedValue(undefined as any);
	mockedApi.request.getAccountLogin.mockResolvedValue(null);
	mockedApi.request.closeAccountLogin.mockResolvedValue(undefined);
	mockedApi.request.getAccountLoginPtyUrl.mockResolvedValue("ws://localhost:1/?session=account-login-l1");
	mockedConfirm.mockResolvedValue(true);
});

describe("AgentAccountsSection: the dev3 harness block", () => {
	it("is hidden, and never asked for, while the own harness is off", async () => {
		renderSection(false);
		await screen.findByText("Default login (/home/me/.claude)");
		expect(screen.queryByTestId("harness-accounts-block")).toBeNull();
		expect(mockedApi.request.listHarnessAccounts).not.toHaveBeenCalled();
	});

	it("shows above the terminal agents' blocks while it is on, and names no other harness", async () => {
		mockedApi.request.listHarnessAccounts.mockResolvedValue({ accounts: [], defaultId: null });
		renderSection(true);
		const block = await screen.findByTestId("harness-accounts-block");
		expect(within(block).getByText("dev3 harness")).toBeTruthy();
		expect(await within(block).findByText(/No account yet/)).toBeTruthy();
		expect(block.textContent).not.toMatch(/\bpi\b/i);
	});
});

describe("AgentAccountsSection", () => {
	it("renders the system login row, accounts, and plan badges", async () => {
		renderSection();
		expect(await screen.findByText("Default login (/home/me/.claude)")).toBeTruthy();
		expect(screen.getByText("work@example.com")).toBeTruthy();
		expect(screen.getByText("main@example.com")).toBeTruthy();
		expect(screen.getByText("Max 5x")).toBeTruthy();
		// Claude's, omp's, pi's and agy's system logins are each their block's default (activeId=null).
		expect(screen.getAllByText("Default")).toHaveLength(4);
	});

	it("activates an account on row click", async () => {
		const user = userEvent.setup();
		renderSection();
		const row = await screen.findByText("work@example.com");
		await user.click(row);
		await waitFor(() => {
			expect(mockedApi.request.setActiveAgentAccount).toHaveBeenCalledWith({
				kind: "claude",
				accountId: "cl-1",
			});
		});
	});

	it("sets the default account without a confirmation dialog", async () => {
		const user = userEvent.setup();
		renderSection();
		const row = await screen.findByText("work@example.com");
		await user.click(row);
		await waitFor(() => expect(mockedApi.request.setActiveAgentAccount).toHaveBeenCalled());
		// Setting the default is no longer billing-destructive (per-launch is the guard).
		expect(mockedConfirm).not.toHaveBeenCalled();
	});

	it("dispatches the accounts-changed window event after a mutation", async () => {
		const listener = vi.fn();
		window.addEventListener("dev3:agentAccountsChanged", listener);
		try {
			const user = userEvent.setup();
			renderSection();
			const row = await screen.findByText("work@example.com");
			await user.click(row);
			await waitFor(() => expect(listener).toHaveBeenCalled());
		} finally {
			window.removeEventListener("dev3:agentAccountsChanged", listener);
		}
	});

	it("omp: no import, and Add account runs omp login in the embedded terminal", async () => {
		mockedApi.request.startAccountLogin.mockResolvedValue({
			created: true,
			loginId: "o1",
			kind: "omp",
			phase: "running",
			sessionKey: "account-login-o1",
			deviceAuth: false,
			manualCommand: "PI_CODING_AGENT_DIR='/x' omp login",
			executable: "omp",
			installUrl: null,
			exitCode: null,
			error: null,
			pending: null,
			account: null,
			startedAt: 0,
			expiresAt: 1,
		});
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("omp default (~/.omp/agent)");
		// Claude and Codex import; omp has nothing to import.
		expect(screen.getAllByText("Import current login")).toHaveLength(2);

		// Blocks render Claude, Codex, omp, pi.
		await user.click(screen.getAllByText("Add account")[2]);
		expect(mockedApi.request.startAccountLogin).toHaveBeenCalledWith({ kind: "omp", remoteViewer: true });
		expect(await screen.findByText("Sign in to Oh My Pi")).toBeTruthy();
		expect(await screen.findByTestId("terminal-view")).toBeTruthy();
		expect(mockedApi.request.getAccountLoginPtyUrl).toHaveBeenCalledWith({ sessionKey: "account-login-o1" });
		// The provider list is explained in remote mode too, next to the host-browser note.
		expect(screen.getByText(/type a provider’s number.*appears on the host, not here/)).toBeTruthy();
	});

	it("pi: its own block with no import, and Add account opens pi's sign-in", async () => {
		mockedApi.request.startAccountLogin.mockResolvedValue({
			created: true,
			loginId: "p1",
			kind: "pi",
			phase: "running",
			sessionKey: "account-login-p1",
			deviceAuth: false,
			manualCommand: "PI_CODING_AGENT_DIR='/x' pi --no-session   # then type /login",
			executable: "pi",
			installUrl: null,
			exitCode: null,
			error: null,
			pending: null,
			account: null,
			startedAt: 0,
			expiresAt: 1,
		});
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("pi default (~/.pi/agent)");
		expect(screen.getAllByText("Import current login")).toHaveLength(2);

		const addButtons = screen.getAllByText("Add account");
		expect(addButtons).toHaveLength(5);
		await user.click(addButtons[3]);
		expect(mockedApi.request.startAccountLogin).toHaveBeenCalledWith({ kind: "pi", remoteViewer: true });
		expect(await screen.findByText("Sign in to Pi")).toBeTruthy();
		expect(await screen.findByTestId("terminal-view")).toBeTruthy();
		expect(screen.getByText(/Press Enter to run the \/login already typed in/)).toBeTruthy();
	});

	describe("agy", () => {
		const agyAccount = (id: string, email: string | null) => ({
			id,
			kind: "agy" as const,
			label: email ?? "Unsigned",
			identity: email ? { email, organization: null, plan: null, planLabel: null, accountId: null } : null,
			auth: "oauth" as const,
			api: null,
			createdAt: 1,
		});
		const agyLogin = (overrides?: Partial<AccountLoginState>): AccountLoginState & { created: boolean } => ({
			created: true,
			loginId: "g1",
			kind: "agy",
			phase: "running",
			sessionKey: "account-login-g1",
			deviceAuth: false,
			manualCommand: "HOME='/x/home' agy",
			executable: "agy",
			installUrl: null,
			exitCode: null,
			error: null,
			pending: null,
			account: null,
			startedAt: 0,
			expiresAt: 1,
			...overrides,
		});

		it("has its own block with no import, listing its accounts and the system login", async () => {
			mockedApi.request.listAgentAccounts.mockResolvedValue(makeState({ agy: { supported: true, accounts: [agyAccount("g-1", "me@example.com")], activeId: null } }));
			renderSection();
			expect(await screen.findByText("Antigravity (agy)")).toBeTruthy();
			expect(screen.getByText("me@example.com")).toBeTruthy();
			expect(screen.getByText("agy default (system login)")).toBeTruthy();
			expect(screen.getAllByText("Import current login")).toHaveLength(2);
		});

		it("Add account opens agy's sign-in", async () => {
			mockedApi.request.startAccountLogin.mockResolvedValue(agyLogin());
			const user = userEvent.setup();
			renderSection();
			await screen.findByText("agy default (system login)");
			await user.click(screen.getAllByText("Add account")[4]);
			expect(mockedApi.request.startAccountLogin).toHaveBeenCalledWith({ kind: "agy", remoteViewer: true });
			expect(await screen.findByText("Sign in to Antigravity")).toBeTruthy();
			expect(screen.getByText(/Sign in when agy asks/)).toBeTruthy();
		});

		it("signs an existing account in again by naming it, and marks an unsigned one", async () => {
			mockedApi.request.listAgentAccounts.mockResolvedValue(makeState({ agy: { supported: true, accounts: [agyAccount("g-1", null)], activeId: null } }));
			mockedApi.request.startAccountLogin.mockResolvedValue(agyLogin());
			const user = userEvent.setup();
			renderSection();
			await screen.findByText("agy default (system login)");
			expect(screen.getByText("Not signed in")).toBeTruthy();
			await user.click(screen.getByRole("button", { name: "Sign Unsigned in again" }));
			expect(mockedApi.request.startAccountLogin).toHaveBeenCalledWith({ kind: "agy", remoteViewer: true, accountId: "g-1" });
			expect(mockedConfirm).not.toHaveBeenCalled();
		});

		it("while a sign-in runs, names the renewed account, blocks every other agy sign-in button and reopens its own", async () => {
			mockedApi.request.listAgentAccounts.mockResolvedValue(
				makeState({ agy: { supported: true, accounts: [agyAccount("g-1", "me@example.com"), agyAccount("g-2", "you@example.com")], activeId: null } }),
			);
			mockedApi.request.startAccountLogin.mockResolvedValueOnce(agyLogin({ reloginOf: "g-1" }));
			const user = userEvent.setup();
			renderSection();
			await screen.findByText("agy default (system login)");
			await user.click(screen.getByRole("button", { name: "Sign me@example.com in again" }));
			await user.click(await screen.findByRole("button", { name: "Hide; sign-in keeps running" }));
			expect(mockedApi.request.startAccountLogin).toHaveBeenCalledTimes(1);

			expect(screen.getByTestId("account-login-row-agy").textContent).toContain("Signing in again: me@example.com");
			expect((screen.getAllByText("Add account")[4] as HTMLButtonElement).closest("button")!.disabled).toBe(true);
			expect((screen.getByRole("button", { name: "Sign you@example.com in again" }) as HTMLButtonElement).disabled).toBe(true);

			await user.click(screen.getByRole("button", { name: "Sign me@example.com in again" }));
			expect(mockedApi.request.startAccountLogin).toHaveBeenCalledTimes(1);
			expect(await screen.findByText("Sign in to Antigravity")).toBeTruthy();
		});

		it("offers no Add account and no Sign in again when the host does not support managed agy accounts", async () => {
			mockedApi.request.listAgentAccounts.mockResolvedValue(makeState({ agy: { accounts: [agyAccount("g-1", "me@example.com")], activeId: null, supported: false } }));
			renderSection();
			await screen.findByText("agy default (system login)");
			expect(screen.getAllByText("Add account")).toHaveLength(4);
			expect(screen.queryByRole("button", { name: /Sign .* in again/ })).toBeNull();
		});

		it("offers Auto once two accounts are signed in, with a switch per account and none for an unsigned one", async () => {
			mockedApi.request.listAgentAccounts.mockResolvedValue(
				makeState({ agy: { supported: true, accounts: [agyAccount("g-1", "a@example.com"), agyAccount("g-2", "b@example.com"), agyAccount("g-3", null)], activeId: null } }),
			);
			const user = userEvent.setup();
			renderSection();
			await screen.findByText("agy default (system login)");
			const block = within(screen.getByText("Antigravity (agy)").parentElement!.parentElement!);
			expect(block.getByText("Auto (balanced)")).toBeTruthy();
			expect(block.getByRole("switch", { name: "Let Auto use a@example.com" })).toBeTruthy();
			expect(block.queryByRole("switch", { name: "Let Auto use Unsigned" })).toBeNull();
			await user.click(block.getByRole("switch", { name: "Let Auto use a@example.com" }));
			expect(mockedApi.request.setAutoAccountExcluded).toHaveBeenCalledWith({ kind: "agy", accountId: "g-1", excluded: true });
			await user.click(block.getByText("Auto (balanced)"));
			expect(mockedApi.request.setActiveAgentAccount).toHaveBeenCalledWith({ kind: "agy", accountId: "auto" });
		});

		it("offers no Auto for one account", async () => {
			mockedApi.request.listAgentAccounts.mockResolvedValue(makeState({ agy: { supported: true, accounts: [agyAccount("g-1", "a@example.com")], activeId: null } }));
			renderSection();
			await screen.findByText("agy default (system login)");
			const block = within(screen.getByText("Antigravity (agy)").parentElement!.parentElement!);
			expect(block.queryByText("Auto (balanced)")).toBeNull();
		});
	});

	it("imports the current login", async () => {
		mockedApi.request.importAgentAccount.mockResolvedValue({} as any);
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("Default login (/home/me/.claude)");
		const importButtons = screen.getAllByText("Import current login");
		await user.click(importButtons[0]);
		await waitFor(() => {
			expect(mockedApi.request.importAgentAccount).toHaveBeenCalledWith({ kind: "claude" });
		});
	});

	function login(overrides?: Partial<AccountLoginState> & { created?: boolean }): AccountLoginState & { created: boolean } {
		return {
			created: true,
			loginId: "l1",
			kind: "claude",
			phase: "running",
			sessionKey: "account-login-l1",
			deviceAuth: false,
			manualCommand: "CLAUDE_CONFIG_DIR='/x' claude /login",
			executable: "claude",
			installUrl: "https://example.com/install",
			exitCode: null,
			error: null,
			pending: null,
			account: null,
			startedAt: 0,
			expiresAt: 1,
			...overrides,
		};
	}

	function pushLogin(state: AccountLoginState | null, kind: "claude" | "codex" = "claude") {
		act(() => {
			window.dispatchEvent(new CustomEvent("rpc:accountLoginChanged", { detail: { kind, state } }));
		});
	}

	it("Add account opens the embedded sign-in terminal on the host, not a command to copy", async () => {
		mockedApi.request.startAccountLogin.mockResolvedValue(login());
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("Default login (/home/me/.claude)");

		await user.click(screen.getAllByText("Add account")[0]);

		expect(mockedApi.request.startAccountLogin).toHaveBeenCalledWith({ kind: "claude", remoteViewer: true });
		expect(await screen.findByText("Sign in to Claude Code")).toBeTruthy();
		expect(await screen.findByTestId("terminal-view")).toBeTruthy();
		expect(mockedApi.request.getAccountLoginPtyUrl).toHaveBeenCalledWith({ sessionKey: "account-login-l1" });
		// A remote viewer is told the CLI's browser tab opens on the host.
		expect(screen.getByText(/appears on the host, not here/)).toBeTruthy();
		expect(screen.queryByTestId("account-login-manual")).toBeNull();
	});

	it("shows success from the host's verification and Done releases the login", async () => {
		mockedApi.request.startAccountLogin.mockResolvedValue(login());
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("Default login (/home/me/.claude)");
		await user.click(screen.getAllByText("Add account")[0]);
		await screen.findByText("Sign in to Claude Code");
		mockedApi.request.listAgentAccounts.mockClear();

		pushLogin(login({ phase: "succeeded", account: { label: "new@example.com" } as any }));

		expect(await screen.findByText("Signed in as new@example.com")).toBeTruthy();
		expect(mockedApi.request.listAgentAccounts).toHaveBeenCalled();
		await user.click(screen.getByTestId("account-login-done"));
		await waitFor(() => expect(mockedApi.request.closeAccountLogin).toHaveBeenCalledWith({ loginId: "l1" }));
		await waitFor(() => expect(screen.queryByTestId("account-login-modal")).toBeNull());
	});

	it("Tab never traps the keyboard inside the sign-in terminal", async () => {
		mockedApi.request.startAccountLogin.mockResolvedValue(login());
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("Default login (/home/me/.claude)");
		await user.click(screen.getAllByText("Add account")[0]);
		const terminal = await screen.findByTestId("terminal-view");
		// Like ghostty's input: it swallows Tab as a keystroke for the PTY.
		const inner = document.createElement("textarea");
		inner.addEventListener("keydown", (e) => {
			if (e.key === "Tab") {
				e.preventDefault();
				e.stopPropagation();
			}
		});
		terminal.appendChild(inner);
		inner.focus();

		await user.keyboard("{Tab}");
		expect(document.activeElement).toBe(screen.getByTestId("account-login-add-unsigned"));
		inner.focus();
		await user.keyboard("{Shift>}{Tab}{/Shift}");
		expect(document.activeElement).toBe(screen.getByTestId("account-login-hide"));
	});

	it("an identity the provider has not confirmed is shown as pending, never as success", async () => {
		mockedApi.request.startAccountLogin.mockResolvedValue(login());
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("Default login (/home/me/.claude)");
		await user.click(screen.getAllByText("Add account")[0]);
		await screen.findByText("Sign in to Claude Code");

		pushLogin(login({ pending: "status-unavailable" }));
		expect((await screen.findByTestId("account-login-pending")).textContent).toContain("claude auth status");
		expect(screen.queryByTestId("account-login-done")).toBeNull();
	});

	it.each([
		["claude", "running", true],
		["claude", "exited", true],
		["claude", "missing-executable", true],
		["claude", "verifying", false],
		["claude", "failed", false],
		["claude", "succeeded", false],
		["codex", "running", false],
		["omp", "running", false],
	] as const)("the add-without-signing-in button for %s in phase %s: %s", async (kind, phase, visible) => {
		mockedApi.request.startAccountLogin.mockResolvedValue(login({ kind, phase }));
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("Default login (/home/me/.claude)");
		await user.click(screen.getAllByText("Add account")[kind === "claude" ? 0 : kind === "codex" ? 1 : 2]);
		await screen.findByTestId("account-login-modal");
		expect(!!screen.queryByTestId("account-login-add-unsigned")).toBe(visible);
	});

	it("Add account asks first: Claude offers Sign in, Add without signing in and Cancel; Codex has no alternative", async () => {
		mockedApi.request.startAccountLogin.mockResolvedValue(login());
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("Default login (/home/me/.claude)");

		await user.click(screen.getAllByText("Add account")[0]);
		expect(mockedConfirm).toHaveBeenLastCalledWith(expect.objectContaining({
			title: "Add a Claude Code account",
			message: expect.stringContaining("Without signing in, the account is added right away"),
			confirmLabel: "Sign in",
			cancelLabel: "Cancel",
			alternativeAction: { label: "Add without signing in", value: "unsigned" },
		}));

		await user.click(screen.getAllByText("Add account")[1]);
		const codexOptions = mockedConfirm.mock.calls[mockedConfirm.mock.calls.length - 1][0];
		expect(codexOptions.title).toBe("Add a Codex account");
		expect(String(codexOptions.message)).not.toContain("Without signing in");
		expect(codexOptions.alternativeAction).toBeUndefined();
	});

	it("declining the question creates nothing", async () => {
		mockedConfirm.mockResolvedValueOnce(false);
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("Default login (/home/me/.claude)");
		await user.click(screen.getAllByText("Add account")[0]);
		await waitFor(() => expect(mockedConfirm).toHaveBeenCalled());
		expect(mockedApi.request.startAccountLogin).not.toHaveBeenCalled();
		expect(screen.queryByTestId("account-login-modal")).toBeNull();
	});

	it("Sign in starts the sign-in and then begins it, opening the terminal", async () => {
		mockedApi.request.startAccountLogin.mockResolvedValue(login({ phase: "ready", sessionKey: null }));
		mockedApi.request.beginAccountLogin.mockResolvedValue(login());
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("Default login (/home/me/.claude)");
		await user.click(screen.getAllByText("Add account")[0]);
		expect(await screen.findByTestId("terminal-view")).toBeTruthy();
		expect(mockedApi.request.beginAccountLogin).toHaveBeenCalledWith({ loginId: "l1" });
		expect(mockedApi.request.addClaudeAccountWithoutLogin).not.toHaveBeenCalled();
	});

	it("Add without signing in starts the sign-in and then adds it unsigned", async () => {
		mockedConfirm.mockResolvedValueOnce("unsigned" as never);
		mockedApi.request.startAccountLogin.mockResolvedValue(login({ phase: "ready", sessionKey: null }));
		mockedApi.request.addClaudeAccountWithoutLogin.mockResolvedValue(login({ phase: "added-unsigned", sessionKey: null }));
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("Default login (/home/me/.claude)");
		await user.click(screen.getAllByText("Add account")[0]);
		expect(await screen.findByText("Account added without signing in")).toBeTruthy();
		expect(mockedApi.request.addClaudeAccountWithoutLogin).toHaveBeenCalledWith({ loginId: "l1" });
		expect(mockedApi.request.beginAccountLogin).not.toHaveBeenCalled();
		expect(screen.getByTestId("account-login-manual").textContent).toContain("claude /login");
	});

	it("a sign-in left in the ready state (picked up after a reload) is visible and cancellable", async () => {
		mockedApi.request.getAccountLogin.mockImplementation(async ({ kind }) => (kind === "claude" ? login({ phase: "ready", sessionKey: null }) : null));
		const user = userEvent.setup();
		renderSection();
		const row = await screen.findByTestId("account-login-row-claude");
		expect(row.textContent).toContain("Sign-in not started");
		await user.click(screen.getByText("Cancel sign-in"));
		await waitFor(() => expect(mockedApi.request.closeAccountLogin).toHaveBeenCalledWith({ loginId: "l1" }));
		mockedApi.request.getAccountLogin.mockResolvedValue(null);
	});

	it("cancelling from the list while the sign-in is being begun does not bring it back", async () => {
		mockedApi.request.startAccountLogin.mockResolvedValue(login({ phase: "ready", sessionKey: null }));
		let finish!: (state: AccountLoginState) => void;
		mockedApi.request.beginAccountLogin.mockReturnValue(new Promise<AccountLoginState>((resolve) => { finish = resolve; }));
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("Default login (/home/me/.claude)");
		await user.click(screen.getAllByText("Add account")[0]);
		const row = await screen.findByTestId("account-login-row-claude");
		await user.click(within(row).getByText("Cancel sign-in"));
		await waitFor(() => expect(screen.queryByTestId("account-login-row-claude")).toBeNull());
		await act(async () => { finish(login()); });
		expect(screen.queryByTestId("account-login-modal")).toBeNull();
		expect(screen.queryByTestId("account-login-row-claude")).toBeNull();
	});

	it("a refused begin closes the staged sign-in again and says why", async () => {
		mockedApi.request.startAccountLogin.mockResolvedValue(login({ phase: "ready", sessionKey: null }));
		mockedApi.request.beginAccountLogin.mockRejectedValue(new Error("boom"));
		const errorToast = vi.spyOn(toast, "error").mockImplementation(() => "test-toast");
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("Default login (/home/me/.claude)");
		await user.click(screen.getAllByText("Add account")[0]);
		await waitFor(() => expect(mockedApi.request.closeAccountLogin).toHaveBeenCalledWith({ loginId: "l1" }));
		expect(errorToast).toHaveBeenCalledWith(expect.stringContaining("boom"), expect.anything());
		expect(screen.queryByTestId("account-login-modal")).toBeNull();
		errorToast.mockRestore();
	});

	it("joining a sign-in another window is starting neither closes it nor reports an error", async () => {
		mockedApi.request.startAccountLogin.mockResolvedValue(login({ phase: "ready", sessionKey: null, created: false }));
		mockedApi.request.beginAccountLogin.mockRejectedValue(new Error("This sign-in has already started."));
		const errorToast = vi.spyOn(toast, "error").mockImplementation(() => "test-toast");
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("Default login (/home/me/.claude)");
		await user.click(screen.getAllByText("Add account")[0]);
		expect(await screen.findByTestId("account-login-modal")).toBeTruthy();
		expect(errorToast).not.toHaveBeenCalled();
		expect(mockedApi.request.closeAccountLogin).not.toHaveBeenCalled();
		errorToast.mockRestore();
	});

	it("a sign-in left in the ready state offers Sign in and Add without signing in from its modal", async () => {
		mockedApi.request.getAccountLogin.mockImplementation(async ({ kind }) => (kind === "claude" ? login({ phase: "ready", sessionKey: null }) : null));
		mockedApi.request.beginAccountLogin.mockResolvedValue(login());
		const user = userEvent.setup();
		renderSection();
		const row = await screen.findByTestId("account-login-row-claude");
		await user.click(within(row).getByText("Open"));
		const modal = await screen.findByTestId("account-login-modal");
		expect(within(modal).getByTestId("account-login-add-unsigned")).toBeTruthy();
		await user.click(within(modal).getByTestId("account-login-begin"));
		await waitFor(() => expect(mockedApi.request.beginAccountLogin).toHaveBeenCalledWith({ loginId: "l1" }));
		expect(await screen.findByTestId("terminal-view")).toBeTruthy();
		mockedApi.request.getAccountLogin.mockResolvedValue(null);
	});

	it("a refused begin on a record this handler created does not close it either: the winner owns it", async () => {
		mockedApi.request.startAccountLogin.mockResolvedValue(login({ phase: "ready", sessionKey: null, created: true }));
		mockedApi.request.beginAccountLogin.mockRejectedValue(new Error("This sign-in has already started."));
		const errorToast = vi.spyOn(toast, "error").mockImplementation(() => "test-toast");
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("Default login (/home/me/.claude)");
		await user.click(screen.getAllByText("Add account")[0]);
		expect(await screen.findByTestId("account-login-modal")).toBeTruthy();
		expect(errorToast).not.toHaveBeenCalled();
		expect(mockedApi.request.closeAccountLogin).not.toHaveBeenCalled();
		errorToast.mockRestore();
	});

	it("a refused begin after the user cancelled meanwhile shows no error", async () => {
		mockedApi.request.startAccountLogin.mockResolvedValue(login({ phase: "ready", sessionKey: null }));
		let fail!: (err: Error) => void;
		mockedApi.request.beginAccountLogin.mockReturnValue(new Promise<AccountLoginState>((_, reject) => { fail = reject; }));
		const errorToast = vi.spyOn(toast, "error").mockImplementation(() => "test-toast");
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("Default login (/home/me/.claude)");
		await user.click(screen.getAllByText("Add account")[0]);
		const row = await screen.findByTestId("account-login-row-claude");
		await user.click(within(row).getByText("Cancel sign-in"));
		await waitFor(() => expect(screen.queryByTestId("account-login-row-claude")).toBeNull());
		await act(async () => { fail(new Error("boom")); });
		expect(errorToast).not.toHaveBeenCalled();
		errorToast.mockRestore();
	});

	it("add without signing in shows the new phase with the login command, and Done closes it", async () => {
		mockedApi.request.startAccountLogin.mockResolvedValue(login());
		mockedApi.request.addClaudeAccountWithoutLogin.mockResolvedValue(
			login({ phase: "added-unsigned", sessionKey: null, account: { id: "cl-9", label: "Account 2" } as any }),
		);
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("Default login (/home/me/.claude)");
		await user.click(screen.getAllByText("Add account")[0]);
		await screen.findByTestId("terminal-view");
		const button = screen.getByTestId("account-login-add-unsigned");
		mockedApi.request.listAgentAccounts.mockClear();

		await user.click(button);

		expect(mockedApi.request.addClaudeAccountWithoutLogin).toHaveBeenCalledWith({ loginId: "l1" });
		expect(await screen.findByText("Account added without signing in")).toBeTruthy();
		expect(screen.getByText(/Sign in later with the command below/)).toBeTruthy();
		expect(screen.queryByTestId("account-login-terminal")).toBeNull();
		expect(screen.queryByTestId("account-login-add-unsigned")).toBeNull();
		expect(screen.queryByTestId("account-login-cancel")).toBeNull();
		expect(screen.getByTestId("account-login-manual").textContent).toContain("CLAUDE_CONFIG_DIR='/x' claude /login");
		expect(screen.getByText("Sign in with:")).toBeTruthy();
		expect(screen.queryByText("Run it yourself instead:")).toBeNull();
		// The host's push, not the click handler, refreshes the accounts list.
		act(() => {
			window.dispatchEvent(new CustomEvent("rpc:accountLoginChanged", {
				detail: { kind: "claude", state: login({ phase: "added-unsigned", sessionKey: null }) },
			}));
		});
		await waitFor(() => expect(mockedApi.request.listAgentAccounts).toHaveBeenCalled());
		await user.click(screen.getByTestId("account-login-done"));
		await waitFor(() => expect(mockedApi.request.closeAccountLogin).toHaveBeenCalledWith({ loginId: "l1" }));
		await waitFor(() => expect(screen.queryByTestId("account-login-modal")).toBeNull());
	});

	it("add without signing in reports a refusal as a toast and stays in the same phase", async () => {
		mockedApi.request.startAccountLogin.mockResolvedValue(login());
		mockedApi.request.addClaudeAccountWithoutLogin.mockRejectedValue(new Error("This sign-in has already ended."));
		const errorToast = vi.spyOn(toast, "error").mockImplementation(() => "test-toast");
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("Default login (/home/me/.claude)");
		await user.click(screen.getAllByText("Add account")[0]);
		await user.click(await screen.findByTestId("account-login-add-unsigned"));

		await waitFor(() => expect(errorToast).toHaveBeenCalledWith("This sign-in has already ended.", expect.anything()));
		expect(screen.getByTestId("account-login-status").getAttribute("data-phase")).toBe("running");
		expect(screen.getByTestId("account-login-add-unsigned")).toBeTruthy();
		errorToast.mockRestore();
	});

	it("hiding keeps the sign-in running and offers Open / Cancel in the list", async () => {
		mockedApi.request.startAccountLogin.mockResolvedValue(login());
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("Default login (/home/me/.claude)");
		await user.click(screen.getAllByText("Add account")[0]);
		await screen.findByText("Sign in to Claude Code");

		await user.click(screen.getByTestId("account-login-hide"));
		expect(screen.queryByTestId("account-login-modal")).toBeNull();
		expect(mockedApi.request.closeAccountLogin).not.toHaveBeenCalled();
		const row = screen.getByTestId("account-login-row-claude");
		expect(row.textContent).toContain("Sign-in in progress");

		await user.click(screen.getByText("Open"));
		expect(await screen.findByTestId("account-login-modal")).toBeTruthy();
		await user.click(screen.getByTestId("account-login-cancel"));
		await waitFor(() => expect(mockedApi.request.closeAccountLogin).toHaveBeenCalledWith({ loginId: "l1" }));
	});

	it("a missing CLI shows the manual fallback and retries through the host", async () => {
		mockedApi.request.startAccountLogin.mockResolvedValue(login({ phase: "missing-executable", sessionKey: null }));
		mockedApi.request.restartAccountLogin.mockResolvedValue(login({ loginId: "l2" }));
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("Default login (/home/me/.claude)");
		await user.click(screen.getAllByText("Add account")[0]);

		expect(await screen.findByText("claude isn’t installed on the dev3 host")).toBeTruthy();
		expect(screen.queryByTestId("account-login-terminal")).toBeNull();
		expect(screen.getByTestId("account-login-manual").textContent).toContain("CLAUDE_CONFIG_DIR='/x' claude /login");

		await user.click(screen.getByTestId("account-login-retry"));
		await waitFor(() => expect(mockedApi.request.restartAccountLogin).toHaveBeenCalledWith({ loginId: "l1", remoteViewer: true }));
	});

	it("picks up a sign-in already running on the host when the screen opens", async () => {
		mockedApi.request.getAccountLogin.mockImplementation(async ({ kind }) => (kind === "codex" ? login({ kind: "codex", phase: "exited" }) : null));
		renderSection();
		const row = await screen.findByTestId("account-login-row-codex");
		expect(row.textContent).toContain("The sign-in command ended before a login was saved");
		expect(mockedApi.request.startAccountLogin).not.toHaveBeenCalled();
	});

	it("removes an account after confirmation", async () => {
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("work@example.com");
		await user.click(screen.getByText("Remove"));
		await waitFor(() => {
			expect(mockedConfirm).toHaveBeenCalled();
			expect(mockedApi.request.removeAgentAccount).toHaveBeenCalledWith({
				kind: "claude",
				accountId: "cl-1",
			});
		});
	});

	it("does not remove when confirmation is declined", async () => {
		mockedConfirm.mockResolvedValue(false);
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("work@example.com");
		await user.click(screen.getByText("Remove"));
		await waitFor(() => expect(mockedConfirm).toHaveBeenCalled());
		expect(mockedApi.request.removeAgentAccount).not.toHaveBeenCalled();
	});

	it("adds an API profile through the inline form", async () => {
		mockedApi.request.addAgentApiProfile.mockResolvedValue({} as any);
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("Default login (/home/me/.claude)");

		await user.click(screen.getByText("Add API profile"));
		await user.type(screen.getByPlaceholderText("https://openrouter.ai/api"), "https://openrouter.ai/api");
		await user.type(screen.getByPlaceholderText("sk-ant-…"), "sk-or-123");
		await user.type(screen.getByPlaceholderText(/CLAUDE_CODE_USE_BEDROCK/), "AWS_REGION=us-east-1");
		await user.click(screen.getByText("Add profile"));

		await waitFor(() => {
			expect(mockedApi.request.addAgentApiProfile).toHaveBeenCalledWith({
				kind: "claude",
				label: undefined,
				baseUrl: "https://openrouter.ai/api",
				apiKey: "sk-or-123",
				model: undefined,
				slotModels: {},
				envText: "AWS_REGION=us-east-1",
			});
		});
	});

	it("keeps the Add profile button disabled while the form is empty", async () => {
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("Default login (/home/me/.claude)");

		await user.click(screen.getByText("Add API profile"));
		expect((screen.getByText("Add profile") as HTMLButtonElement).disabled).toBe(true);
		expect(mockedApi.request.addAgentApiProfile).not.toHaveBeenCalled();
	});

	it("renders API profile rows with API badge and host (no model list)", async () => {
		mockedApi.request.listAgentAccounts.mockResolvedValue(
			makeState({
				claude: {
					accounts: [
						{
							id: "api-1",
							kind: "claude",
							label: "OpenRouter",
							identity: null,
							auth: "api",
							api: {
								baseUrl: "https://openrouter.ai/api",
								model: "claude-sonnet-4-6",
								slotModels: {},
								hasApiKey: true,
								envKeys: [],
							},
							createdAt: 1,
						},
					],
					activeId: "api-1",
					systemConfigDir: "/home/me/.claude", systemIdentity: null,
				},
			}),
		);
		renderSection();
		expect(await screen.findByText("OpenRouter")).toBeTruthy();
		expect(screen.getByText("API")).toBeTruthy();
		expect(screen.getByText("openrouter.ai")).toBeTruthy();
		// The per-slot / master model is intentionally not shown in the compact row.
		expect(screen.queryByText("claude-sonnet-4-6")).toBeNull();
	});

	it("edits an API profile: prefills the form (incl. the key) and updates the master model", async () => {
		mockedApi.request.listAgentAccounts.mockResolvedValue(
			makeState({
				claude: {
					accounts: [
						{
							id: "api-1",
							kind: "claude",
							label: "OpenRouter",
							identity: null,
							auth: "api",
							api: { baseUrl: "https://openrouter.ai/api", model: "old-model", slotModels: {}, hasApiKey: true, envKeys: ["AWS_REGION"] },
							createdAt: 1,
						},
					],
					activeId: "api-1",
					systemConfigDir: "/home/me/.claude", systemIdentity: null,
				},
			}),
		);
		mockedApi.request.getAgentApiProfileDraft.mockResolvedValue({
			label: "OpenRouter",
			baseUrl: "https://openrouter.ai/api",
			apiKey: "sk-live-key",
			model: "old-model",
			slotModels: {},
			envText: "AWS_REGION=us-east-1",
			hasApiKey: true,
		});
		mockedApi.request.updateAgentApiProfile.mockResolvedValue({} as any);
		const user = userEvent.setup();
		renderSection();

		await screen.findByText("OpenRouter");
		await user.click(screen.getByLabelText("Edit API profile — OpenRouter"));

		// Form is prefilled from the draft, including the (masked) key value.
		// Master field is the one carrying the current model value (its placeholder
		// intentionally matches the Opus/Fable slot examples).
		const modelInput = (await screen.findByDisplayValue("old-model")) as HTMLInputElement;
		expect(modelInput.value).toBe("old-model");
		expect((screen.getByPlaceholderText("https://openrouter.ai/api") as HTMLInputElement).value).toBe(
			"https://openrouter.ai/api",
		);
		expect((screen.getByPlaceholderText("sk-ant-…") as HTMLInputElement).value).toBe("sk-live-key");

		await user.clear(modelInput);
		await user.type(modelInput, "new-model");
		await user.click(screen.getByText("Save changes"));

		await waitFor(() => {
			expect(mockedApi.request.updateAgentApiProfile).toHaveBeenCalledWith({
				kind: "claude",
				accountId: "api-1",
				label: "OpenRouter",
				baseUrl: "https://openrouter.ai/api",
				apiKey: "sk-live-key",
				model: "new-model",
				slotModels: {},
				envText: "AWS_REGION=us-east-1",
			});
		});
	});

	it("auto-fills a slot's Name from the Model ID's last path segment", async () => {
		mockedApi.request.addAgentApiProfile.mockResolvedValue({} as any);
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("Default login (/home/me/.claude)");

		await user.click(screen.getByText("Add API profile"));
		// The Haiku slot's Model ID placeholder is a deepseek example.
		const haikuId = screen.getByPlaceholderText("deepseek/deepseek-v4-flash");
		await user.type(haikuId, "provider/my-fast-model");

		// The adjacent Name field (placeholder = derived example) auto-fills.
		const nameInputs = screen.getAllByPlaceholderText("deepseek-v4-flash");
		expect((nameInputs[0] as HTMLInputElement).value).toBe("my-fast-model");
	});

	it("reveals the API key when the eye toggle is clicked", async () => {
		mockedApi.request.getAgentApiProfileDraft.mockResolvedValue({
			label: "OpenRouter",
			baseUrl: "https://openrouter.ai/api",
			apiKey: "sk-live-key",
			model: "",
			slotModels: {},
			envText: "",
			hasApiKey: true,
		});
		mockedApi.request.listAgentAccounts.mockResolvedValue(
			makeState({
				claude: {
					accounts: [
						{
							id: "api-1",
							kind: "claude",
							label: "OpenRouter",
							identity: null,
							auth: "api",
							api: { baseUrl: "https://openrouter.ai/api", model: "", slotModels: {}, hasApiKey: true, envKeys: [] },
							createdAt: 1,
						},
					],
					activeId: "api-1",
					systemConfigDir: "/home/me/.claude", systemIdentity: null,
				},
			}),
		);
		const user = userEvent.setup();
		renderSection();
		await screen.findByText("OpenRouter");
		await user.click(screen.getByLabelText("Edit API profile — OpenRouter"));

		const keyInput = (await screen.findByPlaceholderText("sk-ant-…")) as HTMLInputElement;
		expect(keyInput.type).toBe("password");
		await user.click(screen.getByLabelText("Show key"));
		expect(keyInput.type).toBe("text");
	});

	it("shows the unmanaged codex login row", async () => {
		mockedApi.request.listAgentAccounts.mockResolvedValue(
			makeState({
				codex: {
					accounts: [],
					activeId: null,
					currentIdentity: {
						email: "codex@example.com",
						organization: null,
						plan: "plus",
						planLabel: "Plus",
						accountId: "acc-1",
					},
				},
			}),
		);
		renderSection();
		expect(await screen.findByText("Unmanaged login")).toBeTruthy();
		expect(screen.getByText("codex@example.com")).toBeTruthy();
		expect(screen.queryByText(/ChatGPT workspace/)).toBeNull();
	});

	it("shows the workspace id when two Codex logins share an email", async () => {
		const identity = { email: "same@example.com", organization: null, plan: "plus", planLabel: "Plus" };
		mockedApi.request.listAgentAccounts.mockResolvedValue(
			makeState({
				codex: {
					accounts: [
						{ id: "codex-1", kind: "codex", label: "Work", identity: { ...identity, accountId: "acc-1" }, auth: "oauth", api: null, createdAt: 1 },
						{ id: "codex-2", kind: "codex", label: "Home", identity: { ...identity, accountId: "acc-2" }, auth: "oauth", api: null, createdAt: 2 },
					],
					activeId: "codex-1",
					currentIdentity: null,
				},
			}),
		);
		renderSection();
		expect(await screen.findByText("ChatGPT workspace acc-1")).toBeTruthy();
		expect(screen.getByText("ChatGPT workspace acc-2")).toBeTruthy();
	});

	it("shows a readable name for a resolved Codex workspace", async () => {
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
								organization: "Globex ChatGPT Enterprise",
								plan: "enterprise_cbp_usage_based",
								planLabel: "Enterprise",
								accountId: "b8e0e9ae-workspace",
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

		renderSection();
		const chip = await screen.findByText("ChatGPT workspace Globex ChatGPT Enterprise");
		expect(chip.getAttribute("title")).toBe("The ChatGPT workspace this login belongs to: Globex ChatGPT Enterprise");
		expect(screen.queryByText("ChatGPT workspace b8e0e9ae")).toBeNull();
	});

	it("lists each project-pinned Claude login beside ~/.claude, with the projects that pin it", async () => {
		mockedApi.request.listAgentAccounts.mockResolvedValue(
			makeState({
				claude: { ...makeState().claude, accounts: [] },
			}),
		);
		mockedApi.request.listPinnedClaudeLogins.mockResolvedValueOnce([
			{
				configDir: "/mnt/e/Projects/app/.claude",
				identity: { email: "pin@example.com", organization: null, plan: null, planLabel: null, accountId: null },
				projectNames: ["app", "app-docs"],
				accountId: null,
			},
		]);
		renderSection();
		expect(await screen.findByText("Project login (…/app/.claude)")).toBeTruthy();
		expect(screen.getByText("pin@example.com")).toBeTruthy();
		expect(screen.getByText("Pinned by app, app-docs")).toBeTruthy();
		expect(screen.getByText("Default login (/home/me/.claude)")).toBeTruthy();
		expect(screen.queryByText(/only when you pick that account/)).toBeNull();
		expect(screen.getByText(/the default login only applies to projects without one/)).toBeTruthy();
		// Informational rows carry no radio circle that would read as "not selected".
		expect(screen.getByTestId("pinned-claude-logins").querySelector(".rounded-full")).toBeNull();
	});

	it("says when nobody is signed into the default login", async () => {
		mockedApi.request.listAgentAccounts.mockResolvedValue(
			makeState({ claude: { ...makeState().claude, accounts: [], systemIdentity: null } }),
		);
		renderSection();
		expect(await screen.findByText("Not signed in")).toBeTruthy();
	});

	it("marks a Claude account without identity as not signed in", async () => {
		const base = makeState().claude;
		mockedApi.request.listAgentAccounts.mockResolvedValue(
			makeState({
				claude: {
					...base,
					accounts: [{ ...base.accounts[0], id: "cl-2", label: "Account 2", identity: null }],
				},
			}),
		);
		renderSection();
		expect(await screen.findByText("Account 2")).toBeTruthy();
		expect(screen.getByText("Not signed in")).toBeTruthy();
		expect(screen.queryByText("work@example.com")).toBeNull();
	});

	it("says managed accounts replace a pin only when picked for a task", async () => {
		mockedApi.request.listAgentAccounts.mockResolvedValue(makeState());
		mockedApi.request.listPinnedClaudeLogins.mockResolvedValueOnce([
			{ configDir: "/p/app/.claude", identity: null, projectNames: ["app"], accountId: null },
		]);
		renderSection();
		expect(await screen.findByText(/only when you pick that account for a task/)).toBeTruthy();
	});

	describe("Auto row beside a Codex account that ~/.codex is also signed into (#1964)", () => {
		const dana = { email: "dana@example.test", organization: null, plan: "team", planLabel: "Team", accountId: "ws-1", userId: "user-dana" };
		const withCurrent = (currentIdentity: typeof dana) =>
			makeState({
				claude: { accounts: [], activeId: null, systemConfigDir: "/home/me/.claude", systemIdentity: null },
				codex: {
					accounts: [{ id: "cx-1", kind: "codex", label: "Dana", identity: dana, auth: "oauth", api: null, createdAt: 1 }],
					activeId: "cx-1",
					currentIdentity,
				},
			});

		it("offers no Auto row when the default login is the managed account itself", async () => {
			mockedApi.request.listAgentAccounts.mockResolvedValue(withCurrent(dana));
			renderSection();
			expect(await screen.findByText("Dana")).toBeTruthy();
			expect(screen.queryByText("Auto (balanced)")).toBeNull();
		});

		it("offers Auto when the default login is another seat of the workspace", async () => {
			mockedApi.request.listAgentAccounts.mockResolvedValue(withCurrent({ ...dana, email: "lee@example.test", userId: "user-lee" }));
			renderSection();
			expect(await screen.findByText("Auto (balanced)")).toBeTruthy();
		});

		it("lets a distinct ~/.codex login beside a managed default be kept out of Auto", async () => {
			mockedApi.request.listAgentAccounts.mockResolvedValue(withCurrent({ ...dana, email: "lee@example.test", userId: "user-lee" }));
			const user = userEvent.setup();
			renderSection();
			expect(await screen.findByText("Unmanaged login")).toBeTruthy();
			await user.click(screen.getByRole("switch", { name: "Let Auto use Unmanaged login" }));
			await waitFor(() =>
				expect(mockedApi.request.setAutoAccountExcluded).toHaveBeenCalledWith({ kind: "codex", accountId: null, excluded: true }),
			);
		});

		it("gives a ~/.codex twin of a managed account neither a row nor a switch", async () => {
			mockedApi.request.listAgentAccounts.mockResolvedValue(withCurrent(dana));
			renderSection();
			expect(await screen.findByText("Dana")).toBeTruthy();
			expect(screen.queryByText("Unmanaged login")).toBeNull();
			expect(screen.queryByRole("switch", { name: "Let Auto use Unmanaged login" })).toBeNull();
		});

		it("gives an unmanaged ~/.codex default a switch once Auto has two logins to balance", async () => {
			const state = withCurrent({ ...dana, email: "lee@example.test", userId: "user-lee" });
			state.codex.activeId = null;
			state.codex.autoExcluded = ["system:codex"];
			mockedApi.request.listAgentAccounts.mockResolvedValue(state);
			renderSection();
			const toggle = await screen.findByRole("switch", { name: "Let Auto use Unmanaged login" });
			expect(toggle.getAttribute("aria-checked")).toBe("false");
		});
	});

	describe("rename and edit buttons on a row", () => {
		const apiAccount = {
			id: "api-1",
			kind: "claude" as const,
			label: "OpenRouter",
			identity: null,
			auth: "api" as const,
			api: { baseUrl: "https://openrouter.ai/api", model: "", slotModels: {}, hasApiKey: true, envKeys: [] },
			createdAt: 2,
		};
		const withApiProfile = () => {
			const base = makeState();
			return makeState({ claude: { ...base.claude, accounts: [...base.claude.accounts, apiAccount] } });
		};

		it("gives an OAuth row a rename pencil and an API profile row an Edit button instead", async () => {
			mockedApi.request.listAgentAccounts.mockResolvedValue(withApiProfile());
			renderSection();
			expect(await screen.findByRole("button", { name: "Rename work@example.com" })).toBeTruthy();
			expect(screen.queryByRole("button", { name: "Rename OpenRouter" })).toBeNull();
			expect(screen.getByText("Edit")).toBeTruthy();
		});

		it("renames on Enter", async () => {
			const user = userEvent.setup();
			renderSection();
			await user.click(await screen.findByRole("button", { name: "Rename work@example.com" }));
			const input = screen.getByDisplayValue("work@example.com");
			await user.clear(input);
			await user.type(input, "Office{Enter}");
			await waitFor(() => expect(mockedApi.request.renameAgentAccount).toHaveBeenCalledWith({ kind: "claude", accountId: "cl-1", label: "Office" }));
		});

		it("drops the draft on Escape", async () => {
			const user = userEvent.setup();
			renderSection();
			await user.click(await screen.findByRole("button", { name: "Rename work@example.com" }));
			await user.type(screen.getByDisplayValue("work@example.com"), "x{Escape}");
			expect(screen.queryByRole("textbox")).toBeNull();
			expect(mockedApi.request.renameAgentAccount).not.toHaveBeenCalled();
		});

		it("opens the rename field on Enter from the pencil without choosing the row", async () => {
			const user = userEvent.setup();
			renderSection();
			const pencil = await screen.findByRole("button", { name: "Rename work@example.com" });
			pencil.focus();
			await user.keyboard("{Enter}");
			expect(await screen.findByDisplayValue("work@example.com")).toBeTruthy();
			expect(mockedApi.request.setActiveAgentAccount).not.toHaveBeenCalled();
		});
	});

	describe("Codex workspace chip beside a shared email", () => {
		const seat = { email: "dana@example.test", organization: null, plan: "team", planLabel: "Team", accountId: "ws-1", userId: "user-dana" };
		const codexState = (currentIdentity: typeof seat | null, identity: typeof seat = seat) =>
			makeState({
				codex: {
					accounts: [{ id: "cx-1", kind: "codex", label: "Dana", identity, auth: "oauth", api: null, createdAt: 1 }],
					activeId: "cx-1",
					currentIdentity,
				},
			});

		it("shows no chip when ~/.codex is the managed account's twin", async () => {
			mockedApi.request.listAgentAccounts.mockResolvedValue(codexState(seat));
			renderSection();
			expect(await screen.findByText("Dana")).toBeTruthy();
			expect(screen.queryByText(/ChatGPT workspace/)).toBeNull();
		});

		it("shows the chip on both rows when an unmanaged login in another workspace shares the email", async () => {
			mockedApi.request.listAgentAccounts.mockResolvedValue(codexState({ ...seat, accountId: "ws-2", userId: "user-other" }));
			renderSection();
			expect(await screen.findByText("Unmanaged login")).toBeTruthy();
			expect(screen.getByText("ChatGPT workspace ws-1")).toBeTruthy();
			expect(screen.getByText("ChatGPT workspace ws-2")).toBeTruthy();
		});

		it("shows no chip when an unmanaged login shares the email and the workspace", async () => {
			mockedApi.request.listAgentAccounts.mockResolvedValue(codexState({ ...seat, userId: "user-other" }));
			renderSection();
			expect(await screen.findByText("Unmanaged login")).toBeTruthy();
			expect(screen.queryByText(/ChatGPT workspace/)).toBeNull();
		});

		it("shows no chip for an unnamed workspace with a unique email", async () => {
			mockedApi.request.listAgentAccounts.mockResolvedValue(codexState(null));
			renderSection();
			expect(await screen.findByText("Dana")).toBeTruthy();
			expect(screen.queryByText(/ChatGPT workspace/)).toBeNull();
		});
	});

	describe("per-login Auto switch", () => {
		it("keeps a login out of Auto without choosing it as the default", async () => {
			const user = userEvent.setup();
			renderSection();
			await user.click(await screen.findByRole("switch", { name: "Let Auto use work@example.com" }));
			await waitFor(() =>
				expect(mockedApi.request.setAutoAccountExcluded).toHaveBeenCalledWith({ kind: "claude", accountId: "cl-1", excluded: true }),
			);
			expect(mockedApi.request.setActiveAgentAccount).not.toHaveBeenCalled();
		});

		it("shows an excluded login as skipped and lets it back in", async () => {
			const user = userEvent.setup();
			const state = makeState();
			state.claude.autoExcluded = ["system:claude"];
			mockedApi.request.listAgentAccounts.mockResolvedValue(state);
			renderSection();
			const toggle = await screen.findByRole("switch", { name: "Let Auto use Default login (/home/me/.claude)" });
			expect(toggle.getAttribute("aria-checked")).toBe("false");
			expect(screen.getByText("Skipped by Auto")).toBeTruthy();
			await user.click(toggle);
			await waitFor(() =>
				expect(mockedApi.request.setAutoAccountExcluded).toHaveBeenCalledWith({ kind: "claude", accountId: null, excluded: false }),
			);
		});

		it("has no switch while Auto has a single login to balance", async () => {
			mockedApi.request.listAgentAccounts.mockResolvedValue(
				makeState({ claude: { ...makeState().claude, systemIdentity: null } }),
			);
			renderSection();
			expect(await screen.findByText("work@example.com")).toBeTruthy();
			expect(screen.queryByRole("switch")).toBeNull();
		});
	});

	describe("per-account environment variables", () => {
		const codexAccount = {
			id: "cx-1",
			kind: "codex" as const,
			label: "Dana",
			identity: null,
			auth: "oauth" as const,
			api: null,
			envKeys: ["MY_PROFILE", "OTHER"],
			createdAt: 1,
		};
		const apiAccount = {
			id: "api-1",
			kind: "claude" as const,
			label: "OpenRouter",
			identity: null,
			auth: "api" as const,
			api: { baseUrl: "https://openrouter.ai/api", model: "", slotModels: {}, hasApiKey: true, envKeys: [] },
			createdAt: 2,
		};
		const withCodexAndApi = () => {
			const base = makeState();
			return makeState({
				claude: { ...base.claude, accounts: [...base.claude.accounts, apiAccount] },
				codex: { accounts: [codexAccount], activeId: null, currentIdentity: null },
			});
		};

		beforeEach(() => {
			mockedApi.request.listAgentAccounts.mockResolvedValue(withCodexAndApi());
			mockedApi.request.getAgentAccountEnv.mockResolvedValue({ envText: "MY_PROFILE=work" });
			mockedApi.request.setAgentAccountEnv.mockResolvedValue(undefined as any);
		});

		it("puts an Env button on managed OAuth rows only, not on the system, Auto or API profile rows", async () => {
			renderSection();
			expect(await screen.findByRole("button", { name: "Environment variables for Dana" })).toBeTruthy();
			expect(screen.getByRole("button", { name: "Environment variables for work@example.com" })).toBeTruthy();
			expect(screen.getAllByRole("button", { name: /^Environment variables for / })).toHaveLength(2);
			expect(screen.queryByRole("button", { name: "Environment variables for OpenRouter" })).toBeNull();
		});

		it("shows the key names of an account, never values", async () => {
			renderSection();
			const badge = await screen.findByText("MY_PROFILE, OTHER");
			expect(badge.getAttribute("title")).toBe("MY_PROFILE, OTHER");
		});

		it("loads the text on open and saves it through setAgentAccountEnv", async () => {
			const user = userEvent.setup();
			renderSection();
			const button = await screen.findByRole("button", { name: "Environment variables for Dana" });
			expect(button.getAttribute("aria-expanded")).toBe("false");
			await user.click(button);
			const area = (await screen.findByRole("textbox")) as HTMLTextAreaElement;
			await waitFor(() => expect(area.value).toBe("MY_PROFILE=work"));
			expect(mockedApi.request.getAgentAccountEnv).toHaveBeenCalledWith({ kind: "codex", accountId: "cx-1" });
			expect(button.getAttribute("aria-expanded")).toBe("true");
			expect(button.getAttribute("aria-controls")).toBe(area.closest("[id]")!.id);
			const save = screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement;
			expect(save.disabled, "unchanged text").toBe(true);
			await user.type(area, "\nB=2");
			await user.click(save);
			await waitFor(() =>
				expect(mockedApi.request.setAgentAccountEnv).toHaveBeenCalledWith({ kind: "codex", accountId: "cx-1", envText: "MY_PROFILE=work\nB=2" }),
			);
			await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
			expect(mockedApi.request.listAgentAccounts.mock.calls.length, "list refreshed after save").toBeGreaterThan(1);
			expect(document.activeElement, "focus returns to the Env button").toBe(button);
		});

		it("shows a rejected save inline and keeps the editor and the text", async () => {
			mockedApi.request.setAgentAccountEnv.mockRejectedValue(new Error("Variable HOME is reserved"));
			const user = userEvent.setup();
			renderSection();
			await user.click(await screen.findByRole("button", { name: "Environment variables for Dana" }));
			const area = (await screen.findByRole("textbox")) as HTMLTextAreaElement;
			await waitFor(() => expect(area.value).toBe("MY_PROFILE=work"));
			await user.type(area, "\nHOME=/x");
			await user.click(screen.getByRole("button", { name: "Save changes" }));
			expect((await screen.findByRole("alert")).textContent).toBe("Variable HOME is reserved");
			expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("MY_PROFILE=work\nHOME=/x");
			await user.type(screen.getByRole("textbox"), "y");
			expect(screen.queryByRole("alert"), "error clears on edit").toBeNull();
		});

		it("returns focus to the field after each rejected save", async () => {
			mockedApi.request.setAgentAccountEnv.mockRejectedValue(new Error("Variable HOME is reserved"));
			const user = userEvent.setup();
			renderSection();
			await user.click(await screen.findByRole("button", { name: "Environment variables for Dana" }));
			const area = (await screen.findByRole("textbox")) as HTMLTextAreaElement;
			await waitFor(() => expect(area.value).toBe("MY_PROFILE=work"));
			await user.type(area, "\nHOME=/x");
			await user.click(screen.getByRole("button", { name: "Save changes" }));
			await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox")));
			await user.click(screen.getByRole("button", { name: "Save changes" }));
			await waitFor(() => expect(mockedApi.request.setAgentAccountEnv).toHaveBeenCalledTimes(2));
			await waitFor(() => expect(document.activeElement, "same error twice").toBe(screen.getByRole("textbox")));
		});

		it("cancels on Escape, and keeps one editor open at a time", async () => {
			const user = userEvent.setup();
			renderSection();
			await user.click(await screen.findByRole("button", { name: "Environment variables for Dana" }));
			await screen.findByRole("textbox");
			await user.click(screen.getByRole("button", { name: "Environment variables for work@example.com" }));
			await waitFor(() => expect(screen.getAllByRole("textbox")).toHaveLength(1));
			expect(mockedApi.request.getAgentAccountEnv).toHaveBeenLastCalledWith({ kind: "claude", accountId: "cl-1" });
			await user.keyboard("{Escape}");
			await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
			expect(mockedApi.request.setAgentAccountEnv).not.toHaveBeenCalled();
		});

		it("saves on Cmd+Enter", async () => {
			const user = userEvent.setup();
			renderSection();
			await user.click(await screen.findByRole("button", { name: "Environment variables for Dana" }));
			const area = (await screen.findByRole("textbox")) as HTMLTextAreaElement;
			await waitFor(() => expect(area.value).toBe("MY_PROFILE=work"));
			await user.type(area, "\nB=2");
			await user.keyboard("{Meta>}{Enter}{/Meta}");
			await waitFor(() =>
				expect(mockedApi.request.setAgentAccountEnv).toHaveBeenCalledWith({ kind: "codex", accountId: "cx-1", envText: "MY_PROFILE=work\nB=2" }),
			);
		});

		it("returns focus to the Env button after Escape", async () => {
			const user = userEvent.setup();
			renderSection();
			const button = await screen.findByRole("button", { name: "Environment variables for Dana" });
			await user.click(button);
			await screen.findByRole("textbox");
			await user.keyboard("{Escape}");
			await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
			expect(document.activeElement).toBe(button);
		});

		it("closes on Escape while the values are still loading, without reaching the window", async () => {
			mockedApi.request.getAgentAccountEnv.mockReturnValue(new Promise(() => {}));
			const outside = vi.fn();
			document.addEventListener("keydown", outside);
			const user = userEvent.setup();
			renderSection();
			await user.click(await screen.findByRole("button", { name: "Environment variables for Dana" }));
			expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(true);
			await user.keyboard("{Escape}");
			document.removeEventListener("keydown", outside);
			expect(screen.queryByRole("textbox")).toBeNull();
			expect(outside).not.toHaveBeenCalled();
		});

		it("lets a slow save finish without closing the editor of another account", async () => {
			let resolveSave: () => void = () => {};
			mockedApi.request.setAgentAccountEnv.mockReturnValue(new Promise<void>((resolve) => (resolveSave = resolve)));
			const successSpy = vi.spyOn(toast, "success");
			const user = userEvent.setup();
			renderSection();
			const dana = await screen.findByRole("button", { name: "Environment variables for Dana" });
			await user.click(dana);
			const area = (await screen.findByRole("textbox")) as HTMLTextAreaElement;
			await waitFor(() => expect(area.value).toBe("MY_PROFILE=work"));
			await user.type(area, "\nB=2");
			await user.click(screen.getByRole("button", { name: "Save changes" }));
			const other = screen.getByRole("button", { name: "Environment variables for work@example.com" });
			await user.click(other);
			await waitFor(() => expect(mockedApi.request.getAgentAccountEnv).toHaveBeenLastCalledWith({ kind: "claude", accountId: "cl-1" }));
			const listCalls = mockedApi.request.listAgentAccounts.mock.calls.length;
			resolveSave();
			await waitFor(() => expect(successSpy).toHaveBeenCalled());
			expect(mockedApi.request.listAgentAccounts.mock.calls.length, "list still refreshed").toBeGreaterThan(listCalls);
			expect(screen.getAllByRole("textbox"), "the other editor stays open").toHaveLength(1);
			expect(other.getAttribute("aria-expanded")).toBe("true");
			expect(document.activeElement, "focus is not pulled back to the saved account").not.toBe(dana);
		});

		it("reports a save that fails after its editor closed as a toast", async () => {
			let rejectSave: (err: Error) => void = () => {};
			mockedApi.request.setAgentAccountEnv.mockReturnValue(new Promise<void>((_, reject) => (rejectSave = reject)));
			const errorSpy = vi.spyOn(toast, "error").mockImplementation(() => "test-toast");
			const user = userEvent.setup();
			renderSection();
			await user.click(await screen.findByRole("button", { name: "Environment variables for Dana" }));
			const area = (await screen.findByRole("textbox")) as HTMLTextAreaElement;
			await waitFor(() => expect(area.value).toBe("MY_PROFILE=work"));
			await user.type(area, "\nHOME=/x");
			await user.click(screen.getByRole("button", { name: "Save changes" }));
			await user.click(screen.getByRole("button", { name: "Environment variables for work@example.com" }));
			await waitFor(() => expect(mockedApi.request.getAgentAccountEnv).toHaveBeenLastCalledWith({ kind: "claude", accountId: "cl-1" }));
			rejectSave(new Error("Variable HOME is reserved"));
			await waitFor(() => expect(errorSpy).toHaveBeenCalledWith("Couldn't save environment variables for Dana: Variable HOME is reserved", { source: "settings" }));
		});

		it("masks the env textarea in streamer mode", async () => {
			const user = userEvent.setup();
			renderSection();
			await user.click(await screen.findByRole("button", { name: "Environment variables for Dana" }));
			expect((await screen.findByRole("textbox")).classList.contains("streamer-private")).toBe(true);
		});

		it("lets a slow save finish without closing the same account's reopened editor", async () => {
			let resolveSave: () => void = () => {};
			mockedApi.request.setAgentAccountEnv.mockReturnValue(new Promise<void>((resolve) => (resolveSave = resolve)));
			const successSpy = vi.spyOn(toast, "success");
			const user = userEvent.setup();
			renderSection();
			const button = await screen.findByRole("button", { name: "Environment variables for Dana" });
			await user.click(button);
			const area = (await screen.findByRole("textbox")) as HTMLTextAreaElement;
			await waitFor(() => expect(area.value).toBe("MY_PROFILE=work"));
			await user.type(area, "\nB=2");
			await user.click(screen.getByRole("button", { name: "Save changes" }));
			await user.click(button);
			await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
			await user.click(button);
			const reopened = (await screen.findByRole("textbox")) as HTMLTextAreaElement;
			await waitFor(() => expect(reopened.value).toBe("MY_PROFILE=work"));
			resolveSave();
			await waitFor(() => expect(successSpy).toHaveBeenCalled());
			expect(screen.getByRole("textbox"), "the reopened editor stays open").toBe(reopened);
			expect(button.getAttribute("aria-expanded")).toBe("true");
		});

		it("closes the editor and reports the error when loading fails", async () => {
			mockedApi.request.getAgentAccountEnv.mockRejectedValue(new Error("boom"));
			const errorSpy = vi.spyOn(toast, "error");
			const user = userEvent.setup();
			renderSection();
			await user.click(await screen.findByRole("button", { name: "Environment variables for Dana" }));
			await waitFor(() => expect(errorSpy).toHaveBeenCalledWith("boom", expect.anything()));
			expect(screen.queryByRole("textbox")).toBeNull();
		});
	});
});
