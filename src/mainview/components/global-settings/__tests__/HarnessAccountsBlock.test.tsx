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
			getHarnessContextLimits: vi.fn(),
			setHarnessContextLimits: vi.fn(),
			listHarnessModels: vi.fn(),
			listAwsProfiles: vi.fn(),
		},
	},
}));

vi.mock("../../../folder-picker", () => ({ openFilePicker: vi.fn() }));

vi.mock("../../../confirm", () => ({ confirm: vi.fn().mockResolvedValue(true) }));

import { api } from "../../../rpc";
import { confirm } from "../../../confirm";
import { openFilePicker } from "../../../folder-picker";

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
	it("lists accounts with their sign-ins and the default", async () => {
		renderBlock();
		const first = await screen.findByTestId("harness-account-a1");
		expect(within(first).getByText("Personal")).toBeTruthy();
		expect(within(first).getByText("Claude")).toBeTruthy();
		expect(within(first).getByText("Default")).toBeTruthy();
		const second = screen.getByTestId("harness-account-a2");
		expect(second).toHaveTextContent("KeysGemini API key · no email or team known");
	});

	it("shows no automatic name, only the sign-ins, and offers a name of the user's own that can be taken back", async () => {
		const user = userEvent.setup();
		const claude = { provider: "anthropic", type: "oauth" as const, email: "me@acme.test", team: { kind: "team" as const, name: "Acme" } };
		mockedApi.request.listHarnessAccounts.mockResolvedValue({ defaultId: "a1", accounts: [{ id: "a1", label: "ChatGPT", signIns: [claude], createdAt: 1 }, { id: "a2", label: "Work", signIns: [claude], createdAt: 2 }] });
		mockedApi.request.renameHarnessAccount.mockResolvedValue(ACCOUNTS);
		renderBlock();
		const automatic = await screen.findByTestId("harness-account-a1");
		expect(automatic).not.toHaveTextContent("ChatGPT");
		expect([...automatic.querySelectorAll(".streamer-private")].map((part) => part.textContent)).toEqual(["me@acme.test", "Acme (team)"]);
		await user.click(within(automatic).getByTitle("Name this account"));
		expect(within(automatic).getByRole("textbox")).toHaveValue("");
		await user.keyboard("{Enter}");
		expect(mockedApi.request.renameHarnessAccount).not.toHaveBeenCalled();
		const typed = screen.getByTestId("harness-account-a2");
		await user.click(within(typed).getByRole("button", { name: /^Rename/ }));
		await user.clear(within(typed).getByRole("textbox"));
		await user.keyboard("{Enter}");
		expect(mockedApi.request.renameHarnessAccount).toHaveBeenCalledWith({ accountId: "a2", label: "" });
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
		await user.click(await screen.findByRole("button", { name: "Sign out of Gemini API key" }));
		await waitFor(() => expect(mockedApi.request.signOutHarnessProvider).toHaveBeenCalledWith({ accountId: "a2", providerId: "google" }));
		expect(vi.mocked(confirm).mock.calls[0][0]).toMatchObject({ danger: true });
	});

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

	it("offers subscription sign-ins and an API key choice from the runtime's providers", async () => {
		await openNew();
		expect(mockedApi.request.openHarnessSignIn).toHaveBeenCalledWith({ accountId: null });
		expect(screen.getByText("Add a dev3 Agent account")).toBeTruthy();
		expect(screen.getByRole("button", { name: /Sign in with Claude/ })).toBeTruthy();
		expect(screen.getByRole("button", { name: /Sign in with ChatGPT \(Codex\)/ })).toBeTruthy();
		// The two ChatGPT sign-ins name the same plan: dev3's own line says which route each takes (review 2705 N4).
		expect(screen.getByTestId("harness-sign-in-oauth-openai-codex")).toHaveTextContent("Your ChatGPT plan, through the Codex backend");
		expect(screen.getByTestId("harness-sign-in-oauth-openai")).toHaveTextContent(/^Sign in with ChatGPT \(OpenAI\)Your ChatGPT plan, through the OpenAI API$/);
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

	it("draws every way to sign in as an action with an icon and an arrow, and never cuts its description", async () => {
		await openNew();
		const choices = ["anthropic", "openai-codex", "openai"].map((id) => screen.getByTestId(`harness-sign-in-oauth-${id}`));
		for (const choice of choices) {
			expect(choice).toHaveClass("raised-action", "sign-in-choice");
			expect(choice.querySelector("[data-provider-mark]")).not.toBeNull();
			expect(choice.querySelector('[data-harness-icon="arrow-right"]')).not.toBeNull();
			expect(choice.querySelector(".truncate")).toBeNull();
		}
		// The API key provider stays a form control.
		expect(screen.getByTestId("harness-sign-in-key-provider")).not.toHaveClass("raised-action");
		push({
			...SESSION,
			phase: "running",
			providerId: "anthropic",
			method: "oauth",
			prompt: { id: "p4", type: "select", message: "Method?", options: [{ id: "browser", label: "Browser login" }, { id: "copy_code", label: "Copy code login" }, { id: "unknown", label: "Another way", description: "Its own line" }] },
		});
		const icon = (name: RegExp) => screen.getByRole("button", { name }).querySelector(".sign-in-choice-mark [data-harness-icon]")?.getAttribute("data-harness-icon");
		expect(icon(/^Browser login$/)).toBe("globe");
		expect(icon(/^Copy code login$/)).toBe("clipboard");
		expect(icon(/^Another way/)).toBe("key-round");
		expect(screen.getByRole("button", { name: /^Browser login$/ })).toHaveFocus();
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
		await user.click(within(row).getByRole("button", { name: "Add a sign-in to Claude · no email or team known · “Personal”" }));
		const title = await screen.findByRole("heading", { name: "Add a sign-in to Claude · no email or team known · “Personal”" });
		const masked = title.querySelector(".streamer-private");
		expect(masked?.textContent).toBe("“Personal”");
	});

	const AWS_PROMPT: HarnessSignInState = {
		...SESSION,
		phase: "running",
		providerId: "amazon-bedrock",
		method: "api_key",
		prompt: { id: "p3", type: "text", message: "Enter AWS profile name", kind: "aws-profile" },
	};

	it("offers Bedrock's AWS profiles as a searchable list, typed into from the closed field, with the profile's region", async () => {
		const user = await openNew();
		push(AWS_PROMPT);
		expect(await screen.findByTestId("harness-sign-in-aws-profile")).toBeTruthy();
		expect(screen.queryByLabelText("Enter AWS profile name")).toBeNull();
		expect(mockedApi.request.listAwsProfiles).toHaveBeenCalledWith({ configFile: null });
		const submit = screen.getByTestId("harness-aws-submit") as HTMLButtonElement;
		expect(submit.disabled).toBe(true);
		const trigger = await screen.findByRole("button", { name: "AWS profile" });
		trigger.focus();
		await user.keyboard("o");
		const search = screen.getByRole("combobox", { name: "AWS profile" }) as HTMLInputElement;
		expect(search.value).toBe("o");
		expect(screen.getByRole("option", { name: /og/ })).toBeTruthy();
		expect(screen.queryByRole("option", { name: /^default/ })).toBeNull();
		await user.click(screen.getByRole("option", { name: /og/ }));
		expect((screen.getByLabelText("Region") as HTMLInputElement).value).toBe("us-west-2");
		await user.click(submit);
		expect(mockedApi.request.answerHarnessSignIn).toHaveBeenCalledWith({ sessionId: "s1", promptId: "p3", value: "og", env: { AWS_REGION: "us-west-2" } });
	});

	it("takes a typed profile name that is not listed", async () => {
		const user = await openNew();
		push(AWS_PROMPT);
		const trigger = await screen.findByRole("button", { name: "AWS profile" });
		await user.click(trigger);
		await user.type(screen.getByRole("combobox", { name: "AWS profile" }), "not-listed{Enter}");
		await user.clear(screen.getByLabelText("Region"));
		await user.click(screen.getByTestId("harness-aws-submit"));
		expect(mockedApi.request.answerHarnessSignIn).toHaveBeenCalledWith({ sessionId: "s1", promptId: "p3", value: "not-listed", env: {} });
	});

	it("reads profiles from a chosen file, stores that file with the sign-in, and goes back to the default files", async () => {
		const user = await openNew();
		vi.mocked(openFilePicker).mockResolvedValue("/fake/custom/config");
		push(AWS_PROMPT);
		await user.click(await screen.findByRole("button", { name: "AWS profile" }));
		await user.click(screen.getByRole("option", { name: /og/ }));
		await user.click(screen.getByTestId("harness-aws-choose-file"));
		await waitFor(() => expect(mockedApi.request.listAwsProfiles).toHaveBeenCalledWith({ configFile: "/fake/custom/config" }));
		// A profile the default files named is not one the chosen file names.
		await waitFor(() => expect(screen.getByRole("button", { name: "AWS profile" })).toHaveTextContent("Choose a profile"));
		expect((screen.getByLabelText("Region") as HTMLInputElement).value).toBe("");
		expect(await screen.findByText("/fake/custom/config")).toHaveClass("streamer-private");
		await user.click(await screen.findByRole("button", { name: "AWS profile" }));
		await user.click(screen.getByRole("option", { name: /custom-one/ }));
		await user.click(screen.getByTestId("harness-aws-submit"));
		expect(mockedApi.request.answerHarnessSignIn).toHaveBeenCalledWith({
			sessionId: "s1",
			promptId: "p3",
			value: "custom-one",
			env: { AWS_REGION: "ap-southeast-2", AWS_CONFIG_FILE: "/fake/custom/config" },
		});
		await user.click(screen.getByTestId("harness-aws-use-default"));
		await waitFor(() => expect(mockedApi.request.listAwsProfiles).toHaveBeenLastCalledWith({ configFile: null }));
		expect(screen.getByTestId("harness-aws-profile-source")).toHaveTextContent("Profiles from ~/.aws/config and ~/.aws/credentials.");
	});

	it("shows a file it cannot read as an error, and the field still takes a typed name", async () => {
		await openNew();
		mockedApi.request.listAwsProfiles.mockResolvedValue({ profiles: [], source: { kind: "default" }, error: "Could not read ~/.aws/config" });
		push(AWS_PROMPT);
		expect(await screen.findByRole("alert")).toHaveTextContent("Could not read ~/.aws/config");
		expect(screen.getByRole("button", { name: "AWS profile" })).toBeTruthy();
	});

});

