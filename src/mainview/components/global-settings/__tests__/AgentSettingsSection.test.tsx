import { render, screen, waitFor, within } from "@testing-library/react";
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
			getAppVersion: vi.fn(() => Promise.resolve({ version: "1", channel: "stable", buildChannel: "dev", leanProtocolForcedByEnv: false })),
			modelCatalogGet: vi.fn(() => Promise.resolve({ providers: [], models: [] })),
		},
	},
}));

vi.mock("../../../confirm", () => ({ confirm: vi.fn(() => Promise.resolve(true)) }));
vi.mock("../../../toast", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

import { api } from "../../../rpc";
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
				onCoordinatorDefaultChange={vi.fn()}
				onGlobalSettingsChange={vi.fn()}
				onLeanProtocolToggle={vi.fn()}
				onHarnessResponseStyleChange={vi.fn()}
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
	// The stub `t` returns the key verbatim, so provider buttons are labeled by key.
	it("shows the provider toggle inside the expanded Claude agent", async () => {
		const user = userEvent.setup();
		renderSection();
		await expandAgent(user, "Claude");
		expect(screen.getByRole("button", { name: "settings.providerAnthropic" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "settings.providerBedrock" })).toBeTruthy();
	});

	it("shows the OpenAI/Bedrock toggle inside the expanded Codex agent (no geo selector)", async () => {
		const user = userEvent.setup();
		renderSection();
		await expandAgent(user, "Codex");
		expect(screen.getByRole("button", { name: "settings.providerOpenAI" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "settings.providerBedrock" })).toBeTruthy();
	});

	it("does NOT show a provider toggle for an agent with no registered backend (Gemini)", async () => {
		const user = userEvent.setup();
		renderSection();
		await expandAgent(user, "Gemini");
		// Gemini has no backend in the registry → no provider toggle.
		expect(screen.queryByRole("button", { name: "settings.providerBedrock" })).toBeNull();
	});

	it("selecting Bedrock persists llmProvider on the Claude agent", async () => {
		const user = userEvent.setup();
		const onAgentsChange = renderSection();
		await expandAgent(user, "Claude");
		await user.click(screen.getByRole("button", { name: "settings.providerBedrock" }));
		expect(lastClaude(onAgentsChange).llmProvider).toBe("bedrock");
	});

	it("shows the geo toggle + pre-populated model table when Bedrock is selected", async () => {
		const user = userEvent.setup();
		renderSection({ llmProvider: "bedrock" });
		await expandAgent(user, "Claude");
		expect(screen.getByRole("button", { name: "global" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "eu" })).toBeTruthy();
		expect(
			screen.getByPlaceholderText("global.anthropic.claude-opus-4-8[1m]"),
		).toBeTruthy();
	});

	it("changing the geo persists it on the agent's providerConfig", async () => {
		const user = userEvent.setup();
		const onAgentsChange = renderSection({ llmProvider: "bedrock" });
		await expandAgent(user, "Claude");
		await user.click(screen.getByRole("button", { name: "eu" }));
		expect(lastClaude(onAgentsChange).providerConfig).toEqual({ bedrock: { geo: "eu" } });
	});

	it("hides provider fields on the native (Anthropic) provider", async () => {
		const user = userEvent.setup();
		renderSection({ llmProvider: "anthropic" });
		await expandAgent(user, "Claude");
		expect(screen.queryByRole("button", { name: "global" })).toBeNull();
		expect(screen.queryByText("settings.providerModelTable")).toBeNull();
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

	it("an overridden row shows the Manual badge and a Revert control", async () => {
		const user = userEvent.setup();
		renderSection({
			llmProvider: "bedrock",
			providerConfig: {
				bedrock: { modelOverrides: { "claude-opus-4-8[1m]": "us.anthropic.claude-opus-4-8" } },
			},
		});
		await expandAgent(user, "Claude");
		expect(screen.getByDisplayValue("us.anthropic.claude-opus-4-8")).toBeTruthy();
		expect(screen.getAllByText("settings.providerModelManual").length).toBeGreaterThan(0);
		expect(screen.getAllByText("settings.providerModelRevert").length).toBeGreaterThan(0);
	});

	it("Codex on Bedrock: offers the geo toggle and a <geo>.openai.<family> inference-profile id", async () => {
		const user = userEvent.setup();
		render(
			<I18nProvider>
				<AgentSettingsSection
					t={identityT as never}
					agents={DEFAULT_AGENTS.map((a) =>
						a.baseCommand === "codex" ? { ...a, llmProvider: "bedrock-codex" as const } : a,
					)}
					globalSettings={baseSettings}
					onAgentsChange={vi.fn()}
					onDefaultAgentChange={vi.fn()}
					onDefaultConfigChange={vi.fn()}
					onCoordinatorDefaultChange={vi.fn()}
					onGlobalSettingsChange={vi.fn()}
					onLeanProtocolToggle={vi.fn()}
					onHarnessResponseStyleChange={vi.fn()}
				/>
			</I18nProvider>,
		);
		await expandAgent(user, "Codex");
		expect(screen.getByRole("button", { name: "global" })).toBeTruthy();
		expect(screen.getByPlaceholderText("global.openai.gpt-6-astra")).toBeTruthy();
		// The config.toml preflight is gone: the provider is built into codex.
		expect(screen.queryByText("settings.providerBedrockCodexConfigMissing")).toBeNull();
	});

	it("marks the rows a geo does not serve, and only those", async () => {
		const user = userEvent.setup();
		renderSection({ llmProvider: "bedrock", providerConfig: { bedrock: { geo: "eu" } } });
		await expandAgent(user, "Claude");
		const notServed = screen.getAllByText("settings.providerModelNotServed");
		// Fable 5, 5.1 and 5.2 have no eu. profile; every other preset family does.
		expect(notServed.length).toBe(3);
		expect(screen.getByPlaceholderText("eu.anthropic.claude-opus-5[1m]")).toBeTruthy();
	});

	it("reads a stored apac geo as global instead of deriving a dead id", async () => {
		const user = userEvent.setup();
		renderSection({ llmProvider: "bedrock", providerConfig: { bedrock: { geo: "apac" as never } } });
		await expandAgent(user, "Claude");
		expect(screen.getByPlaceholderText("global.anthropic.claude-opus-4-8[1m]")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "apac" })).toBeNull();
	});

	it("a stale provider id (base command changed to codex) renders no provider fields", async () => {
		const user = userEvent.setup();
		// Claude was on Bedrock, then its base command was edited to `codex`:
		// `"bedrock"` belongs to the claude backend, so nothing should render for it.
		renderSection({ llmProvider: "bedrock", baseCommand: "codex" });
		await expandAgent(user, "Claude");
		expect(screen.queryByText("settings.providerBedrockHint")).toBeNull();
		expect(screen.queryByRole("button", { name: "global" })).toBeNull();
		expect(screen.queryByText("settings.providerModelTable")).toBeNull();
	});

	it("a stale provider id highlights the native option (matches launcher fallback)", async () => {
		const user = userEvent.setup();
		renderSection({ llmProvider: "bedrock", baseCommand: "codex" });
		await expandAgent(user, "Claude");
		// The launcher rejects the mismatched id and launches native — the toggle
		// must show the same reality, not render with no active option.
		const native = screen.getAllByRole("button", { name: "settings.providerOpenAI" })[0];
		expect(native.className).toContain("bg-accent");
	});

	it("selecting a preset row swaps the detail pane to that preset's editor", async () => {
		const user = userEvent.setup();
		renderSection();
		// Claude's presets are grouped by model, labelled by the launch picker's mode leaf.
		await user.click(presetRow("claude-auto-fable51-medium")!);
		expect(screen.getByDisplayValue("Auto (Fable 5.1, Medium)")).toBeTruthy();
		expect(screen.getByText("settings.commandPreview")).toBeTruthy();
	});

	it("clicking Revert clears that model's override", async () => {
		const user = userEvent.setup();
		const onAgentsChange = renderSection({
			llmProvider: "bedrock",
			providerConfig: {
				bedrock: { modelOverrides: { "claude-opus-4-8[1m]": "us.anthropic.claude-opus-4-8" } },
			},
		});
		await expandAgent(user, "Claude");
		await user.click(screen.getAllByText("settings.providerModelRevert")[0]);
		// Sole override removed → modelOverrides becomes undefined.
		expect(lastClaude(onAgentsChange).providerConfig?.bedrock?.modelOverrides).toBeUndefined();
	});
});

