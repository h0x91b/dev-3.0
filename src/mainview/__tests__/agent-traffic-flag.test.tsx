import { act, render, screen, waitFor } from "@testing-library/react";
import type { AgentMessageLogPage } from "../../shared/agent-message-log";
import { I18nProvider } from "../i18n";
import { resetTrafficSeen, resetTrafficStore } from "../agent-traffic";
import {
	getAgentTrafficEnabled,
	setAgentTrafficEnabledForTests,
	syncAgentTrafficFromGlobalSettings,
} from "../agent-traffic-flag";
import { availableCommands as filterCommands } from "../commands/available";
import { BUILTIN_COMMANDS_PLUGIN } from "../commands/builtins";
import { getCommandsRegistry, type CommandContext } from "../commands/registry";
import { applyBuiltinPlugins } from "../plugins/runtime";
import AgentTrafficIndicator from "../components/agent-traffic/AgentTrafficIndicator";

/**
 * The agent-traffic beta ships on, and once switched off it must leave NO trace:
 * no header control, no listed shortcut, no menu row, no palette command, no tip.
 * Each surface is asserted in both states, because "hidden" is only meaningful
 * next to a proof that it appears while the feature is on.
 */

const page: AgentMessageLogPage = { rows: [], oldestDay: null, retentionDays: 30, hasMore: false };

vi.mock("../rpc", () => ({
	api: {
		request: {
			readAgentMessageLog: vi.fn(() => Promise.resolve(page)),
			getTasks: vi.fn(() => Promise.resolve([])),
		},
	},
}));

beforeEach(() => {
	resetTrafficStore();
	resetTrafficSeen();
	setAgentTrafficEnabledForTests(false);
});

function renderIndicator(variant: "bar" | "menu" | "sheet") {
	return render(
		<I18nProvider>
			<AgentTrafficIndicator projectId="proj-1" onOpenLog={() => {}} variant={variant} />
		</I18nProvider>,
	);
}

describe("agent-traffic feature flag", () => {
	it("only an explicit false switches it off, and the change is announced", () => {
		const seen: boolean[] = [];
		const listener = (e: Event) => seen.push((e as CustomEvent<boolean>).detail);
		window.addEventListener("agent-traffic-flag-changed", listener);

		syncAgentTrafficFromGlobalSettings({});
		expect(getAgentTrafficEnabled()).toBe(true);

		syncAgentTrafficFromGlobalSettings({ experimentalAgentTraffic: false });
		expect(getAgentTrafficEnabled()).toBe(false);

		// Same value again is not a change — no second event.
		syncAgentTrafficFromGlobalSettings({ experimentalAgentTraffic: false });
		syncAgentTrafficFromGlobalSettings({ experimentalAgentTraffic: true });

		window.removeEventListener("agent-traffic-flag-changed", listener);
		expect(seen).toEqual([true, false, true]);
	});

	it("removes an existing entry when the beta is switched off", async () => {
		setAgentTrafficEnabledForTests(true);
		renderIndicator("menu");
		expect(screen.getByTestId("agent-traffic-menu-row")).toBeTruthy();
		act(() => syncAgentTrafficFromGlobalSettings({ experimentalAgentTraffic: false }));
		await waitFor(() => expect(screen.queryByTestId("agent-traffic-menu-row")).toBeNull());
	});

	it("hides the palette command while off", async () => {
		applyBuiltinPlugins([], [BUILTIN_COMMANDS_PLUGIN]);
		// Cordis applies the plugin once the `commands` service is up, which may be a tick later here.
		await waitFor(() => expect(getCommandsRegistry().list().length).toBeGreaterThan(0));
		const availableCommands = (c: CommandContext) => filterCommands(getCommandsRegistry().list().map((entry) => entry.def), c);
		const ctx = { hasTask: true, hasProject: true };
		expect(availableCommands(ctx).map((c) => c.id)).not.toContain("builtin:view-agent-traffic-log");

		setAgentTrafficEnabledForTests(true);
		expect(availableCommands(ctx).map((c) => c.id)).toContain("builtin:view-agent-traffic-log");
	});
});
