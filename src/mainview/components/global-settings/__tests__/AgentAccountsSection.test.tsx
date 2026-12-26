import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act } from "react";
import type { AccountLoginState, AgentAccountsState } from "../../../../shared/agent-accounts";
import { I18nProvider, useT } from "../../../i18n";
import AgentAccountsSection from "../AgentAccountsSection";

vi.mock("../../../rpc", () => ({
	isElectrobun: false,
	api: {
		request: {
			listBedrockAccounts: vi.fn(async () => []),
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
	return <AgentAccountsSection t={t} ownHarness={ownHarness} agents={[]} onAgentsChange={() => {}} />;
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

describe("AgentAccountsSection", () => {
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

	describe("rename and edit buttons on a row", () => {

		it("renames on Enter", async () => {
			const user = userEvent.setup();
			renderSection();
			await user.click(await screen.findByRole("button", { name: "Rename work@example.com" }));
			const input = screen.getByDisplayValue("work@example.com");
			await user.clear(input);
			await user.type(input, "Office{Enter}");
			await waitFor(() => expect(mockedApi.request.renameAgentAccount).toHaveBeenCalledWith({ kind: "claude", accountId: "cl-1", label: "Office" }));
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

		it("masks the env textarea in streamer mode", async () => {
			const user = userEvent.setup();
			renderSection();
			await user.click(await screen.findByRole("button", { name: "Environment variables for Dana" }));
			expect((await screen.findByRole("textbox")).classList.contains("streamer-private")).toBe(true);
		});
	});
});
