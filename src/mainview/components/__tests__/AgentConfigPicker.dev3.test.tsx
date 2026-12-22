import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

const getAgentLiveModels = vi.fn();
const openHarnessSignIn = vi.fn();
const listHarnessAccounts = vi.fn();
const toastInfo = vi.fn();
vi.mock("../../toast", () => ({ toast: { info: (...args: unknown[]) => toastInfo(...args), error: vi.fn(), success: vi.fn() } }));
vi.mock("../../rpc", () => ({
	api: {
		request: {
			listAgentAccounts: vi.fn().mockResolvedValue({
				claude: { accounts: [], activeId: null, systemConfigDir: "/home/me/.claude", systemIdentity: null },
				codex: { accounts: [], activeId: null, currentIdentity: null },
				omp: { accounts: [], activeId: null },
			}),
			modelCatalogGet: vi.fn().mockResolvedValue({ providers: [], models: [] }),
			getAgentLiveModels: (...args: unknown[]) => getAgentLiveModels(...args),
			listHarnessAccounts: (...args: unknown[]) => listHarnessAccounts(...args),
			openHarnessSignIn: (...args: unknown[]) => openHarnessSignIn(...args),
		},
	},
}));
vi.mock("../global-settings/HarnessSignInModal", () => ({
	default: ({ accountLabel }: { accountLabel: string | null }) => <div data-testid="harness-sign-in">{accountLabel ?? "new"}</div>,
}));
vi.mock("../ConnectProviderModal", () => ({ default: () => <div data-testid="connect-provider-modal" /> }));

import AgentConfigPicker, { type AgentConfigSelection } from "../AgentConfigPicker";
import { clampEffort } from "../../../shared/harness-conversation";
import type { HarnessThinkingLevel } from "../../../shared/harness-conversation";
import { I18nProvider } from "../../i18n";
import { setStreamerMode } from "../../streamer-mode";
import { DEV3_AGENT } from "../../../shared/dev3-agent";
import type { CodingAgent, FavoriteAgentConfig } from "../../../shared/types";

const claude: CodingAgent = { id: "builtin-claude", name: "Claude", baseCommand: "claude", configurations: [{ id: "c-default", name: "Default" }], defaultConfigId: "c-default" };
const gemini: CodingAgent = { id: "builtin-gemini", name: "Gemini", baseCommand: "gemini", configurations: [{ id: "g-default", name: "Default" }], defaultConfigId: "g-default" };
const omp: CodingAgent = { id: "builtin-omp", name: "Oh My Pi", baseCommand: "omp", configurations: [{ id: "omp-default", name: "Default" }], defaultConfigId: "omp-default" };
const accounts = {
	accounts: [
		{ id: "acct-work", label: "Work", signIns: [{ provider: "anthropic", type: "oauth" }], createdAt: 1 },
		{ id: "acct-home", label: "Home", signIns: [{ provider: "openai-codex", type: "oauth" }], createdAt: 2 },
	],
	defaultId: "acct-home",
};

function Harness({ initial, accountId, onChange, onAccountChange }: { initial: AgentConfigSelection; accountId?: string | null; onChange?: (n: AgentConfigSelection) => void; onAccountChange?: (id: string | null | undefined) => void }) {
	const [sel, setSel] = useState(initial);
	return (
		<I18nProvider>
			<AgentConfigPicker
				idPrefix="test"
				agents={[claude, DEV3_AGENT, gemini]}
				agentId={sel.agentId}
				configId={sel.configId}
				accountId={accountId}
				onAccountChange={onAccountChange ?? (() => {})}
				onChange={(next) => {
					setSel(next);
					onChange?.(next);
				}}
			/>
		</I18nProvider>
	);
}

beforeEach(() => {
	getAgentLiveModels.mockReset().mockResolvedValue({ status: "resolved", models: [{ selector: "anthropic/fable-5", provider: "anthropic", id: "fable-5", name: "Fable 5" }] });
	openHarnessSignIn.mockReset().mockResolvedValue({ sessionId: "s1", phase: "choose" });
	listHarnessAccounts.mockReset().mockResolvedValue(accounts);
	toastInfo.mockReset();
});

