import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { HarnessAccountsState, HarnessSignInState } from "../../../../shared/harness-accounts";
import { I18nProvider, useT } from "../../../i18n";
import HarnessAccountsBlock from "../HarnessAccountsBlock";

vi.mock("../../../rpc", () => ({
	isElectrobun: false,
	api: {
		request: {
			listHarnessAccounts: vi.fn(),
			renameHarnessAccount: vi.fn(),
			setHarnessProviderAccount: vi.fn(),
			removeHarnessAccount: vi.fn(),
			signOutHarnessProvider: vi.fn(),
			openHarnessSignIn: vi.fn(),
			getHarnessSignIn: vi.fn(),
			startHarnessSignIn: vi.fn(),
			answerHarnessSignIn: vi.fn(),
			cancelHarnessSignIn: vi.fn(),
			resetHarnessSignIn: vi.fn(),
			closeHarnessSignIn: vi.fn(),
			getHarnessContextLimits: vi.fn(),
			setHarnessContextLimits: vi.fn(),
			listHarnessModels: vi.fn(),
			listBedrockAccounts: vi.fn(async () => []),
			listAwsProfiles: vi.fn(),
		},
	},
}));

vi.mock("../../../folder-picker", () => ({ openFilePicker: vi.fn() }));

vi.mock("../../../confirm", () => ({ confirm: vi.fn().mockResolvedValue(true) }));

import { api } from "../../../rpc";
import { confirm } from "../../../confirm";

const mockedApi = vi.mocked(api, true);

const ACCOUNTS: HarnessAccountsState = {
	defaultId: "a1",
	accounts: [
		{ id: "a1", label: "Personal", signIns: [{ provider: "anthropic", type: "oauth" }], createdAt: 1 },
		{ id: "a2", label: "Keys", signIns: [{ provider: "google", type: "api_key" }], createdAt: 2 },
	],
};

const SESSION: HarnessSignInState = {
	sessionId: "s1",
	accountId: "new-1",
	isNew: true,
	phase: "choose",
	providers: [
		{ id: "anthropic", name: "Anthropic", oauth: { name: "Anthropic (Claude Pro/Max)", label: null, subscription: true }, apiKey: { name: "Anthropic API key" } },
		{ id: "openai-codex", name: "OpenAI Codex", oauth: { name: "OpenAI (ChatGPT Plus/Pro)", label: null, subscription: true } },
		{ id: "openai", name: "OpenAI", oauth: { name: "OpenAI (ChatGPT subscription)", label: "Sign in with ChatGPT", subscription: true } },
		{ id: "google", name: "Google", apiKey: { name: "Gemini API key" } },
	],
	providerId: null,
	method: null,
	authUrl: null,
	deviceCode: null,
	progress: null,
	info: null,
	prompt: null,
	error: null,
	busyPort: null,
	replacesKey: false,
};

function Block() {
	const t = useT();
	return <HarnessAccountsBlock t={t} />;
}

function renderBlock() {
	return render(
		<I18nProvider>
			<Block />
		</I18nProvider>,
	);
}

