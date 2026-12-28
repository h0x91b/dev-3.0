import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Dev3AgentSettingsSection from "../Dev3AgentSettingsSection";
import type { GlobalSettings } from "../../../../shared/types";
import { I18nProvider } from "../../../i18n";

vi.mock("../../../rpc", () => ({ api: { request: { getHarnessImageGen: async () => null, listHarnessMcpServers: async () => ({ servers: [], baseEnv: [] }), discoverHarnessMcpServers: async () => ({ found: [], unreadable: [] }), getHarnessSubagentRoles: async () => ({ shared: {}, chat: {}, providers: [] }), listHarnessAccounts: async () => ({ accounts: [], defaultId: null }) } } }));

const identityT = Object.assign((key: string) => key, {
	plural: (key: string, count: number) => key + (count === 1 ? "_one" : "_other"),
});

const baseSettings: GlobalSettings = {
	defaultAgentId: "builtin-claude",
	defaultConfigId: "claude-auto-opus48",
	taskSortOrder: "oldest-first",
	updateChannel: "stable",
};

function renderSection(settings: Partial<GlobalSettings>, onChange = vi.fn(), onAutoCopy = vi.fn()) {
	const view = render(
		<Dev3AgentSettingsSection t={identityT as never} globalSettings={{ ...baseSettings, ...settings }} onResponseStyleChange={onChange} onAutoCopyToggle={onAutoCopy} onCoordinatorQuestionsChange={vi.fn()} onOpenAccounts={vi.fn()} />,
		{ wrapper: I18nProvider },
	);
	return { onChange, onAutoCopy, ...view };
}

describe("Dev3AgentSettingsSection", () => {
	it("shows Balanced when nothing is stored, and a pick reports its level", async () => {
		const user = userEvent.setup();
		const { onChange } = renderSection({ experimentalOwnHarness: true });
		const group = screen.getByRole("radiogroup", { name: "settings.harnessResponseStyle" });
		expect(within(group).getByTestId("harness-response-style-balanced").getAttribute("aria-checked")).toBe("true");
		await user.click(within(group).getByTestId("harness-response-style-rich"));
		expect(onChange).toHaveBeenCalledWith("rich");
	});
});