describe("context limits (H10c)", () => {
	const openLimits = async (user: ReturnType<typeof userEvent.setup>, id = "a1") => {
		await user.click(await screen.findByTestId(`context-limits-toggle-${id}`));
		return screen.findByTestId(`context-limits-${id}`);
	};

	it("opens from the account row without making it the default, and saves a clamped value with a note", async () => {
		const user = userEvent.setup();
		renderBlock();
		const toggle = await screen.findByTestId("context-limits-toggle-a2");
		expect(toggle).toHaveTextContent("Context limits");
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		const panel = await openLimits(user, "a2");
		expect(toggle).toHaveAttribute("aria-expanded", "true");
		expect(mockedApi.request.setDefaultHarnessAccount).not.toHaveBeenCalled();
		// The panel sits beside the radio, not inside it.
		expect(screen.getByTestId("harness-account-a2").contains(panel)).toBe(false);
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

	it("puts the stored value back on Escape and saves nothing", async () => {
		const user = userEvent.setup();
		renderBlock();
		const panel = await openLimits(user);
		const compact = within(panel).getByLabelText("Compact at");
		await user.clear(compact);
		await user.type(compact, "70{Escape}");
		expect(compact).toHaveValue(95);
		expect(mockedApi.request.setHarnessContextLimits).not.toHaveBeenCalled();
	});

	it("adds a model override from the account's models, starting from the account's values, and removes it", async () => {
		const user = userEvent.setup();
		renderBlock();
		const panel = await openLimits(user);
		await user.click(within(panel).getByRole("button", { name: "Add model override" }));
		await user.click(await screen.findByRole("option", { name: "anthropic/claude-x" }));
		await waitFor(() => expect(mockedApi.request.setHarnessContextLimits).toHaveBeenLastCalledWith({ accountId: "a1", setting: { models: { "anthropic/claude-x": { soft: 0.8, hard: 0.95 } } } }));
		await user.click(await within(panel).findByRole("button", { name: "Remove the override for anthropic/claude-x" }));
		await waitFor(() => expect(mockedApi.request.setHarnessContextLimits).toHaveBeenLastCalledWith({ accountId: "a1", setting: { models: {} } }));
	});

	it("adds a model the account does not list when typed as provider/id, and says so when it is not", async () => {
		const user = userEvent.setup();
		renderBlock();
		const panel = await openLimits(user);
		await user.click(within(panel).getByRole("button", { name: "Add model override" }));
		await user.type(await screen.findByRole("combobox"), "no-slash");
		await user.click(screen.getByRole("option", { name: "Add “no-slash”" }));
		expect(within(panel).getByTestId("context-limits-add-note")).toHaveTextContent("Type the model as provider/id");
		expect(mockedApi.request.setHarnessContextLimits).not.toHaveBeenCalled();
		await user.click(within(panel).getByRole("button", { name: "Add model override" }));
		await user.type(await screen.findByRole("combobox"), "local/my-model");
		await user.click(screen.getByRole("option", { name: "Add “local/my-model”" }));
		await waitFor(() => expect(mockedApi.request.setHarnessContextLimits).toHaveBeenLastCalledWith({ accountId: "a1", setting: { models: { "local/my-model": { soft: 0.8, hard: 0.95 } } } }));
		expect(within(panel).getByTestId("context-limits-add-note")).toBeEmptyDOMElement();
	});

	it("says when the account's own pi settings set reserveTokens, and locks Compact at", async () => {
		mockedApi.request.getHarnessContextLimits.mockResolvedValue({ setting: {}, piReserve: { global: 4096, models: {} } });
		const user = userEvent.setup();
		renderBlock();
		const panel = await openLimits(user);
		expect(within(panel).getByTestId("context-limits-pi-global")).toHaveTextContent("reserveTokens (4,096 tokens), which replaces Compact at");
		expect(within(panel).getByLabelText("Compact at")).toBeDisabled();
		expect(within(panel).getByLabelText("Warn the agent at")).not.toBeDisabled();
	});

	it("shows where pi really compacts on a window too small for the stated limits", async () => {
		mockedApi.request.listHarnessModels.mockResolvedValue([
			{ provider: "small", id: "m", name: "Small", contextWindow: 64_000 },
			{ provider: "big", id: "m", name: "Big", contextWindow: 1_000_000 },
			{ provider: "mid", id: "m", name: "Mid", contextWindow: 128_000 },
			{ provider: "wide", id: "m", name: "Wide", contextWindow: 200_000 },
		]);
		mockedApi.request.getHarnessContextLimits.mockResolvedValue({ setting: { models: { "mid/m": { soft: 0.6, hard: 0.95 }, "wide/m": { soft: 0.7, hard: 0.85 } } }, piReserve: { global: null, models: {} } });
		const user = userEvent.setup();
		renderBlock();
		const panel = await openLimits(user);
		expect(await within(panel).findByTestId("context-limits-effective")).toHaveTextContent("Smaller windows compact earlier, to leave room for the reply: small/m (75%).");
		expect(within(panel).getByTestId("context-limits-tokens-mid/m")).toHaveTextContent("On its 128k-token window pi compacts earlier, at 87% = 112k, and warns at 60% = 77k, to leave room for the reply.");
		// Where the window fits the limits, the row still says what its percents are in tokens.
		expect(within(panel).getByTestId("context-limits-tokens-wide/m")).toHaveTextContent("Warns at 70% = 140k and compacts at 85% = 170k of its 200k-token window.");
		expect(within(panel).getByLabelText("wide/m: Compact at")).toHaveAccessibleDescription(/170k of its 200k-token window/);
	});

	it("lists where the 95 % default really compacts on each window under 328k, after pi's 16,384-token reserve", async () => {
		mockedApi.request.listHarnessModels.mockResolvedValue([
			{ provider: "openai", id: "gpt-5", name: "GPT-5", contextWindow: 272_000 },
			{ provider: "anthropic", id: "claude-x", name: "Claude X", contextWindow: 200_000 },
			{ provider: "local", id: "m", name: "Local", contextWindow: 128_000 },
			{ provider: "wide", id: "m", name: "Wide", contextWindow: 400_000 },
			{ provider: "openai", id: "gpt-4.1", name: "GPT-4.1", contextWindow: 1_047_576 },
		]);
		const user = userEvent.setup();
		renderBlock();
		const panel = await openLimits(user);
		expect(await within(panel).findByTestId("context-limits-effective")).toHaveTextContent(
			"Smaller windows compact earlier, to leave room for the reply: openai/gpt-5 (94%), anthropic/claude-x (92%), local/m (87%).",
		);
		// An override's row turns the same point into tokens: 255.6k of 272k, not 258.4k.
		await user.click(within(panel).getByRole("button", { name: "Add model override" }));
		await user.click(await screen.findByRole("option", { name: "openai/gpt-5" }));
		await waitFor(() => expect(mockedApi.request.setHarnessContextLimits).toHaveBeenLastCalledWith({ accountId: "a1", setting: { models: { "openai/gpt-5": { soft: 0.8, hard: 0.95 } } } }));
		expect(await within(panel).findByTestId("context-limits-tokens-openai/gpt-5")).toHaveTextContent(/pi compacts earlier, at 94% = 25[56]\.?\d?k, and warns at 80% = 21[78]\.?\d?k/);
	});

	it("gives a GPT Astra model on a 1.05M window a row on its built-in token limits, with no Remove, until an override replaces it", async () => {
		mockedApi.request.listHarnessModels.mockResolvedValue([
			{ provider: "vercel", id: "openai/gpt-astra", name: "Astra", contextWindow: 1_050_000 },
			{ provider: "openai", id: "gpt-astra", name: "Astra", contextWindow: 272_000 },
			{ provider: "small", id: "m", name: "Small", contextWindow: 64_000 },
		]);
		mockedApi.request.getHarnessContextLimits.mockResolvedValue({ setting: { soft: 0.5, hard: 0.95 }, piReserve: { global: null, models: {} } });
		const user = userEvent.setup();
		renderBlock();
		const panel = await openLimits(user);
		const wide = await within(panel).findByTestId("context-limits-model-vercel/openai/gpt-astra");
		expect(within(wide).getByTestId("context-limits-family-vercel/openai/gpt-astra")).toHaveTextContent("dev3 default for GPT Astra on windows of 316k tokens or more: warns at 220k and compacts at 300k.");
		// The account's 50 / 95 do not apply: 220k and 300k of a 1.05M window.
		expect(within(wide).getByLabelText("vercel/openai/gpt-astra: Warn the agent at")).toHaveValue(21);
		expect(within(wide).getByTestId("context-limits-tokens-vercel/openai/gpt-astra")).toHaveTextContent("Warns at 21% = 220k and compacts at 29% = 300k of its 1.05M-token window.");
		expect(within(wide).queryByRole("button", { name: /Remove the override/ })).toBeNull();
		// On 272k there is no family default (review 2697 N2): no row, it runs on the account's values and can get an override.
		expect(within(panel).queryByTestId("context-limits-model-openai/gpt-astra")).toBeNull();
		const effective = within(panel).getByTestId("context-limits-effective");
		expect(effective).toHaveTextContent("small/m");
		expect(effective).toHaveTextContent("openai/gpt-astra");
		expect(effective).not.toHaveTextContent("vercel/");
		await user.click(within(panel).getByRole("button", { name: "Add model override" }));
		expect(await screen.findByRole("option", { name: "small/m" })).toBeInTheDocument();
		expect(screen.queryByRole("option", { name: "vercel/openai/gpt-astra" })).toBeNull();
		await user.keyboard("{Escape}");
		// Editing one value stores an override; the other keeps its exact 300k, and no note claims it moved (review 2697 W1).
		const warn = within(wide).getByLabelText("vercel/openai/gpt-astra: Warn the agent at");
		await user.clear(warn);
		await user.type(warn, "22{Enter}");
		await waitFor(() =>
			expect(mockedApi.request.setHarnessContextLimits).toHaveBeenCalledWith({ accountId: "a1", setting: { soft: 0.5, hard: 0.95, models: { "vercel/openai/gpt-astra": { soft: 0.22, hard: 300_000 / 1_050_000 } } } }),
		);
		expect(within(wide).queryByText(/moved to/)).toBeNull();
		// The saved override resolves exactly: still 300k, not 29 % = 304.5k (review 2697 round-3 W1).
		await waitFor(() => expect(within(wide).getByTestId("context-limits-tokens-vercel/openai/gpt-astra")).toHaveTextContent("Warns at 22% = 231k and compacts at 29% = 300k of its 1.05M-token window."));
		expect(within(wide).getByRole("button", { name: "Remove the override for vercel/openai/gpt-astra" })).toBeInTheDocument();
		// The 272k one's override starts from the account's values, not from 220k / 300k.
		await user.click(within(panel).getByRole("button", { name: "Add model override" }));
		await user.click(await screen.findByRole("option", { name: "openai/gpt-astra" }));
		await waitFor(() =>
			expect(mockedApi.request.setHarnessContextLimits).toHaveBeenLastCalledWith({
				accountId: "a1",
				setting: { soft: 0.5, hard: 0.95, models: { "vercel/openai/gpt-astra": { soft: 0.22, hard: 300_000 / 1_050_000 }, "openai/gpt-astra": { soft: 0.5, hard: 0.95 } } },
			}),
		);
	});

	it("moves the other GPT Astra value only when the 5-point gap forces it, and says so then", async () => {
		mockedApi.request.listHarnessModels.mockResolvedValue([{ provider: "vercel", id: "openai/gpt-astra", name: "Astra", contextWindow: 1_050_000 }]);
		const user = userEvent.setup();
		renderBlock();
		const panel = await openLimits(user);
		const warn = await within(panel).findByLabelText("vercel/openai/gpt-astra: Warn the agent at");
		await user.clear(warn);
		await user.type(warn, "29{Enter}");
		await waitFor(() => expect(mockedApi.request.setHarnessContextLimits).toHaveBeenCalledWith({ accountId: "a1", setting: { models: { "vercel/openai/gpt-astra": { soft: 0.29, hard: 0.34 } } } }));
		expect(within(panel).getByText(/Compact at moved to 34%/)).toBeInTheDocument();
	});

	it("gives GPT-6.3 Astra on a ChatGPT sign-in its own token limits, and the same id elsewhere the family's", async () => {
		mockedApi.request.listHarnessModels.mockResolvedValue([
			{ provider: "openai", id: "gpt-6.3-astra", name: "Astra", contextWindow: 600_000, chatgptAstra: true },
			{ provider: "vercel", id: "gpt-6.3-astra", name: "Astra", contextWindow: 1_050_000 },
		]);
		const user = userEvent.setup();
		renderBlock();
		const panel = await openLimits(user);
		const row = await within(panel).findByTestId("context-limits-model-openai/gpt-6.3-astra");
		expect(within(row).getByTestId("context-limits-family-openai/gpt-6.3-astra")).toHaveTextContent("starts cleanup at 350k, cleans down to 160k and compacts at 400k");
		expect(within(row).getByTestId("context-limits-tokens-openai/gpt-6.3-astra")).toHaveTextContent("Warns at 58% = 350k and compacts at 67% = 400k of its 600k-token window.");
		expect(within(panel).getByTestId("context-limits-family-vercel/gpt-6.3-astra")).toHaveTextContent("warns at 220k and compacts at 300k");
	});

	it("names Claude's token defaults once for all its 1M models, until the account's own percents replace them, and Reset brings them back", async () => {
		mockedApi.request.listHarnessModels.mockResolvedValue([
			{ provider: "anthropic", id: "claude-opus-5-6", name: "Opus", contextWindow: 1_000_000 },
			{ provider: "anthropic", id: "claude-sonnet-5-5", name: "Sonnet", contextWindow: 1_000_000 },
			{ provider: "anthropic", id: "claude-haiku-4-5", name: "Haiku", contextWindow: 200_000 },
		]);
		// The same numbers as the percent defaults, but the user's: they act, so there must be a way back.
		mockedApi.request.getHarnessContextLimits.mockResolvedValue({ setting: { soft: 0.8, hard: 0.95 }, piReserve: { global: null, models: {} } });
		mockedApi.request.setHarnessContextLimits.mockResolvedValue({ setting: {}, piReserve: { global: null, models: {} } });
		const user = userEvent.setup();
		renderBlock();
		const panel = await openLimits(user);
		await within(panel).findByTestId("context-limits-effective");
		expect(within(panel).queryByTestId("context-limits-account-family")).toBeNull();
		await user.click(within(panel).getByRole("button", { name: "Reset to defaults" }));
		expect(mockedApi.request.setHarnessContextLimits).toHaveBeenCalledWith({ accountId: "a1", setting: {} });
		expect(await within(panel).findByTestId("context-limits-account-family")).toHaveTextContent("dev3 default for Claude on windows of 1.0M tokens or more: starts cleanup at 550k, cleans down to 100k and compacts at 600k.");
		expect(within(panel).queryAllByTestId(/^context-limits-model-/)).toHaveLength(0);
		await user.click(within(panel).getByRole("button", { name: "Add model override" }));
		await user.click(await screen.findByRole("option", { name: "anthropic/claude-opus-5-6" }));
		expect(mockedApi.request.setHarnessContextLimits).toHaveBeenLastCalledWith({ accountId: "a1", setting: { models: { "anthropic/claude-opus-5-6": { soft: 0.55, hard: 0.6 } } } });
	});

	it("treats a GPT Astra model listed without a window as any other model, and seeds a typed Astra override from its family values", async () => {
		mockedApi.request.listHarnessModels.mockResolvedValue([
			{ provider: "openai", id: "gpt-astra", name: "Astra", contextWindow: 0 },
			{ provider: "vercel", id: "openai/gpt-astra", name: "Astra", contextWindow: 1_050_000 },
		]);
		mockedApi.request.getHarnessContextLimits.mockResolvedValue({ setting: { soft: 0.5, hard: 0.6 }, piReserve: { global: null, models: {} } });
		const user = userEvent.setup();
		renderBlock();
		const panel = await openLimits(user);
		await within(panel).findByTestId("context-limits-model-vercel/openai/gpt-astra");
		// No window, no token conversion: no family row, and its override starts from the account's values.
		expect(within(panel).queryByTestId("context-limits-model-openai/gpt-astra")).toBeNull();
		await user.click(within(panel).getByRole("button", { name: "Add model override" }));
		await user.click(await screen.findByRole("option", { name: "openai/gpt-astra" }));
		await waitFor(() => expect(mockedApi.request.setHarnessContextLimits).toHaveBeenLastCalledWith({ accountId: "a1", setting: { soft: 0.5, hard: 0.6, models: { "openai/gpt-astra": { soft: 0.5, hard: 0.6 } } } }));
		// A typed key for a model with a window starts from the family's exact values.
		await user.click(within(panel).getByRole("button", { name: "Add model override" }));
		await user.keyboard("vercel/openai/gpt-astra");
		await user.click(await screen.findByRole("option", { name: "Add “vercel/openai/gpt-astra”" }));
		await waitFor(() =>
			expect(mockedApi.request.setHarnessContextLimits).toHaveBeenLastCalledWith({
				accountId: "a1",
				setting: { soft: 0.5, hard: 0.6, models: { "openai/gpt-astra": { soft: 0.5, hard: 0.6 }, "vercel/openai/gpt-astra": { soft: 220_000 / 1_050_000, hard: 300_000 / 1_050_000 } } },
			}),
		);
	});

	it("shows an overridden GPT Astra model as an ordinary override: the user's values, and Remove", async () => {
		mockedApi.request.listHarnessModels.mockResolvedValue([{ provider: "openai", id: "gpt-astra", name: "Astra", contextWindow: 272_000 }]);
		mockedApi.request.getHarnessContextLimits.mockResolvedValue({ setting: { models: { "openai/gpt-astra": { soft: 0.5, hard: 0.6 } } }, piReserve: { global: null, models: {} } });
		const user = userEvent.setup();
		renderBlock();
		const panel = await openLimits(user);
		const row = await within(panel).findByTestId("context-limits-model-openai/gpt-astra");
		await waitFor(() => expect(within(row).getByTestId("context-limits-tokens-openai/gpt-astra")).toHaveTextContent("Warns at 50% = 136k and compacts at 60% = 163k"));
		expect(within(row).queryByTestId("context-limits-family-openai/gpt-astra")).toBeNull();
		expect(within(row).getByRole("button", { name: "Remove the override for openai/gpt-astra" })).toBeInTheDocument();
		expect(within(panel).getAllByTestId(/^context-limits-model-/)).toHaveLength(1);
	});

	it("leaves the effective point out where pi's own reserveTokens decides it", async () => {
		mockedApi.request.listHarnessModels.mockResolvedValue([{ provider: "small", id: "m", name: "Small", contextWindow: 64_000 }]);
		mockedApi.request.getHarnessContextLimits.mockResolvedValue({ setting: { models: { "small/m": { soft: 0.6, hard: 0.85 } } }, piReserve: { global: null, models: { "small/m": 4096 } } });
		const user = userEvent.setup();
		renderBlock();
		const panel = await openLimits(user);
		await within(panel).findByTestId("context-limits-model-small/m");
		await waitFor(() => expect(mockedApi.request.listHarnessModels).toHaveBeenCalled());
		// pi's own reserve sets the compaction point: 64k − 4,096 is 94 %.
		expect(await within(panel).findByTestId("context-limits-tokens-small/m")).toHaveTextContent("Warns at 60% = 38k; this account's pi settings compact at 94% = 60k of its 64k-token window.");
		expect(within(panel).queryByTestId("context-limits-effective")).toBeNull();
	});

	it("flags a warning that pi's own reserveTokens compacts before (review 2697 N3)", async () => {
		mockedApi.request.listHarnessModels.mockResolvedValue([
			{ provider: "big", id: "m", name: "Big", contextWindow: 200_000 },
			{ provider: "wide", id: "m", name: "Wide", contextWindow: 200_000 },
		]);
		mockedApi.request.getHarnessContextLimits.mockResolvedValue({
			setting: { models: { "big/m": { soft: 0.9, hard: 0.95 }, "wide/m": { soft: 0.7, hard: 0.85 } } },
			piReserve: { global: 10_000, models: { "big/m": 40_000 } },
		});
		const user = userEvent.setup();
		renderBlock();
		const panel = await openLimits(user);
		// The model's own reserve beats the global one, as in pi: 200k − 40k is 80 %, under the 90 % warning.
		expect(await within(panel).findByTestId("context-limits-tokens-big/m")).toHaveTextContent(
			"This account's pi settings compact at 80% = 160k of its 200k-token window, before the warning at 90% = 180k can show. Set Warn below 80%.",
		);
		expect(within(panel).getByTestId("context-limits-tokens-wide/m")).toHaveTextContent("Warns at 70% = 140k; this account's pi settings compact at 95% = 190k of its 200k-token window.");
	});
});
