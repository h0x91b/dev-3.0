import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Dev3AgentSettingsSection from "../Dev3AgentSettingsSection";
import type { GlobalSettings } from "../../../../shared/types";
import { I18nProvider } from "../../../i18n";

vi.mock("../../../rpc", () => ({ api: { request: { getHarnessImageGen: async () => null, getHarnessSubagentRoles: async () => ({ shared: {}, chat: {}, providers: [] }), listHarnessAccounts: async () => ({ accounts: [], defaultId: null }) } } }));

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
		<Dev3AgentSettingsSection t={identityT as never} globalSettings={{ ...baseSettings, ...settings }} onResponseStyleChange={onChange} onAutoCopyToggle={onAutoCopy} />,
		{ wrapper: I18nProvider },
	);
	return { onChange, onAutoCopy, ...view };
}

describe("Dev3AgentSettingsSection", () => {
	it("renders nothing while the dev3 Agent beta is off, whatever level is stored", () => {
		const { container } = renderSection({ harnessResponseStyle: "rich" });
		expect(container.innerHTML).toBe("");
	});

	it("is its own titled section holding Response style, while a terminal agent is the default", () => {
		renderSection({ experimentalOwnHarness: true, defaultAgentId: "builtin-claude" });
		expect(screen.getByRole("heading", { name: "settings.dev3AgentSection" })).toBeTruthy();
		expect(screen.getByText("settings.dev3AgentSectionDesc")).toBeTruthy();
		const entry = document.getElementById("settings-entry-harness-response-style");
		expect(entry).not.toBeNull();
		expect(within(entry as HTMLElement).getByRole("radiogroup", { name: "settings.harnessResponseStyle" })).toBeTruthy();
	});

	it("lists the three subagent roles under their own anchor", async () => {
		renderSection({ experimentalOwnHarness: true });
		const entry = document.getElementById("settings-entry-harness-subagent-roles") as HTMLElement;
		for (const role of ["worker", "scout", "vision"]) expect(await within(entry).findByTestId(`subagent-role-${role}`)).toBeTruthy();
	});

	it("shows Balanced when nothing is stored, and a pick reports its level", async () => {
		const user = userEvent.setup();
		const { onChange } = renderSection({ experimentalOwnHarness: true });
		const group = screen.getByRole("radiogroup", { name: "settings.harnessResponseStyle" });
		expect(within(group).getByTestId("harness-response-style-balanced").getAttribute("aria-checked")).toBe("true");
		await user.click(within(group).getByTestId("harness-response-style-rich"));
		expect(onChange).toHaveBeenCalledWith("rich");
	});

	it("is one tab stop, and the arrows move focus with the checked level", async () => {
		const user = userEvent.setup();
		const { onChange } = renderSection({ experimentalOwnHarness: true });
		const radios = ["minimal", "balanced", "rich"].map((level) => screen.getByTestId(`harness-response-style-${level}`));
		expect(radios.map((radio) => radio.tabIndex)).toEqual([-1, 0, -1]);
		radios[1].focus();
		await user.keyboard("{ArrowRight}");
		expect(onChange).toHaveBeenLastCalledWith("rich");
		expect(document.activeElement).toBe(radios[2]);
	});

	it("marks the stored level", () => {
		renderSection({ experimentalOwnHarness: true, harnessResponseStyle: "minimal" });
		expect(screen.getByTestId("harness-response-style-minimal").getAttribute("aria-checked")).toBe("true");
		expect(screen.getByTestId("harness-response-style-balanced").getAttribute("aria-checked")).toBe("false");
	});

	it("copies a finished selection automatically unless the user turned it off", async () => {
		const user = userEvent.setup();
		const { onAutoCopy, unmount } = renderSection({ experimentalOwnHarness: true });
		const toggle = within(document.getElementById("settings-entry-harness-auto-copy-selection") as HTMLElement).getByRole("switch", { name: "settings.harnessAutoCopySelection" });
		expect(toggle.getAttribute("aria-checked")).toBe("true");
		await user.click(toggle);
		expect(onAutoCopy).toHaveBeenCalledWith(false);
		unmount();
		const off = renderSection({ experimentalOwnHarness: true, harnessAutoCopySelection: false });
		const stored = screen.getByRole("switch", { name: "settings.harnessAutoCopySelection" });
		expect(stored.getAttribute("aria-checked")).toBe("false");
		await user.click(stored);
		expect(off.onAutoCopy).toHaveBeenCalledWith(true);
	});
});
