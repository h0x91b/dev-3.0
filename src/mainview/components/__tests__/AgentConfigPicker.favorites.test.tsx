import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			listAgentAccounts: vi.fn().mockResolvedValue({
				claude: { accounts: [], activeId: null, systemConfigDir: "/home/me/.claude", systemIdentity: null },
				codex: { accounts: [], activeId: null, currentIdentity: null },
			}),
			setActiveAgentAccount: vi.fn(),
		},
	},
}));

import AgentConfigPicker, { type AgentConfigSelection } from "../AgentConfigPicker";
import { I18nProvider } from "../../i18n";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import type { CodingAgent, FavoriteAgentConfig } from "../../../shared/types";

const claudeAgent: CodingAgent = {
	id: "builtin-claude",
	name: "Claude",
	baseCommand: "claude",
	configurations: [
		{ id: "fable-auto-medium", name: "Auto (Fable 5, Medium)", model: "claude-fable-5", permissionMode: "auto", effort: "medium" },
		{ id: "opus-bypass-xhigh", name: "Bypass (Opus 4.8, X-High)", model: "claude-opus-4-8[1m]", permissionMode: "bypassPermissions", effort: "xhigh" },
	],
	defaultConfigId: "fable-auto-medium",
};
const codexAgent: CodingAgent = {
	id: "builtin-codex",
	name: "Codex",
	baseCommand: "codex",
	configurations: [{ id: "codex-default", name: "Default (GPT-5.5)", model: "gpt-5.5" }],
	defaultConfigId: "codex-default",
};
const agents = [claudeAgent, codexAgent];

const fav = (agentId: string, configId: string, uses = 0, lastUsedAt = 0): FavoriteAgentConfig => ({ agentId, configId, uses, lastUsedAt });

// Simulates the surrounding launch modal's own Escape handler so we can assert
// the picker stages Escape (closes its menu first, does not bubble to the modal).
function OuterEscape({ onEscape, children }: { onEscape: () => void; children: React.ReactNode }) {
	useEscapeKey(onEscape);
	return <>{children}</>;
}

function Harness({
	initial,
	favorites = [],
	showFavorites = true,
	onChange,
	onToggleFavorite,
	onOuterEscape,
}: {
	initial: AgentConfigSelection;
	favorites?: FavoriteAgentConfig[];
	showFavorites?: boolean;
	onChange?: (n: AgentConfigSelection) => void;
	onToggleFavorite?: (agentId: string, configId: string) => void;
	onOuterEscape?: () => void;
}) {
	const [sel, setSel] = useState(initial);
	const picker = (
		<AgentConfigPicker
			idPrefix="test"
			agents={agents}
			agentId={sel.agentId}
			configId={sel.configId}
			onChange={(next) => {
				setSel(next);
				onChange?.(next);
			}}
			showFavorites={showFavorites}
			favorites={favorites}
			onToggleFavorite={onToggleFavorite}
		/>
	);
	return (
		<I18nProvider>
			{onOuterEscape ? <OuterEscape onEscape={onOuterEscape}>{picker}</OuterEscape> : picker}
		</I18nProvider>
	);
}

let container: HTMLElement;
const buttons = () => Array.from(container.querySelectorAll("button")) as HTMLButtonElement[];
// The single Favorites column trigger (also the menu anchor). Always present when
// showFavorites, regardless of how many favorites exist.
const trigger = () => buttons().find((b) => b.getAttribute("aria-haspopup") === "menu");
const menu = () => screen.queryByRole("menu");
// top Save/Remove toggle row

describe("AgentConfigPicker — favorites", () => {
	it("clicking a menu item selects that combo (does not launch) and closes the menu", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		({ container } = render(
			<Harness
				initial={{ agentId: "builtin-claude", configId: "fable-auto-medium" }}
				favorites={[fav("builtin-codex", "codex-default", 1, 1)]}
				onChange={onChange}
			/>,
		));
		await user.click(trigger()!);
		const item = screen.getByRole("menuitemradio", { name: /Codex/ });
		await user.click(item);
		expect(onChange).toHaveBeenCalledWith({ agentId: "builtin-codex", configId: "codex-default" });
		expect(menu()).toBeNull();
	});

	it("applying a cross-harness favorite clears the previous harness's account (Claude ↔ Codex)", async () => {
		const user = userEvent.setup();
		const onAccountChange = vi.fn();
		const onChange = vi.fn();
		({ container } = render(
			<I18nProvider>
				<AgentConfigPicker
					idPrefix="test"
					agents={agents}
					agentId="builtin-claude"
					configId="fable-auto-medium"
					onChange={onChange}
					accountId="claude-account-1"
					onAccountChange={onAccountChange}
					showFavorites
					favorites={[fav("builtin-codex", "codex-default", 1, 1)]}
				/>
			</I18nProvider>,
		));
		await user.click(trigger()!);
		await user.click(screen.getByRole("menuitemradio", { name: /Codex/ }));
		expect(onAccountChange).toHaveBeenCalledWith(undefined);
		expect(onChange).toHaveBeenCalledWith({ agentId: "builtin-codex", configId: "codex-default" });

		onAccountChange.mockClear();
		onChange.mockClear();
		({ container } = render(
			<I18nProvider>
				<AgentConfigPicker
					idPrefix="test-rev"
					agents={agents}
					agentId="builtin-codex"
					configId="codex-default"
					onChange={onChange}
					accountId="codex-account-1"
					onAccountChange={onAccountChange}
					showFavorites
					favorites={[fav("builtin-claude", "opus-bypass-xhigh", 1, 1)]}
				/>
			</I18nProvider>,
		));
		await user.click(trigger()!);
		await user.click(screen.getByRole("menuitemradio", { name: /Claude/ }));
		expect(onAccountChange).toHaveBeenCalledWith(undefined);
		expect(onChange).toHaveBeenCalledWith({ agentId: "builtin-claude", configId: "opus-bypass-xhigh" });
	});

	it("drops the account when a same-agent favorite's command override crosses into another registry", async () => {
		const user = userEvent.setup();
		const claudeWithCodexPreset: CodingAgent = {
			...claudeAgent,
			configurations: [...claudeAgent.configurations, { id: "via-codex", name: "Via Codex", model: "gpt-5.5", baseCommandOverride: "codex" }],
		};
		const onAccountChange = vi.fn();
		({ container } = render(
			<I18nProvider>
				<AgentConfigPicker
					idPrefix="test"
					agents={[claudeWithCodexPreset, codexAgent]}
					agentId="builtin-claude"
					configId="fable-auto-medium"
					onChange={() => {}}
					accountId="claude-account-1"
					onAccountChange={onAccountChange}
					showFavorites
					favorites={[fav("builtin-claude", "via-codex", 1, 1)]}
				/>
			</I18nProvider>,
		));
		await user.click(trigger()!);
		await user.click(screen.getByRole("menuitemradio", { name: /Claude/ }));
		expect(onAccountChange).toHaveBeenCalledWith(undefined);
	});
});
