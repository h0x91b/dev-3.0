import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import type { HarnessAutoPreview } from "../../../shared/harness-usage";
import type { FavoriteAgentConfig, LaunchVariant } from "../../../shared/types";
import { DEV3_AGENT } from "../../../shared/dev3-agent";

const rpc = vi.hoisted(() => ({
	listHarnessAccounts: vi.fn(),
	listHarnessModels: vi.fn(),
	previewHarnessAutoAccount: vi.fn(),
	getAgentRateLimits: vi.fn(),
	openHarnessSignIn: vi.fn(),
	getAgentLiveModels: vi.fn(),
	modelCatalogGet: vi.fn(),
}));
vi.mock("../../rpc", () => ({ api: { request: rpc } }));
vi.mock("../global-settings/HarnessSignInModal", () => ({ default: ({ accountLabel }: { accountLabel: string | null }) => <div data-testid="harness-sign-in">{accountLabel ?? "new"}</div> }));

import { _resetAutoPreviews } from "../../harness/auto-previews";
import { _resetHarnessModels } from "../../harness/model-lists";
import { I18nProvider } from "../../i18n";
import AgentConfigPicker from "../AgentConfigPicker";

const OPUS = { provider: "anthropic", id: "claude-opus-5-6", name: "Claude Opus 5.6", thinkingLevels: ["off", "low", "high"], images: true };
const GPT = { provider: "openai", id: "gpt-6.2", name: "GPT-6.2", thinkingLevels: ["off", "low", "high"] };
const signIn = (provider: string, type: "oauth" | "api_key", email?: string) => ({ provider, type, ...(email ? { email } : {}) });

/** The screenshot's shape: an account named ChatGPT that also pays for Claude, a ChatGPT-only one, two named Claude, an API key. */
const mixed = { id: "mixed", label: "ChatGPT", createdAt: 1, signIns: [signIn("openai", "oauth", "gpt@example.test"), signIn("anthropic", "oauth", "claude@example.test")] };
const codex = { id: "codex", label: "ChatGPT", createdAt: 2, signIns: [signIn("openai-codex", "oauth", "other@example.test")] };
const claude = { id: "claude", label: "Claude", createdAt: 3, signIns: [signIn("anthropic", "oauth", "second@example.test")] };
const billing = { id: "billing", label: "Billing", createdAt: 4, signIns: [signIn("anthropic", "api_key")] };
const models: Record<string, unknown[]> = { mixed: [GPT, OPUS], codex: [{ ...GPT, provider: "openai-codex", isDefault: true }], claude: [OPUS], billing: [OPUS] };

const opusConfig = "dev3-ask-changes|model=anthropic/claude-opus-5-6";
const gptConfig = "dev3-ask-changes|model=openai/gpt-6.2";
const usage = (accountId: string, percent: number, state: "room" | "full" = "room") => ({ accountId, state, windows: [{ id: "five_hour", usedPercent: percent, resetsAt: null, windowMinutes: 300 }], capturedAt: Date.now(), resetsAt: null });
const autoPick: HarnessAutoPreview = { ok: true, accountId: "claude", label: "Claude", basis: "usage", reason: { code: "lowest-short", short: 12, nextShort: 70 } as never, accounts: [usage("mixed", 70), usage("claude", 12)] };

const RESET = 2 * 3_600_000 + 38 * 60_000 + 30_000;
/** What each account's own replies last said, as the limits report carries it. */
const limits = (accountId: string, percent: number, providerId = "anthropic") => ({ source: "claude", accountId, providerId, capturedAt: Date.now(), creditsBalance: null, monthlyCredits: null, planType: null, windows: [{ id: "five_hour", usedPercent: percent, resetsAt: Date.now() + RESET, windowMinutes: 300 }] });
const report = (...dev3Agent: unknown[]) => ({ snapshots: [], generatedAt: Date.now(), dev3Agent });