function push(state: HarnessSignInState) {
	act(() => {
		window.dispatchEvent(new CustomEvent("rpc:harnessSignInChanged", { detail: state }));
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	mockedApi.request.listHarnessAccounts.mockResolvedValue(ACCOUNTS);
	mockedApi.request.getHarnessContextLimits.mockResolvedValue({ setting: {}, piReserve: { global: null, models: {} } });
	mockedApi.request.setHarnessContextLimits.mockImplementation(async ({ setting }) => ({ setting, piReserve: { global: null, models: {} } }));
	mockedApi.request.listHarnessModels.mockResolvedValue([{ provider: "anthropic", id: "claude-x", name: "Claude X" }]);
	mockedApi.request.openHarnessSignIn.mockResolvedValue(SESSION);
	mockedApi.request.getHarnessSignIn.mockResolvedValue(null);
	mockedApi.request.closeHarnessSignIn.mockResolvedValue(undefined);
	mockedApi.request.answerHarnessSignIn.mockResolvedValue(undefined);
	vi.mocked(confirm).mockResolvedValue(true);
	mockedApi.request.listAwsProfiles.mockImplementation(async ({ configFile }) =>
		configFile
			? { profiles: [{ name: "custom-one", region: "ap-southeast-2" }], source: { kind: "file", path: configFile, envKey: "AWS_CONFIG_FILE" } }
			: { profiles: [{ name: "default", region: "us-east-1" }, { name: "og", region: "us-west-2" }, { name: "sandbox" }], source: { kind: "default" } },
	);
});

describe("HarnessAccountsBlock", () => {
	it("removes an account only when confirmed", async () => {
		const user = userEvent.setup();
		vi.mocked(confirm).mockResolvedValueOnce(false);
		renderBlock();
		await user.click(await screen.findByRole("button", { name: "Remove Gemini API key · no email or team known · “Keys”" }));
		expect(mockedApi.request.removeHarnessAccount).not.toHaveBeenCalled();
	});
});

describe("HarnessSignInModal", () => {
	async function openNew() {
		const user = userEvent.setup();
		renderBlock();
		await user.click(await screen.findByTestId("harness-accounts-add"));
		await screen.findByTestId("harness-sign-in-modal");
		return user;
	}

	it("starts an API key sign-in and sends the typed key once, as a password field", async () => {
		const user = await openNew();
		mockedApi.request.startHarnessSignIn.mockResolvedValue({ ...SESSION, phase: "running", providerId: "google", method: "api_key" });
		await user.selectOptions(screen.getByTestId("harness-sign-in-key-provider"), "google");
		await user.click(screen.getByTestId("harness-sign-in-key-continue"));
		expect(mockedApi.request.startHarnessSignIn).toHaveBeenCalledWith({ sessionId: "s1", providerId: "google", method: "api_key" });
		push({ ...SESSION, phase: "running", providerId: "google", method: "api_key", prompt: { id: "p1", type: "secret", message: "Enter Gemini API key" } });
		const field = screen.getByLabelText("Enter Gemini API key") as HTMLInputElement;
		expect(field.type).toBe("password");
		await user.type(field, "fake-key{Enter}");
		expect(mockedApi.request.answerHarnessSignIn).toHaveBeenCalledWith({ sessionId: "s1", promptId: "p1", value: "fake-key" });
	});

	it("closes the session on the host when dismissed, and shows success with Done", async () => {
		const user = await openNew();
		push({ ...SESSION, phase: "succeeded", providerId: "anthropic", method: "oauth", isNew: false });
		expect(screen.getByText("Signed in: Claude")).toBeTruthy();
		await user.click(screen.getByTestId("harness-sign-in-done"));
		expect(mockedApi.request.closeHarnessSignIn).toHaveBeenCalledWith({ sessionId: "s1" });
		await waitFor(() => expect(screen.queryByTestId("harness-sign-in-modal")).toBeNull());
	});

	it("ends the host session when the page goes away or the modal unmounts without Close", async () => {
		const first = renderBlock();
		await userEvent.setup().click(await screen.findByTestId("harness-accounts-add"));
		await screen.findByTestId("harness-sign-in-modal");
		act(() => {
			window.dispatchEvent(new Event("pagehide"));
		});
		expect(mockedApi.request.closeHarnessSignIn).toHaveBeenCalledWith({ sessionId: "s1" });
		first.unmount();
		vi.mocked(mockedApi.request.closeHarnessSignIn).mockClear();

		const second = renderBlock();
		await userEvent.setup().click(await screen.findByTestId("harness-accounts-add"));
		await screen.findByTestId("harness-sign-in-modal");
		second.unmount();
		await waitFor(() => expect(mockedApi.request.closeHarnessSignIn).toHaveBeenCalledTimes(1));
	});
});

describe("what new tasks use", () => {
	it("is set per provider, on Auto until picked, and a key only as a key", async () => {
		const user = userEvent.setup();
		const both: HarnessAccountsState = { ...ACCOUNTS, accounts: [...ACCOUNTS.accounts, { id: "a3", label: "Paid", signIns: [{ provider: "anthropic", type: "api_key" }], createdAt: 3 }] };
		mockedApi.request.listHarnessAccounts.mockResolvedValue(both);
		mockedApi.request.setHarnessProviderAccount.mockResolvedValue({ ...both, providers: { anthropic: { accountId: "a3", key: true } } });
		renderBlock();
		expect(await screen.findByTestId("harness-provider-anthropic-auto")).toBeChecked();
		await user.click(screen.getByTestId("harness-provider-anthropic-a3:key"));
		expect(mockedApi.request.setHarnessProviderAccount).toHaveBeenCalledExactlyOnceWith({ provider: "anthropic", accountId: "a3", key: true });
		await waitFor(() => expect(screen.getByTestId("harness-provider-anthropic-a3:key")).toBeChecked());
		expect(screen.getByTestId("harness-provider-google-auto")).toBeChecked();
	});
});

describe("context limits (H10c)", () => {
	const openLimits = async (user: ReturnType<typeof userEvent.setup>, id = "a1") => {
		await user.click(await screen.findByTestId(`context-limits-toggle-${id}`));
		return screen.findByTestId(`context-limits-${id}`);
	};

	it("saves a clamped value with a note", async () => {
		const user = userEvent.setup();
		renderBlock();
		const toggle = await screen.findByTestId("context-limits-toggle-a2");
		expect(toggle).toHaveTextContent("Context limits");
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		const panel = await openLimits(user, "a2");
		expect(toggle).toHaveAttribute("aria-expanded", "true");
		const warn = within(panel).getByLabelText("Warn the agent at");
		expect(warn).toHaveValue(80);
		expect(within(panel).getByLabelText("Compact at")).toHaveValue(95);
		expect(within(panel).getByText(/A warned agent cleans up toward half of Warn\./)).toBeInTheDocument();
		// What the percent is of, at the field itself.
		expect(within(panel).getAllByText("% of context window")).toHaveLength(2);
		await user.clear(warn);
		await user.type(warn, "97{Enter}");
		await waitFor(() => expect(mockedApi.request.setHarnessContextLimits).toHaveBeenCalledWith({ accountId: "a2", setting: { soft: 0.9, hard: 0.95 } }));
		expect(within(panel).getByTestId("context-limits-note")).toHaveTextContent(/^Set to 90%, the highest allowed\.$/);
		await waitFor(() => expect(toggle).toHaveTextContent("Context limits (custom)"));
	});
});
