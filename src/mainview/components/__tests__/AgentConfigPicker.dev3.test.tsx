import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

const getAgentLiveModels = vi.fn();
const openHarnessSignIn = vi.fn();
const listHarnessAccounts = vi.fn();
const listHarnessModels = vi.fn();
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
			listHarnessModels: (...args: unknown[]) => listHarnessModels(...args),
			openHarnessSignIn: (...args: unknown[]) => openHarnessSignIn(...args),
		},
	},
}));
vi.mock("../global-settings/HarnessSignInModal", () => ({
	default: ({ account }: { account: { label: string } | null }) => <div data-testid="harness-sign-in">{account?.label ?? "new"}</div>,
}));
vi.mock("../ConnectProviderModal", () => ({ default: () => <div data-testid="connect-provider-modal" /> }));

import AgentConfigPicker, { type AgentConfigSelection } from "../AgentConfigPicker";
import type { HarnessThinkingLevel } from "../../../shared/harness-conversation";
import { _resetHarnessModels } from "../../harness/model-lists";
import { I18nProvider } from "../../i18n";
import { DEV3_AGENT } from "../../../shared/dev3-agent";
import type { CodingAgent, FavoriteAgentConfig } from "../../../shared/types";
import { OWN_AGENT_NAME } from "../../../shared/own-agent-name";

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

function Harness({ initial, accountId, onChange, onAccountChange, favorites, onToggleFavorite }: { onToggleFavorite?: (...favorite: unknown[]) => void; favorites?: FavoriteAgentConfig[]; initial: AgentConfigSelection; accountId?: string | null; onChange?: (n: AgentConfigSelection) => void; onAccountChange?: (id: string | null | undefined) => void }) {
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
				showFavorites={!!favorites}
				favorites={favorites}
				onToggleFavorite={onToggleFavorite}
				onChange={(next) => {
					setSel(next);
					onChange?.(next);
				}}
			/>
		</I18nProvider>
	);
}

const option = ({ selector: _selector, ...model }: Record<string, unknown>) => model;
/** Every dev3 account lists these. */
const serve = (models: Array<Record<string, unknown>>) => void listHarnessModels.mockResolvedValue(models.map(option));

beforeEach(() => {
	_resetHarnessModels();
	getAgentLiveModels.mockReset().mockResolvedValue({ status: "unknown" });
	listHarnessModels.mockReset();
	serve([{ provider: "anthropic", id: "fable-5", name: "Fable 5" }]);
	openHarnessSignIn.mockReset().mockResolvedValue({ sessionId: "s1", phase: "choose" });
	listHarnessAccounts.mockReset().mockResolvedValue(accounts);
	toastInfo.mockReset();
});