let variant: LaunchVariant;
function Launch({ start, favorites }: { start: LaunchVariant; favorites?: FavoriteAgentConfig[] }) {
	const [row, setRow] = useState(start);
	variant = row;
	return (
		<I18nProvider>
			<AgentConfigPicker
				idPrefix="row"
				agents={[DEV3_AGENT]}
				agentId={row.agentId}
				configId={row.configId}
				accountId={row.accountId}
				thinkingLevel={row.harnessThinkingLevel}
				onChange={(next) => setRow((prev) => ({ ...prev, ...next }))}
				onAccountChange={(accountId) => setRow((prev) => ({ ...prev, accountId }))}
				onThinkingLevelChange={(harnessThinkingLevel) => setRow((prev) => ({ ...prev, harnessThinkingLevel }))}
				{...(favorites ? { showFavorites: true, favorites, onToggleFavorite: () => {} } : {})}
			/>
		</I18nProvider>
	);
}

function serveAccounts(accounts: unknown[], defaultId = "mixed") {
	rpc.listHarnessAccounts.mockResolvedValue({ accounts, defaultId });
}

beforeEach(() => {
	vi.clearAllMocks();
	_resetHarnessModels();
	_resetAutoPreviews();
	serveAccounts([mixed, codex, claude, billing]);
	rpc.listHarnessModels.mockImplementation(async ({ accountId }: { accountId: string }) => models[accountId]);
	rpc.previewHarnessAutoAccount.mockResolvedValue(autoPick);
	rpc.getAgentRateLimits.mockResolvedValue(report(limits("mixed", 70), limits("claude", 12)));
	rpc.openHarnessSignIn.mockResolvedValue({ sessionId: "s", phase: "choose" });
	rpc.getAgentLiveModels.mockResolvedValue({ status: "unknown" });
	rpc.modelCatalogGet.mockResolvedValue({ providers: [], models: [] });
});

const start = (over: Partial<LaunchVariant> = {}): LaunchVariant => ({ agentId: DEV3_AGENT.id, configId: opusConfig, ...over });
const trigger = () => screen.findByTestId("dev3-account-trigger");
const settled = () => waitFor(() => expect(rpc.listHarnessModels).toHaveBeenCalledTimes(4)).then(() => act(async () => {}));
async function openPanel(user: ReturnType<typeof userEvent.setup>) {
	await user.click(await trigger());
	return screen.findByTestId("dev3-account-panel");
}

