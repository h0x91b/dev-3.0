// dev3-test: real-locales (reads non-English dictionaries; see src/mainview/i18n/test-dictionaries.ts)
import { syncGlobalSettingsCache } from "../../global-settings-cache";
import { startAutoClock } from "../../../../test-auto-clock";
import { setHiddenControlsForTests } from "../../hidden-controls";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import GlobalSettings from "../GlobalSettings";
import { I18nProvider } from "../../i18n";
import { toast } from "../../toast";
import type { CodingAgent, GlobalSettings as GlobalSettingsType } from "../../../shared/types";
import type { SettingsSectionId } from "../../state";
import type { SettingsEntryAnchor } from "../../settings-registry";
import type { Context } from "cordis";
import { applyBuiltinPlugins } from "../../plugins/runtime";
import { getAppRoot } from "../../plugins/root";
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

function renderGlobalSettings(section?: SettingsSectionId, anchor?: SettingsEntryAnchor) {
	return render(
		<I18nProvider>
			<GlobalSettings section={section} anchor={anchor} />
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

/** Wait for the agents category to finish rendering its library. */
async function waitForAgentLibrary() {
	await screen.findByText("Model:");
	await waitFor(() => {
		expect(document.getElementById("agent-library-agent")).not.toBeNull();
	});
}

/** Point the library's one detail pane at `name`'s own agent settings. */
async function openAgent(user: ReturnType<typeof userEvent.setup>, name: string) {
	await user.click(document.getElementById("agent-library-agent")!);
	await user.click(screen.getByRole("option", { name: new RegExp(`^${name}`) }));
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
		it("fetches agents and global settings on mount", async () => {
			setupMocks();
			renderGlobalSettings();
			await waitForLoad();

			expect(mockedApi.request.getAgents).toHaveBeenCalledOnce();
			expect(mockedApi.request.getGlobalSettings).toHaveBeenCalledOnce();
		});

		it("renders the category navigation and theme cards", async () => {
			setupMocks();
			renderGlobalSettings();
			await waitForLoad();

			expect(screen.getByRole("button", { name: "Appearance" })).toBeInTheDocument();
			expect(screen.getByRole("button", { name: "Tasks & Board" })).toBeInTheDocument();
			expect(screen.getByRole("button", { name: "Notifications" })).toBeInTheDocument();
			expect(screen.getByRole("button", { name: "System" })).toBeInTheDocument();
		expect(document.getElementById("settings-category-title")!).toHaveTextContent("Appearance");
			expect(screen.getByText("Dark")).toBeInTheDocument();
			expect(screen.getByText("Light")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: /^System$/ })).toBeInTheDocument();
		});

		it("renders language cards", async () => {
			setupMocks();
			renderGlobalSettings();
			await waitForLoad();

			expect(screen.getByText("EN")).toBeInTheDocument();
			expect(screen.getByText("RU")).toBeInTheDocument();
			expect(screen.getByText("ES")).toBeInTheDocument();
		});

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

		// The library shows one agent at a time: its picker plus that agent's presets.
		it("renders the agent library for the first agent", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("agents");
			await waitForLoad();
			await waitForAgentLibrary();

			expect(document.getElementById("agent-library-agent")).toHaveTextContent("Claude");
			expect(screen.getAllByRole("option", { name: /Plan/ }).length).toBeGreaterThanOrEqual(1);

			await openAgent(user, "Codex");
			expect(document.getElementById("agent-library-agent")).toHaveTextContent("Codex");
		});
	});

	describe("Simplified Mode placement", () => {
		it("belongs to Appearance and can be enabled there", async () => {
			setupMocks();
			syncGlobalSettingsCache(mockGlobalSettings);
			setHiddenControlsForTests([]);
			renderGlobalSettings("appearance");
			await waitForLoad();
			await userEvent.click(screen.getByRole("switch", { name: "Simplified Mode" }));
			expect(mockedApi.request.saveGlobalSettings).toHaveBeenCalledWith(expect.objectContaining({ simplifiedMode: true }));
		});
		it("is absent from System", async () => {
			setupMocks();
			renderGlobalSettings("system");
			await waitForLoad();
			expect(screen.queryByRole("switch", { name: "Simplified Mode" })).toBeNull();
		});
	});

	describe("theme switching", () => {
		it("applies dark theme", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings();
			await waitForLoad();

			await user.click(screen.getByText("Dark"));

			expect(document.documentElement.dataset.theme).toBe("dark");
			expect(localStorage.getItem("dev3-theme")).toBe("dark");
			expect(mockedApi.request.setTmuxTheme).toHaveBeenCalledWith({ theme: "dark", preference: "dark" });
		});

		it("applies light theme", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings();
			await waitForLoad();

			await user.click(screen.getByText("Light"));

			expect(document.documentElement.dataset.theme).toBe("light");
			expect(localStorage.getItem("dev3-theme")).toBe("light");
			expect(mockedApi.request.setTmuxTheme).toHaveBeenCalledWith({ theme: "light", preference: "light" });
		});

		it("applies system theme based on prefers-color-scheme", async () => {
			setupMocks();
			const user = userEvent.setup();
			// Mock matchMedia to return dark preference
			Object.defineProperty(window, "matchMedia", {
				writable: true,
				value: vi.fn().mockImplementation((query: string) => ({
					matches: query === "(prefers-color-scheme: dark)",
					media: query,
				})),
			});

			renderGlobalSettings();
			await waitForLoad();

			const systemTheme = screen
				.getAllByText("System")
				.find((element) => element.closest("button")?.className.includes("p-4"));
			await user.click(systemTheme!);

			expect(document.documentElement.dataset.theme).toBe("dark");
			expect(localStorage.getItem("dev3-theme")).toBe("system");
			expect(mockedApi.request.setTmuxTheme).toHaveBeenCalledWith({ theme: "dark", preference: "system" });
		});
	});

	describe("beige tone sliders", () => {
		const beigeCalls = () =>
			vi.mocked(mockedApi.request.setTmuxTheme).mock.calls.filter(([p]) => p.preference === "beige");

		it("does not re-assert Beige when a theme pick lands before the slider settles", async () => {
			startAutoClock();
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings();
			await waitForLoad();
			await user.click(screen.getByText("Beige"));
			const before = beigeCalls().length;

			fireEvent.change(document.getElementById("beige-depth")!, { target: { value: "80" } });
			await user.click(screen.getByText("Dark"));
			await new Promise((r) => setTimeout(r, 400));

			expect(beigeCalls()).toHaveLength(before);
			expect(mockedApi.request.setTmuxTheme).toHaveBeenLastCalledWith({ theme: "dark", preference: "dark" });
		});

		it("moves the slider to a tone saved from another window", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings();
			await waitForLoad();
			await user.click(screen.getByText("Beige"));

			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:globalSettingsUpdated", {
					detail: { ...mockGlobalSettings, theme: "beige", beigeDepth: 0.42, beigeWarmth: 0.5 },
				}));
			});

			await waitFor(() => expect((document.getElementById("beige-depth") as HTMLInputElement).value).toBe("42"));
		});

		it("hands the last tone to the terminal when Settings closes mid-settle", async () => {
			setupMocks();
			const user = userEvent.setup();
			const { unmount } = renderGlobalSettings();
			await waitForLoad();
			await user.click(screen.getByText("Beige"));

			fireEvent.change(document.getElementById("beige-warmth")!, { target: { value: "90" } });
			unmount();

			expect(mockedApi.request.setTmuxTheme).toHaveBeenLastCalledWith({
				theme: "light",
				preference: "beige",
				beigeTone: expect.objectContaining({ warmth: 0.9 }),
			});
		});
	});

	describe("task sort order", () => {
		it("selects oldest-first by default", async () => {
			setupMocks();
			renderGlobalSettings("tasks");
			await waitForLoad();

			const oldestButton = screen.getByText("Oldest first").closest("button")!;
			expect(oldestButton.className).toContain("border-accent");
		});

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

	describe("new-task terminal backend", () => {
		const nativeCard = () => screen.getByRole("radio", { name: /^Native terminal \(experimental\)/ });

		it("shows tmux selected and saves an explicit native opt-in", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("terminal");
			await waitForLoad();

			expect(screen.getByRole("radio", { name: /^tmux \(current default\)/ })).toHaveAttribute(
				"aria-checked",
				"true",
			);
			await waitFor(() => expect(nativeCard()).toBeEnabled());
			await user.click(nativeCard());

			// The preference lives in its own sidecar file, never in settings.json.
			expect(mockedApi.request.setNewTaskTerminalBackend).toHaveBeenCalledWith({ backend: "native" });
			expect(mockedApi.request.saveGlobalSettings).not.toHaveBeenCalled();
		});

		it("keeps native disabled and unsaved when this build has no native host", async () => {
			setupMocks();
			mockedApi.request.getNativeTerminalAvailability.mockResolvedValue({
				available: false,
				tmuxSupported: true,
				diagnostics: ["Packaged host image unusable: no manifest"],
			});
			const user = userEvent.setup();
			renderGlobalSettings("terminal");
			await waitForLoad();

			await waitFor(() => expect(nativeCard()).toBeDisabled());
			await user.click(nativeCard());
			expect(mockedApi.request.setNewTaskTerminalBackend).not.toHaveBeenCalled();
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

	describe("feature tips switch", () => {
		function getTipsSwitch() {
			return screen.getByRole("switch", { name: "Show feature tips" });
		}

		it("reads as on, with the accent track, while tips are shown", async () => {
			setupMocks();
			renderGlobalSettings("tasks");
			await waitForLoad();

			await waitFor(() => expect(getTipsSwitch()).toHaveAttribute("aria-checked", "true"));
			expect(getTipsSwitch()).toHaveClass("bg-accent");
		});

		it("reads as off, with a neutral track, once tips are disabled", async () => {
			setupMocks(mockAgents, { ...mockGlobalSettings, tipsDisabled: true });
			renderGlobalSettings("tasks");
			await waitForLoad();

			await waitFor(() => expect(getTipsSwitch()).toHaveAttribute("aria-checked", "false"));
			expect(getTipsSwitch()).not.toHaveClass("bg-accent");
		});

		it("turns tips off when clicked while they are shown", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("tasks");
			await waitForLoad();

			await user.click(getTipsSwitch());

			expect(mockedApi.request.saveGlobalSettings).toHaveBeenCalledWith(
				expect.objectContaining({ tipsDisabled: true }),
			);
		});
	});

	describe("watch default", () => {
		function getWatchDefaultSwitch() {
			return screen.getByRole("switch", { name: "Watch tasks by default" });
		}

		it("is off when no preference is stored", async () => {
			setupMocks();
			renderGlobalSettings("notifications");
			await waitForLoad();

			expect(getWatchDefaultSwitch()).toHaveAttribute("aria-checked", "false");
		});

		it("saves the global preference without changing a task", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("notifications");
			await waitForLoad();

			await user.click(getWatchDefaultSwitch());

			expect(mockedApi.request.saveGlobalSettings).toHaveBeenCalledWith(
				expect.objectContaining({ watchByDefault: true }),
			);
			expect(getWatchDefaultSwitch()).toHaveAttribute("aria-checked", "true");
		});
	});

	describe("merge completion suggestions", () => {
		function getMergeSuggestionSwitch() {
			return screen.getByRole("switch", { name: "Suggest completing tasks after merge" });
		}

		it("is on by default", async () => {
			setupMocks();
			renderGlobalSettings("tasks");
			await waitForLoad();

			expect(getMergeSuggestionSwitch()).toHaveAttribute("aria-checked", "true");
		});

		it("saves the global opt-out", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("tasks");
			await waitForLoad();

			await user.click(getMergeSuggestionSwitch());

			expect(mockedApi.request.saveGlobalSettings).toHaveBeenCalledWith(
				expect.objectContaining({ suggestCompletingTasksAfterMerge: false }),
			);
			expect(getMergeSuggestionSwitch()).toHaveAttribute("aria-checked", "false");
		});
	});

	describe("default diff view mode", () => {
		it("selects auto by default", async () => {
			setupMocks();
			renderGlobalSettings("tasks");
			await waitForLoad();

			const autoButton = screen.getByText("Auto").closest("button")!;
			expect(autoButton.className).toContain("border-accent");
		});

		it("switches to unified and saves", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("tasks");
			await waitForLoad();

			await user.click(screen.getByText("Unified"));

			expect(mockedApi.request.saveGlobalSettings).toHaveBeenCalledWith(
				expect.objectContaining({ defaultDiffViewMode: "unified" }),
			);
		});

		it("switches to side by side and saves", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("tasks");
			await waitForLoad();

			await user.click(screen.getByText("Side by side"));

			expect(mockedApi.request.saveGlobalSettings).toHaveBeenCalledWith(
				expect.objectContaining({ defaultDiffViewMode: "split" }),
			);
		});
	});

	describe("update channel", () => {
		it("shows stable selected by default", async () => {
			setupMocks();
			renderGlobalSettings("system");
			await waitForLoad();

			const select = screen.getByDisplayValue("Stable");
			expect(select).toBeInTheDocument();
		});

		// The control is ENABLED again: run 31257371545 published canary-macos-arm64,
		// canary-macos-x64, canary-linux-x64 and canary-linux-arm64 (all HTTP 200, buildOrder
		// 1618, sha 7a9d230fb). It shipped `disabled` while that was not true, because a
		// channel with no manifest answers 403 and reads to the user as a bare error.
		it("is enabled where the canary feed publishes a build", async () => {
			setupMocks();
			renderGlobalSettings("system");
			await waitForLoad();

			expect(
				screen.getByDisplayValue("Stable"),
				"the update-channel select must be enabled when the host answers that canary publishes for it. It was disabled while nothing was published; re-disabling it globally would silently remove the feature on every platform to protect one.",
			).not.toBeDisabled();
		});

		// The per-platform half. Windows has no canary build leg, so `canary-win-x64` answers
		// 403 — enabling the control there would hand a Windows user the exact bare
		// `HTTP 403 fetching update.json` that v1.42.1 shipped.
		it("is disabled, with a reason, where the channel publishes nothing", async () => {
			setupMocks();
			mockedApi.request.checkCanaryChannelAvailable.mockResolvedValue({ available: false });
			renderGlobalSettings("system");
			await waitForLoad();

			expect(
				await screen.findByText(/not published for this platform yet/i),
				"a disabled channel picker must SAY why. A dimmed control with no explanation reads as broken rather than as 'not yet published here'.",
			).toBeInTheDocument();
			expect(screen.getByDisplayValue("Stable")).toBeDisabled();
		});

	});

	describe("default agent selection", () => {
		it("changes default agent and saves with first config", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("agents");
			await waitForLoad();
			await screen.findByText("Model:");

			// Provider picker starts on Claude (agent-1); switch to Codex (agent-2).
			await pickFromSelect(user, "default-agent-harness", "Codex");

			expect(mockedApi.request.saveGlobalSettings).toHaveBeenCalledWith(
				expect.objectContaining({
					defaultAgentId: "agent-2",
					defaultConfigId: "cfg-3",
				}),
			);
		});

		it("shows the Provider/Model/Mode default picker when agent has configs", async () => {
			setupMocks();
			renderGlobalSettings("agents");
			await waitForLoad();
			await screen.findByText("Model:");

			expect(document.getElementById("default-agent-harness")).toBeInTheDocument();
			expect(document.getElementById("default-agent-model")).toBeInTheDocument();
			expect(document.getElementById("default-agent-mode")).toBeInTheDocument();
		});

		it("shows config preview card with model info", async () => {
			setupMocks();
			renderGlobalSettings("agents");
			await waitForLoad();
			await screen.findByText("Model:");

			// Default config is "Default" with model "sonnet"
			expect(screen.getByText("Model:")).toBeInTheDocument();
			expect(screen.getByText("sonnet")).toBeInTheDocument();
		});

		it("shows permission mode in preview when selecting non-default config", async () => {
			setupMocks(mockAgents, {
				...mockGlobalSettings,
				defaultConfigId: "cfg-2",
			});
			renderGlobalSettings("agents");
			await waitForLoad();
			await screen.findByText("Model:");

			expect(screen.getByText("opus")).toBeInTheDocument();
			expect(screen.getByText("Permission Mode:")).toBeInTheDocument();
			expect(screen.getByText("Plan Mode")).toBeInTheDocument();
		});

		it("changes default config and saves", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("agents");
			await waitForLoad();
			await screen.findByText("Model:");

			// cfg-1 (model "sonnet") and cfg-2 (model "opus") are in different Model
			// groups; switching Model from Sonnet → Opus selects cfg-2 (the only
			// preset in the Opus group).
			await pickFromSelect(user, "default-agent-model", "Opus");

			expect(mockedApi.request.saveGlobalSettings).toHaveBeenCalledWith(
				expect.objectContaining({ defaultConfigId: "cfg-2" }),
			);
		});
	});

	// Settings → Agents is a library: one agent picker, a filterable preset list,
	// and exactly one detail pane. These drive it at screen level (agent CRUD and
	// save serialization); per-field editing lives in AgentSettingsSection.test.tsx.
	describe("agent management", () => {
		it("opens an agent's own settings from the library picker", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("agents");
			await waitForLoad();
			await waitForAgentLibrary();

			await openAgent(user, "Codex");

			expect(screen.getByDisplayValue("Codex")).toBeInTheDocument();
			expect(screen.getByDisplayValue("codex")).toBeInTheDocument();
			expect(screen.getByText("Which CLI is this")).toBeInTheDocument();
		});

		it("updates agent name", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("agents");
			await waitForLoad();
			await waitForAgentLibrary();
			await openAgent(user, "Codex");

			const nameInput = screen.getByDisplayValue("Codex");
			await user.clear(nameInput);
			await user.type(nameInput, "MyAgent");

			expect(mockedApi.request.saveAgents).toHaveBeenCalled();
		});

		it("updates agent base command", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("agents");
			await waitForLoad();
			await waitForAgentLibrary();
			await openAgent(user, "Codex");

			const cmdInput = screen.getByDisplayValue("codex");
			await user.clear(cmdInput);
			await user.type(cmdInput, "mybin");

			expect(mockedApi.request.saveAgents).toHaveBeenCalled();
		});

		it("adds a new agent", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("agents");
			await waitForLoad();
			await waitForAgentLibrary();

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
			renderGlobalSettings("agents");
			await waitForLoad();
			await waitForAgentLibrary();
			await openAgent(user, "Codex");

			await user.click(screen.getByText("Delete"));

			await waitFor(() => {
				const calls = mockedApi.request.saveAgents.mock.calls;
				const savedAgents = calls[calls.length - 1][0].agents as CodingAgent[];
				expect(savedAgents.find((a) => a.id === "agent-2")).toBeUndefined();
			});
		});

		it("shows cannot delete message for default agents", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("agents");
			await waitForLoad();
			await waitForAgentLibrary();
			await openAgent(user, "Claude");

			expect(screen.getByText("Default agents cannot be deleted")).toBeInTheDocument();
		});
	});

	describe("preset management", () => {
		it("opens a preset in the editor", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("agents");
			await waitForLoad();
			await waitForAgentLibrary();

			await openPreset(user, /Plan/);

			expect(screen.getByText("Command Preview")).toBeInTheDocument();
			expect(screen.getByText("Permission Mode")).toBeInTheDocument();
		});

		it("updates preset name", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("agents");
			await waitForLoad();
			await waitForAgentLibrary();
			await openPreset(user, /Plan/);

			const nameInput = screen.getAllByDisplayValue("Plan")[0];
			await user.clear(nameInput);
			await user.type(nameInput, "Custom");

			expect(mockedApi.request.saveAgents).toHaveBeenCalled();
		});

		it("adds a new preset", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("agents");
			await waitForLoad();
			await waitForAgentLibrary();

			await user.click(screen.getByRole("button", { name: /New preset/ }));

			const calls = mockedApi.request.saveAgents.mock.calls;
			const savedAgents = calls[calls.length - 1][0].agents as CodingAgent[];
			const claude = savedAgents.find((a) => a.id === "agent-1")!;
			expect(claude.configurations).toHaveLength(3);
			expect(claude.configurations[2].name).toBe("New preset");
		});

		it("deletes a preset when there are multiple", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("agents");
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
			renderGlobalSettings("agents");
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

		it("does not offer to delete an agent's only preset", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("agents");
			await waitForLoad();
			await waitForAgentLibrary();
			await openAgent(user, "Codex");
			await openPreset(user, /Default/);

			expect(screen.queryByText("Delete Configuration")).not.toBeInTheDocument();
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
			renderGlobalSettings("agents");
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

	describe("default badge", () => {
		it("shows default badge on default agents", async () => {
			setupMocks();
			renderGlobalSettings("agents");
			await waitForLoad();
			await waitForAgentLibrary();

			const badges = screen.getAllByText("Default");
			expect(badges.length).toBeGreaterThanOrEqual(1);
		});
	});

	describe("autocapitalize disabled on technical inputs", () => {
		it("base command input has autocapitalize off", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("agents");
			await waitForLoad();
			await waitForAgentLibrary();
			await openAgent(user, "Codex");

			const cmdInput = screen.getByDisplayValue("codex");
			expect(cmdInput).toHaveAttribute("autocapitalize", "off");
			expect(cmdInput).toHaveAttribute("autocorrect", "off");
			expect(cmdInput.getAttribute("spellcheck")).toBe("false");
		});
	});

	describe("preset count display", () => {
		it("shows the preset count for the active agent", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("agents");
			await waitForLoad();
			await waitForAgentLibrary();

			expect(screen.getByText("2 presets")).toBeInTheDocument();

			await openAgent(user, "Codex");
			expect(screen.getByText("1 preset")).toBeInTheDocument();
		});
	});

	describe("terminal line length", () => {
		it("saves the switch in both directions", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings("terminal");
			await waitForLoad();
			const toggle = screen.getByRole("switch", { name: "Limit terminal line length" });
			const saved = () => mockedApi.request.saveGlobalSettings.mock.lastCall?.[0].terminalFullWidth;
			expect(toggle).toHaveAttribute("aria-checked", "true");

			await user.click(toggle);
			expect(saved()).toBe(true);
			expect(toggle).toHaveAttribute("aria-checked", "false");

			await user.click(toggle);
			expect(saved()).toBeUndefined();
			expect(toggle).toHaveAttribute("aria-checked", "true");
		});
	});

	describe("category navigation and search", () => {
		it("shows one category page at a time", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings();
			await waitForLoad();

			await user.click(screen.getByRole("button", { name: "Tasks & Board" }));

			expect(document.getElementById("settings-category-title")!).toHaveTextContent("Tasks & Board");
			expect(screen.getByText("Task sort order")).toBeInTheDocument();
			expect(screen.queryByText("Choose the color theme for dev-3.0.")).not.toBeInTheDocument();
		});

		it("filters localized titles and descriptions across categories and opens the entry", async () => {
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings();
			await waitForLoad();

			const search = screen.getByRole("searchbox", { name: "Search settings" });
			await user.type(search, "scroll speed");

			expect(screen.getByText("Search results")).toBeInTheDocument();
			expect(screen.getByText("Category: Terminal")).toBeInTheDocument();
			await user.click(screen.getByRole("button", { name: /Terminal scroll speed/ }));

			expect(document.getElementById("settings-category-title")).toHaveTextContent("Terminal");
			expect(screen.getByRole("slider", { name: "Terminal scroll speed" })).toHaveValue("2");
		});

		it("lists the dev3 response style only while Own harness is on, so a result never leads to a hidden row", async () => {
			const user = userEvent.setup();
			setupMocks();
			const { unmount } = renderGlobalSettings();
			await waitForLoad();
			await user.type(screen.getByRole("searchbox", { name: "Search settings" }), "response style");
			expect(screen.queryByRole("button", { name: /Response style/ })).not.toBeInTheDocument();
			unmount();

			setupMocks(mockAgents, { ...mockGlobalSettings, experimentalOwnHarness: true });
			renderGlobalSettings();
			await waitForLoad();
			await user.type(screen.getByRole("searchbox", { name: "Search settings" }), "response style");
			await user.click(screen.getByRole("button", { name: /Response style/ }));
			expect(document.getElementById("settings-category-title")).toHaveTextContent("Agents");
			const group = screen.getByRole("radiogroup", { name: "Response style" });
			// It lives in dev3 Agent's own section, after the terminal defaults, not wedged between them.
			const section = group.closest("section") as HTMLElement;
			expect(within(section).getByRole("heading", { name: "dev3 Agent" })).toBeInTheDocument();
			const coordinator = document.getElementById("settings-entry-coordinator-agent") as HTMLElement;
			expect(coordinator.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		});

		it("matches Russian setting copy", async () => {
			localStorage.setItem("dev3-locale", "ru");
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings();
			await waitForLoad();

			await user.type(screen.getByRole("searchbox", { name: "Поиск настроек" }), "скорость");

			expect(screen.getByText("Скорость прокрутки терминала")).toBeInTheDocument();
			expect(screen.getByText("Категория: Терминал")).toBeInTheDocument();
		});

		it("maps legacy proxy deep-links to System", async () => {
			setupMocks();
			renderGlobalSettings("proxy");
			await waitForLoad();

			expect(document.getElementById("settings-category-title")).toHaveTextContent("System");
			expect(screen.getByText("Token-saving proxy (experimental)")).toBeInTheDocument();
		});
	});

	describe("deep links through the sections slot", () => {
		// One anchor per category, from its LAST section, so a link past the first section still lands.
		const LINKS: [SettingsSectionId, SettingsEntryAnchor][] = [
			["appearance", "simplify-mode"],
			["tasks", "epics"],
			["notifications", "watch-by-default"],
			["keyboard", "digits-follow-spaces"],
			["terminal", "terminal-shell-prompt"],
			["agents", "claude-mods"],
			["accounts", "agent-accounts"],
			["models", "model-catalog"],
			["extensions", "extensions-kill-switch"],
			["workspace", "external-apps"],
			["system", "developer-tools"],
		];
		let scrolled: Element[] = [];
		let original: PropertyDescriptor | undefined;
		beforeEach(() => {
			scrolled = [];
			original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
			Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
				configurable: true,
				value(this: Element) {
					scrolled.push(this);
				},
			});
		});
		afterEach(() => {
			if (original) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", original);
			else delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
		});

		it.each(LINKS)("route.section %s + route.anchor %s scrolls to that section", async (section, anchor) => {
			setupMocks();
			renderGlobalSettings(section, anchor);
			await waitForLoad();
			await waitFor(() => expect(scrolled.map((el) => el.getAttribute("data-settings-entry"))).toContain(anchor));
		});

		// OPEN_SETTINGS_SECTION_EVENT becomes a new route (App.tsx); the open page follows it.
		it.each(LINKS)("an already open page follows a new route to %s / %s", async (section, anchor) => {
			setupMocks();
			const view = renderGlobalSettings(section === "appearance" ? "system" : "appearance");
			await waitForLoad();
			view.rerender(
				<I18nProvider>
					<GlobalSettings section={section} anchor={anchor} />
				</I18nProvider>,
			);
			await waitFor(() => expect(scrolled.map((el) => el.getAttribute("data-settings-entry"))).toContain(anchor));
		});
	});

	describe("a deep link to a row behind the own-harness flag", () => {
		it("lands once the settings load and the row renders", async () => {
			const scrolled: Element[] = [];
			const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
			Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
				configurable: true,
				value(this: Element) {
					scrolled.push(this);
				},
			});
			try {
				setupMocks(mockAgents, { ...mockGlobalSettings, experimentalOwnHarness: true });
				renderGlobalSettings("extensions", "harness-mcp-servers");
				await waitForLoad();
				await waitFor(() => expect(scrolled.map((el) => el.getAttribute("data-settings-entry"))).toContain("harness-mcp-servers"));
			} finally {
				if (original) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", original);
				else delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
			}
		});

		it("scrolls to the row again while it grows, until the user scrolls", async () => {
			const scrolled: Element[] = [];
			const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
			Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
				configurable: true,
				value(this: Element) {
					scrolled.push(this);
				},
			});
			const grown: (() => void)[] = [];
			vi.stubGlobal(
				"ResizeObserver",
				class {
					constructor(private callback: () => void) {}
					observe() {
						grown.push(() => this.callback());
					}
					disconnect() {
						grown.length = 0;
					}
				},
			);
			try {
				setupMocks(mockAgents, { ...mockGlobalSettings, experimentalOwnHarness: true });
				renderGlobalSettings("extensions", "harness-mcp-servers");
				await waitForLoad();
				const landings = () => scrolled.filter((el) => el.getAttribute("data-settings-entry") === "harness-mcp-servers").length;
				await waitFor(() => expect(landings()).toBe(1));
				// The observer's first look counts: the rows may have arrived before it.
				act(() => grown.forEach((fire) => fire()));
				expect(landings()).toBe(2);
				act(() => grown.forEach((fire) => fire()));
				expect(landings()).toBe(3);
				act(() => {
					window.dispatchEvent(new WheelEvent("wheel"));
				});
				act(() => grown.forEach((fire) => fire()));
				expect(landings()).toBe(3);
			} finally {
				vi.unstubAllGlobals();
				if (original) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", original);
				else delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
			}
		});
	});

	describe("a section that throws", () => {
		it("leaves a notice in its place and the rest of the category page working", async () => {
			vi.spyOn(console, "error").mockImplementation(() => {});
			function Broken(): never {
				throw new Error("boom");
			}
			const fiber = getAppRoot().plugin({
				name: "test:broken-section",
				inject: ["settingsSections"],
				apply(ctx: Context) {
					ctx.settingsSections.register({ id: "builtin:broken", region: "models", order: -1, entries: [], component: Broken });
				},
			});
			try {
				setupMocks();
				renderGlobalSettings("models");
				await waitForLoad();
				expect(screen.getByRole("alert")).toHaveTextContent("This section could not be shown.");
				expect(document.querySelector('[data-settings-entry="model-catalog"]')).not.toBeNull();
			} finally {
				await fiber.dispose();
			}
		});
	});

	describe("notification settings", () => {
		it("gives push notifications their own deep-link target", async () => {
			setupMocks();
			const scrollIntoView = vi.fn();
			const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
			Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
				configurable: true,
				value: scrollIntoView,
			});
			try {
				renderGlobalSettings("notifications", "push-notifications");
				await waitForLoad();

				expect(document.querySelector('[data-settings-entry="push-notifications"]')).not.toBeNull();
				await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" }));
			} finally {
				if (original) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", original);
				else delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
			}
		});
	});

	describe("own harness", () => {
		it("re-counts the dev3 tasks it will hide when the switch turns off", async () => {
			setupMocks(mockAgents, { ...mockGlobalSettings, experimentalOwnHarness: true });
			mockedApi.request.getHarnessTaskCount.mockResolvedValueOnce({ count: 0 }).mockResolvedValue({ count: 2 });
			const user = userEvent.setup();
			renderGlobalSettings("system");
			await waitForLoad();

			await user.click(await screen.findByLabelText("dev3 Agent (beta)"));

			expect(await screen.findByText("2 dev3 Agent tasks are kept on disk and hidden.")).toBeInTheDocument();
		});
	});

	describe("system settings", () => {
		it("defaults the daily task-file cleanup to on and stores only an explicit opt-out", async () => {
			setupMocks(mockAgents, { ...mockGlobalSettings });
			const user = userEvent.setup();
			renderGlobalSettings("system");
			await waitForLoad();

			const toggle = await screen.findByRole("switch", { name: "Clean up old task files" });
			expect(toggle).toHaveAttribute("aria-checked", "true");

			await user.click(toggle);
			expect(mockedApi.request.saveGlobalSettings).toHaveBeenLastCalledWith(
				expect.objectContaining({ autoCleanupTaskHistory: false }),
			);
			expect(toggle).toHaveAttribute("aria-checked", "false");

			await user.click(toggle);
			expect(mockedApi.request.saveGlobalSettings).toHaveBeenLastCalledWith(
				expect.objectContaining({ autoCleanupTaskHistory: undefined }),
			);
		});

		it("changes the log retention through the host, which owns the field", async () => {
			setupMocks(mockAgents, { ...mockGlobalSettings });
			mockedApi.request.setLogRetention.mockImplementation(async ({ value }: { value: number | "forever" }) => ({
				...mockGlobalSettings,
				logRetentionDays: value === 30 ? undefined : value,
			}));
			const user = userEvent.setup();
			renderGlobalSettings("system");
			await waitForLoad();

			const select = (await screen.findByTestId("log-retention")) as HTMLSelectElement;
			await waitFor(() => expect(select.value).toBe("30"));

			await user.selectOptions(select, "forever");
			await waitFor(() => expect(mockedApi.request.setLogRetention).toHaveBeenLastCalledWith({ value: "forever", expectedCurrent: 30 }));
			await waitFor(() => expect(select.value).toBe("forever"));

			await user.selectOptions(select, "30");
			await waitFor(() => expect(mockedApi.request.setLogRetention).toHaveBeenLastCalledWith({ value: 30, expectedCurrent: "forever" }));
			// The host owns the field: the settings snapshot save never carries a change of it.
			expect(mockedApi.request.saveGlobalSettings).not.toHaveBeenCalled();
		});

		it("keeps the log retention select empty and disabled until the host settings arrive", async () => {
			let release: (settings: GlobalSettingsType) => void = () => {};
			setupMocks(mockAgents, { ...mockGlobalSettings });
			mockedApi.request.getGlobalSettings.mockReturnValue(new Promise((resolve) => { release = resolve; }));
			renderGlobalSettings("system");
			await waitForLoad();

			const select = (await screen.findByTestId("log-retention")) as HTMLSelectElement;
			expect(select).toBeDisabled();
			expect(select.value).toBe("");
			expect(select.options).toHaveLength(1);
			expect(mockedApi.request.setLogRetention).not.toHaveBeenCalled();

			await act(async () => release({ ...mockGlobalSettings, logRetentionDays: "forever" }));
			await waitFor(() => expect(select).not.toBeDisabled());
			expect(select.value).toBe("forever");
		});

		it("re-reads the settings and tells the user when the host says the retention changed elsewhere", async () => {
			setupMocks(mockAgents, { ...mockGlobalSettings });
			mockedApi.request.setLogRetention.mockRejectedValue(new Error("log-retention-changed"));
			const info = vi.spyOn(toast, "info").mockImplementation(() => undefined as never);
			const user = userEvent.setup();
			renderGlobalSettings("system");
			await waitForLoad();
			const select = (await screen.findByTestId("log-retention")) as HTMLSelectElement;
			await waitFor(() => expect(select).not.toBeDisabled());

			mockedApi.request.getGlobalSettings.mockResolvedValue({ ...mockGlobalSettings, logRetentionDays: 365 });
			await user.selectOptions(select, "90");

			await waitFor(() => expect(select.value).toBe("365"));
			expect(mockedApi.request.setLogRetention).toHaveBeenCalledWith({ value: 90, expectedCurrent: 30 });
			expect(info).toHaveBeenCalledWith("Retention changed elsewhere. Choose again.", { source: "settings" });
			info.mockRestore();
		});

		it("does not claim a failed log retention change is undone, and shows the value the host holds", async () => {
			setupMocks(mockAgents, { ...mockGlobalSettings });
			mockedApi.request.setLogRetention.mockRejectedValue(new Error("RPC connection restarted"));
			const error = vi.spyOn(toast, "error").mockImplementation(() => undefined as never);
			const user = userEvent.setup();
			renderGlobalSettings("system");
			await waitForLoad();
			const select = (await screen.findByTestId("log-retention")) as HTMLSelectElement;
			await waitFor(() => expect(select).not.toBeDisabled());

			// The host did save "forever" before the reply was lost.
			mockedApi.request.getGlobalSettings.mockResolvedValue({ ...mockGlobalSettings, logRetentionDays: "forever" });
			await user.selectOptions(select, "forever");

			await waitFor(() =>
				expect(error).toHaveBeenCalledWith("Could not confirm the retention change. Check the value shown.", { source: "settings" }),
			);
			await waitFor(() => expect(select.value).toBe("forever"));
			error.mockRestore();
		});

		it("round-trips the confirm-before-quit toggle through skipQuitDialog", async () => {
			setupMocks(mockAgents, { ...mockGlobalSettings, skipQuitDialog: true });
			const user = userEvent.setup();
			renderGlobalSettings("system");
			await waitForLoad();

			const toggle = await screen.findByRole("switch", {
				name: "Confirm before quitting",
			});
			expect(toggle).toHaveAttribute("aria-checked", "false");

			await user.click(toggle);
			expect(mockedApi.request.saveGlobalSettings).toHaveBeenLastCalledWith(
				expect.objectContaining({ skipQuitDialog: undefined }),
			);
			expect(toggle).toHaveAttribute("aria-checked", "true");

			await user.click(toggle);
			expect(mockedApi.request.saveGlobalSettings).toHaveBeenLastCalledWith(
				expect.objectContaining({ skipQuitDialog: true }),
			);
		});
	});

	describe("narrow viewport", () => {
		it("uses list-to-detail drill-down with a back affordance", async () => {
			setViewport(390);
			setupMocks();
			const user = userEvent.setup();
			renderGlobalSettings();
			await waitForLoad();

			expect(screen.queryByRole("button", { name: "Back to categories" })).not.toBeInTheDocument();
			await user.click(screen.getByRole("button", { name: "Appearance" }));

			expect(await screen.findByRole("button", { name: "Back to categories" })).toBeInTheDocument();
			expect(screen.getByText("Theme")).toBeInTheDocument();

			await user.click(screen.getByRole("button", { name: "Back to categories" }));
			expect(screen.getByRole("searchbox", { name: "Search settings" })).toBeInTheDocument();
		});
	});

});