describe("AgentConfigPicker — dev3", () => {
	it("shows the variant's harness account, falling back to the registry default", async () => {
		render(<Harness initial={{ agentId: DEV3_AGENT.id, configId: "dev3-never-ask" }} />);
		expect(await screen.findByText("Home")).toBeTruthy();
	});

	it("tells two accounts of one provider apart by the sign-in's email, masked in streamer mode", async () => {
		listHarnessAccounts.mockResolvedValue({
			accounts: [{ id: "acct-home", label: "ChatGPT", signIns: [{ provider: "openai-codex", type: "oauth", email: "me@example.com" }], createdAt: 2 }],
			defaultId: "acct-home",
		});
		render(<Harness initial={{ agentId: DEV3_AGENT.id, configId: "dev3-never-ask" }} />);
		const label = await screen.findByTestId("dev3-account-label");
		expect(label).toHaveTextContent(/^ChatGPT \(Codex\) · me@example\.com$/);
		expect(label).toHaveClass("streamer-private");
		// A tooltip is not blurred: the email must not sit in one.
		expect(label.getAttribute("title")).toBeNull();
	});

	it("keeps a row's email out of the popover's native tooltip in streamer mode (review 2661 S1)", async () => {
		const user = userEvent.setup();
		listHarnessAccounts.mockResolvedValue({
			accounts: [{ id: "acct-home", label: "ChatGPT", signIns: [{ provider: "openai-codex", type: "oauth", email: "me@example.com" }], createdAt: 2 }],
			defaultId: "acct-home",
		});
		const emailTooltip = () => document.querySelector('[role="menu"] [title*="me@example.com"]');
		try {
			setStreamerMode(true);
			render(<Harness initial={{ agentId: DEV3_AGENT.id, configId: "dev3-never-ask" }} />);
			await user.click(await screen.findByTestId("agent-account-trigger"));
			const menu = await screen.findByRole("menu");
			expect(within(menu).getByText("ChatGPT (Codex) · me@example.com")).toHaveClass("streamer-private");
			expect(emailTooltip()).toBeNull();
			act(() => setStreamerMode(false));
			expect(emailTooltip()).not.toBeNull();
		} finally {
			setStreamerMode(false);
		}
	});

	it("asks the chosen harness account for its models", async () => {
		render(<Harness initial={{ agentId: DEV3_AGENT.id, configId: "dev3-never-ask" }} accountId="acct-work" />);
		await waitFor(() => expect(getAgentLiveModels).toHaveBeenCalledWith({ agentId: DEV3_AGENT.id, accountId: "acct-work" }));
	});

	it("picks the model marked as the account's default, wherever it is listed, and names none when there is none", async () => {
		const model = (id: string, name: string) => ({ selector: `anthropic/${id}`, provider: "anthropic", id, name });
		const fable = model("claude-fable-5-2", "Claude Fable 5.2");
		const onChange = vi.fn();
		getAgentLiveModels.mockResolvedValue({ status: "resolved", models: [fable, { ...model("claude-opus-5-5", "Claude Opus 5.5"), isDefault: true }] });
		const { unmount } = render(<Harness initial={{ agentId: DEV3_AGENT.id, configId: "dev3-never-ask" }} accountId="acct-work" onChange={onChange} />);
		await waitFor(() => expect(onChange).toHaveBeenCalledWith({ agentId: DEV3_AGENT.id, configId: "dev3-never-ask|model=anthropic/claude-opus-5-5" }));
		expect(screen.queryByText(/neither Opus 5.6 nor Opus 5.5/)).toBeNull();
		unmount();
		onChange.mockClear();
		getAgentLiveModels.mockResolvedValue({ status: "resolved", models: [fable] });
		render(<Harness initial={{ agentId: DEV3_AGENT.id, configId: "dev3-never-ask" }} accountId="acct-work" onChange={onChange} />);
		expect(await screen.findByText(/neither Opus 5.6 nor Opus 5.5/)).toBeInTheDocument();
		expect(screen.getByLabelText("Model")).toHaveTextContent("Choose a model");
		expect(onChange).not.toHaveBeenCalled();
	});

	it("signs the in-use account in to another provider instead of connecting a terminal provider", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		render(<Harness initial={{ agentId: DEV3_AGENT.id, configId: "dev3-never-ask" }} accountId="acct-work" onChange={onChange} />);
		await screen.findByText("Work");
		onChange.mockClear();

		await user.click(screen.getByLabelText("Model"));
		await user.click(await screen.findByText("+ Connect a provider…"));

		await waitFor(() => expect(openHarnessSignIn).toHaveBeenCalledWith({ accountId: "acct-work" }));
		expect((await screen.findByTestId("harness-sign-in")).textContent).toBe("Work");
		expect(screen.queryByTestId("connect-provider-modal")).toBeNull();
		expect(onChange).not.toHaveBeenCalled();
	});

	it("never carries a harness account to an agent without accounts", async () => {
		// Neither has a terminal account kind, so comparing base commands alone would keep it.
		const user = userEvent.setup();
		const onAccountChange = vi.fn();
		render(<Harness initial={{ agentId: DEV3_AGENT.id, configId: "dev3-never-ask" }} accountId="acct-work" onAccountChange={onAccountChange} />);
		await screen.findByText("Work");

		await user.click(screen.getByLabelText("Harness"));
		await user.click(await screen.findByText("Gemini"));

		expect(onAccountChange).toHaveBeenCalledWith(undefined);
	});

	it("says a dev3 row cannot launch without a signed-in account, and adds one in place (review-2583 W5)", async () => {
		const user = userEvent.setup();
		listHarnessAccounts.mockResolvedValue({ accounts: [], defaultId: null });
		render(<Harness initial={{ agentId: DEV3_AGENT.id, configId: "dev3-never-ask" }} />);

		const reason = await screen.findByTestId("dev3-account-needed");
		await user.click(within(reason).getByRole("button", { name: "Add account" }));

		await waitFor(() => expect(openHarnessSignIn).toHaveBeenCalledWith({ accountId: null }));
		expect((await screen.findByTestId("harness-sign-in")).textContent).toBe("new");
	});

	it("signs in the picked account when it has no provider yet, and says nothing once it has one", async () => {
		const user = userEvent.setup();
		listHarnessAccounts.mockResolvedValue({ accounts: [...accounts.accounts, { id: "acct-new", label: "New", signIns: [], createdAt: 3 }], defaultId: "acct-home" });
		const { unmount } = render(<Harness initial={{ agentId: DEV3_AGENT.id, configId: "dev3-never-ask" }} accountId="acct-new" />);
		await user.click(within(await screen.findByTestId("dev3-account-needed")).getByRole("button", { name: "Sign in" }));
		await waitFor(() => expect(openHarnessSignIn).toHaveBeenCalledWith({ accountId: "acct-new" }));
		unmount();

		render(<Harness initial={{ agentId: DEV3_AGENT.id, configId: "dev3-never-ask" }} accountId="acct-work" />);
		await screen.findByText("Work");
		expect(screen.queryByTestId("dev3-account-needed")).toBeNull();
	});

	describe("Effort (H8 item 4)", () => {
		const reasoning = { selector: "anthropic/fable-5", provider: "anthropic", id: "fable-5", name: "Fable 5", thinkingLevels: ["off", "low", "high"] };
		const plain = { selector: "openai-codex/gpt-6", provider: "openai-codex", id: "gpt-6", name: "GPT 6" };

		function EffortHarness({ initial, level: start, onLevel, next, taskLevel, favorites, onToggleFavorite, onSelect }: { initial: AgentConfigSelection; level?: HarnessThinkingLevel | null; onLevel: (level: string | null | undefined) => void; next?: AgentConfigSelection[]; taskLevel?: HarnessThinkingLevel | null; favorites?: FavoriteAgentConfig[]; onToggleFavorite?: (agentId: string, configId: string, effort?: HarnessThinkingLevel | null) => void; onSelect?: (next: AgentConfigSelection) => void }) {
			const [sel, setSel] = useState(initial);
			const [level, setLevel] = useState<HarnessThinkingLevel | null | undefined>(start);
			return (
				<I18nProvider>
					{next?.map((selection, index) => (
						<button key={index} type="button" onClick={() => setSel(selection)}>{`switch ${index}`}</button>
					))}
					<AgentConfigPicker
						taskThinkingLevel={taskLevel}
						idPrefix="test"
						agents={[claude, DEV3_AGENT, omp]}
						agentId={sel.agentId}
						configId={sel.configId}
						accountId="acct-work"
						onAccountChange={() => {}}
						onChange={(picked) => {
							setSel(picked);
							onSelect?.(picked);
						}}
						thinkingLevel={level}
						onThinkingLevelChange={(picked) => {
							setLevel(picked);
							onLevel(picked);
						}}
						showFavorites={!!favorites}
						favorites={favorites}
						onToggleFavorite={onToggleFavorite}
					/>
				</I18nProvider>
			);
		}

		it("offers Default and the picked model's levels, and hands the pick back", async () => {
			const user = userEvent.setup();
			getAgentLiveModels.mockResolvedValue({ status: "resolved", models: [reasoning, plain] });
			const onLevel = vi.fn();
			render(<EffortHarness initial={{ agentId: DEV3_AGENT.id, configId: "dev3-never-ask|model=anthropic/fable-5" }} onLevel={onLevel} />);
			const effort = await screen.findByLabelText("Effort");
			expect(effort).toHaveTextContent("Default");
			await user.click(effort);
			for (const name of ["Off", "Low"]) expect(await screen.findByRole("option", { name })).toBeInTheDocument();
			await user.click(screen.getByRole("option", { name: "High" }));
			expect(onLevel).toHaveBeenLastCalledWith("high");
			expect(screen.getByLabelText("Effort")).toHaveTextContent("High");
		});

		it("saves a favorite with its effort and applies the saved effort back (favorites)", async () => {
			const user = userEvent.setup();
			getAgentLiveModels.mockResolvedValue({ status: "resolved", models: [reasoning, plain] });
			const onLevel = vi.fn();
			const onToggleFavorite = vi.fn();
			const live = "dev3-never-ask|model=anthropic/fable-5";
			render(
				<EffortHarness
					initial={{ agentId: DEV3_AGENT.id, configId: live }}
					level="high"
					onLevel={onLevel}
					favorites={[{ agentId: DEV3_AGENT.id, configId: live, uses: 1, lastUsedAt: 1, harnessThinkingLevel: "low" }]}
					onToggleFavorite={onToggleFavorite}
				/>,
			);
			expect(await screen.findByLabelText("Effort")).toHaveTextContent("High");
			await user.click(screen.getByRole("button", { name: "Favorites" }));
			await user.click(await screen.findByRole("menuitem", { name: /Save as favorite/ }));
			expect(onToggleFavorite).toHaveBeenCalledWith(DEV3_AGENT.id, live, "high");
			const saved = screen.getByRole("menuitemradio", { name: /Fable 5 · Never ask · Low/ });
			expect(saved).toHaveAttribute("aria-checked", "false");
			await user.click(saved);
			expect(onLevel).toHaveBeenLastCalledWith("low");
			expect(screen.getByLabelText("Effort")).toHaveTextContent("Low");
		});

		it("names a dev3 favorite's model while another harness is selected (favorites)", async () => {
			const user = userEvent.setup();
			getAgentLiveModels.mockResolvedValue({ status: "resolved", models: [reasoning] });
			const live = "dev3-never-ask|model=anthropic/fable-5";
			render(
				<EffortHarness
					initial={{ agentId: claude.id, configId: "c-default" }}
					onLevel={() => {}}
					favorites={[{ agentId: DEV3_AGENT.id, configId: live, uses: 1, lastUsedAt: 1, harnessThinkingLevel: "high" }]}
				/>,
			);
			await user.click(screen.getByRole("button", { name: "Favorites" }));
			expect(await screen.findByRole("menuitemradio", { name: "dev3 Agent · Fable 5 · Never ask · High" })).toBeInTheDocument();
			expect(getAgentLiveModels).toHaveBeenCalledWith(expect.objectContaining({ agentId: DEV3_AGENT.id }));
		});

		describe("applying a favorite on an account that keys its model differently (review 2842 point 1)", () => {
			const levels = ["off", "low", "medium", "high"];
			const model = (provider: string, id: string, name: string) => ({ selector: `${provider}/${id}`, provider, id, name, thinkingLevels: levels });

			for (const [from, to] of [["openai", "openai-codex"], ["openai-codex", "openai"]]) {
				it(`applies a ${from} favorite as ${to}'s same model with its effort, and still recognizes it`, async () => {
					const user = userEvent.setup();
					getAgentLiveModels.mockResolvedValue({ status: "resolved", models: [model(to, "gpt-6.2", "GPT-6.2"), model(to, "gpt-6.3-astra", "GPT-6.3 Astra")] });
					const onSelect = vi.fn();
					const onLevel = vi.fn();
					render(
						<EffortHarness
							initial={{ agentId: DEV3_AGENT.id, configId: `dev3-never-ask|model=${to}/gpt-6.2` }}
							onLevel={onLevel}
							onSelect={onSelect}
							favorites={[{ agentId: DEV3_AGENT.id, configId: `dev3-never-ask|model=${from}/gpt-6.3-astra`, uses: 1, lastUsedAt: 1, harnessThinkingLevel: "high" }]}
						/>,
					);
					await screen.findByLabelText("Effort");
					await user.click(screen.getByRole("button", { name: "Favorites" }));
					await user.click(await screen.findByRole("menuitemradio", { name: /GPT-6.3 Astra · Never ask · High/ }));
					await waitFor(() => expect(screen.getByLabelText("Effort")).toHaveTextContent("High"));
					expect(onSelect).toHaveBeenLastCalledWith({ agentId: DEV3_AGENT.id, configId: `dev3-never-ask|model=${to}/gpt-6.3-astra` });
					expect(onLevel).toHaveBeenLastCalledWith("high");
					expect(toastInfo).not.toHaveBeenCalled();
					await user.click(screen.getByRole("button", { name: "Favorites" }));
					expect(await screen.findByRole("menuitemradio", { name: /GPT-6.3 Astra · Never ask · High/ })).toHaveAttribute("aria-checked", "true");
					expect(screen.getByRole("menuitem", { name: /Remove favorite/ })).toBeInTheDocument();
				});
			}

			it("keeps the selection and says so when the account does not list the favorite's model (the Bedrock account repro)", async () => {
				const user = userEvent.setup();
				const astra = model("amazon-bedrock", "global.openai.gpt-6.3-astra", "GPT-6.3 Astra (Global)");
				getAgentLiveModels.mockResolvedValue({ status: "resolved", models: [astra, model("amazon-bedrock", "global.anthropic.claude-opus-5-5", "Claude Opus 5.5 (Global)")] });
				const onSelect = vi.fn();
				const onLevel = vi.fn();
				const initial = { agentId: DEV3_AGENT.id, configId: `dev3-never-ask|model=${astra.selector}` };
				render(
					<EffortHarness
						initial={initial}
						level="low"
						onLevel={onLevel}
						onSelect={onSelect}
						favorites={[{ agentId: DEV3_AGENT.id, configId: "dev3-ask-changes|model=anthropic/claude-opus-5-5", uses: 0, lastUsedAt: 1, harnessThinkingLevel: "medium" }]}
					/>,
				);
				expect(await screen.findByLabelText("Effort")).toHaveTextContent("Low");
				await user.click(screen.getByRole("button", { name: "Favorites" }));
				await user.click(await screen.findByRole("menuitemradio", { name: "dev3 Agent · claude-opus-5-5 · Ask before changing tools · Medium" }));
				expect(toastInfo).toHaveBeenCalledWith(expect.stringContaining("claude-opus-5-5"));
				// Give any fallback a chance to fire: nothing may move.
				await act(async () => {
					await new Promise((resolve) => setTimeout(resolve, 20));
				});
				expect(onSelect).not.toHaveBeenCalled();
				expect(onLevel).not.toHaveBeenCalledWith("medium");
				expect(screen.getByLabelText("Effort")).toHaveTextContent("Low");
			});
		});

		describe("applying a favorite before its model list arrives (review 2842, second round)", () => {
			const levels = ["off", "low", "medium", "high"];
			const model = (provider: string, id: string, name: string) => ({ selector: `${provider}/${id}`, provider, id, name, thinkingLevels: levels });
			const newest = model("openai-codex", "gpt-6.2", "GPT-6.2");
			const astra = model("openai-codex", "gpt-6.3-astra", "GPT-6.3 Astra");
			const favorite: FavoriteAgentConfig = { agentId: DEV3_AGENT.id, configId: "dev3-never-ask|model=openai/gpt-6.3-astra", uses: 1, lastUsedAt: 1, harnessThinkingLevel: "high" };
			const starts: Array<[string, AgentConfigSelection]> = [
				["Claude", { agentId: claude.id, configId: "c-default" }],
				["dev3 Agent", { agentId: DEV3_AGENT.id, configId: "dev3-never-ask" }],
			];
			const settle = () => act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 20));
			});

			/** Every list request stays open until `arrive`, which also answers later ones. */
			function lateList() {
				let arrive!: (models: unknown[]) => void;
				const list = new Promise((resolve) => {
					arrive = (models) => resolve({ status: "resolved", models });
				});
				getAgentLiveModels.mockImplementation(({ agentId }: { agentId: string }) => (agentId === claude.id ? Promise.resolve({ status: "unknown" }) : list));
				return async (models: unknown[]) => {
					arrive(models);
					await settle();
				};
			}

			async function applyFavorite(name: RegExp) {
				const user = userEvent.setup();
				await user.click(screen.getByRole("button", { name: "Favorites" }));
				await user.click(await screen.findByRole("menuitemradio", { name }));
			}

			for (const [name, initial] of starts) {
				it(`from ${name}: resolves to the account's own key and keeps the effort`, async () => {
					const arrive = lateList();
					const onSelect = vi.fn();
					const onLevel = vi.fn();
					render(<EffortHarness initial={initial} onLevel={onLevel} onSelect={onSelect} favorites={[favorite]} />);
					await applyFavorite(/gpt-6.3-astra/);
					await arrive([newest, astra]);
					expect(onSelect).toHaveBeenLastCalledWith({ agentId: DEV3_AGENT.id, configId: "dev3-never-ask|model=openai-codex/gpt-6.3-astra" });
					expect(screen.getByLabelText("Effort")).toHaveTextContent("High");
					expect(onLevel).toHaveBeenLastCalledWith("high");
					expect(toastInfo).not.toHaveBeenCalled();
				});

				it(`from ${name}: puts the selection back and says so when the account does not list the model`, async () => {
					const arrive = lateList();
					const onSelect = vi.fn();
					render(<EffortHarness initial={initial} onLevel={() => {}} onSelect={onSelect} favorites={[favorite]} />);
					await applyFavorite(/gpt-6.3-astra/);
					await arrive([newest]);
					expect(toastInfo).toHaveBeenCalledTimes(1);
					expect(toastInfo).toHaveBeenCalledWith(expect.stringContaining("gpt-6.3-astra"));
					expect(onSelect).toHaveBeenLastCalledWith(initial);
					expect(onSelect).not.toHaveBeenCalledWith(expect.objectContaining({ configId: expect.stringContaining("gpt-6.2") }));
				});
			}

			it("does not guess between two other provider keys", async () => {
				const arrive = lateList();
				const onSelect = vi.fn();
				render(<EffortHarness initial={starts[0][1]} onLevel={() => {}} onSelect={onSelect} favorites={[favorite]} />);
				await applyFavorite(/gpt-6.3-astra/);
				await arrive([astra, model("azure", "gpt-6.3-astra", "GPT-6.3 Astra")]);
				expect(toastInfo).toHaveBeenCalledTimes(1);
				expect(onSelect).toHaveBeenLastCalledWith(starts[0][1]);
			});

			it("keeps an applied favorite without a model when the list arrives", async () => {
				const arrive = lateList();
				const onSelect = vi.fn();
				render(<EffortHarness initial={starts[0][1]} onLevel={() => {}} onSelect={onSelect} favorites={[{ agentId: DEV3_AGENT.id, configId: "dev3-never-ask", uses: 1, lastUsedAt: 1 }]} />);
				await applyFavorite(/dev3 Agent/);
				await arrive([newest]);
				expect(onSelect).toHaveBeenLastCalledWith({ agentId: DEV3_AGENT.id, configId: "dev3-never-ask" });
			});

			it("says so, and picks no other model, when a reloaded list no longer has the applied favorite", async () => {
				getAgentLiveModels.mockResolvedValue({ status: "resolved", models: [newest, astra] });
				const onSelect = vi.fn();
				render(<EffortHarness initial={starts[0][1]} onLevel={() => {}} onSelect={onSelect} favorites={[favorite]} />);
				await applyFavorite(/Astra/i);
				await settle();
				expect(toastInfo).not.toHaveBeenCalled();
				getAgentLiveModels.mockResolvedValue({ status: "resolved", models: [newest] });
				act(() => void window.dispatchEvent(new CustomEvent("rpc:harnessAccountsChanged")));
				await settle();
				expect(toastInfo).toHaveBeenCalledTimes(1);
				expect(onSelect).toHaveBeenLastCalledWith({ agentId: DEV3_AGENT.id, configId: "dev3-never-ask" });
			});

			describe("with favorites on two other harnesses", () => {
				const ompFavorite: FavoriteAgentConfig = { agentId: omp.id, configId: "omp-default|model=openai/gpt-6.3-astra", uses: 0, lastUsedAt: 1 };
				const ompFirst = model("anthropic", "fable-5", "Fable 5");
				const lists = (ompModels: unknown[]) =>
					getAgentLiveModels.mockImplementation(async ({ agentId }: { agentId: string }) =>
						agentId === claude.id ? { status: "unknown" } : { status: "resolved", models: agentId === omp.id ? ompModels : [newest, astra] });

				it("never turns the second one's missing model into its first model", async () => {
					lists([ompFirst]);
					const onSelect = vi.fn();
					render(<EffortHarness initial={starts[0][1]} onLevel={() => {}} onSelect={onSelect} favorites={[favorite, ompFavorite]} />);
					await applyFavorite(/^Oh My Pi/);
					await settle();
					expect(toastInfo).toHaveBeenCalledTimes(1);
					expect(onSelect).not.toHaveBeenCalledWith(expect.objectContaining({ configId: expect.stringContaining("fable-5") }));
					expect(screen.getByLabelText("Harness")).toHaveTextContent("Claude");
				});

				it("names and applies the second one as its own list keys it", async () => {
					lists([ompFirst, astra]);
					const onSelect = vi.fn();
					render(<EffortHarness initial={starts[0][1]} onLevel={() => {}} onSelect={onSelect} favorites={[favorite, ompFavorite]} />);
					await applyFavorite(/^Oh My Pi · GPT-6.3 Astra/);
					await settle();
					expect(onSelect).toHaveBeenLastCalledWith({ agentId: omp.id, configId: "omp-default|model=openai-codex/gpt-6.3-astra" });
					expect(toastInfo).not.toHaveBeenCalled();
				});
			});
		});

		describe("saving before the model list is known (review 2842 point 2)", () => {
			const live = "dev3-never-ask|model=anthropic/fable-5";

			it("saves the effort the launch would use", async () => {
				const user = userEvent.setup();
				getAgentLiveModels.mockReturnValue(new Promise(() => {}));
				const onToggleFavorite = vi.fn();
				render(<EffortHarness initial={{ agentId: DEV3_AGENT.id, configId: live }} level="high" onLevel={() => {}} favorites={[]} onToggleFavorite={onToggleFavorite} />);
				await user.click(screen.getByRole("button", { name: "Favorites" }));
				await user.click(await screen.findByRole("menuitem", { name: /Save as favorite/ }));
				expect(onToggleFavorite).toHaveBeenCalledWith(DEV3_AGENT.id, live, "high");
			});

			it("recognizes a favorite saved at that effort", async () => {
				const user = userEvent.setup();
				getAgentLiveModels.mockReturnValue(new Promise(() => {}));
				render(
					<EffortHarness
						initial={{ agentId: DEV3_AGENT.id, configId: live }}
						level="high"
						onLevel={() => {}}
						favorites={[{ agentId: DEV3_AGENT.id, configId: live, uses: 1, lastUsedAt: 1, harnessThinkingLevel: "high" }]}
					/>,
				);
				await user.click(screen.getByRole("button", { name: "Favorites" }));
				expect(await screen.findByRole("menuitem", { name: /Remove favorite/ })).toBeInTheDocument();
				expect(screen.getByRole("menuitemradio", { name: /fable-5 · Never ask · High/ })).toHaveAttribute("aria-checked", "true");
			});
		});

		it("keeps a favorite's effort in its own non-shrinking element, outside the truncated label (review 2842 point 3)", async () => {
			const user = userEvent.setup();
			getAgentLiveModels.mockResolvedValue({ status: "resolved", models: [reasoning] });
			render(
				<EffortHarness
					initial={{ agentId: DEV3_AGENT.id, configId: "dev3-ask-changes|model=anthropic/fable-5" }}
					onLevel={() => {}}
					favorites={[{ agentId: DEV3_AGENT.id, configId: "dev3-ask-changes|model=anthropic/fable-5", uses: 1, lastUsedAt: 1, harnessThinkingLevel: "high" }]}
				/>,
			);
			await user.click(screen.getByRole("button", { name: "Favorites" }));
			const row = await screen.findByRole("menuitemradio", { name: "dev3 Agent · Fable 5 · Ask before changing tools · High" });
			const effort = within(row).getByText("High");
			expect(effort).toHaveClass("flex-shrink-0");
			const truncated = row.querySelector(".truncate");
			expect(truncated).toHaveTextContent("dev3 Agent · Fable 5 · Ask before changing tools");
			expect(truncated).not.toHaveTextContent("High");
		});

		it("drops the pick for a model without levels and for another agent, so the launch keeps the task's own", async () => {
			getAgentLiveModels.mockResolvedValue({ status: "resolved", models: [reasoning, plain] });
			const onLevel = vi.fn();
			const { unmount } = render(<EffortHarness initial={{ agentId: DEV3_AGENT.id, configId: "dev3-never-ask|model=openai-codex/gpt-6" }} level="high" onLevel={onLevel} />);
			await waitFor(() => expect(onLevel).toHaveBeenCalledWith(undefined));
			expect(screen.queryByLabelText("Effort")).toBeNull();
			unmount();
			onLevel.mockClear();
			render(<EffortHarness initial={{ agentId: claude.id, configId: "c-default" }} level="high" onLevel={onLevel} />);
			await waitFor(() => expect(onLevel).toHaveBeenCalledWith(undefined));
		});

		describe("the row shows exactly what the launch sends (review 2680 S1)", () => {
			const large = { selector: "fakeai/fake-large", provider: "fakeai", id: "fake-large", name: "Fake Large", thinkingLevels: ["off", "low", "high", "xhigh"] };
			const mid = { selector: "fakeai/fake-mid", provider: "fakeai", id: "fake-mid", name: "Fake Mid", thinkingLevels: ["off", "low", "high"] };
			const small = { selector: "fakeai/fake-small", provider: "fakeai", id: "fake-small", name: "Fake Small" };
			const on = (model: { selector: string }) => ({ agentId: DEV3_AGENT.id, configId: `dev3-never-ask|model=${model.selector}` });

			it("stores the level pi would run when the new model lacks the picked one", async () => {
				const user = userEvent.setup();
				getAgentLiveModels.mockResolvedValue({ status: "resolved", models: [large, mid, small] });
				const onLevel = vi.fn();
				render(<EffortHarness initial={on(large)} level="xhigh" onLevel={onLevel} next={[on(mid)]} />);
				expect(await screen.findByLabelText("Effort")).toHaveTextContent("Extra high");
				await user.click(screen.getByRole("button", { name: "switch 0" }));
				await waitFor(() => expect(onLevel).toHaveBeenLastCalledWith("high"));
				expect(screen.getByLabelText("Effort")).toHaveTextContent("High");
			});

			it("starts a kept pick on the task's own level, and comes back to it after a model without levels", async () => {
				const user = userEvent.setup();
				getAgentLiveModels.mockResolvedValue({ status: "resolved", models: [large, mid, small] });
				const onLevel = vi.fn();
				render(<EffortHarness initial={on(large)} taskLevel="xhigh" onLevel={onLevel} next={[on(small), on(large)]} />);
				await waitFor(() => expect(onLevel).toHaveBeenLastCalledWith("xhigh"));
				expect(screen.getByLabelText("Effort")).toHaveTextContent("Extra high");
				await user.click(screen.getByRole("button", { name: "switch 0" }));
				await waitFor(() => expect(onLevel).toHaveBeenLastCalledWith(undefined));
				expect(screen.queryByLabelText("Effort")).toBeNull();
				await user.click(screen.getByRole("button", { name: "switch 1" }));
				await waitFor(() => expect(onLevel).toHaveBeenLastCalledWith("xhigh"));
				expect(screen.getByLabelText("Effort")).toHaveTextContent("Extra high");
			});

			it("stores Default when it shows Default for a task without a level", async () => {
				getAgentLiveModels.mockResolvedValue({ status: "resolved", models: [large] });
				const onLevel = vi.fn();
				render(<EffortHarness initial={on(large)} onLevel={onLevel} />);
				await waitFor(() => expect(onLevel).toHaveBeenLastCalledWith(null));
				expect(screen.getByLabelText("Effort")).toHaveTextContent("Default");
			});

			it("clamps like pi: the next level up, else the next one down", () => {
				expect(clampEffort("xhigh", ["off", "low", "high"])).toBe("high");
				expect(clampEffort("medium", ["off", "low", "high"])).toBe("high");
				expect(clampEffort("max", ["off", "low"])).toBe("low");
				expect(clampEffort("low", ["low", "high"])).toBe("low");
				expect(clampEffort("high", [])).toBeNull();
			});
		});

		it("shows no Effort row on a surface that does not take one", async () => {
			getAgentLiveModels.mockResolvedValue({ status: "resolved", models: [reasoning] });
			render(<Harness initial={{ agentId: DEV3_AGENT.id, configId: "dev3-never-ask|model=anthropic/fable-5" }} accountId="acct-work" />);
			await waitFor(() => expect(getAgentLiveModels).toHaveBeenCalled());
			expect(screen.queryByLabelText("Effort")).toBeNull();
		});
	});
});

