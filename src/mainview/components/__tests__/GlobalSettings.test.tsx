import { startAutoClock } from "../../../../test-auto-clock";
import { setHiddenControlsForTests } from "../../hidden-controls";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import GlobalSettings from "../GlobalSettings";
import { I18nProvider } from "../../i18n";
import type { CodingAgent, GlobalSettings as GlobalSettingsType } from "../../../shared/types";
import { act, useCallback, useReducer, type Dispatch } from "react";
import { reducer, initialState, type AppAction, type NavigateOptions, type Route, type SettingsSectionId } from "../../state";
import { applyBuiltinPlugins } from "../../plugins/runtime";
import { BUILTIN_SETTINGS_SECTIONS_PLUGIN } from "../../settings-sections/builtins";

vi.mock("../../zoom", () => ({
	getZoom: vi.fn(() => 1.0),
	adjustZoom: vi.fn(),
	applyZoom: vi.fn(),
	ZOOM_STEP: 0.1,
	DEFAULT_ZOOM: 1.0,
	MIN_ZOOM: 0.5,
	MAX_ZOOM: 2.0,
	ZOOM_CHANGED_EVENT: "zoom-changed",
}));

vi.mock("../../confirm", () => ({ confirm: vi.fn(() => Promise.resolve(true)) }));

vi.mock("../../rpc", () => ({
	isElectrobun: false,
	api: {
		request: {
			getHarnessImageGen: vi.fn(async () => null),
			listHarnessAccounts: vi.fn(async () => ({ accounts: [], defaultId: null })),
			getAgents: vi.fn(),
			saveAgents: vi.fn(),
			getGlobalSettings: vi.fn(),
			listHarnessMcpServers: vi.fn().mockResolvedValue({ servers: [], baseEnv: ["PATH", "HOME"] }),
			getLogRetentionUsage: vi.fn().mockResolvedValue({ days: [] }),
			setLogRetention: vi.fn(),
			getRemoteAccessStatus: vi.fn().mockResolvedValue({ running: true, port: 51473, failure: null }),
			retryRemoteAccess: vi.fn().mockResolvedValue({ running: true, port: 51473, failure: null }),
			saveGlobalSettings: vi.fn(),
			checkAgentAvailability: vi.fn().mockResolvedValue([]),
			setTmuxTheme: vi.fn().mockResolvedValue(undefined),
			checkCaffeinateAvailable: vi.fn().mockResolvedValue({ available: true }),
			checkCanaryChannelAvailable: vi.fn().mockResolvedValue({ available: true }),
			checkPrOriginTaskLinkSupported: vi.fn().mockResolvedValue({ supported: true }),
			getFreezeDiagnosticsStatus: vi
				.fn()
				.mockResolvedValue({ supported: true, running: false, directory: "/logs/freeze" }),
			getNativeTerminalAvailability: vi
				.fn()
				.mockResolvedValue({ available: true, tmuxSupported: true, diagnostics: [] }),
			getNewTaskTerminalBackend: vi.fn().mockResolvedValue({ backend: null }),
			getHarnessTaskCount: vi.fn().mockResolvedValue({ count: 0 }),
			getShellAvailability: vi.fn().mockResolvedValue({
				resolved: { path: "/bin/zsh", flavor: "zsh", requested: "auto", fellBack: false },
				installed: { zsh: "/bin/zsh", bash: "/bin/bash", sh: "/bin/sh" },
			}),
			getWindowsGit: vi.fn().mockResolvedValue(null),
			setNewTaskTerminalBackend: vi.fn().mockResolvedValue({ backend: "native" }),
			listAgentAccounts: vi.fn().mockResolvedValue({
				claude: { accounts: [], activeId: null, systemConfigDir: "/home/me/.claude", systemIdentity: null },
				codex: { accounts: [], activeId: null, currentIdentity: null },
			}),
			// Model catalog surfaces: an empty catalog keeps them quiet, which is
			// what every assertion in this suite assumes.
			modelCatalogGet: vi.fn().mockResolvedValue({ providers: [], models: [] }),
			claudeModStatus: vi.fn().mockResolvedValue({
				modId: "prismantis",
				claudeAvailable: true,
				installed: false,
				enabled: false,
				version: null,
			}),
			modelSidecarStatus: vi.fn().mockResolvedValue({
				running: false,
				starting: false,
				binaryAvailable: false,
				version: "v1.6.10",
				providerCount: 0,
				modelCount: 0,
			}),
		},
	},
}));

