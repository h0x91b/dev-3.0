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
			setDefaultHarnessAccount: vi.fn(),
			removeHarnessAccount: vi.fn(),
			signOutHarnessProvider: vi.fn(),
			openHarnessSignIn: vi.fn(),
			getHarnessSignIn: vi.fn(),
			startHarnessSignIn: vi.fn(),
			answerHarnessSignIn: vi.fn(),
			cancelHarnessSignIn: vi.fn(),
			resetHarnessSignIn: vi.fn(),
			closeHarnessSignIn: vi.fn(),
		},
	},
}));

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
	mockedApi.request.openHarnessSignIn.mockResolvedValue(SESSION);
	mockedApi.request.getHarnessSignIn.mockResolvedValue(null);
	mockedApi.request.closeHarnessSignIn.mockResolvedValue(undefined);
	mockedApi.request.answerHarnessSignIn.mockResolvedValue(undefined);
	vi.mocked(confirm).mockResolvedValue(true);
});

describe("HarnessAccountsBlock", () => {
	it("lists accounts with their sign-ins and the default", async () => {
		renderBlock();
		const first = await screen.findByTestId("harness-account-a1");
		expect(within(first).getByText("Personal")).toBeTruthy();
		expect(within(first).getByText("Claude")).toBeTruthy();
		expect(within(first).getByText("Default")).toBeTruthy();
		const second = screen.getByTestId("harness-account-a2");
		expect(within(second).getByText("Gemini")).toBeTruthy();
		expect(within(second).getByText(/API key/)).toBeTruthy();
	});

	it("makes another account the default on click", async () => {
		const user = userEvent.setup();
		mockedApi.request.setDefaultHarnessAccount.mockResolvedValue({ ...ACCOUNTS, defaultId: "a2" });
		renderBlock();
		await user.click(await screen.findByTestId("harness-account-a2"));
		expect(mockedApi.request.setDefaultHarnessAccount).toHaveBeenCalledWith({ accountId: "a2" });
	});

	it("signs a provider out after a confirmation", async () => {
		const user = userEvent.setup();
		mockedApi.request.signOutHarnessProvider.mockResolvedValue(ACCOUNTS);
		renderBlock();
		await user.click(await screen.findByRole("button", { name: "Sign out of Gemini" }));
		await waitFor(() => expect(mockedApi.request.signOutHarnessProvider).toHaveBeenCalledWith({ accountId: "a2", providerId: "google" }));
		expect(vi.mocked(confirm).mock.calls[0][0]).toMatchObject({ danger: true });
	});

	it("removes an account only when confirmed", async () => {
		const user = userEvent.setup();
		vi.mocked(confirm).mockResolvedValueOnce(false);
		renderBlock();
		await user.click(await screen.findByRole("button", { name: "Remove Keys" }));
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

	it("offers subscription sign-ins and an API key choice from the runtime's providers", async () => {
		await openNew();
		expect(mockedApi.request.openHarnessSignIn).toHaveBeenCalledWith({ accountId: null });
		expect(screen.getByText("Add a dev3 harness account")).toBeTruthy();
		expect(screen.getByRole("button", { name: /Sign in with Claude/ })).toBeTruthy();
		expect(screen.getByRole("button", { name: /Sign in with ChatGPT \(Codex\)/ })).toBeTruthy();
		const select = screen.getByTestId("harness-sign-in-key-provider") as HTMLSelectElement;
		expect(Array.from(select.options).map((o) => o.textContent)).toEqual(["Choose a provider", "Anthropic API key", "Gemini API key"]);
		expect(select.value).toBe("");
		expect((screen.getByTestId("harness-sign-in-key-continue") as HTMLButtonElement).disabled).toBe(true);
	});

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

	it("shows an OAuth link to open, a device code, and a select prompt as buttons", async () => {
		const user = await openNew();
		push({
			...SESSION,
			phase: "running",
			providerId: "anthropic",
			method: "oauth",
			authUrl: { url: "https://fake.example/authorize?x=1", instructions: "Paste the code here." },
			deviceCode: { userCode: "AB12-CD34", verificationUri: "https://fake.example/device" },
			prompt: { id: "p2", type: "select", message: "How to sign in?", options: [{ id: "browser", label: "Browser" }, { id: "code", label: "Paste a code" }] },
		});
		const link = screen.getByRole("link", { name: "Open the sign-in page" }) as HTMLAnchorElement;
		expect(link.href).toBe("https://fake.example/authorize?x=1");
		expect(link.target).toBe("_blank");
		// The kit's anchor button, not a hand copy of it (review 2654 S6).
		expect(link).toHaveClass("button", "primary");
		expect(link.closest(".dev3-ui")).not.toBeNull();
		expect(screen.getByText("AB12-CD34")).toBeTruthy();
		await user.click(screen.getByRole("button", { name: "Paste a code" }));
		expect(mockedApi.request.answerHarnessSignIn).toHaveBeenCalledWith({ sessionId: "s1", promptId: "p2", value: "code" });
	});

	it("closes the session on the host when dismissed, and shows success with Done", async () => {
		const user = await openNew();
		push({ ...SESSION, phase: "succeeded", providerId: "anthropic", method: "oauth", isNew: false });
		expect(screen.getByText("Signed in: Claude")).toBeTruthy();
		await user.click(screen.getByTestId("harness-sign-in-done"));
		expect(mockedApi.request.closeHarnessSignIn).toHaveBeenCalledWith({ sessionId: "s1" });
		await waitFor(() => expect(screen.queryByTestId("harness-sign-in-modal")).toBeNull());
	});

	it("shows a failure with Try again", async () => {
		const user = await openNew();
		mockedApi.request.resetHarnessSignIn.mockResolvedValue(SESSION);
		push({ ...SESSION, phase: "failed", providerId: "anthropic", method: "oauth", error: "Bad code" });
		expect(screen.getByRole("alert").textContent).toContain("Bad code");
		await user.click(screen.getByRole("button", { name: "Try again" }));
		expect(mockedApi.request.resetHarnessSignIn).toHaveBeenCalledWith({ sessionId: "s1" });
	});

	it("names a taken callback port in its own words, not the provider's", async () => {
		await openNew();
		push({ ...SESSION, phase: "failed", providerId: "openai-codex", method: "oauth", error: "Port 1455 is in use", busyPort: 1455 });
		const alert = screen.getByRole("alert");
		expect(alert.textContent).toContain("Port 1455 on this computer is taken");
		expect(alert.textContent).not.toContain("is in use");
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

	it("blurs only the account's label in the title in streamer mode", async () => {
		const user = userEvent.setup();
		mockedApi.request.openHarnessSignIn.mockResolvedValue({ ...SESSION, accountId: "a1", isNew: false });
		renderBlock();
		const row = await screen.findByTestId("harness-account-a1");
		await user.click(within(row).getByRole("button", { name: "Add a sign-in to Personal" }));
		const title = await screen.findByRole("heading", { name: "Add a sign-in to Personal" });
		const masked = title.querySelector(".streamer-private");
		expect(masked?.textContent).toBe("Personal");
	});
});
