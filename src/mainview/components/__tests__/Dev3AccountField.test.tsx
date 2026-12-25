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
const models: Record<string, unknown[]> = { mixed: [GPT, OPUS], codex: [{ ...GPT, provider: "openai-codex" }], claude: [OPUS], billing: [OPUS] };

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
async function pickModel(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
	await user.click(screen.getByLabelText("Model"));
	await user.click(await screen.findByRole("option", { name }));
}

describe("Dev3AccountField", () => {
	it("lists only what runs the model, and names the sign-in that pays rather than the account's label", async () => {
		const user = userEvent.setup();
		render(<Launch start={start()} />);
		await settled();
		expect(await screen.findByTestId("dev3-account-name")).toHaveTextContent(/^Claude \(1\)claude@example\.test· team unknownSubscription$/);
		expect(await trigger()).not.toHaveTextContent("gpt@example.test");
		expect(await trigger()).toHaveTextContent(/5h70% used · now|5h70% used/);
		const panel = await openPanel(user);
		const rows = within(panel).getAllByTestId("dev3-account-row");
		expect(rows).toHaveLength(3);
		expect(rows[0]).toHaveTextContent(/^Claude \(1\)claude@example\.test.*Subscription5h70% used · resets in 2h38m/);
		expect(rows[1]).toHaveTextContent(/second@example\.test.*Subscription5h12% used/);
		expect(rows[2]).toHaveTextContent(/^Claude API keyno email or team knownAPI“Billing”$/);
		expect(panel).not.toHaveTextContent("ChatGPT (1)");
		// The one not listed is named, with its own reason and the way to fix it.
		const missing = within(panel).getByTestId("harness-account-without");
		expect(missing).toHaveTextContent("ChatGPT (Codex)other@example.test· team unknownSubscriptionNo Claude sign-in");
		for (const email of within(panel).getAllByText(/^\S+@example\.test$/)) expect(email).toHaveClass("streamer-private");
	});

	it("says of each account that cannot run the model whether it is signed out or lacks it, and opens the sign-in that fixes it", async () => {
		const user = userEvent.setup();
		const out = { id: "out", label: "Old work", createdAt: 5, signIns: [] };
		const poor = { id: "poor", label: "Claude", createdAt: 6, signIns: [{ ...signIn("anthropic", "oauth", "free@example.test"), team: { kind: "personal" } }] };
		serveAccounts([mixed, codex, out, poor]);
		rpc.listHarnessModels.mockImplementation(async ({ accountId }: { accountId: string }) => ({ ...models, poor: [] })[accountId]);
		render(<Launch start={start()} />);
		await waitFor(() => expect(rpc.listHarnessModels).toHaveBeenCalledTimes(3));
		await act(async () => {});
		const notes = within(await openPanel(user)).getAllByTestId("harness-account-without");
		expect(notes.map((note) => note.getAttribute("data-reason"))).toEqual(["no-sign-in", "signed-out", "no-model"]);
		expect(notes[1]).toHaveTextContent("Old workSigned outSign in");
		expect(notes[2]).toHaveTextContent("Claude (2)free@example.test· PersonalSubscriptionClaude Opus 5.6 isn't in its model list. Pick another model to use this account.");
		expect(within(notes[2]).queryByRole("button")).toBeNull();
		await user.click(within(notes[0]).getByRole("button", { name: "Add sign-in" }));
		expect(rpc.openHarnessSignIn).toHaveBeenCalledWith({ accountId: "codex" });
	});

	it("shows the plan and the team where the sign-in names them, and every limit with its reset", async () => {
		const user = userEvent.setup();
		const team = { id: "team", label: "Claude", createdAt: 7, signIns: [{ ...signIn("anthropic", "oauth", "work@example.test"), team: { kind: "team", name: "Acme" }, planLabel: "Max 5x" }] };
		serveAccounts([team, billing], "team");
		rpc.listHarnessModels.mockResolvedValue([OPUS]);
		// Another provider's reading of the same account says nothing of this one.
		rpc.getAgentRateLimits.mockResolvedValue(report(limits("team", 99, "openai-codex"), limits("team", 25)));
		render(<Launch start={start()} />);
		await waitFor(() => expect(screen.getByTestId("dev3-account-trigger")).toHaveTextContent("25% used"));
		expect(await trigger()).toHaveTextContent(/^Claudework@example\.test· AcmeMax 5x5h25% used/);
		const rows = within(await openPanel(user)).getAllByTestId("dev3-account-row");
		expect(rows[0]).toHaveTextContent(/^Claudework@example\.test· AcmeMax 5x5h25% used · resets in 2h38m/);
		expect(rows[0]).not.toHaveTextContent("Subscription");
		expect(within(rows[0]).getByText("· Acme")).toHaveClass("streamer-private");
		expect(rows[1]).not.toHaveTextContent("%");
	});

	it("lists every account's models once, whatever account is picked", async () => {
		const user = userEvent.setup();
		render(<Launch start={start({ accountId: "claude" })} />);
		await settled();
		await user.click(screen.getByLabelText("Model"));
		expect(await screen.findAllByRole("option", { name: /GPT-6\.2/ })).toHaveLength(1);
		expect(screen.getAllByRole("option", { name: /Opus 5\.6/ })).toHaveLength(1);
	});

	it("asks who pays when two subscriptions could, keeping mode and effort, and stores the pick with that account's model key", async () => {
		const user = userEvent.setup();
		render(<Launch start={start({ accountId: "claude", harnessThinkingLevel: "high" })} />);
		await settled();
		await pickModel(user, /GPT-6\.2/);
		expect(variant.accountId).toBe("unpicked");
		expect(screen.getByTestId("dev3-account-problem")).toHaveTextContent("Choose who pays for GPT-6.2.");
		const panel = await openPanel(user);
		await user.click(within(panel).getByText("other@example.test", { exact: false }));
		expect(variant).toEqual({ agentId: DEV3_AGENT.id, configId: "dev3-ask-changes|model=openai-codex/gpt-6.2", accountId: "codex", harnessThinkingLevel: "high" });
		expect(screen.queryByTestId("dev3-account-problem")).toBeNull();
	});

	describe("a clicked favorite", () => {
		const GPT_CODEX = { ...GPT, provider: "openai-codex" };
		const key = { id: "key", label: "Key", createdAt: 5, signIns: [signIn("openai", "api_key")] };
		const second = { ...codex, id: "codex-2", label: "Second" };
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

		it("stays on a key the launch already runs on", async () => {
			await click({ accountId: "key", configId: gptConfig }, "dev3-never-ask|model=openai-codex/gpt-6.2", [codex, key]);
			expect(variant).toMatchObject({ accountId: "key", configId: "dev3-never-ask|model=openai/gpt-6.2" });
		});

		it("asks who pays when several subscriptions could", async () => {
			await click({ accountId: "claude" }, "dev3-ask-changes|model=openai-codex/gpt-6.2", [claude, codex, second, key]);
			expect(variant).toMatchObject({ accountId: "unpicked", configId: "dev3-ask-changes|model=openai-codex/gpt-6.2" });
		});

		it("never starts on an API key until the key is picked by hand", async () => {
			const user = await click({ accountId: "claude" }, "dev3-ask-changes|model=openai-codex/gpt-6.2", [claude, key]);
			expect(variant.accountId).toBe("unpicked");
			expect(screen.getByTestId("dev3-account-problem")).toHaveTextContent("Choose who pays for GPT-6.2.");
			await user.click(within(await openPanel(user)).getByText("“Key”"));
			expect(variant).toEqual({ agentId: DEV3_AGENT.id, configId: "dev3-ask-changes|model=openai/gpt-6.2", accountId: "key", harnessThinkingLevel: "high" });
		});
	});

	it("never moves onto an API key by itself", async () => {
		const user = userEvent.setup();
		serveAccounts([codex, billing], "codex");
		render(<Launch start={start({ configId: "dev3-ask-changes|model=openai-codex/gpt-6.2" })} />);
		await waitFor(() => expect(rpc.listHarnessModels).toHaveBeenCalledTimes(2));
		await pickModel(user, /Opus 5\.6/);
		expect(variant.accountId).toBe("unpicked");
	});

	it("offers Auto beside the pins, says who it would take and from which measurement", async () => {
		const user = userEvent.setup();
		render(<Launch start={start()} />);
		await settled();
		const panel = await openPanel(user);
		await user.click(within(panel).getByTestId("dev3-account-row-auto"));
		expect(variant).toMatchObject({ accountId: "auto", configId: opusConfig });
		expect(screen.getByTestId("dev3-account-auto")).toHaveTextContent(/Now it would use Claude.*12%.*70%/);
		expect(rpc.previewHarnessAutoAccount).toHaveBeenLastCalledWith(expect.objectContaining({ model: { provider: "anthropic", id: "claude-opus-5-6" } }));
	});

	it.each([
		["no-reading", "no recent usage data"],
		["limits", "at or near their limits"],
		["unread-models", "couldn't check which"],
	] as const)("Auto that cannot choose (%s) says why, with no number made up", async (why, text) => {
		rpc.previewHarnessAutoAccount.mockResolvedValue({ ok: false, why, earliestResetAt: null, message: "", accounts: [{ accountId: "claude", state: "unread", windows: [], capturedAt: null, resetsAt: null }] });
		rpc.getAgentRateLimits.mockResolvedValue(report());
		const user = userEvent.setup();
		render(<Launch start={start({ accountId: "auto" })} />);
		await settled();
		expect(await screen.findByTestId("dev3-account-problem")).toHaveTextContent(text);
		expect(screen.getByTestId("dev3-account-field")).not.toHaveTextContent("%");
		const row = within(await openPanel(user)).getByText("second@example.test", { exact: false }).closest("button")!;
		expect(row).toHaveTextContent("No recent usage data");
	});

	it("re-reads Auto's choice when a new measurement arrives", async () => {
		render(<Launch start={start({ accountId: "auto" })} />);
		await screen.findByText(/Now it would use/);
		rpc.previewHarnessAutoAccount.mockResolvedValue({ ...autoPick, accountId: "mixed" });
		await act(async () => void window.dispatchEvent(new CustomEvent("rpc:harnessUsageChanged")));
		await waitFor(() => expect(screen.getByTestId("dev3-account-auto")).toHaveTextContent(/Now it would use Claude \(1\) · claude@example\.test/));
	});

	it("keeps the model when the pinned account is removed, and takes no other account for it", async () => {
		render(<Launch start={start({ accountId: "claude", harnessThinkingLevel: "high" })} />);
		await settled();
		serveAccounts([mixed, codex, billing]);
		await act(async () => void window.dispatchEvent(new CustomEvent("rpc:harnessAccountsChanged")));
		expect(await screen.findByTestId("dev3-account-problem")).toHaveTextContent("This account was removed.");
		expect(variant).toEqual(start({ accountId: "claude", harnessThinkingLevel: "high" }));
	});

	it("is a radio group for the keyboard: arrows move, Enter picks, Escape returns to the field", async () => {
		const user = userEvent.setup();
		render(<Launch start={start({ accountId: "mixed" })} />);
		await settled();
		(await trigger()).focus();
		await user.keyboard("{Enter}");
		const rows = within(await screen.findByTestId("dev3-account-panel")).getAllByRole("radio");
		await waitFor(() => expect(rows[1]).toHaveFocus());
		expect(rows[1]).toHaveAttribute("aria-checked", "true");
		await user.keyboard("{ArrowDown}");
		expect(rows[2]).toHaveFocus();
		expect(variant.accountId).toBe("mixed");
		await user.keyboard("{Enter}");
		expect(variant.accountId).toBe("claude");
		expect(await trigger()).toHaveFocus();
		await user.keyboard("{Enter}");
		await screen.findByTestId("dev3-account-panel");
		await user.keyboard("{Escape}");
		expect(screen.queryByTestId("dev3-account-panel")).toBeNull();
		expect(await trigger()).toHaveFocus();
	});

	it("keeps a failed list apart from a model an account does not have", async () => {
		const user = userEvent.setup();
		rpc.listHarnessModels.mockImplementation(async ({ accountId }: { accountId: string }) => {
			if (accountId === "claude") throw new Error("offline");
			return models[accountId];
		});
		render(<Launch start={start({ accountId: "claude" })} />);
		await settled();
		expect(screen.queryByTestId("dev3-account-problem")).toBeNull();
		expect(within(await openPanel(user)).getByRole("button", { name: /Retry|Try again|Check again/ })).toBeInTheDocument();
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

	it("follows the account's own key for the same model", async () => {
		render(<Launch start={start({ accountId: "codex", configId: gptConfig })} />);
		await waitFor(() => expect(variant.configId).toBe("dev3-ask-changes|model=openai-codex/gpt-6.2"));
		expect(variant.accountId).toBe("codex");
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
					onDefaultAccountChange={(accountId) => { saved(accountId); setRow((prev) => ({ ...prev, accountId })); }}
				/>
			</I18nProvider>
		);
	}

	it("offers Auto over one card per account, and says it is a default", async () => {
		const user = userEvent.setup();
		render(<Settings start={start()} />);
		await settled();
		const panel = await openPanel(user);
		expect(panel).toHaveTextContent("Preselected for new launches");
		expect(panel).not.toHaveTextContent("This variant keeps the account");
		expect(within(panel).getAllByRole("radio")[0]).toBe(within(panel).getByTestId("dev3-account-row-auto"));
		expect(within(panel).getAllByTestId("dev3-account-row")).toHaveLength(3);
		await user.click(within(panel).getByTestId("dev3-account-row-auto"));
		expect(saved).toHaveBeenCalledWith("auto");
		expect(variant).toMatchObject({ accountId: "auto", configId: opusConfig });
	});

	it("keeps Auto on a new model", async () => {
		const user = userEvent.setup();
		render(<Settings start={start({ accountId: "auto" })} />);
		await settled();
		await pickModel(user, /GPT-6\.2/);
		expect(variant.accountId).toBe("auto");
		expect(variant.configId).toContain("gpt-6.2");
		expect(saved).not.toHaveBeenCalled();
	});

	it("keeps a fixed account that cannot run the new model, and says so", async () => {
		const user = userEvent.setup();
		render(<Settings start={start({ accountId: "claude" })} />);
		await settled();
		await pickModel(user, /GPT-6\.2/);
		expect(variant.accountId).toBe("claude");
		expect(saved).not.toHaveBeenCalled();
		expect(await screen.findByTestId("dev3-account-problem")).toHaveTextContent("This account doesn't offer GPT-6.2");
		expect(screen.getByTestId("dev3-account-name")).toHaveTextContent("second@example.test");
	});

	it("shows what Auto cannot tell now as a note, not as a broken setting", async () => {
		rpc.previewHarnessAutoAccount.mockResolvedValue({ ok: false, why: "no-reading", earliestResetAt: null, message: "", accounts: [] });
		render(<Settings start={start({ accountId: "auto" })} />);
		await settled();
		expect(await screen.findByTestId("dev3-account-auto")).toHaveTextContent("no recent usage data");
		expect(screen.queryByTestId("dev3-account-problem")).toBeNull();
	});
});