import { api } from "../../rpc";
import en from "../../i18n/translations/en";

const mockedApi = vi.mocked(api, true);

const mockAgents: CodingAgent[] = [
	{
		id: "agent-1",
		name: "Claude",
		baseCommand: "claude",
		isDefault: true,
		configurations: [
			{ id: "cfg-1", name: "Default", model: "sonnet" },
			{ id: "cfg-2", name: "Plan", model: "opus", permissionMode: "plan" },
		],
		defaultConfigId: "cfg-1",
	},
	{
		id: "agent-2",
		name: "Codex",
		baseCommand: "codex",
		configurations: [{ id: "cfg-3", name: "Default" }],
		defaultConfigId: "cfg-3",
	},
];

const mockGlobalSettings: GlobalSettingsType = {
	defaultAgentId: "agent-1",
	defaultConfigId: "cfg-1",
	taskSortOrder: "oldest-first",
	updateChannel: "stable",
};

type SettingsRoute = Extract<Route, { screen: "settings" }>;

let dispatchApp: Dispatch<AppAction>;

/** The screen over the app's real history, so Back means what it means in the app. */
function RoutedSettings({ route }: { route: SettingsRoute }) {
	const [state, dispatch] = useReducer(reducer, { ...initialState, route, routeHistory: [route] });
	dispatchApp = dispatch;
	const navigate = useCallback((next: Route, options?: NavigateOptions) => dispatch({ type: "navigate", route: next, replace: options?.replace }), []);
	return state.route.screen === "settings" ? <GlobalSettings route={state.route} navigate={navigate} /> : null;
}

function renderGlobalSettings(section?: SettingsSectionId, agent?: string) {
	return render(
		<I18nProvider>
			<RoutedSettings route={{ screen: "settings", section, agent }} />
		</I18nProvider>,
	);
}

function setupMocks(
	agents: CodingAgent[] = mockAgents,
	settings: GlobalSettingsType = mockGlobalSettings,
) {
	mockedApi.request.getAgents.mockResolvedValue(agents);
	mockedApi.request.getGlobalSettings.mockResolvedValue(settings);
	mockedApi.request.saveAgents.mockResolvedValue(undefined as any);
	mockedApi.request.saveGlobalSettings.mockResolvedValue(undefined as any);
}

function setViewport(width: number) {
	Object.defineProperty(window, "innerWidth", {
		configurable: true,
		value: width,
	});
	Object.defineProperty(window, "matchMedia", {
		configurable: true,
		writable: true,
		value: vi.fn((query: string) => {
			const maxWidth = query.match(/max-width:\s*(\d+)px/)?.[1];
			return {
				matches: maxWidth ? width <= Number(maxWidth) : false,
				media: query,
				addEventListener: vi.fn(),
				removeEventListener: vi.fn(),
			};
		}),
	});
}

async function waitForLoad() {
	await waitFor(() => {
		expect(mockedApi.request.getGlobalSettings).toHaveBeenCalled();
	});
}

/** Wait for an agent's page to show its presets. */
async function waitForAgentLibrary() {
	await screen.findByRole("listbox", { name: "Configurations" });
}

/** Open a preset row in the library's editor (the agent must already be active). */
async function openPreset(user: ReturnType<typeof userEvent.setup>, label: RegExp) {
	await user.click(screen.getAllByRole("option", { name: label })[0]);
}

/** Open a custom Select trigger (by element id) and click the option labeled `label`. */
async function pickFromSelect(user: ReturnType<typeof userEvent.setup>, triggerId: string, label: string) {
	const trigger = document.getElementById(triggerId) as HTMLButtonElement;
	await user.click(trigger);
	const overlays = document.querySelectorAll(".glass-float.border");
	const dropdown = overlays[overlays.length - 1];
	const option = Array.from(dropdown?.querySelectorAll("button") ?? []).find((b) => b.textContent?.trim() === label);
	if (!option) throw new Error(`Option "${label}" not found in dropdown`);
	await user.click(option);
}

