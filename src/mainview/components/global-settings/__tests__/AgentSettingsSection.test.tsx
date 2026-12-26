import { render, screen, within } from "@testing-library/react";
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
			checkAgentAvailability: vi.fn(() => Promise.resolve([])),
			setAgentBinaryPath: vi.fn(() => Promise.resolve()),
			clearAgentBinaryPath: vi.fn(() => Promise.resolve()),
			listAgentAccounts: vi.fn(() =>
				Promise.resolve({
					claude: { accounts: [], activeId: null, systemConfigDir: "/home/me/.claude", systemIdentity: null },
					codex: { accounts: [], activeId: null, currentIdentity: null },
				}),
			),
			setActiveAgentAccount: vi.fn(),
			toggleFavoriteAgent: vi.fn(() => Promise.resolve({})),
			// The preset editor asks for the model catalog; an empty one keeps the
			// roles block hidden, which is this suite's subject.
			listBedrockAccounts: vi.fn(async () => []),
			listAwsProfiles: vi.fn(() => Promise.resolve({ profiles: [], source: { kind: "default" } })),
			modelCatalogGet: vi.fn(() => Promise.resolve({ providers: [], models: [] })),
		},
	},
}));

vi.mock("../../../confirm", () => ({ confirm: vi.fn(() => Promise.resolve(true)) }));
vi.mock("../../../toast", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

import { confirm } from "../../../confirm";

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
				onAgentsChange={onAgentsChange}
				onDefaultAgentChange={vi.fn()}
				onDefaultConfigChange={vi.fn()}
				onDefaultAccountChange={vi.fn()}
				onCoordinatorAccountChange={vi.fn()}
				onCoordinatorDefaultChange={vi.fn()}
				onGlobalSettingsChange={vi.fn()}
			/>
		</I18nProvider>,
	);
	return onAgentsChange;
}

/** The open Select's options. Querying the whole page by role cost ~55 ms per lookup here. */
function openListbox() {
	const trigger = document.querySelector('[aria-expanded="true"][aria-controls]');
	const listbox = trigger && document.getElementById(trigger.getAttribute("aria-controls")!);
	if (!listbox) throw new Error("no Select is open");
	return within(listbox);
}

/** Point the library's one detail pane at an agent (its own settings, not a preset),
 *  which is what renders the provider section. */
async function expandAgent(user: ReturnType<typeof userEvent.setup>, name: string) {
	const trigger = document.getElementById("agent-library-agent");
	if (!trigger) throw new Error("agent library select is missing");
	await user.click(trigger);
	await user.click(openListbox().getByRole("option", { name: new RegExp(name) }));
}

/** Pull the patched Claude agent out of the last onAgentsChange call. */
function lastClaude(onAgentsChange: ReturnType<typeof vi.fn>): CodingAgent {
	const calls = onAgentsChange.mock.calls;
	const updated = calls[calls.length - 1][0] as CodingAgent[];
	return updated.find((a) => a.baseCommand === "claude")!;
}

describe("AgentSettingsSection — per-agent provider selector", () => {
	it("selecting Bedrock persists llmProvider on the Claude agent", async () => {
		const user = userEvent.setup();
		const onAgentsChange = renderSection();
		await expandAgent(user, "Claude");
		await user.click(screen.getByRole("button", { name: "settings.providerBedrock" }));
		expect(lastClaude(onAgentsChange).llmProvider).toBe("bedrock");
	});

	it("editing a model-table row writes a per-model override keyed by alias", async () => {
		const user = userEvent.setup();
		const onAgentsChange = renderSection({ llmProvider: "bedrock" });
		await expandAgent(user, "Claude");
		const input = screen.getByPlaceholderText("global.anthropic.claude-opus-4-8[1m]");
		await user.type(input, "z");
		const override = lastClaude(onAgentsChange).providerConfig?.bedrock?.modelOverrides?.[
			"claude-opus-4-8[1m]"
		];
		expect(override).toContain("z");
	});

	it("reads a stored apac geo as global instead of deriving a dead id", async () => {
		const user = userEvent.setup();
		renderSection({ llmProvider: "bedrock", providerConfig: { bedrock: { geo: "apac" as never } } });
		await expandAgent(user, "Claude");
		expect(screen.getByPlaceholderText("global.anthropic.claude-opus-4-8[1m]")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "apac" })).toBeNull();
	});

	it("writes nothing just because a Bedrock agent is the default, with no profiles or with a default that is gone", async () => {
		const onAgentsChange = renderSection({ llmProvider: "bedrock", providerConfig: { bedrock: { profiles: [{ name: "og", awsProfile: "og" }], defaultProfile: "gone" } } });
		await screen.findAllByText("gone");
		renderSection({ llmProvider: "bedrock" }, onAgentsChange);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(onAgentsChange).not.toHaveBeenCalled();
	});
});