describe("AgentConfigPicker — a favorite the current dev3 account does not serve switches accounts", () => {
	const levels = ["off", "low", "medium", "high"];
	const model = (provider: string, id: string, name: string) => ({ selector: `${provider}/${id}`, provider, id, name, thinkingLevels: levels });
	const bedrockAstra = model("amazon-bedrock", "global.openai.gpt-6.3-astra", "GPT-6.3 Astra (Global)");
	const bedrockOpus = model("amazon-bedrock", "global.anthropic.claude-opus-5-5", "Claude Opus 5.5 (Global)");
	const opus = model("anthropic", "claude-opus-5-5", "Claude Opus 5.5");
	const favorite = "dev3-ask-changes|model=anthropic/claude-opus-5-5";
	const favoriteRow = "dev3 Agent · claude-opus-5-5 · Ask before changing tools · Medium";
	const start = `dev3-never-ask|model=${bedrockAstra.selector}`;
	const account = (id: string, label: string, provider: string, createdAt: number) => ({ id, label, signIns: [{ provider, type: "oauth" }], createdAt });
	const bedrock = account("acct-bedrock", "Amazon Bedrock", "amazon-bedrock", 1);
	const max = account("acct-max", "Claude Max", "anthropic", 2);
	const pro = account("acct-pro", "Claude Pro", "anthropic", 3);

	function SwitchHarness({ onSelect, onLevel, onAccount }: { onSelect: (next: AgentConfigSelection) => void; onLevel: (level: string | null | undefined) => void; onAccount: (id: string | null | undefined) => void }) {
		const [sel, setSel] = useState<AgentConfigSelection>({ agentId: DEV3_AGENT.id, configId: start });
		const [level, setLevel] = useState<HarnessThinkingLevel | null | undefined>("low");
		const [accountId, setAccountId] = useState<string | null | undefined>("acct-bedrock");
		return (
			<I18nProvider>
				<AgentConfigPicker
					idPrefix="test"
					agents={[claude, DEV3_AGENT]}
					agentId={sel.agentId}
					configId={sel.configId}
					accountId={accountId}
					onAccountChange={(id) => {
						setAccountId(id);
						onAccount(id);
					}}
					onChange={(picked) => {
						setSel(picked);
						onSelect(picked);
					}}
					thinkingLevel={level}
					onThinkingLevelChange={(picked) => {
						setLevel(picked);
						onLevel(picked);
					}}
					showFavorites
					favorites={[{ agentId: DEV3_AGENT.id, configId: favorite, uses: 0, lastUsedAt: 1, harnessThinkingLevel: "medium" }]}
				/>
			</I18nProvider>
		);
	}

	function listsByAccount(lists: Record<string, unknown[] | Promise<unknown>>) {
		getAgentLiveModels.mockImplementation(({ accountId }: { accountId?: string }) => {
			const list = lists[accountId ?? ""];
			return list instanceof Promise ? list : Promise.resolve({ status: "resolved", models: list ?? [] });
		});
	}

	async function applyFavorite() {
		const user = userEvent.setup();
		const spies = { onSelect: vi.fn(), onLevel: vi.fn(), onAccount: vi.fn() };
		render(<SwitchHarness {...spies} />);
		expect(await screen.findByLabelText("Effort")).toHaveTextContent("Low");
		await user.click(screen.getByRole("button", { name: "Favorites" }));
		await user.click(await screen.findByRole("menuitemradio", { name: favoriteRow }));
		return spies;
	}

	it("moves the Bedrock repro to the first Claude account, applies the model with its effort, and names the account (masked)", async () => {
		listHarnessAccounts.mockResolvedValue({ accounts: [bedrock, max, pro], defaultId: "acct-bedrock" });
		listsByAccount({ "acct-bedrock": [bedrockAstra, bedrockOpus], "acct-max": [opus], "acct-pro": [opus] });
		const { onSelect, onLevel, onAccount } = await applyFavorite();
		await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith({ agentId: DEV3_AGENT.id, configId: favorite }));
		expect(onAccount).toHaveBeenCalledWith("acct-max");
		expect(onLevel).toHaveBeenLastCalledWith("medium");
		expect(screen.getByLabelText("Effort")).toHaveTextContent("Medium");
		expect(toastInfo).toHaveBeenCalledTimes(1);
		expect(toastInfo).toHaveBeenCalledWith("Switched to the Claude Max account to apply Claude Opus 5.5.", { privateText: "Claude Max" });
	});

	it("prefers the default account when it serves the favorite's provider", async () => {
		listHarnessAccounts.mockResolvedValue({ accounts: [bedrock, max, pro], defaultId: "acct-pro" });
		listsByAccount({ "acct-bedrock": [bedrockAstra, bedrockOpus], "acct-max": [opus], "acct-pro": [opus] });
		const { onSelect, onAccount } = await applyFavorite();
		await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith({ agentId: DEV3_AGENT.id, configId: favorite }));
		expect(onAccount).toHaveBeenCalledWith("acct-pro");
		expect(onAccount).not.toHaveBeenCalledWith("acct-max");
	});

	it("keeps today's toast and selection when no account serves the provider (Bedrock never stands in for anthropic)", async () => {
		listHarnessAccounts.mockResolvedValue({ accounts: [bedrock, account("acct-codex", "ChatGPT", "openai-codex", 2)], defaultId: "acct-bedrock" });
		listsByAccount({ "acct-bedrock": [bedrockAstra, bedrockOpus] });
		const { onSelect, onLevel, onAccount } = await applyFavorite();
		expect(toastInfo).toHaveBeenCalledWith("claude-opus-5-5 is not available on this account, so the favorite was not applied.");
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 20));
		});
		expect(onAccount).not.toHaveBeenCalled();
		expect(onSelect).not.toHaveBeenCalled();
		expect(onLevel).not.toHaveBeenCalledWith("medium");
	});

	it("waits for the new account's list instead of letting the old pick fall back to its bare mode (livePickGone race)", async () => {
		listHarnessAccounts.mockResolvedValue({ accounts: [bedrock, max], defaultId: "acct-bedrock" });
		let release: (value: unknown) => void = () => {};
		listsByAccount({ "acct-bedrock": [bedrockAstra, bedrockOpus], "acct-max": new Promise((resolve) => (release = resolve)) });
		const { onSelect, onLevel, onAccount } = await applyFavorite();
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 20));
		});
		expect(onSelect).not.toHaveBeenCalled();
		expect(onAccount).not.toHaveBeenCalled();
		await act(async () => release({ status: "resolved", models: [opus] }));
		await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith({ agentId: DEV3_AGENT.id, configId: favorite }));
		expect(onSelect).toHaveBeenCalledTimes(1);
		expect(onLevel).not.toHaveBeenCalledWith(undefined);
		expect(onLevel).toHaveBeenLastCalledWith("medium");
	});

	async function settle() {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 20));
		});
	}

	function expectNothingChanged({ onSelect, onLevel, onAccount }: { onSelect: ReturnType<typeof vi.fn>; onLevel: ReturnType<typeof vi.fn>; onAccount: ReturnType<typeof vi.fn> }) {
		expect(onAccount).not.toHaveBeenCalled();
		expect(onSelect).not.toHaveBeenCalled();
		expect(onLevel).not.toHaveBeenCalled();
		expect(screen.getByLabelText("Effort")).toHaveTextContent("Low");
	}

	it("never touches the account or the selection when the other account lacks the model too", async () => {
		listHarnessAccounts.mockResolvedValue({ accounts: [bedrock, max], defaultId: "acct-bedrock" });
		listsByAccount({ "acct-bedrock": [bedrockAstra, bedrockOpus], "acct-max": [model("anthropic", "fable-5", "Fable 5")] });
		const spies = await applyFavorite();
		await waitFor(() => expect(toastInfo).toHaveBeenCalledWith("claude-opus-5-5 is not available on this account, so the favorite was not applied."));
		await settle();
		expectNothingChanged(spies);
	});

	describe("while the other account's list loads (review 2852)", () => {
		function pendingLists() {
			const releases: Array<(value: unknown) => void> = [];
			getAgentLiveModels.mockImplementation(({ accountId }: { accountId?: string }) =>
				accountId === "acct-max" ? new Promise((resolve) => releases.push(resolve)) : Promise.resolve({ status: "resolved", models: [bedrockAstra, bedrockOpus] }),
			);
			return releases;
		}

		beforeEach(() => {
			listHarnessAccounts.mockResolvedValue({ accounts: [bedrock, max], defaultId: "acct-bedrock" });
		});

		it("keeps the old account, model and effort together, so a launch during the wait sends the old pair (point 1)", async () => {
			pendingLists();
			const spies = await applyFavorite();
			await settle();
			expectNothingChanged(spies);
			expect(toastInfo).not.toHaveBeenCalled();
		});

		it("says so and changes nothing when the list cannot be read (point 2)", async () => {
			const releases = pendingLists();
			const spies = await applyFavorite();
			await waitFor(() => expect(releases).toHaveLength(1));
			await act(async () => releases[0]({ status: "unknown" }));
			await waitFor(() => expect(toastInfo).toHaveBeenCalledWith("claude-opus-5-5 is not available on this account, so the favorite was not applied."));
			await settle();
			expectNothingChanged(spies);
		});

		it("drops the favorite when the user picks by hand before the list arrives (point 3)", async () => {
			const releases = pendingLists();
			const spies = await applyFavorite();
			const user = userEvent.setup();
			await user.click(screen.getByLabelText("Effort"));
			await user.click(await screen.findByRole("option", { name: "High" }));
			await act(async () => releases[0]({ status: "resolved", models: [opus] }));
			await settle();
			expect(spies.onAccount).not.toHaveBeenCalled();
			expect(spies.onSelect).not.toHaveBeenCalled();
			expect(spies.onLevel).toHaveBeenLastCalledWith("high");
			expect(toastInfo).not.toHaveBeenCalled();
		});

		it("applies a repeated click once, on the newest answer, and ignores the stale one (point 3)", async () => {
			const releases = pendingLists();
			const spies = await applyFavorite();
			const user = userEvent.setup();
			await user.click(screen.getByRole("button", { name: "Favorites" }));
			await user.click(await screen.findByRole("menuitemradio", { name: favoriteRow }));
			await waitFor(() => expect(releases).toHaveLength(2));
			await act(async () => releases[1]({ status: "resolved", models: [opus] }));
			await waitFor(() => expect(spies.onSelect).toHaveBeenLastCalledWith({ agentId: DEV3_AGENT.id, configId: favorite }));
			await act(async () => releases[0]({ status: "resolved", models: [] }));
			await settle();
			expect(spies.onAccount).toHaveBeenLastCalledWith("acct-max");
			expect(spies.onLevel).toHaveBeenLastCalledWith("medium");
			expect(toastInfo).toHaveBeenCalledTimes(1);
			expect(toastInfo).toHaveBeenCalledWith("Switched to the Claude Max account to apply Claude Opus 5.5.", { privateText: "Claude Max" });
		});
	});

	it("prefers a subscription account over an earlier API-key one for the provider", async () => {
		const apiKey = { id: "acct-key", label: "Anthropic API", signIns: [{ provider: "anthropic", type: "api_key" }], createdAt: 2 };
		listHarnessAccounts.mockResolvedValue({ accounts: [bedrock, apiKey, max], defaultId: "acct-bedrock" });
		listsByAccount({ "acct-bedrock": [bedrockAstra, bedrockOpus], "acct-key": [opus], "acct-max": [opus] });
		const { onSelect, onAccount } = await applyFavorite();
		await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith({ agentId: DEV3_AGENT.id, configId: favorite }));
		expect(onAccount).toHaveBeenCalledWith("acct-max");
		expect(onAccount).not.toHaveBeenCalledWith("acct-key");
	});

	it("also switches when the current account's list arrives after the click without the model", async () => {
		listHarnessAccounts.mockResolvedValue({ accounts: [bedrock, max], defaultId: "acct-bedrock" });
		let release: (value: unknown) => void = () => {};
		const late = new Promise((resolve) => (release = resolve));
		listsByAccount({ "acct-bedrock": late, "acct-max": [opus] });
		const user = userEvent.setup();
		const onSelect = vi.fn();
		const onAccount = vi.fn();
		render(<SwitchHarness onSelect={onSelect} onLevel={() => {}} onAccount={onAccount} />);
		await user.click(screen.getByRole("button", { name: "Favorites" }));
		await user.click(await screen.findByRole("menuitemradio", { name: favoriteRow }));
		await act(async () => release({ status: "resolved", models: [bedrockAstra, bedrockOpus] }));
		await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith({ agentId: DEV3_AGENT.id, configId: favorite }));
		expect(onAccount).toHaveBeenCalledWith("acct-max");
		expect(screen.getByLabelText("Effort")).toHaveTextContent("Medium");
		expect(toastInfo).toHaveBeenCalledWith("Switched to the Claude Max account to apply Claude Opus 5.5.", { privateText: "Claude Max" });
	});
});