describe("AgentConfigPicker — dev3", () => {
	it("never carries a harness account to an agent without accounts", async () => {
		// Neither has a terminal account kind, so comparing base commands alone would keep it.
		const user = userEvent.setup();
		const onAccountChange = vi.fn();
		render(<Harness initial={{ agentId: DEV3_AGENT.id, configId: "dev3-never-ask" }} accountId="acct-work" onAccountChange={onAccountChange} />);
		await screen.findByText("“Work”");

		await user.click(screen.getByLabelText("Agent"));
		await user.click(await screen.findByText("Gemini"));

		expect(onAccountChange).toHaveBeenCalledWith(undefined);
	});

	it("keeps a favorite on its own account when only another account serves its model", async () => {
		const user = userEvent.setup();
		listHarnessModels.mockImplementation(async ({ accountId }: { accountId: string }) => [accountId === "acct-home" ? { provider: "openai-codex", id: "gpt-6", name: "GPT 6" } : { provider: "anthropic", id: "fable-5", name: "Fable 5" }]);
		const onAccountChange = vi.fn();
		const favorite = { agentId: DEV3_AGENT.id, configId: "dev3-never-ask|model=openai-codex/gpt-6", uses: 0, lastUsedAt: 1, account: "acct-work" };
		render(<Harness initial={{ agentId: DEV3_AGENT.id, configId: "dev3-never-ask|model=anthropic/fable-5" }} accountId="acct-work" onAccountChange={onAccountChange} favorites={[favorite]} />);
		await user.click(screen.getByRole("button", { name: "Favorites" }));
		await user.click(await screen.findByRole("menuitemradio", { name: /GPT 6/ }));
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
		expect(onAccountChange.mock.calls.map(([id]) => id)).toEqual(["acct-work"]);
	});

	it("saves a favorite on the default account the row shows, also beside one that names no account", async () => {
		const user = userEvent.setup();
		const onToggleFavorite = vi.fn();
		const configId = "dev3-never-ask|model=anthropic/fable-5";
		let read = (_: typeof accounts) => {};
		listHarnessAccounts.mockReturnValue(new Promise((resolve) => (read = resolve)));
		render(<Harness initial={{ agentId: DEV3_AGENT.id, configId }} favorites={[{ agentId: DEV3_AGENT.id, configId, uses: 3, lastUsedAt: 1 }]} onToggleFavorite={onToggleFavorite} />);
		await user.click(screen.getByRole("button", { name: "Favorites" }));
		// Until the accounts are read nobody knows whose favorite it would be.
		expect(screen.queryByRole("menuitem", { name: /Save as favorite/ })).toBeNull();
		await act(async () => read(accounts));
		await user.click(screen.getByRole("menuitem", { name: /Save as favorite/ }));
		expect(onToggleFavorite.mock.calls).toEqual([[DEV3_AGENT.id, configId, null, "acct-home"]]);
	});

	it("keeps the sign-in a favorite's own account pays with, not the one of the account the dialog is on", async () => {
		const user = userEvent.setup();
		listHarnessAccounts.mockResolvedValue({ accounts: [{ id: "sub", label: "Sub", signIns: [{ provider: "openai-codex", type: "oauth" }], createdAt: 1 }, { id: "key", label: "Key", signIns: [{ provider: "openai", type: "api_key" }], createdAt: 2 }], defaultId: "sub" });
		listHarnessModels.mockImplementation(async ({ accountId }: { accountId: string }) => [{ provider: accountId === "sub" ? "openai-codex" : "openai", id: "gpt-6", name: "GPT 6" }]);
		const onChange = vi.fn();
		const configId = "dev3-never-ask|model=openai/gpt-6";
		render(<Harness initial={{ agentId: DEV3_AGENT.id, configId: "dev3-never-ask|model=openai-codex/gpt-6" }} accountId="sub" onChange={onChange} favorites={[{ agentId: DEV3_AGENT.id, configId, uses: 0, lastUsedAt: 1, account: "key" }]} />);
		await user.click(screen.getByRole("button", { name: "Favorites" }));
		await user.click(await screen.findByRole("menuitemradio", { name: /GPT 6/ }));
		expect(onChange).toHaveBeenCalledWith({ agentId: DEV3_AGENT.id, configId });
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
			serve([reasoning, plain]);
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
			serve([reasoning, plain]);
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
			expect(onToggleFavorite).toHaveBeenCalledWith(DEV3_AGENT.id, live, "high", "acct-work");
			const saved = screen.getByRole("menuitemradio", { name: /Fable 5 · Never ask · Low/ });
			expect(saved).toHaveAttribute("aria-checked", "false");
			await user.click(saved);
			expect(onLevel).toHaveBeenLastCalledWith("low");
			expect(screen.getByLabelText("Effort")).toHaveTextContent("Low");
		});

		describe("applying a favorite on an account that keys its model differently (review 2842 point 1)", () => {
			const levels = ["off", "low", "medium", "high"];
			const model = (provider: string, id: string, name: string) => ({ selector: `${provider}/${id}`, provider, id, name, thinkingLevels: levels });

			it("keeps the selection and says so when the account does not list the favorite's model (the Bedrock account repro)", async () => {
				const user = userEvent.setup();
				const astra = model("amazon-bedrock", "global.openai.gpt-6.3-astra", "GPT-6.3 Astra (Global)");
				serve([astra, model("amazon-bedrock", "global.anthropic.claude-opus-5-5", "Claude Opus 5.5 (Global)")]);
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
				await user.click(await screen.findByRole("menuitemradio", { name: `${OWN_AGENT_NAME} · claude-opus-5-5 · Ask before changing tools · Medium` }));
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
			const astra = model("openai-codex", "gpt-6.3-astra", "GPT-6.3 Astra");
			const favorite: FavoriteAgentConfig = { agentId: DEV3_AGENT.id, configId: "dev3-never-ask|model=openai/gpt-6.3-astra", uses: 1, lastUsedAt: 1, harnessThinkingLevel: "high" };
			const starts: Array<[string, AgentConfigSelection]> = [
				["Claude", { agentId: claude.id, configId: "c-default" }],
				[OWN_AGENT_NAME, { agentId: DEV3_AGENT.id, configId: "dev3-never-ask" }],
			];
			const settle = () => act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 20));
			});

			/** Every list request stays open until `arrive`, which also answers later ones. */
			function lateList() {
				let arrive!: (models: unknown[]) => void;
				const list = new Promise((resolve) => {
					arrive = (models) => resolve((models as Array<Record<string, unknown>>).map(option));
				});
				listHarnessModels.mockReturnValue(list);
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

			it("never takes another provider's model of the same id for the favorite", async () => {
				const arrive = lateList();
				const onSelect = vi.fn();
				render(<EffortHarness initial={starts[0][1]} onLevel={() => {}} onSelect={onSelect} favorites={[favorite]} />);
				await applyFavorite(/gpt-6.3-astra/);
				await arrive([astra, model("azure", "gpt-6.3-astra", "GPT-6.3 Astra")]);
				expect(onSelect).toHaveBeenLastCalledWith({ agentId: DEV3_AGENT.id, configId: "dev3-never-ask|model=openai-codex/gpt-6.3-astra" });
			});
		});

		it("drops the pick for a model without levels and for another agent, so the launch keeps the task's own", async () => {
			serve([reasoning, plain]);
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
				serve([large, mid, small]);
				const onLevel = vi.fn();
				render(<EffortHarness initial={on(large)} level="xhigh" onLevel={onLevel} next={[on(mid)]} />);
				expect(await screen.findByLabelText("Effort")).toHaveTextContent("Extra high");
				await user.click(screen.getByRole("button", { name: "switch 0" }));
				await waitFor(() => expect(onLevel).toHaveBeenLastCalledWith("high"));
				expect(screen.getByLabelText("Effort")).toHaveTextContent("High");
			});
		});
	});
});