/** Select one preset's row by id — list position follows release dates, so it moves. */
async function openPreset(user: ReturnType<typeof userEvent.setup>, configId: string) {
	await user.click(presetRow(configId)!);
}

describe("AgentSettingsSection — preset library", () => {
	it("deleting a preset asks first and only then removes it", async () => {
		const user = userEvent.setup();
		const onAgentsChange = renderSection();
		await openPreset(user, "claude-auto-fable51-medium");
		await user.click(screen.getByRole("button", { name: "settings.deleteConfig" }));

		expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ danger: true }));
		expect(
			lastClaude(onAgentsChange).configurations.some((c) => c.id === "claude-auto-fable51-medium"),
		).toBe(false);
	});

	it("keeps a preset when the confirmation is declined", async () => {
		vi.mocked(confirm).mockResolvedValueOnce(false);
		const user = userEvent.setup();
		const onAgentsChange = renderSection();
		await openPreset(user, "claude-auto-fable51-medium");
		await user.click(screen.getByRole("button", { name: "settings.deleteConfig" }));
		expect(onAgentsChange).not.toHaveBeenCalled();
	});
});

// Field-level editing moved here when Settings → Agents stopped being accordions;
// GlobalSettings.test.tsx keeps only the screen-level agent CRUD.
describe("AgentSettingsSection — preset fields", () => {
	const PRESET_ID = "claude-auto-fable51-medium";

	function editedPreset(onAgentsChange: ReturnType<typeof vi.fn>) {
		return lastClaude(onAgentsChange).configurations.find((c) => c.id === PRESET_ID);
	}

	it("writes the permission mode picked from the list", async () => {
		const user = userEvent.setup();
		const onAgentsChange = renderSection();
		await openPreset(user, "claude-auto-fable51-medium");

		await user.click(screen.getByLabelText("settings.configPermissionMode"));
		await user.click(openListbox().getByRole("option", { name: "settings.permPlan" }));

		expect(editedPreset(onAgentsChange)?.permissionMode).toBe("plan");
	});
});

/** The row the list renders for one preset — the same hook the section's own
 *  scroll-into-view uses. */
function presetRow(configId: string): HTMLElement | null {
	return document.querySelector(`[data-preset-row="${configId}"]`);
}

describe("AgentSettingsSection — dev3", () => {
	const renderCoordinator = (settings: Partial<GlobalSettings>, on = true) => {
		const onCoordinatorDefaultChange = vi.fn();
		render(
			<I18nProvider>
				<AgentSettingsSection
					t={identityT as never}
					agents={on ? withDev3Agent(DEFAULT_AGENTS) : DEFAULT_AGENTS}
					globalSettings={{ ...baseSettings, experimentalOwnHarness: on, ...settings }}
					onAgentsChange={vi.fn()}
					onDefaultAgentChange={vi.fn()}
					onDefaultConfigChange={vi.fn()}
					onDefaultAccountChange={vi.fn()}
					onCoordinatorAccountChange={vi.fn()}
					onCoordinatorDefaultChange={onCoordinatorDefaultChange}
					onGlobalSettingsChange={vi.fn()}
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