/** Select one preset's row by id — list position follows release dates, so it moves. */
async function openPreset(user: ReturnType<typeof userEvent.setup>, configId: string) {
	await user.click(presetRow(configId)!);
}

describe("AgentSettingsSection — preset library", () => {
	it("shows the OpenCode protocol in agent settings and applies it to every preset", async () => {
		const user = userEvent.setup();
		const onAgentsChange = vi.fn();
		render(
			<I18nProvider>
				<AgentSettingsSection
					t={identityT as never}
					agents={DEFAULT_AGENTS}
					globalSettings={baseSettings}
					onAgentsChange={onAgentsChange}
					onDefaultAgentChange={vi.fn()}
					onDefaultConfigChange={vi.fn()}
					onCoordinatorDefaultChange={vi.fn()}
					onGlobalSettingsChange={vi.fn()}
					onLeanProtocolToggle={vi.fn()}
					onHarnessResponseStyleChange={vi.fn()}
				/>
			</I18nProvider>,
		);

		expect(screen.queryByLabelText("settings.openCodeProtocol")).toBeNull();
		await expandAgent(user, "OpenCode");

		expect(screen.getByText("settings.openCodeProtocolHint")).toBeTruthy();
		const protocol = screen.getByRole("combobox", { name: "settings.openCodeProtocol" });
		expect(protocol.textContent).toContain("settings.openCodeProtocolV1");
		await user.click(protocol);
		await user.click(openListbox().getByRole("option", { name: "settings.openCodeProtocolV2" }));

		const updated = onAgentsChange.mock.calls[onAgentsChange.mock.calls.length - 1]![0] as CodingAgent[];
		const openCode = updated.find((agent) => agent.id === "builtin-opencode")!;
		expect(openCode.opencodeProtocol).toBe("v2");
		expect(openCode.configurations.every((config) => !("opencodeProtocol" in config))).toBe(true);
	});

	it("filters the list loosely, so “xhigh” finds “X-High” rows", async () => {
		const user = userEvent.setup();
		renderSection();
		const search = screen.getByLabelText("settings.presetSearchLabel");
		expect(screen.getAllByRole("option", { name: /Auto · Medium/ }).length).toBeGreaterThan(0);

		await user.type(search, "xhigh");
		expect(screen.queryByRole("option", { name: /Auto · Medium/ })).toBeNull();
		expect(screen.getAllByRole("option", { name: /X-High/ }).length).toBeGreaterThan(0);
	});

	it("says so when the filter matches no preset", async () => {
		const user = userEvent.setup();
		renderSection();
		await user.type(screen.getByLabelText("settings.presetSearchLabel"), "definitelynothing");
		expect(screen.getAllByText("settings.presetSearchEmpty").length).toBeGreaterThan(0);
	});

	it("duplicating a preset inserts a copy right after it and selects it", async () => {
		const user = userEvent.setup();
		const onAgentsChange = renderSection();
		await openPreset(user, "claude-auto-fable51-medium");
		await user.click(screen.getByRole("button", { name: "settings.duplicatePreset" }));

		const configs = lastClaude(onAgentsChange).configurations;
		const sourceIndex = configs.findIndex((c) => c.id === "claude-auto-fable51-medium");
		expect(configs[sourceIndex + 1].name).toBe("settings.presetCopyName");
		expect(configs[sourceIndex + 1].model).toBe("claude-fable-5-1[1m]");
	});

	it("Make default writes defaultConfigId for the selected preset", async () => {
		const user = userEvent.setup();
		const onAgentsChange = renderSection();
		await openPreset(user, "claude-auto-fable51-high");
		await user.click(screen.getByRole("button", { name: "settings.setDefaultConfig" }));
		expect(lastClaude(onAgentsChange).defaultConfigId).toBe("claude-auto-fable51-high");
	});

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

	it("stars the selected preset and offers to unstar it once it is a favorite", async () => {
		const user = userEvent.setup();
		render(
			<I18nProvider>
				<AgentSettingsSection
					t={identityT as never}
					agents={DEFAULT_AGENTS}
					globalSettings={baseSettings}
					onAgentsChange={vi.fn()}
					onDefaultAgentChange={vi.fn()}
					onDefaultConfigChange={vi.fn()}
					onCoordinatorDefaultChange={vi.fn()}
					onGlobalSettingsChange={vi.fn()}
					onLeanProtocolToggle={vi.fn()}
					onHarnessResponseStyleChange={vi.fn()}
				/>
			</I18nProvider>,
		);
		await openPreset(user, "claude-auto-fable51-medium");
		await user.click(screen.getByRole("button", { name: "settings.favoriteAdd" }));
		expect(api.request.toggleFavoriteAgent).toHaveBeenCalledWith({
			agentId: "builtin-claude",
			configId: "claude-auto-fable51-medium",
		});
	});

	it("an already-favorite preset shows the unstar action instead", async () => {
		const user = userEvent.setup();
		render(
			<I18nProvider>
				<AgentSettingsSection
					t={identityT as never}
					agents={DEFAULT_AGENTS}
					globalSettings={{
						...baseSettings,
						favorites: [
							{ agentId: "builtin-claude", configId: "claude-auto-fable51-medium", uses: 3, lastUsedAt: 1 },
						],
					}}
					onAgentsChange={vi.fn()}
					onDefaultAgentChange={vi.fn()}
					onDefaultConfigChange={vi.fn()}
					onCoordinatorDefaultChange={vi.fn()}
					onGlobalSettingsChange={vi.fn()}
					onLeanProtocolToggle={vi.fn()}
					onHarnessResponseStyleChange={vi.fn()}
				/>
			</I18nProvider>,
		);
		await openPreset(user, "claude-auto-fable51-medium");
		const toggle = screen.getByRole("button", { name: "settings.favoriteRemove" });
		expect(toggle).toHaveAttribute("aria-pressed", "true");
		expect(screen.queryByRole("button", { name: "settings.favoriteAdd" })).toBeNull();
	});

	it("an enum field takes a value the app never shipped", async () => {
		const user = userEvent.setup();
		const onAgentsChange = renderSection();
		await openPreset(user, "claude-auto-fable51-medium");

		// The reasoning-effort combobox: type a level dev3 has no option for.
		await user.click(screen.getByLabelText("settings.configEffort"));
		const field = screen.getByRole("combobox", { name: "settings.selectFilterHint" });
		await user.type(field, "ultra{Enter}");

		const config = lastClaude(onAgentsChange).configurations.find(
			(c) => c.id === "claude-auto-fable51-medium",
		);
		expect(config?.effort).toBe("ultra");
	});
});

