import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AgentSettingsSection from "../AgentSettingsSection";
import { I18nProvider } from "../../../i18n";
import { DEFAULT_AGENTS, type CodingAgent, type GlobalSettings } from "../../../../shared/types";
import { DEV3_AGENT, withDev3Agent } from "../../../../shared/dev3-agent";

// The section renders AgentConfigPicker → AgentAccountIndicator, which lists
// managed agent accounts. Empty registries keep the indicator hidden here.
vi.mock("../../../rpc", () => ({
	api: {
		request: {
			getCoordinatorDev3Block: vi.fn().mockResolvedValue(null),
			listHarnessAccounts: vi.fn(async () => ({ accounts: [], defaultId: null })),
			listAgentAccounts: vi.fn(() =>
				Promise.resolve({
					claude: { accounts: [], activeId: null, systemConfigDir: "/home/me/.claude", systemIdentity: null },
					codex: { accounts: [], activeId: null, currentIdentity: null },
				}),
			),
			setActiveAgentAccount: vi.fn(),
			toggleFavoriteAgent: vi.fn(() => Promise.resolve({})),
			listBedrockAccounts: vi.fn(async () => []),
			listAwsProfiles: vi.fn(() => Promise.resolve({ profiles: [], source: { kind: "default" } })),
			modelCatalogGet: vi.fn(() => Promise.resolve({ providers: [], models: [] })),
		},
	},
}));

vi.mock("../../../toast", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

/** Identity translator: keys render verbatim, and `t.plural` answers with the
 *  suffixed key so a plural call is as assertable as a plain one. */
const identityT = Object.assign((key: string) => key, {
	plural: (key: string, count: number) => key + (count === 1 ? "_one" : "_other"),
});

const baseSettings: GlobalSettings = {
	defaultAgentId: "builtin-claude",
	defaultConfigId: "claude-auto-opus48",
	taskSortOrder: "oldest-first",
	updateChannel: "stable",
};

/** Apply a partial patch to the Claude agent in DEFAULT_AGENTS for a test render. */
function agentsWithClaude(patch: Partial<CodingAgent>): CodingAgent[] {
	return DEFAULT_AGENTS.map((a) =>
		a.baseCommand === "claude" ? { ...a, ...patch } : a,
	);
}

function renderSection(claudePatch: Partial<CodingAgent> = {}, onAgentsChange = vi.fn()) {
	render(
		<I18nProvider>
			<AgentSettingsSection
				t={identityT as never}
				agents={agentsWithClaude(claudePatch)}
				globalSettings={baseSettings}
				availability={{ results: [], checking: false, reload: vi.fn() }}
				onAgentsChange={onAgentsChange}
				onDefaultAgentChange={vi.fn()}
				onDefaultConfigChange={vi.fn()}
				onDefaultAccountChange={vi.fn()}
				onCoordinatorAccountChange={vi.fn()}
				onCoordinatorDefaultChange={vi.fn()}
				onOpenAgent={vi.fn()}
			/>
		</I18nProvider>,
	);
	return onAgentsChange;
}

describe("AgentSettingsSection — default agent", () => {
	it("writes nothing just because a Bedrock agent is the default, with no profiles or with a default that is gone", async () => {
		const onAgentsChange = renderSection({ llmProvider: "bedrock", providerConfig: { bedrock: { profiles: [{ name: "og", awsProfile: "og" }], defaultProfile: "gone" } } });
		await screen.findAllByText("gone");
		renderSection({ llmProvider: "bedrock" }, onAgentsChange);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(onAgentsChange).not.toHaveBeenCalled();
	});
});

describe("AgentSettingsSection — dev3", () => {
	const renderCoordinator = (settings: Partial<GlobalSettings>, on = true) => {
		const onCoordinatorDefaultChange = vi.fn();
		render(
			<I18nProvider>
				<AgentSettingsSection
					t={identityT as never}
					agents={on ? withDev3Agent(DEFAULT_AGENTS) : DEFAULT_AGENTS}
					globalSettings={{ ...baseSettings, experimentalOwnHarness: on, ...settings }}
					availability={{ results: [], checking: false, reload: vi.fn() }}
					onAgentsChange={vi.fn()}
					onDefaultAgentChange={vi.fn()}
					onDefaultConfigChange={vi.fn()}
					onDefaultAccountChange={vi.fn()}
					onCoordinatorAccountChange={vi.fn()}
					onCoordinatorDefaultChange={onCoordinatorDefaultChange}
					onOpenAgent={vi.fn()}
				/>
			</I18nProvider>,
		);
		return { onCoordinatorDefaultChange, harness: () => document.getElementById("coordinator-agent-harness") as HTMLElement };
	};

	it("starts coordinators on dev3 in Bypass, stock Claude saved earlier included, and offers every harness", async () => {
		const user = userEvent.setup();
		const { harness, onCoordinatorDefaultChange } = renderCoordinator({ coordinatorAgentId: "builtin-claude", coordinatorConfigId: "claude-auto-opus56-medium" });
		expect(harness().textContent).toContain(DEV3_AGENT.name);
		expect(document.getElementById("coordinator-agent-mode")?.textContent).toContain("Bypass permissions");
		await user.click(harness());
		await user.click(Array.from(document.querySelectorAll("[role=option]")).find((o) => o.textContent?.startsWith("Codex")) as HTMLElement);
		expect(onCoordinatorDefaultChange).toHaveBeenCalledWith("builtin-codex", expect.any(String));
	});
});