describe("Dev3AccountField", () => {
	it("lists only the picked account's models, and moves the launch to that account and its own model key", async () => {
		const user = userEvent.setup();
		render(<Launch start={start({ accountId: "claude", harnessThinkingLevel: "high" })} />);
		await settled();
		await user.click(screen.getByLabelText("Model"));
		expect(screen.queryByRole("option", { name: /GPT-6\.2/ })).toBeNull();
		await user.keyboard("{Escape}");
		await user.click(within(await openPanel(user)).getByText("other@example.test", { exact: false }));
		expect(variant).toEqual({ agentId: DEV3_AGENT.id, configId: "dev3-ask-changes|model=openai-codex/gpt-6.2", accountId: "codex", harnessThinkingLevel: "high" });
		expect(screen.queryByTestId("dev3-account-problem")).toBeNull();
	});

	it("opens the picked account's models on the one it will run, so Enter keeps it", async () => {
		const user = userEvent.setup();
		rpc.listHarnessModels.mockImplementation(async ({ accountId }: { accountId: string }) => accountId === "codex" ? [{ provider: "openai-codex", id: "gpt-7", name: "GPT-7" }, ...models.codex] : models[accountId]);
		render(<Launch start={start({ accountId: "claude" })} />);
		await settled();
		// An earlier search leaves its text behind.
		await user.click(screen.getByLabelText("Model"));
		await user.keyboard("opus{Enter}");
		await user.click(within(await openPanel(user)).getByText("other@example.test", { exact: false }));
		expect(await screen.findByRole("option", { selected: true })).toHaveTextContent("GPT-6.2");
		await user.keyboard("{Enter}");
		expect(variant).toMatchObject({ accountId: "codex", configId: "dev3-ask-changes|model=openai-codex/gpt-6.2" });
	});

	it("under All accounts asks which account only when several can run the model, and changes nothing until then", async () => {
		const user = userEvent.setup();
		render(<Launch start={start({ accountId: "claude" })} />);
		await settled();
		const browseAll = async () => user.click(within(await openPanel(user)).getByTestId("dev3-account-row-all"));
		await browseAll();
		await screen.findByRole("option", { name: /GPT-6\.2/ });
		// Still held down when the question opens, Enter must not answer it.
		await user.keyboard("gpt{Enter>4/}");
		expect(await screen.findByRole("dialog", { name: /Choose an account for GPT-6\.2/ })).toBeInTheDocument();
		// Nor reach the dialog behind it, whose Enter launches.
		const launches = vi.fn();
		const onKey = (event: KeyboardEvent) => void (event.key === "Enter" && !event.defaultPrevented && launches());
		document.addEventListener("keydown", onKey);
		await user.keyboard("{Enter}");
		document.removeEventListener("keydown", onKey);
		expect(launches).not.toHaveBeenCalled();
		await user.keyboard("{Escape}");
		expect(variant).toEqual(start({ accountId: "claude", harnessThinkingLevel: null }));
		await browseAll();
		await user.click(await screen.findByRole("option", { name: /GPT-6\.2/ }));
		await user.click(within(await screen.findByTestId("dev3-account-panel")).getByText("other@example.test", { exact: false }));
		expect(variant).toMatchObject({ accountId: "codex", configId: "dev3-ask-changes|model=openai-codex/gpt-6.2" });
	});

	it("keeps its question in step with the accounts: a late one joins, a removed one leaves", async () => {
		const user = userEvent.setup();
		const key = { id: "key", label: "Key", createdAt: 5, signIns: [signIn("openai", "api_key")] };
		serveAccounts([claude, key, codex], "claude");
		let answer = (_: unknown[]) => {};
		rpc.listHarnessModels.mockImplementation(({ accountId }: { accountId: string }) => accountId === "codex" ? new Promise((resolve) => { answer = resolve; }) : Promise.resolve(accountId === "key" ? [GPT] : [OPUS]));
		render(<Launch start={start({ accountId: "claude" })} />);
		await waitFor(() => expect(rpc.listHarnessModels).toHaveBeenCalledTimes(3));
		await user.click(within(await openPanel(user)).getByTestId("dev3-account-row-all"));
		await user.click(await screen.findByRole("option", { name: /GPT-6\.2/ }));
		expect(await screen.findAllByTestId("dev3-account-row")).toHaveLength(1);
		await act(async () => answer(models.codex));
		expect(screen.getAllByTestId("dev3-account-row")).toHaveLength(2);
		serveAccounts([claude, codex], "claude");
		rpc.listHarnessModels.mockImplementation(async ({ accountId }: { accountId: string }) => models[accountId]);
		await act(async () => void window.dispatchEvent(new CustomEvent("rpc:harnessAccountsChanged")));
		await waitFor(() => expect(screen.getAllByTestId("dev3-account-row")).toHaveLength(1));
		await user.click(screen.getByTestId("dev3-account-row"));
		expect(variant).toMatchObject({ accountId: "codex", configId: "dev3-ask-changes|model=openai-codex/gpt-6.2" });
	});

	it("never moves to the account's API key when the subscription that was clicked lists nothing", async () => {
		const user = userEvent.setup();
		serveAccounts([{ id: "both", label: "Both", createdAt: 5, signIns: [signIn("openai", "api_key"), signIn("anthropic", "oauth", "sub@example.test")] }], "both");
		rpc.listHarnessModels.mockResolvedValue([{ ...GPT, isDefault: true }]);
		render(<Launch start={start({ accountId: "both" })} />);
		await waitFor(() => expect(rpc.listHarnessModels).toHaveBeenCalled());
		await user.click(within(await openPanel(user)).getByText("sub@example.test", { exact: false }));
		await act(async () => {});
		expect(variant).toMatchObject({ accountId: "both", configId: opusConfig });
	});

	it("names every sign-in while nothing says which one the account's default pays with", async () => {
		serveAccounts([mixed], "mixed");
		rpc.listHarnessModels.mockRejectedValue(new Error("offline"));
		render(<Launch start={start({ accountId: "mixed", configId: "dev3-ask-changes" })} />);
		await waitFor(() => expect(rpc.listHarnessModels).toHaveBeenCalled());
		await act(async () => {});
		expect(await screen.findByTestId("dev3-account-name")).toHaveTextContent(/gpt@example\.test.*claude@example\.test/);
	});

	it("asks before the one other account takes over the launch's model while its own list could not be read", async () => {
		const user = userEvent.setup();
		serveAccounts([claude, billing], "claude");
		rpc.listHarnessModels.mockImplementation(async ({ accountId }: { accountId: string }) => {
			if (accountId === "claude") throw new Error("offline");
			return [OPUS];
		});
		render(<Launch start={start({ accountId: "claude" })} />);
		await waitFor(() => expect(rpc.listHarnessModels).toHaveBeenCalledTimes(2));
		await user.click(within(await openPanel(user)).getByTestId("dev3-account-row-all"));
		await user.click(await screen.findByRole("option", { name: /Opus/ }));
		expect(variant.accountId).toBe("claude");
		expect(await screen.findByRole("dialog", { name: /Choose an account for/ })).toBeInTheDocument();
	});

	it("asks the same when the other account has the Bedrock model in another region", async () => {
		const user = userEvent.setup();
		const aws = (id: string, createdAt: number) => ({ id, label: id, createdAt, signIns: [signIn("amazon-bedrock", "api_key")] });
		serveAccounts([aws("one", 5), aws("two", 6)], "one");
		rpc.listHarnessModels.mockImplementation(async ({ accountId }: { accountId: string }) => {
			if (accountId === "one") throw new Error("offline");
			return [{ ...OPUS, provider: "amazon-bedrock", id: "eu.anthropic.claude-opus-5-6" }];
		});
		render(<Launch start={start({ accountId: "one", configId: "dev3-ask-changes|model=amazon-bedrock/us.anthropic.claude-opus-5-6" })} />);
		await waitFor(() => expect(rpc.listHarnessModels).toHaveBeenCalledTimes(2));
		await user.click(within(await openPanel(user)).getByTestId("dev3-account-row-all"));
		await user.click(await screen.findByRole("option", { name: /^Claude Opus 5\.6/ }));
		expect(variant.accountId).toBe("one");
	});

	it("keeps the model when Auto is picked again before the account that runs it answered", async () => {
		const user = userEvent.setup();
		serveAccounts([codex, { ...codex, id: "codex-2" }, claude], "claude");
		rpc.listHarnessModels.mockImplementation(({ accountId }: { accountId: string }) => accountId === "claude" ? new Promise(() => {}) : Promise.resolve(models.codex));
		render(<Launch start={start({ accountId: "auto" })} />);
		await waitFor(() => expect(rpc.listHarnessModels).toHaveBeenCalledTimes(3));
		await user.click(within(await openPanel(user)).getByTestId("dev3-account-row-auto"));
		expect(variant).toMatchObject({ accountId: "auto", configId: opusConfig });
	});

	it.each([
		["failed to load", () => Promise.reject(new Error("offline"))],
		["could not be confirmed", () => Promise.resolve([{ ...OPUS, unconfirmed: true }])],
	])("keeps the model when Auto is picked again after the list of the account that runs it %s", async (_, answer) => {
		const user = userEvent.setup();
		serveAccounts([codex, { ...codex, id: "codex-2" }, claude], "claude");
		rpc.listHarnessModels.mockImplementation(({ accountId }: { accountId: string }) => accountId === "claude" ? answer() : Promise.resolve(models.codex));
		render(<Launch start={start({ accountId: "auto" })} />);
		await waitFor(() => expect(rpc.listHarnessModels).toHaveBeenCalledTimes(3));
		await act(async () => {});
		await user.click(within(await openPanel(user)).getByTestId("dev3-account-row-auto"));
		expect(variant).toMatchObject({ accountId: "auto", configId: opusConfig });
	});

	it("keeps the model when Auto is picked again while nobody is signed in", async () => {
		const user = userEvent.setup();
		serveAccounts([{ ...claude, signIns: [] }], "claude");
		render(<Launch start={start({ accountId: "auto" })} />);
		await user.click(within(await openPanel(user)).getByTestId("dev3-account-row-auto"));
		expect(variant).toMatchObject({ accountId: "auto", configId: opusConfig });
	});

	it("moves a model kept under Auto from the API key's provider to the subscriptions' once their lists answer", async () => {
		const user = userEvent.setup();
		const key = { id: "key", label: "Key", createdAt: 5, signIns: [signIn("openai", "api_key")] };
		serveAccounts([key, claude, { ...claude, id: "claude-2" }, codex, { ...codex, id: "codex-2" }], "key");
		const answers: (() => void)[] = [];
		rpc.listHarnessModels.mockImplementation(({ accountId }: { accountId: string }) => accountId.startsWith("codex") ? new Promise((resolve) => { answers.push(() => resolve(models.codex)); }) : Promise.resolve(accountId === "key" ? [GPT] : [OPUS]));
		render(<Launch start={start({ accountId: "key", configId: gptConfig })} />);
		await waitFor(() => expect(answers).toHaveLength(2));
		await user.click(within(await openPanel(user)).getByTestId("dev3-account-row-auto"));
		expect(variant).toMatchObject({ accountId: "auto", configId: gptConfig });
		await act(async () => answers.forEach((answer) => answer()));
		expect(variant).toMatchObject({ accountId: "auto", configId: "dev3-ask-changes|model=openai-codex/gpt-6.2" });
	});

	it("never moves Auto to another provider's key while the lists of the stored one could not be read", async () => {
		const user = userEvent.setup();
		const codexConfig = "dev3-ask-changes|model=openai-codex/gpt-6.2";
		serveAccounts([mixed, { ...mixed, id: "mixed-2" }, codex, { ...codex, id: "codex-2" }], "mixed");
		rpc.listHarnessModels.mockImplementation(async ({ accountId }: { accountId: string }) => {
			if (accountId.startsWith("codex")) throw new Error("offline");
			return models.mixed;
		});
		render(<Launch start={start({ accountId: "auto", configId: codexConfig })} />);
		await settled();
		expect(variant.configId).toBe(codexConfig);
		await user.click(within(await openPanel(user)).getByTestId("dev3-account-row-auto"));
		await act(async () => {});
		expect(variant).toMatchObject({ accountId: "auto", configId: codexConfig });
	});

	it("asks which account when each has the Bedrock model in another region", async () => {
		const user = userEvent.setup();
		const aws = (id: string, createdAt: number) => ({ id, label: id, createdAt, signIns: [signIn("amazon-bedrock", "api_key")] });
		const three = [aws("two", 6), aws("three", 7)];
		serveAccounts([codex, aws("one", 5), ...three], "codex");
		const opusIn = (geo: string) => [{ ...OPUS, provider: "amazon-bedrock", id: `${geo}.anthropic.claude-opus-5-6` }];
		rpc.listHarnessModels.mockImplementation(async ({ accountId }: { accountId: string }) => accountId === "one" ? opusIn("us") : accountId === "codex" ? models.codex : opusIn("eu"));
		render(<Launch start={start({ accountId: "codex", configId: "dev3-ask-changes|model=openai-codex/gpt-6.2" })} />);
		await settled();
		await user.click(within(await openPanel(user)).getByTestId("dev3-account-row-all"));
		await user.click(await screen.findByRole("option", { name: /Opus/ }));
		expect(variant.accountId).toBe("codex");
		expect(await screen.findAllByTestId("dev3-account-row")).toHaveLength(3);
		serveAccounts([codex, ...three], "codex");
		await act(async () => void window.dispatchEvent(new CustomEvent("rpc:harnessAccountsChanged")));
		await waitFor(() => expect(screen.getAllByTestId("dev3-account-row")).toHaveLength(2));
		await user.click(screen.getAllByTestId("dev3-account-row")[0]);
		expect(variant).toMatchObject({ accountId: "two", configId: "dev3-ask-changes|model=amazon-bedrock/eu.anthropic.claude-opus-5-6" });
	});

	describe("a clicked favorite", () => {
		const GPT_CODEX = { ...GPT, provider: "openai-codex" };
		const key = { id: "key", label: "Key", createdAt: 5, signIns: [signIn("openai", "api_key")] };
		const favorite = (configId: string): FavoriteAgentConfig => ({ agentId: DEV3_AGENT.id, configId, uses: 1, lastUsedAt: 1, harnessThinkingLevel: "high" });
		const click = async (from: Partial<LaunchVariant>, configId: string, accounts: { id: string }[]) => {
			const user = userEvent.setup();
			serveAccounts(accounts, accounts[0].id);
			rpc.listHarnessModels.mockImplementation(async ({ accountId }: { accountId: string }) => ({ ...models, key: [GPT], "codex-2": [GPT_CODEX] })[accountId]);
			render(<Launch start={start(from)} favorites={[favorite(configId)]} />);
			await waitFor(() => expect(rpc.listHarnessModels).toHaveBeenCalledTimes(accounts.length));
			await act(async () => {});
			await user.click(screen.getByRole("button", { name: "Favorites" }));
			await user.click(await screen.findByRole("menuitemradio", { name: /GPT-6\.2/ }));
			return user;
		};

		it.each(["openai", "openai-codex"])("saved under %s goes to the one subscription that has the model, as that account keys it, with its own Ask", async (provider) => {
			await click({ accountId: "claude", configId: "dev3-never-ask|model=anthropic/claude-opus-5-6" }, `dev3-ask-changes|model=${provider}/gpt-6.2`, [claude, codex, key]);
			expect(variant).toEqual({ agentId: DEV3_AGENT.id, configId: "dev3-ask-changes|model=openai-codex/gpt-6.2", accountId: "codex", harnessThinkingLevel: "high" });
		});

		it("never starts on an API key until the key is picked by hand", async () => {
			const user = await click({ accountId: "claude" }, "dev3-ask-changes|model=openai-codex/gpt-6.2", [claude, key]);
			expect(variant.accountId).toBe("unpicked");
			expect(screen.getByTestId("dev3-account-problem")).toHaveTextContent("Choose who pays for GPT-6.2.");
			await user.click(within(await openPanel(user)).getByText("“Key”"));
			expect(variant).toEqual({ agentId: DEV3_AGENT.id, configId: "dev3-ask-changes|model=openai/gpt-6.2", accountId: "key", harnessThinkingLevel: "high" });
		});

		it("offers Auto among its accounts when two subscriptions have the model, and keeps that model", async () => {
			const user = await click({ accountId: "claude" }, "dev3-ask-changes|model=openai-codex/gpt-6.2", [claude, codex, { ...codex, id: "codex-2" }]);
			expect(variant.accountId).toBe("unpicked");
			await user.click(within(await openPanel(user)).getByTestId("dev3-account-row-auto"));
			expect(variant).toMatchObject({ accountId: "auto", configId: "dev3-ask-changes|model=openai-codex/gpt-6.2" });
		});

		it("stays on the account picked by hand before the lists answered", async () => {
			const user = userEvent.setup();
			serveAccounts([claude, codex], "claude");
			const answers: (() => void)[] = [];
			rpc.listHarnessModels.mockImplementation(({ accountId }: { accountId: string }) => new Promise((resolve) => { answers.push(() => resolve(models[accountId])); }));
			render(<Launch start={start({ accountId: "claude" })} favorites={[favorite("dev3-ask-changes|model=openai-codex/gpt-6.2")]} />);
			await waitFor(() => expect(answers).toHaveLength(2));
			await user.click(screen.getByRole("button", { name: "Favorites" }));
			await user.click(await screen.findByRole("menuitemradio", { name: /gpt-6\.2/i }));
			await user.click(within(await openPanel(user)).getByText("second@example.test", { exact: false }));
			expect(variant.accountId).toBe("claude");
			await act(async () => answers.forEach((answer) => answer()));
			expect(variant.accountId).toBe("claude");
		});
	});

	it("runs a Claude model on a Bedrock account under the name that account has it by, once the account is picked by hand", async () => {
		const aws = { id: "aws", label: "AWS", createdAt: 5, signIns: [signIn("amazon-bedrock", "api_key")] };
		serveAccounts([claude, aws], "claude");
		const onBedrock = (id: string) => ({ ...OPUS, provider: "amazon-bedrock", id, name: id });
		rpc.listHarnessModels.mockImplementation(async ({ accountId }: { accountId: string }) => (accountId === "aws" ? [onBedrock("us.anthropic.claude-opus-5-6"), onBedrock("global.anthropic.claude-opus-5-6")] : [OPUS]));
		render(<Launch start={start({ accountId: "claude" })} />);
		await userEvent.click(await trigger());
		await waitFor(() => expect(screen.getAllByTestId("dev3-account-row")).toHaveLength(2));
		await userEvent.click(screen.getByRole("radio", { name: /Bedrock/ }));
		expect(variant).toMatchObject({ accountId: "aws", configId: "dev3-ask-changes|model=amazon-bedrock/global.anthropic.claude-opus-5-6" });
	});

	it("keeps the model when the pinned account is removed, and takes no other account for it", async () => {
		render(<Launch start={start({ accountId: "claude", harnessThinkingLevel: "high" })} />);
		await settled();
		serveAccounts([mixed, codex, billing]);
		await act(async () => void window.dispatchEvent(new CustomEvent("rpc:harnessAccountsChanged")));
		expect(await screen.findByTestId("dev3-account-problem")).toHaveTextContent("This account was removed.");
		expect(variant).toEqual(start({ accountId: "claude", harnessThinkingLevel: "high" }));
	});

	it("leaves a ChatGPT subscription's model where only an OpenAI API key serves it, until that key is picked by hand", async () => {
		const user = userEvent.setup();
		const key = { id: "key", label: "Key", createdAt: 5, signIns: [signIn("openai", "api_key")] };
		serveAccounts([key], "key");
		rpc.listHarnessModels.mockResolvedValue([GPT]);
		const codexConfig = "dev3-ask-changes|model=openai-codex/gpt-6.2";
		render(<Launch start={start({ accountId: "key", configId: codexConfig })} />);
		await waitFor(() => expect(rpc.listHarnessModels).toHaveBeenCalled());
		await act(async () => {});
		expect(variant.configId).toBe(codexConfig);
		const panel = await openPanel(user);
		await user.click(within(panel).getByRole("radio", { name: /API key/ }));
		expect(variant).toMatchObject({ accountId: "key", configId: gptConfig });
	});
});

