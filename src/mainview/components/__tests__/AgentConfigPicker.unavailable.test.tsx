import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getAgentAvailableModels = vi.fn();
vi.mock("../../rpc", () => ({
	api: {
		request: {
			listAgentAccounts: vi.fn().mockResolvedValue({
				claude: { accounts: [], activeId: null, systemConfigDir: "/home/me/.claude", systemIdentity: null },
				codex: { accounts: [], activeId: null, currentIdentity: null },
				omp: { accounts: [], activeId: null },
				agy: { accounts: [], activeId: null },
			}),
			setActiveAgentAccount: vi.fn(),
			modelCatalogGet: vi.fn().mockResolvedValue({ providers: [], models: [] }),
			getAgentAvailableModels: (...args: unknown[]) => getAgentAvailableModels(...args),
		},
	},
}));

const toastInfo = vi.fn();
vi.mock("../../toast", () => ({ toast: { info: (...args: unknown[]) => toastInfo(...args), error: vi.fn(), success: vi.fn() } }));

import AgentConfigPicker from "../AgentConfigPicker";
import { I18nProvider } from "../../i18n";
import { DEFAULT_AGENTS } from "../../../shared/types";

const codex = DEFAULT_AGENTS.find((a) => a.id === "builtin-codex")!;
const claude = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude")!;

function renderPicker() {
	render(
		<I18nProvider>
			<AgentConfigPicker idPrefix="test" agents={[codex]} agentId="builtin-codex" configId="codex-default" onChange={vi.fn()} />
		</I18nProvider>,
	);
}

function renderClaudePicker(accountId?: string) {
	render(
		<I18nProvider>
			<AgentConfigPicker
				idPrefix="test"
				agents={[claude]}
				agentId="builtin-claude"
				configId="claude-auto-opus55-medium"
				accountId={accountId}
				onAccountChange={vi.fn()}
				onChange={vi.fn()}
			/>
		</I18nProvider>,
	);
}

/** The list row, not the combobox trigger that may show the same label. */
function optionRow(label: string): HTMLElement {
	const row = screen
		.getAllByText(label)
		.map((el) => el.closest("button"))
		.find((button) => button && button.getAttribute("role") !== "combobox");
	if (!row) throw new Error(`no option row for ${label}`);
	return row;
}

beforeEach(() => {
	getAgentAvailableModels.mockReset();
	toastInfo.mockReset();
});

describe("AgentConfigPicker — models missing from the CLI catalog (#2515)", () => {
	it("words catalog absence neutrally, never as a plan restriction", async () => {
		getAgentAvailableModels.mockResolvedValue({ status: "resolved", unavailable: ["gpt-6.2-sol"] });
		const user = userEvent.setup();
		renderPicker();
		await waitFor(() => expect(getAgentAvailableModels).toHaveBeenCalled());

		await user.click(screen.getByLabelText("Model"));
		await waitFor(() => expect(optionRow("GPT-6.2 Sol")).toHaveAttribute("aria-disabled", "true"));
		expect(optionRow("GPT-6.2 Sol").textContent).toContain("Not available");
		expect(document.body.textContent).not.toMatch(/plan/i);

		await user.click(optionRow("GPT-6.2 Sol"));
		expect(toastInfo).toHaveBeenCalledWith(
			"The installed CLI doesn't list this model for the signed-in account. It may need a newer CLI or another account, or the model may have been retired.",
			expect.anything(),
		);
	});

	it("asks for a Codex update when a known CLI floor explains the absence", async () => {
		getAgentAvailableModels.mockResolvedValue({
			status: "resolved",
			unavailable: ["gpt-6-astra"],
			cliTooOld: { "gpt-6-astra": { installed: "0.152.0", required: "0.153.1" } },
		});
		const user = userEvent.setup();
		renderPicker();
		await waitFor(() => expect(getAgentAvailableModels).toHaveBeenCalled());

		await user.click(screen.getByLabelText("Model"));
		await waitFor(() => expect(optionRow("GPT-6 Astra").textContent).toContain("Update Codex"));

		await user.click(optionRow("GPT-6 Astra"));
		expect(toastInfo).toHaveBeenCalledWith(
			"This model needs Codex 0.153.1 or newer, and 0.152.0 is installed. Update Codex, then try again.",
			expect.anything(),
		);
	});

	it("greys out a Claude preset the account's organization does not allow, and says so", async () => {
		getAgentAvailableModels.mockResolvedValue({
			status: "resolved",
			unavailable: ["claude-opus-5-6[1m]"],
			notEntitled: ["claude-opus-5-6[1m]"],
		});
		const user = userEvent.setup();
		renderClaudePicker("enterprise");
		await waitFor(() => expect(getAgentAvailableModels).toHaveBeenCalledWith({ agentId: "builtin-claude", accountId: "enterprise" }));

		await user.click(screen.getByLabelText("Model"));
		await waitFor(() => expect(optionRow("Opus 5.6")).toHaveAttribute("aria-disabled", "true"));
		expect(optionRow("Opus 5.6").textContent).toContain("Not on this account");
		expect(optionRow("Opus 5.5")).not.toHaveAttribute("aria-disabled", "true");

		await user.click(optionRow("Opus 5.6"));
		expect(toastInfo).toHaveBeenCalledWith(
			"This account's organization doesn't allow this model, so Claude Code would run a different one. Pick another model or another account.",
			expect.anything(),
		);
	});

	it("asks with Auto as the account, so Claude judges nothing until the launch picks a login", async () => {
		getAgentAvailableModels.mockResolvedValue({ status: "unknown" });
		renderClaudePicker("auto");
		await waitFor(() => expect(getAgentAvailableModels).toHaveBeenCalledWith({ agentId: "builtin-claude", accountId: "auto" }));
	});
});
