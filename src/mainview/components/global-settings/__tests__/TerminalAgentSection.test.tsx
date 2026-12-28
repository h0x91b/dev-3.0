import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import TerminalAgentSection from "../TerminalAgentSection";
import { I18nProvider } from "../../../i18n";
import { DEFAULT_AGENTS, type CodingAgent, type GlobalSettings } from "../../../../shared/types";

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
	const agents = agentsWithClaude(claudePatch);
	render(
		<I18nProvider>
			<TerminalAgentSection
				t={identityT as never}
				agent={agents.find((agent) => agent.baseCommand === "claude")!}
				agents={agents}
				globalSettings={baseSettings}
				availability={{ results: [], checking: false, reload: vi.fn() }}
				onAgentsChange={onAgentsChange}
				onGlobalSettingsChange={vi.fn()}
				onDeleted={vi.fn()}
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

/** Pull the patched Claude agent out of the last onAgentsChange call. */
function lastClaude(onAgentsChange: ReturnType<typeof vi.fn>): CodingAgent {
	const calls = onAgentsChange.mock.calls;
	const updated = calls[calls.length - 1][0] as CodingAgent[];
	return updated.find((a) => a.baseCommand === "claude")!;
}

describe("TerminalAgentSection — per-agent provider selector", () => {
	it("selecting Bedrock persists llmProvider on the Claude agent", async () => {
		const user = userEvent.setup();
		const onAgentsChange = renderSection();
		await user.click(screen.getByRole("button", { name: "settings.providerBedrock" }));
		expect(lastClaude(onAgentsChange).llmProvider).toBe("bedrock");
	});

	it("editing a model-table row writes a per-model override keyed by alias", async () => {
		const user = userEvent.setup();
		const onAgentsChange = renderSection({ llmProvider: "bedrock" });
		const input = screen.getByPlaceholderText("global.anthropic.claude-opus-4-8[1m]");
		await user.type(input, "z");
		const override = lastClaude(onAgentsChange).providerConfig?.bedrock?.modelOverrides?.[
			"claude-opus-4-8[1m]"
		];
		expect(override).toContain("z");
	});

	it("reads a stored apac geo as global instead of deriving a dead id", () => {
		renderSection({ llmProvider: "bedrock", providerConfig: { bedrock: { geo: "apac" as never } } });
		expect(screen.getByPlaceholderText("global.anthropic.claude-opus-4-8[1m]")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "apac" })).toBeNull();
	});
});

/** Select one preset's row by id — list position follows release dates, so it moves. */
async function openPreset(user: ReturnType<typeof userEvent.setup>, configId: string) {
	await user.click(presetRow(configId)!);
}

describe("TerminalAgentSection — preset library", () => {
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
describe("TerminalAgentSection — preset fields", () => {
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