// The reported bug: dev3 recognizes only the five literal CLI names, so an agent
// pointed at a custom executable — a wrapper, an alias, a renamed build — was
// handled as an unknown CLI: no hooks, no session resume, no dev3 protocol, and
// nothing on screen saying so.
describe("AgentSettingsSection — which CLI is this", () => {
	/** The wrapper tests rename baseCommand, so find the agent by its id. */
	function patchedAgent(onAgentsChange: ReturnType<typeof vi.fn>): CodingAgent {
		const calls = onAgentsChange.mock.calls;
		const updated = calls[calls.length - 1][0] as CodingAgent[];
		return updated.find((a) => a.id === "builtin-claude")!;
	}

	async function openFamilySelect(user: ReturnType<typeof userEvent.setup>) {
		await expandAgent(user, "Claude");
		const trigger = document.getElementById("agent-family-builtin-claude");
		if (!trigger) throw new Error("agent family select is missing");
		await user.click(trigger);
	}

	it("says nothing for a command it recognizes", async () => {
		const user = userEvent.setup();
		renderSection();
		await expandAgent(user, "Claude");
		expect(screen.queryByText("settings.familyMissingTitle")).toBeNull();
	});

	it("warns that an unrecognized command is handled as an unknown CLI", async () => {
		const user = userEvent.setup();
		renderSection({ baseCommand: "my-claude" });
		await expandAgent(user, "Claude");
		expect(screen.getByText("settings.familyMissingTitle")).toBeInTheDocument();
	});

	it("stops warning once the agent declares its CLI", async () => {
		const user = userEvent.setup();
		renderSection({ baseCommand: "my-claude", agentFamily: "claude" });
		await expandAgent(user, "Claude");
		expect(screen.queryByText("settings.familyMissingTitle")).toBeNull();
	});

	it("persists the declared family", async () => {
		const user = userEvent.setup();
		const onAgentsChange = renderSection({ baseCommand: "my-claude" });
		await openFamilySelect(user);
		await user.click(openListbox().getByRole("option", { name: "settings.family.claude" }));
		expect(patchedAgent(onAgentsChange).agentFamily).toBe("claude");
	});

	it("offers every supported CLI, not just the two with hooks", async () => {
		const user = userEvent.setup();
		renderSection({ baseCommand: "my-claude" });
		await openFamilySelect(user);
		for (const key of ["claude", "codex", "gemini", "agent", "opencode"]) {
			expect(openListbox().getByRole("option", { name: `settings.family.${key}` })).toBeInTheDocument();
		}
	});

	it("clears the field back to auto-detection", async () => {
		const user = userEvent.setup();
		const onAgentsChange = renderSection({ baseCommand: "my-claude", agentFamily: "codex" });
		await openFamilySelect(user);
		await user.click(openListbox().getByRole("option", { name: "settings.familyAuto" }));
		expect(patchedAgent(onAgentsChange).agentFamily).toBeUndefined();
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

	it("takes a typed budget and stores it as a number", async () => {
		const user = userEvent.setup();
		const onAgentsChange = renderSection();
		await openPreset(user, "claude-auto-fable51-medium");

		await user.click(screen.getByLabelText("settings.configMaxBudget"));
		await user.type(screen.getByRole("combobox", { name: "settings.budgetFilterHint" }), "5.5{Enter}");

		expect(editedPreset(onAgentsChange)?.maxBudgetUsd).toBe(5.5);
	});

	it("keeps prompt, args and env vars collapsed under Advanced", async () => {
		const user = userEvent.setup();
		const onAgentsChange = renderSection();
		await openPreset(user, "claude-auto-fable51-medium");

		// <details> keeps its children in the DOM, so "collapsed" is the open flag.
		const advanced = screen.getByText("settings.presetAdvanced").closest("details")!;
		expect(advanced.open).toBe(false);

		await user.click(screen.getByText("settings.presetAdvanced"));
		expect(advanced.open).toBe(true);

		// One character: the parent never feeds edited agents back in this harness,
		// so a controlled input resets between keystrokes.
		await user.type(advanced.querySelector("textarea")!, "x");
		expect(editedPreset(onAgentsChange)?.appendPrompt).toBe("x");
	});

	it("does not autocapitalize the base command override", async () => {
		const user = userEvent.setup();
		renderSection();
		await openPreset(user, "claude-auto-fable51-medium");
		await user.click(screen.getByText("settings.presetAdvanced"));

		const override = screen
			.getByText("settings.configBaseCommandOverride")
			.closest("div")!
			.querySelector("input")!;
		expect(override).toHaveAttribute("autocapitalize", "off");
		expect(override).toHaveAttribute("autocorrect", "off");
		expect(override.getAttribute("spellcheck")).toBe("false");
	});
});

/** The row the list renders for one preset — the same hook the section's own
 *  scroll-into-view uses. */
function presetRow(configId: string): HTMLElement | null {
	return document.querySelector(`[data-preset-row="${configId}"]`);
}

describe("a deep-link that names one preset", () => {
	const claude = DEFAULT_AGENTS.find((a) => a.baseCommand === "claude")!;
	const target = claude.configurations[claude.configurations.length - 1];

	function renderWithFocus(agents: CodingAgent[], onHandled = vi.fn()) {
		const { rerender } = render(
			<I18nProvider>
				<AgentSettingsSection
					t={identityT as never}
					agents={agents}
					globalSettings={baseSettings}
					onAgentsChange={vi.fn()}
					onDefaultAgentChange={vi.fn()}
					onDefaultConfigChange={vi.fn()}
					onCoordinatorDefaultChange={vi.fn()}
					onGlobalSettingsChange={vi.fn()}
					onLeanProtocolToggle={vi.fn()}
					onHarnessResponseStyleChange={vi.fn()}
					focusPreset={{ agentId: claude.id, configId: target.id }}
					onFocusPresetHandled={onHandled}
				/>
			</I18nProvider>,
		);
		return { rerender, onHandled };
	}

	it("selects that preset instead of leaving the user to find it", async () => {
		renderWithFocus(DEFAULT_AGENTS);
		await waitFor(() => expect(presetRow(target.id)).not.toBeNull());
		expect(presetRow(target.id)!.getAttribute("aria-selected")).toBe("true");
	});

	it("waits for the agents to load — an empty list is 'not yet', not 'gone'", async () => {
		const onHandled = vi.fn();
		const { rerender } = renderWithFocus([], onHandled);
		expect(onHandled).not.toHaveBeenCalled();

		rerender(
			<I18nProvider>
				<AgentSettingsSection
					t={identityT as never}
					agents={DEFAULT_AGENTS}
					globalSettings={baseSettings}
					onAgentsChange={vi.fn()}
					onDefaultAgentChange={vi.fn()}
					onDefaultConfigChange={vi.fn()}
					onCoordinatorDefaultChange={vi.fn()}
					onGlobalSettingsChange={vi.fn()}
					onLeanProtocolToggle={vi.fn()}
					onHarnessResponseStyleChange={vi.fn()}
					focusPreset={{ agentId: claude.id, configId: target.id }}
					onFocusPresetHandled={onHandled}
				/>
			</I18nProvider>,
		);
		await waitFor(() => expect(presetRow(target.id)).not.toBeNull());
		expect(onHandled).toHaveBeenCalled();
	});

	it("spends the jump on a preset that no longer exists, rather than retrying forever", async () => {
		const onHandled = vi.fn();
		render(
			<I18nProvider>
				<AgentSettingsSection
					t={identityT as never}
					agents={DEFAULT_AGENTS}
					globalSettings={baseSettings}
					onAgentsChange={vi.fn()}
					onDefaultAgentChange={vi.fn()}
					onDefaultConfigChange={vi.fn()}
					onCoordinatorDefaultChange={vi.fn()}
					onGlobalSettingsChange={vi.fn()}
					onLeanProtocolToggle={vi.fn()}
					onHarnessResponseStyleChange={vi.fn()}
					focusPreset={{ agentId: claude.id, configId: "deleted-long-ago" }}
					onFocusPresetHandled={onHandled}
				/>
			</I18nProvider>,
		);
		expect(onHandled).toHaveBeenCalled();
	});
});

describe("AgentSettingsSection — custom executable path", () => {
	const missingClaude = (extra: object) => [{
		agentId: "builtin-claude", name: "Claude Code", baseCommand: "claude", installed: false, ...extra,
	}];

	it("fills the input with the stored path and resets it with the Reset button", async () => {
		vi.mocked(api.request.checkAgentAvailability).mockResolvedValue(
			missingClaude({ customPathError: true, customPath: "/gone/claude" }) as never,
		);
		const user = userEvent.setup();
		renderSection();
		await expandAgent(user, "Claude");
		expect(((await screen.findByPlaceholderText("/path/to/claude")) as HTMLInputElement).value).toBe("/gone/claude");

		vi.mocked(api.request.checkAgentAvailability).mockClear();
		await user.click(screen.getByTestId("agent-path-reset"));
		await waitFor(() => expect(api.request.clearAgentBinaryPath).toHaveBeenCalledWith({ agentId: "builtin-claude" }));
		await waitFor(() => expect(api.request.checkAgentAvailability).toHaveBeenCalled());
	});

	it("shows the path row for an installed agent too, and Reset clears and reloads", async () => {
		vi.mocked(api.request.checkAgentAvailability).mockResolvedValue(
			missingClaude({ installed: true, resolvedPath: "/opt/w/claude", customPath: "/opt/w/claude" }) as never,
		);
		const user = userEvent.setup();
		renderSection();
		await expandAgent(user, "Claude");
		expect(((await screen.findByPlaceholderText("/path/to/claude")) as HTMLInputElement).value).toBe("/opt/w/claude");
		expect(screen.getByText("settings.agentCustomPath")).toBeTruthy();
		expect(screen.queryByText("settings.agentPathNotFound")).toBeNull();

		vi.mocked(api.request.checkAgentAvailability).mockClear();
		await user.click(screen.getByTestId("agent-path-reset"));
		await waitFor(() => expect(api.request.clearAgentBinaryPath).toHaveBeenCalledWith({ agentId: "builtin-claude" }));
		await waitFor(() => expect(api.request.checkAgentAvailability).toHaveBeenCalled());
	});

	it("warns about a stale pre-strict path instead of reporting it broken, with Reset beside it", async () => {
		vi.mocked(api.request.checkAgentAvailability).mockResolvedValue(
			missingClaude({ installed: true, resolvedPath: "/usr/local/bin/claude", customPathStale: true, customPath: "/old/nvm/claude" }) as never,
		);
		const user = userEvent.setup();
		renderSection();
		await expandAgent(user, "Claude");
		expect(await screen.findByTestId("agent-path-stale")).toBeTruthy();
		expect(screen.queryByText("settings.agentPathNotFound")).toBeNull();
		await user.click(screen.getByTestId("agent-path-reset"));
		await waitFor(() => expect(api.request.clearAgentBinaryPath).toHaveBeenCalledWith({ agentId: "builtin-claude" }));
	});

	it("offers no Reset when no custom path is stored", async () => {
		vi.mocked(api.request.checkAgentAvailability).mockResolvedValue(missingClaude({}) as never);
		const user = userEvent.setup();
		renderSection();
		await expandAgent(user, "Claude");
		await screen.findByPlaceholderText("/path/to/claude");
		expect(screen.queryByTestId("agent-path-reset")).toBeNull();
	});
});

describe("AgentSettingsSection - lean protocol toggle", () => {
	function renderLean(settings: Partial<GlobalSettings>, onToggle = vi.fn()) {
		render(
			<I18nProvider>
				<AgentSettingsSection
					t={identityT as never}
					agents={DEFAULT_AGENTS}
					globalSettings={{ ...baseSettings, ...settings }}
					onAgentsChange={vi.fn()}
					onDefaultAgentChange={vi.fn()}
					onDefaultConfigChange={vi.fn()}
					onCoordinatorDefaultChange={vi.fn()}
					onGlobalSettingsChange={vi.fn()}
					onLeanProtocolToggle={onToggle}
					onHarnessResponseStyleChange={vi.fn()}
				/>
			</I18nProvider>,
		);
		return onToggle;
	}

	it("is off by default and turns on through the callback", async () => {
		const onToggle = renderLean({});
		const toggle = screen.getByRole("switch", { name: "settings.leanAgentProtocol" });
		expect(toggle.getAttribute("aria-checked")).toBe("false");
		await userEvent.setup().click(toggle);
		expect(onToggle).toHaveBeenCalledWith(true);
	});

	it("shows on when the setting is true", () => {
		renderLean({ leanAgentProtocol: true });
		expect(screen.getByRole("switch", { name: "settings.leanAgentProtocol" }).getAttribute("aria-checked")).toBe("true");
	});

	it("locks on with a hint when the environment forces it", async () => {
		vi.mocked(api.request.getAppVersion).mockResolvedValueOnce({
			version: "1", channel: "stable", buildChannel: "dev", leanProtocolForcedByEnv: true,
		} as never);
		renderLean({});
		await screen.findByText("settings.leanAgentProtocolEnvHint");
		const toggle = screen.getByRole("switch", { name: "settings.leanAgentProtocol" }) as HTMLElement;
		expect(toggle.getAttribute("aria-checked")).toBe("true");
		expect(toggle.tabIndex).toBe(-1);
	});
});

describe("AgentSettingsSection — dev3", () => {
	it("offers dev3 as the default agent but keeps it out of the preset library and the coordinator pick", async () => {
		const user = userEvent.setup();
		const onAgentsChange = vi.fn();
		render(
			<I18nProvider>
				<AgentSettingsSection
					t={identityT as never}
					agents={withDev3Agent(DEFAULT_AGENTS)}
					globalSettings={{ ...baseSettings, experimentalOwnHarness: true, defaultLaunchAgentId: DEV3_AGENT.id, defaultLaunchConfigId: "dev3-never-ask" }}
					onAgentsChange={onAgentsChange}
					onDefaultAgentChange={vi.fn()}
					onDefaultConfigChange={vi.fn()}
					onCoordinatorDefaultChange={vi.fn()}
					onGlobalSettingsChange={vi.fn()}
					onLeanProtocolToggle={vi.fn()}
					onHarnessResponseStyleChange={vi.fn()}
				/>
			</I18nProvider>,
		);

		expect(document.getElementById("default-agent-harness")?.textContent).toContain("dev3");
		// No command line to preview for dev3.
		expect(screen.queryByText("settings.commandPreview")).toBeNull();

		await user.click(document.getElementById("agent-library-agent") as HTMLElement);
		const libraryOptions = Array.from(document.querySelectorAll("[role=option]")).map((o) => o.textContent?.trim());
		expect(libraryOptions.length).toBeGreaterThan(0);
		expect(libraryOptions).not.toContain("dev3");
		await user.keyboard("{Escape}");

		await user.click(document.getElementById("coordinator-agent-harness") as HTMLElement);
		const coordinatorOptions = Array.from(document.querySelectorAll("[role=option]")).map((o) => o.textContent?.trim() ?? "");
		expect(coordinatorOptions.some((o) => o.startsWith("dev3"))).toBe(false);
	});
});

	it("with Own harness off, shows the terminal default and says the dev3 default is parked (review-2583 W3)", () => {
		render(
			<I18nProvider>
				<AgentSettingsSection
					t={identityT as never}
					agents={DEFAULT_AGENTS}
					globalSettings={{ ...baseSettings, defaultLaunchAgentId: DEV3_AGENT.id, defaultLaunchConfigId: "dev3-never-ask" }}
					onAgentsChange={vi.fn()}
					onDefaultAgentChange={vi.fn()}
					onDefaultConfigChange={vi.fn()}
					onCoordinatorDefaultChange={vi.fn()}
					onGlobalSettingsChange={vi.fn()}
					onLeanProtocolToggle={vi.fn()}
					onHarnessResponseStyleChange={vi.fn()}
				/>
			</I18nProvider>,
		);
		expect(document.getElementById("default-agent-harness")?.textContent).not.toContain("dev3");
		expect(screen.getByTestId("default-agent-dev3-off")).toBeInTheDocument();
	});

describe("AgentSettingsSection agent library order", () => {
	it("lists installed agents first even when an uninstalled one comes earlier in the configured order", async () => {
		const [first, second] = DEFAULT_AGENTS;
		vi.mocked(api.request.checkAgentAvailability).mockResolvedValueOnce([{ agentId: first.id, installed: false }] as never);
		renderSection();
		const user = userEvent.setup();
		const trigger = document.getElementById("agent-library-agent") as HTMLElement;
		await user.click(trigger);
		const listbox = document.getElementById(trigger.getAttribute("aria-controls")!) as HTMLElement;
		// The availability check answers after mount, so the order settles a tick after opening.
		await waitFor(() => {
			const names = Array.from(listbox.querySelectorAll('[role="option"]')).map((o) => o.textContent ?? "");
			expect(names[0]).toContain(second.name);
			expect(names[names.length - 1]).toContain(first.name);
			expect(names[names.length - 1]).toContain("settings.agentNotInstalled");
		});
	});
});


describe("AgentSettingsSection — dev3 response style", () => {
	function renderStyle(settings: Partial<GlobalSettings>, onChange = vi.fn()) {
		render(
			<I18nProvider>
				<AgentSettingsSection
					t={identityT as never}
					agents={withDev3Agent(DEFAULT_AGENTS)}
					globalSettings={{ ...baseSettings, ...settings }}
					onAgentsChange={vi.fn()}
					onDefaultAgentChange={vi.fn()}
					onDefaultConfigChange={vi.fn()}
					onCoordinatorDefaultChange={vi.fn()}
					onGlobalSettingsChange={vi.fn()}
					onLeanProtocolToggle={vi.fn()}
					onHarnessResponseStyleChange={onChange}
				/>
			</I18nProvider>,
		);
		return onChange;
	}

	it("is hidden while Own harness is off", () => {
		renderStyle({});
		expect(screen.queryByRole("radiogroup", { name: "settings.harnessResponseStyle" })).toBeNull();
	});

	it("shows Balanced when nothing is stored, and a pick reports its level", async () => {
		const user = userEvent.setup();
		const onChange = renderStyle({ experimentalOwnHarness: true });
		const group = screen.getByRole("radiogroup", { name: "settings.harnessResponseStyle" });
		expect(within(group).getByTestId("harness-response-style-balanced").getAttribute("aria-checked")).toBe("true");
		await user.click(within(group).getByTestId("harness-response-style-rich"));
		expect(onChange).toHaveBeenCalledWith("rich");
	});

	it("is one tab stop, and the arrows move focus with the checked level", async () => {
		const user = userEvent.setup();
		const onChange = renderStyle({ experimentalOwnHarness: true });
		const radios = ["minimal", "balanced", "rich"].map((level) => screen.getByTestId(`harness-response-style-${level}`));
		expect(radios.map((radio) => radio.tabIndex)).toEqual([-1, 0, -1]);
		radios[1].focus();
		await user.keyboard("{ArrowRight}");
		expect(onChange).toHaveBeenLastCalledWith("rich");
		expect(document.activeElement).toBe(radios[2]);
	});

	it("marks the stored level", () => {
		renderStyle({ experimentalOwnHarness: true, harnessResponseStyle: "minimal" });
		expect(screen.getByTestId("harness-response-style-minimal").getAttribute("aria-checked")).toBe("true");
		expect(screen.getByTestId("harness-response-style-balanced").getAttribute("aria-checked")).toBe("false");
	});
});