describe("the account saved for new launches", () => {
	const saved = vi.fn();
	function Settings({ start }: { start: LaunchVariant }) {
		const [row, setRow] = useState(start);
		variant = row;
		return (
			<I18nProvider>
				<AgentConfigPicker
					idPrefix="row"
					agents={[DEV3_AGENT]}
					agentId={row.agentId}
					configId={row.configId}
					accountId={row.accountId}
					onChange={(next) => setRow((prev) => ({ ...prev, ...next }))}
					onDefaultAccountChange={(accountId, pays) => { saved(accountId, pays); setRow((prev) => ({ ...prev, accountId })); }}
				/>
			</I18nProvider>
		);
	}

	it("saves a newly picked account together with a model it has", async () => {
		const user = userEvent.setup();
		render(<Settings start={start({ accountId: "claude" })} />);
		await settled();
		await user.click(within(await openPanel(user)).getByText("other@example.test", { exact: false }));
		expect(saved).toHaveBeenCalledWith("codex", { provider: "openai-codex", key: false });
		expect(variant.configId).toBe("dev3-ask-changes|model=openai-codex/gpt-6.2");
	});

	it("saves an account picked over Auto for its provider, with how it pays, and leaves the model", async () => {
		const user = userEvent.setup();
		serveAccounts([claude, codex], "claude");
		render(<Settings start={start()} />);
		await waitFor(() => expect(rpc.listHarnessModels).toHaveBeenCalledTimes(2));
		await user.click(within(await openPanel(user)).getAllByTestId("dev3-account-row").find((row) => row.textContent?.includes("second@example.test"))!);
		expect(saved).toHaveBeenCalledWith("claude", { provider: "anthropic", key: false });
		expect(variant.configId).toBe(opusConfig);
	});
});