describe("GlobalSettings", () => {
	beforeAll(() => applyBuiltinPlugins([], [BUILTIN_SETTINGS_SECTIONS_PLUGIN]));
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
		setViewport(1024);
		document.documentElement.dataset.theme = "dark";
		// The Simplified Mode tests leave its preset applied, which hides the Keyboard category.
		setHiddenControlsForTests([]);
	});

	describe("initial load", () => {
		it("keeps incomplete external app rows visible while saving valid rows only", async () => {
			startAutoClock();
			const user = userEvent.setup();
			setupMocks();

			renderGlobalSettings("workspace");
			await waitForLoad();

			await user.click(screen.getByRole("button", { name: /Add App/ }));
			const displayNameInput = screen.getByPlaceholderText("Display name");
			await user.type(displayNameInput, "PyCharm");

			expect(displayNameInput).toHaveValue("PyCharm");

			await waitFor(() => {
				expect(mockedApi.request.saveGlobalSettings).toHaveBeenCalled();
			});
			expect(screen.getByDisplayValue("PyCharm")).toBeInTheDocument();

			const saveCalls = mockedApi.request.saveGlobalSettings.mock.calls;
			const savedSettings = saveCalls[saveCalls.length - 1]?.[0];
			expect(savedSettings?.externalApps).toBeUndefined();
		});
	});

	it("saves a Windows Git choice, then reports that the chosen one cannot run", async () => {
		setupMocks();
		mockedApi.request.getWindowsGit
			.mockResolvedValueOnce({ source: "builtin", path: "C:\\dev3\\git.exe" })
			.mockResolvedValueOnce({ source: null, path: null });
		const user = userEvent.setup();
		renderGlobalSettings("workspace");

		await user.click(await screen.findByTestId("windows-git-system"));

		expect(mockedApi.request.saveGlobalSettings).toHaveBeenCalledWith(expect.objectContaining({ windowsGit: "system" }));
		expect(await screen.findByText(en["settings.windowsGitSystemBroken"])).toBeInTheDocument();
	});

	describe("task sort order", () => {
		it("switches to newest-first and saves", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("tasks");
			await waitForLoad();

			await user.click(screen.getByText("Newest first"));

			expect(mockedApi.request.saveGlobalSettings).toHaveBeenCalledWith(
				expect.objectContaining({ taskSortOrder: "newest-first" }),
			);
		});

		/**
		 * Every save from this screen sends the WHOLE settings object, so a snapshot
		 * taken at mount reverts anything written from outside it since. That is not
		 * hypothetical: hiding a control (right-click "Hide", or the Simplify View
		 * preset) writes `hiddenControls` from elsewhere, and one unrelated toggle
		 * here used to wipe the whole set off disk.
		 */
		it("keeps a setting written from outside the screen after a push", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("tasks");
			await waitForLoad();

			window.dispatchEvent(
				new CustomEvent("rpc:globalSettingsUpdated", {
					detail: { ...mockGlobalSettings, hiddenControls: ["bug-hunters"] },
				}),
			);

			await user.click(screen.getByText("Newest first"));

			expect(mockedApi.request.saveGlobalSettings).toHaveBeenCalledWith(
				expect.objectContaining({
					taskSortOrder: "newest-first",
					hiddenControls: ["bug-hunters"],
				}),
			);
		});
	});

	describe("save base", () => {
		it("saves on top of the host's settings even when the screen's load is lost", async () => {
			setupMocks();
			const stored: GlobalSettingsType = { ...mockGlobalSettings, theme: "light", tipsDisabled: true };
			mockedApi.request.getGlobalSettings
				.mockImplementationOnce(() => new Promise(() => {}))
				.mockResolvedValueOnce(stored);
			const user = userEvent.setup();
			renderGlobalSettings("notifications");
			await waitForLoad();

			await user.click(screen.getByRole("switch", { name: "Watch tasks by default" }));

			await waitFor(() => expect(mockedApi.request.saveGlobalSettings).toHaveBeenCalled());
			const saved = mockedApi.request.saveGlobalSettings.mock.calls.map((c) => c[0]);
			expect(saved.some((s) => s.defaultConfigId !== "cfg-1")).toBe(false);
			expect(saved[saved.length - 1]).toEqual({ ...stored, watchByDefault: true });
		});
	});

	describe("default agent selection", () => {
		it("changes default agent and saves with first config", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("agents");
			await waitForLoad();
			await screen.findByText("Show launch command");

			// Provider picker starts on Claude (agent-1); switch to Codex (agent-2).
			await pickFromSelect(user, "default-agent-harness", "Codex");

			expect(mockedApi.request.saveGlobalSettings).toHaveBeenCalledWith(
				expect.objectContaining({
					defaultAgentId: "agent-2",
					defaultConfigId: "cfg-3",
				}),
			);
		});
	});

	// Settings → Agents lists the agents; each opens on a page with its presets. These
	// drive it at screen level; per-field editing lives in TerminalAgentSection.test.tsx.
	describe("agent management", () => {
		it("opens an agent from the list, and Back returns to its row", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("agents");
			await user.click(await screen.findByRole("button", { name: /^Codex/ }));
			await waitForAgentLibrary();
			expect(screen.getByRole("heading", { name: "Codex" })).toBeInTheDocument();

			act(() => dispatchApp({ type: "goBack" }));
			expect(await screen.findByRole("button", { name: /^Codex/ })).toHaveFocus();
			expect(screen.queryByRole("listbox", { name: "Configurations" })).toBeNull();
		});

		it("adds a new agent", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("agents");
			await waitForLoad();
			await screen.findByText("Show launch command");

			await user.click(screen.getByText(/Add Agent/));

			expect(mockedApi.request.saveAgents).toHaveBeenCalledWith({
				agents: expect.arrayContaining([
					expect.objectContaining({ name: "New Agent", baseCommand: "" }),
				]),
			});
		});

		it("deletes a non-default agent once the deletion is confirmed", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("agents", "agent-2");
			await waitForLoad();
			await waitForAgentLibrary();

			await user.click(screen.getByText("Delete"));

			await waitFor(() => {
				const calls = mockedApi.request.saveAgents.mock.calls;
				const savedAgents = calls[calls.length - 1][0].agents as CodingAgent[];
				expect(savedAgents.find((a) => a.id === "agent-2")).toBeUndefined();
			});
		});
	});

	describe("preset management", () => {
		it("deletes a preset when there are multiple", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("agents", "agent-1");
			await waitForLoad();
			await waitForAgentLibrary();
			await openPreset(user, /Plan/);

			await user.click(screen.getByText("Delete Configuration"));

			await waitFor(() => {
				const calls = mockedApi.request.saveAgents.mock.calls;
				const savedAgents = calls[calls.length - 1][0].agents as CodingAgent[];
				const claude = savedAgents.find((a) => a.id === "agent-1")!;
				expect(claude.configurations).toHaveLength(1);
				expect(claude.configurations[0].id).toBe("cfg-1");
			});
		});

		it("updates defaultConfigId when active config is deleted", async () => {
			setupMocks(mockAgents, { ...mockGlobalSettings, defaultConfigId: "cfg-2" });
			const user = userEvent.setup();
			renderGlobalSettings("agents", "agent-1");
			await waitForLoad();
			await waitForAgentLibrary();
			await openPreset(user, /Plan/);

			await user.click(screen.getByText("Delete Configuration"));

			await waitFor(() => {
				const calls = mockedApi.request.saveAgents.mock.calls;
				const savedAgents = calls[calls.length - 1][0].agents as CodingAgent[];
				const claude = savedAgents.find((a) => a.id === "agent-1")!;
				expect(claude.configurations).toHaveLength(1);
			});
		});
	});

	describe("config fields", () => {
		it("serializes config saves so the latest base command override wins", async () => {
			setupMocks();
			const pending: Array<{
				resolve: () => void;
				payload: { agents: CodingAgent[] };
			}> = [];
			let persistedAgents: CodingAgent[] | null = null;

			mockedApi.request.saveAgents.mockImplementation(
				(payload: { agents: CodingAgent[] }) =>
					new Promise<void>((resolve) => {
						pending.push({
							payload,
							resolve: () => {
								persistedAgents = payload.agents;
								resolve();
							},
						});
					}) as any,
			);

			const user = userEvent.setup();
			renderGlobalSettings("agents", "agent-1");
			await waitForLoad();
			await waitForAgentLibrary();
			await openPreset(user, /Plan/);
			await user.click(screen.getByText(/^Advanced/));

			const overrideLabel = screen.getByText("Base Command Override");
			const overrideInput = overrideLabel.closest("div")!.querySelector("input")!;

			await user.type(overrideInput, "xy");

			expect(mockedApi.request.saveAgents).toHaveBeenCalledTimes(1);
			expect(pending).toHaveLength(1);

			pending[0].resolve();

			await waitFor(() => {
				expect(mockedApi.request.saveAgents).toHaveBeenCalledTimes(2);
			});
			expect(pending).toHaveLength(2);

			pending[1].resolve();

			await waitFor(() => {
				const claude = persistedAgents?.find((agent) => agent.id === "agent-1");
				expect(claude?.configurations[1]?.baseCommandOverride).toBe("xy");
			});
		});
	});
});
