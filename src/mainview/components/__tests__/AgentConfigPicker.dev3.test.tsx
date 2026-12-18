import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

const getAgentLiveModels = vi.fn();
const openHarnessSignIn = vi.fn();
const listHarnessAccounts = vi.fn();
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
import { I18nProvider } from "../../i18n";
import { setStreamerMode } from "../../streamer-mode";
import { DEV3_AGENT } from "../../../shared/dev3-agent";
import type { CodingAgent } from "../../../shared/types";

const claude: CodingAgent = { id: "builtin-claude", name: "Claude", baseCommand: "claude", configurations: [{ id: "c-default", name: "Default" }], defaultConfigId: "c-default" };
const gemini: CodingAgent = { id: "builtin-gemini", name: "Gemini", baseCommand: "gemini", configurations: [{ id: "g-default", name: "Default" }], defaultConfigId: "g-default" };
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
		expect(label).toHaveTextContent("ChatGPT · me@example.com");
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
			expect(within(menu).getByText("ChatGPT (Codex) (me@example.com)")).toHaveClass("streamer-private");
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

		function EffortHarness({ initial, level: start, onLevel }: { initial: AgentConfigSelection; level?: "high" | null; onLevel: (level: string | null | undefined) => void }) {
			const [sel, setSel] = useState(initial);
			const [level, setLevel] = useState<"off" | "low" | "high" | null | undefined>(start);
			return (
				<I18nProvider>
					<AgentConfigPicker
						idPrefix="test"
						agents={[claude, DEV3_AGENT]}
						agentId={sel.agentId}
						configId={sel.configId}
						accountId="acct-work"
						onAccountChange={() => {}}
						onChange={setSel}
						thinkingLevel={level}
						onThinkingLevelChange={(next) => {
							setLevel(next as typeof level);
							onLevel(next);
						}}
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

		it("shows no Effort row on a surface that does not take one", async () => {
			getAgentLiveModels.mockResolvedValue({ status: "resolved", models: [reasoning] });
			render(<Harness initial={{ agentId: DEV3_AGENT.id, configId: "dev3-never-ask|model=anthropic/fable-5" }} accountId="acct-work" />);
			await waitFor(() => expect(getAgentLiveModels).toHaveBeenCalled());
			expect(screen.queryByLabelText("Effort")).toBeNull();
		});
	});
});
