import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const { TEST_HOME } = vi.hoisted(() => ({
	TEST_HOME: require("node:fs").mkdtempSync(
		require("node:path").join(require("node:os").tmpdir(), "dev3-settings-test-"),
	),
}));

vi.mock("../paths", () => ({
	DEV3_HOME: TEST_HOME,
}));

import { saveSettings, loadSettings, loadSettingsSync, LogRetentionChangedError, readLogRetentionForPrune, readSettingsFileStrict, type GlobalSettings } from "../settings";
import { legacyHarnessApprovalsOn } from "../harness-approvals-setting";

function makeSettings(overrides: Partial<GlobalSettings> = {}): GlobalSettings {
	return {
		defaultAgentId: "builtin-claude",
		defaultConfigId: "claude-default",
		taskSortOrder: "oldest-first",
		updateChannel: "stable",
		...overrides,
	};
}

describe("saveSettings", () => {
	const settingsPath = join(TEST_HOME, "settings.json");

	beforeEach(() => {
		rmSync(TEST_HOME, { recursive: true, force: true });
		mkdirSync(TEST_HOME, { recursive: true });
	});

	afterEach(() => {
		vi.restoreAllMocks();
		rmSync(TEST_HOME, { recursive: true, force: true });
	});

	it("normalizes automatic hibernation safely in both settings readers", async () => {
		for (const value of [undefined, -1, 0, 0.5, "60", null, 43_201, 60]) {
			writeFileSync(settingsPath, JSON.stringify(makeSettings({ autoHibernateMinutes: value as number })));
			for (const loaded of [await loadSettings(), loadSettingsSync()]) {
				expect(loaded.autoHibernateMinutes).toBe(value === undefined ? 1440 : value === 60 ? 60 : 0);
				expect(loaded.autoHibernateConfirmMinutes).toBe(30);
			}
		}
	});

	it("persists the confirmation delay and normalizes malformed on-disk values", async () => {
		for (const value of [undefined, -1, 0, 0.5, "15", null, 43_201, 15]) {
			writeFileSync(settingsPath, JSON.stringify(makeSettings({ autoHibernateConfirmMinutes: value as number })));
			for (const loaded of [await loadSettings(), loadSettingsSync()]) {
				expect(loaded.autoHibernateConfirmMinutes).toBe(value === 15 ? 15 : 30);
			}
		}
	});

	it("starts only a fresh installation in Simplified Mode, in both loaders", async () => {
		for (const settings of [await loadSettings(), loadSettingsSync()]) {
			expect(settings.simplifiedMode).toBe(true);
			expect(settings.simplifiedModeSource).toBe("fresh");
			expect(settings.personalHiddenControls).toEqual([]);
			expect(settings.hiddenControls).toContain("builtin:session.bug-hunters");
			// The pre-registry name rides along for older installed versions.
			expect(settings.hiddenControls).toContain("bug-hunters");
		}
	});

	it("persists fresh defaults before bootstrap creates project data", async () => {
		const initial = loadSettingsSync();
		expect(initial.simplifiedMode).toBe(true);
		expect(JSON.parse(readFileSync(settingsPath, "utf-8")).simplifiedModeSource).toBe("fresh");
		mkdirSync(join(TEST_HOME, "data"));
		writeFileSync(join(TEST_HOME, "projects.json"), "[]");
		for (const reloaded of [await loadSettings(), loadSettingsSync()]) {
			expect(reloaded.simplifiedMode).toBe(true);
			expect(reloaded.simplifiedModeSource).toBe("fresh");
			expect(reloaded.personalHiddenControls).toEqual([]);
		}
	});

	it("does not overwrite settings created after the missing-file check", async () => {
		const winner = makeSettings({ simplifiedMode: false, personalHiddenControls: ["bug-hunters"], simplifiedModeSource: "existing" });
		vi.spyOn(Bun, "file").mockImplementationOnce(() => ({
			exists: async () => {
				writeFileSync(settingsPath, JSON.stringify(winner));
				return false;
			},
		}) as ReturnType<typeof Bun.file>);
		const loaded = await loadSettings();
		expect(loaded.simplifiedMode).toBe(false);
		expect(loaded.personalHiddenControls).toEqual(["builtin:session.bug-hunters", "bug-hunters"]);
		expect(JSON.parse(readFileSync(settingsPath, "utf-8"))).toEqual(winner);
	});

	it.each(["projects.json", "data"])("does not treat an existing %s as a fresh install", async (marker) => {
		if (marker === "data") mkdirSync(join(TEST_HOME, marker));
		else writeFileSync(join(TEST_HOME, marker), "[]");
		expect((await loadSettings()).simplifiedMode).toBe(false);
		expect(loadSettingsSync().simplifiedMode).toBe(false);
	});

	it("preserves existing full-interface choice when upgrading without mode fields", async () => {
		writeFileSync(settingsPath, JSON.stringify(makeSettings({ hiddenControls: ["bug-hunters"] })));
		const settings = await loadSettings();
		expect(settings.simplifiedMode).toBe(false);
		expect(settings.simplifiedModeSource).toBe("existing");
		expect(settings.personalHiddenControls).toEqual(["builtin:session.bug-hunters", "bug-hunters"]);
		expect(settings.hiddenControls).toEqual(["builtin:session.bug-hunters", "bug-hunters"]);
	});

	it("preserves explicit disabled mode and personal hides through save and reload", async () => {
		vi.spyOn(Bun, "write").mockImplementation(async (target, contents) => {
			writeFileSync(String(target), String(contents));
			return String(contents).length;
		});
		await saveSettings(makeSettings({ simplifiedMode: false, simplifiedModeSource: "fresh", personalHiddenControls: ["bug-hunters"], hiddenControls: ["bug-hunters"] }));
		const settings = await loadSettings();
		expect(settings.simplifiedMode).toBe(false);
		expect(settings.simplifiedModeSource).toBe("fresh");
		expect(settings.personalHiddenControls).toEqual(["builtin:session.bug-hunters", "bug-hunters"]);
	});

	it("keeps the task-header layout and drops a malformed one", async () => {
		const layout = { order: { session: ["builtin:session.hibernate"] }, overflow: ["builtin:git.merge"] };
		writeFileSync(settingsPath, JSON.stringify(makeSettings({ taskHeaderLayout: layout })));
		expect((await loadSettings()).taskHeaderLayout).toEqual(layout);
		writeFileSync(settingsPath, JSON.stringify({ ...makeSettings(), taskHeaderLayout: { order: "nope", overflow: [1, ""] } }));
		expect((await loadSettings()).taskHeaderLayout).toBeUndefined();
	});

	it("does not enable Simplified Mode after a corrupt existing settings file", async () => {
		writeFileSync(settingsPath, "{broken");
		expect((await loadSettings()).simplifiedMode).not.toBe(true);
		expect(loadSettingsSync().simplifiedMode).not.toBe(true);
	});

	it("does not corrupt the existing settings file if a write crashes mid-save", async () => {
		const previousSettings = makeSettings({ updateChannel: "canary" });
		writeFileSync(settingsPath, JSON.stringify(previousSettings, null, 2), "utf-8");

		vi.spyOn(Bun, "write").mockImplementation(async (target) => {
			writeFileSync(String(target), '{"defaultAgentId":"broken', "utf-8");
			throw new Error("simulated crash");
		});

		await expect(
			saveSettings(makeSettings({ defaultAgentId: "builtin-codex" })),
		).rejects.toThrow("simulated crash");

		expect(() => JSON.parse(readFileSync(settingsPath, "utf-8"))).not.toThrow();
		expect(JSON.parse(readFileSync(settingsPath, "utf-8"))).toEqual(previousSettings);
	});

	it("stores each boolean flag per its default: absent stays absent, explicit choices per field", async () => {
		// [field, loaded when absent, loaded from false, loaded from true]
		const cases: Array<[keyof GlobalSettings, boolean | undefined, boolean | undefined, boolean | undefined]> = [
			// Default-on: consumers gate with `!== false`; explicit true normalizes back to absent.
			["importShellEnv", undefined, false, undefined],
			["prOriginTaskLink", undefined, false, undefined],
			["confirmExtraAgentClose", undefined, false, undefined],
			["returnToBoardOnActiveTaskClick", undefined, false, undefined],
			// Legacy key of the removed low-battery feature: `true` is the proof startup needs
			// to delete dev3's files, and the `false` it stores afterwards must survive.
			["lowBatteryEnabled", undefined, false, true],
			// Default-on, but both explicit choices survive (absent reads as "on").
			["experimentalAgentTraffic", undefined, false, true],
			["experimentalTerminalBidi", undefined, false, true],
			// Default-off: only an explicit true is a stored opt-in.
			["freezeDiagnosticsEnabled", undefined, undefined, true],
			["claudeLifecycleShadow", undefined, undefined, true],
			// Absent = the docked panel; an explicit false is a choice and must survive a restart.
			["openArtifactsInPopup", undefined, false, true],
			["dockDev3AgentArtifacts", undefined, false, true],
		];
		for (const [field, absent, fromFalse, fromTrue] of cases) {
			rmSync(settingsPath, { force: true });
			expect((await loadSettings())[field], `${field} absent`).toBe(absent);
			writeFileSync(settingsPath, JSON.stringify(makeSettings({ [field]: false }), null, 2), "utf-8");
			expect((await loadSettings())[field], `${field} false`).toBe(fromFalse);
			writeFileSync(settingsPath, JSON.stringify(makeSettings({ [field]: true }), null, 2), "utf-8");
			expect((await loadSettings())[field], `${field} true`).toBe(fromTrue);
		}
	});

	// Opt-in: an install that never chose must stay silent on every agent turn.
	it("defaults both needs-you chimes to off and keeps an explicit choice", async () => {
		const loaded = await loadSettings();
		expect(loaded.playSoundOnTaskQuestions).toBeUndefined();
		expect(loaded.playSoundOnTaskReview).toBeUndefined();

		writeFileSync(settingsPath, JSON.stringify(makeSettings({ playSoundOnTaskQuestions: true, playSoundOnTaskReview: false }), null, 2), "utf-8");
		const split = await loadSettings();
		expect(split.playSoundOnTaskQuestions).toBe(true);
		expect(split.playSoundOnTaskReview).toBe(false);
	});

	// An older co-installed build reads only the legacy key, and must never chime more than the split asks.
	it("writes the legacy needs-you key as on only while both new toggles are on", async () => {
		vi.spyOn(Bun, "write").mockImplementation(async (target, data) => {
			writeFileSync(String(target), String(data), "utf-8");
			return 0;
		});
		const legacyOnDisk = async (s: Partial<GlobalSettings>) => {
			await saveSettings(makeSettings(s));
			return JSON.parse(readFileSync(settingsPath, "utf-8")).playSoundOnTaskNeedsYou;
		};

		expect(await legacyOnDisk({ playSoundOnTaskQuestions: true, playSoundOnTaskReview: true })).toBe(true);
		expect(await legacyOnDisk({ playSoundOnTaskQuestions: true, playSoundOnTaskReview: false })).toBe(false);
		expect(await legacyOnDisk({})).toBe(false);

		// The written legacy value never overrides the toggles it was derived from.
		await saveSettings(makeSettings({ playSoundOnTaskQuestions: true, playSoundOnTaskReview: false }));
		const loaded = await loadSettings();
		expect(loaded.playSoundOnTaskQuestions).toBe(true);
		expect(loaded.playSoundOnTaskReview).toBe(false);
	});

	it("migrates the legacy needs-you toggle into both new toggles", async () => {
		const write = (s: Record<string, unknown>) =>
			writeFileSync(settingsPath, JSON.stringify(makeSettings(s as Partial<GlobalSettings>), null, 2), "utf-8");

		write({ playSoundOnTaskNeedsYou: true });
		const on = await loadSettings();
		expect(on.playSoundOnTaskQuestions).toBe(true);
		expect(on.playSoundOnTaskReview).toBe(true);
		expect(on).not.toHaveProperty("playSoundOnTaskNeedsYou");

		write({ playSoundOnTaskNeedsYou: false });
		const off = await loadSettings();
		expect(off.playSoundOnTaskQuestions).toBeUndefined();
		expect(off.playSoundOnTaskReview).toBeUndefined();

		// A choice made on the new toggles wins over the legacy value.
		write({ playSoundOnTaskNeedsYou: true, playSoundOnTaskReview: false });
		const chosen = await loadSettings();
		expect(chosen.playSoundOnTaskQuestions).toBe(true);
		expect(chosen.playSoundOnTaskReview).toBe(false);
	});

	// The dev3 template is the default, so only the other modes are stored.
	it("keeps only the non-default artifactTemplate modes and a non-blank folder", async () => {
		expect((await loadSettings()).artifactTemplate).toBeUndefined();

		for (const mode of ["off", "custom", "disabled"] as const) {
			writeFileSync(settingsPath, JSON.stringify(makeSettings({ artifactTemplate: mode }), null, 2), "utf-8");
			expect((await loadSettings()).artifactTemplate).toBe(mode);
		}

		writeFileSync(settingsPath, JSON.stringify({ ...makeSettings(), artifactTemplate: "on", artifactTemplatePath: "  " }, null, 2), "utf-8");
		const loaded = await loadSettings();
		expect(loaded.artifactTemplate).toBeUndefined();
		expect(loaded.artifactTemplatePath).toBeUndefined();
	});

	// The default-on era's opt-out key. It is never consulted now (its meaning, off,
	// is the new default anyway) but it stays on disk for an older co-installed build.
	it("leaves a legacy lowBatteryDisabled key alone and does not read it as a choice", async () => {
		writeFileSync(settingsPath, JSON.stringify(makeSettings({ lowBatteryDisabled: true }), null, 2), "utf-8");
		const loaded = await loadSettings();
		expect(loaded.lowBatteryEnabled).toBeUndefined();
		expect(loaded.lowBatteryDisabled).toBe(true);
	});

	it("reads tipsDisabled back from disk (async + sync)", async () => {
		// User toggled "Disable feature tips" → the flag lives in settings.json.
		writeFileSync(settingsPath, JSON.stringify(makeSettings({ tipsDisabled: true }), null, 2), "utf-8");
		expect((await loadSettings()).tipsDisabled).toBe(true);
		expect(loadSettingsSync().tipsDisabled).toBe(true);

		// Upgrade-safe: an older settings.json without tipsDisabled loads with the flag absent.
		writeFileSync(settingsPath, JSON.stringify(makeSettings(), null, 2), "utf-8");
		expect((await loadSettings()).tipsDisabled).toBeUndefined();
	});

	it("does not erase tipsDisabled on the next settings save", async () => {
		// Reproduces the erase-on-next-save path: load the flag, persist the full
		// object back (as the renderer does on ANY setting change), reload.
		vi.spyOn(Bun, "write").mockImplementation(async (target, data) => {
			writeFileSync(String(target), String(data), "utf-8");
			return 0;
		});
		writeFileSync(settingsPath, JSON.stringify(makeSettings({ tipsDisabled: true }), null, 2), "utf-8");

		const loaded = await loadSettings();
		await saveSettings(loaded);

		expect(JSON.parse(readFileSync(settingsPath, "utf-8")).tipsDisabled).toBe(true);
		expect((await loadSettings()).tipsDisabled).toBe(true);
	});

	it("remaps retired builtin defaultConfigIds, falls back for dangling ones, and leaves custom ids alone", async () => {
		const cases: Array<[string, string]> = [
			// Removed in a preset cleanup.
			["claude-bypass-opus48", "claude-bypass-opus48-xhigh"],
			// Retired plain Auto follows the current default; plain Bypass keeps its Opus 5.5 tier.
			["claude-auto", "claude-auto-opus56-medium"],
			["claude-bypass", "claude-bypass-opus55-medium"],
			// Dangling builtin-looking id with no remap entry → current default.
			["claude-some-preset-that-never-existed", "claude-auto-opus56-medium"],
			// An explicit pick of the previous default is a valid id and stays on load.
			["claude-auto-opus55-medium", "claude-auto-opus55-medium"],
			["my-custom-config", "my-custom-config"],
		];
		for (const [stored, expected] of cases) {
			writeFileSync(settingsPath, JSON.stringify(makeSettings({ defaultConfigId: stored }), null, 2), "utf-8");
			expect((await loadSettings()).defaultConfigId, stored).toBe(expected);
		}
	});

	it("keeps defaultAgentId a terminal agent: a stored dev3 default moves to the launch default, garbage there is dropped", async () => {
		writeFileSync(settingsPath, JSON.stringify(makeSettings({ defaultAgentId: "builtin-dev3", defaultConfigId: "dev3-ask-changes" }), null, 2), "utf-8");
		expect(await loadSettings()).toMatchObject({ defaultAgentId: "builtin-claude", defaultLaunchAgentId: "builtin-dev3", defaultLaunchConfigId: "dev3-ask-changes" });
		writeFileSync(settingsPath, JSON.stringify(makeSettings({ defaultLaunchAgentId: "builtin-codex", defaultLaunchConfigId: "codex-default" }), null, 2), "utf-8");
		const loaded = await loadSettings();
		expect(loaded.defaultLaunchAgentId).toBeUndefined();
		expect(loaded.defaultLaunchConfigId).toBeUndefined();
	});

	it("keeps Auto as the dev3 default, moves nobody onto it, and drops an account no dev3 pick owns", async () => {
		const load = async (saved: object) => {
			writeFileSync(settingsPath, JSON.stringify(makeSettings(saved), null, 2), "utf-8");
			const { defaultLaunchAccountId, coordinatorLaunchAccountId } = await loadSettings();
			return [defaultLaunchAccountId, coordinatorLaunchAccountId];
		};
		const dev3 = { defaultLaunchAgentId: "builtin-dev3", coordinatorLaunchAgentId: "builtin-dev3" };
		expect(await load(dev3)).toEqual([undefined, undefined]);
		expect(await load({ ...dev3, defaultLaunchAccountId: "auto", coordinatorLaunchAccountId: "auto" })).toEqual(["auto", "auto"]);
		expect(await load({ ...dev3, defaultLaunchAccountId: "acc-1", coordinatorLaunchAccountId: "acc-1" })).toEqual([undefined, "acc-1"]);
		expect(await load({ coordinatorLaunchAgentId: "builtin-codex", defaultLaunchAccountId: "auto", coordinatorLaunchAccountId: "auto" })).toEqual([undefined, undefined]);
	});

	it("keeps only string-or-null shortcut slots and drops garbage from untrusted input", async () => {
		// The renderer (or a hand-edited file) can put anything here; a slot is a
		// serialized combo or an explicit null, everything else is discarded.
		writeFileSync(settingsPath, JSON.stringify({
			...makeSettings(),
			keyboardShortcuts: {
				"go-to-project": { primary: "Mod+KeyJ", alias: null },
				"a-number": { primary: 42 },
				"an-array": { primary: ["Mod+KeyJ"] },
				"a-nested-object": { primary: { code: "KeyJ" } },
				"mixed": { primary: 7, alias: "Mod+KeyB" },
				"not-an-object": "Mod+KeyJ",
				"a-list": ["Mod+KeyJ"],
			},
		}, null, 2), "utf-8");

		const loaded = await loadSettings();
		expect(loaded.keyboardShortcuts).toEqual({
			"go-to-project": { primary: "Mod+KeyJ", alias: null },
			mixed: { alias: "Mod+KeyB" },
		});
		expect(loadSettingsSync().keyboardShortcuts).toEqual(loaded.keyboardShortcuts);

		// The whole map is dropped when nothing in it is valid.
		writeFileSync(settingsPath, JSON.stringify({
			...makeSettings(),
			keyboardShortcuts: { "go-to-project": { primary: 42 }, other: [] },
		}, null, 2), "utf-8");
		expect((await loadSettings()).keyboardShortcuts).toBeUndefined();
	});

	it("keeps a custom tunnel provider with a blank command — fail closed, no silent Cloudflare fallback", async () => {
		writeFileSync(settingsPath, JSON.stringify(makeSettings({
			remoteTunnel: { provider: "custom", command: "" },
		}), null, 2), "utf-8");
		expect((await loadSettings()).remoteTunnel).toEqual({ provider: "custom", command: "", urlPattern: undefined });
	});

	it("preserves every GlobalSettings field across a save→load round-trip (drift guard + downgrade safety)", async () => {
		// `Required<>` forces this object to enumerate EVERY field of the shared
		// GlobalSettings type. Adding a field to the type without handling it in
		// loadSettings breaks compilation here (missing key) or this test at
		// runtime (dropped value) — so the tipsDisabled class of bug cannot recur.
		// Values are chosen so each one survives loadSettings normalization as-is.
		vi.spyOn(Bun, "write").mockImplementation(async (target, data) => {
			writeFileSync(String(target), String(data), "utf-8");
			return 0;
		});
		const full: Required<GlobalSettings> = {
			defaultLaunchAgentId: "builtin-dev3",
			defaultLaunchConfigId: "dev3-ask-changes|model=anthropic/fable-5",
			defaultLaunchAccountId: "auto",
			coordinatorPrompt: "Coordinate, do not code.",
			coordinatorAgentId: "builtin-codex",
			coordinatorConfigId: "codex-default",
			coordinatorLaunchAgentId: "builtin-dev3",
			coordinatorLaunchConfigId: "dev3-ask-changes|model=anthropic/fable-5",
			coordinatorLaunchAccountId: "acc-1",
			staticAccessCode: "correct-horse-battery-staple",
			remoteTunnel: { provider: "custom", command: "ngrok http {port} --log stdout", urlPattern: "https://\\S+" },
			remotePort: 41234,
			agentLaunchAutoApproveMinutes: 2,
			confirmExtraAgentClose: false,
			resourceLevels: { cpuBusyWarnPercent: 70, diskCriticalGb: 10 },
			autoHibernateMinutes: 60,
			autoHibernateConfirmMinutes: 45,
			defaultAgentId: "builtin-codex",
			defaultConfigId: "codex-default",
			taskSortOrder: "newest-first",
			// Back to a NON-default value, so this field can once again tell "preserved" from
			// "reset to the default" — it briefly had to be "stable" while a global flag
			// collapsed every channel. The collapse is now per-platform, and this suite runs
			// on platforms the canary feed publishes for.
			updateChannel: "canary",
			openArtifactsInPopup: true,
			dockDev3AgentArtifacts: true,
			artifactTemplate: "custom",
			artifactTemplatePath: "/Users/me/my-template",
			terminalPathOpenMode: "reveal",
			terminalShell: "sh",
			dimInactivePanes: false,
			terminalFullWidth: true,
			paneTitles: true,
			confirmClosePane: true,
			shellPrompt: "minimal",
			shellPromptCustom: "PROMPT='> '",
			theme: "light",
			analyticsDistinctId: "11111111-2222-3333-4444-555555555555",
			resolvedTheme: "light",
			beigeDepth: 0.6,
			beigeWarmth: 0.8,
			cloneBaseDirectory: "/tmp/clones",
			autoConfigureNewProjects: true,
			newProjectsStoreInProject: true,
			customBinaryPaths: { git: "/usr/bin/git" },
			agentBinaryPaths: { "builtin-codex": "/usr/bin/codex" },
			agentCustomBinaryPaths: { "builtin-codex": "/opt/wrappers/codex-wrapper" },
			strictAgentCustomBinaryPaths: { "builtin-codex": "/opt/wrappers/codex-wrapper" },
			keyboardShortcuts: { "go-to-project": { primary: "Mod+KeyJ", alias: null } },
			experimentalTerminalBidi: true,
			hiddenControls: ["builtin:session.bug-hunters", "stats-nav", "bug-hunters"],
			personalHiddenControls: ["builtin:session.bug-hunters", "stats-nav", "bug-hunters"],
			simplifiedMode: false,
			simplifiedModeSource: "existing",
			taskHeaderLayout: { order: { git: ["builtin:git.push", "builtin:git.commit"] }, overflow: ["builtin:runtime.ports"], pinned: ["ext:item"] },
			experimentalAgentTraffic: true,
			freezeDiagnosticsEnabled: true,
			experimentalOwnHarness: true,
			harnessResponseStyle: "rich",
			harnessAutoCopySelection: false,
			autoCleanupTaskHistory: false,
			logRetentionDays: 730,
			claudeLifecycleShadow: true,
			agentTrafficExperiment: "1",
			lowBatteryEnabled: true,
			lowBatteryDisabled: true,
			lowBatteryAnnounced: true,
			playSoundOnTaskComplete: false,
			playSoundOnTaskQuestions: true,
			playSoundOnTaskReview: true,
			externalApps: [{ id: "x", name: "X", macAppName: "X" }],
			tipsDisabled: true,
			telemetryDisabled: true,
			helpModeDiscovered: true,
			completedTours: ["first-task"],
			reviewModePrompt: "Review the diff and report only blockers.",
			taskOpenMode: "fullscreen",
			returnToBoardOnActiveTaskClick: false,
			digitsFollowSpaces: true,
			defaultDiffViewMode: "unified",
			remoteSilentUpdate: false,
			remoteConfirmTabClose: false,
			remoteAutoFullscreen: false,
			preventSleepWhileRunning: true,
			skipQuitDialog: true,
			importShellEnv: false,
			agentEnvDefaults: { CLAUDE_CONFIG_DIR: "{home}/.claude-projects/{projectName}" },
			focusMode: true,
			agentMessageToasts: false,
			agentRateLimitTracking: false,
			statusLineShowAccount: true,
			statusLineHideUsage: true,
			autoAccountDefault: { claude: true, agy: true },
			autoAccountExclusions: ["system:claude"],
			watchByDefault: true,
			suggestCompletingTasksAfterMerge: false,
			completionOfferStyle: "inline",
			prOriginTaskLink: false,
			agentsLayoutRevision: 1,
			pxpipeProxyEnabled: true,
			favorites: [{ agentId: "builtin-codex", configId: "codex-default", uses: 3, lastUsedAt: 123 }],
		};

		// The retention is host-owned: an ordinary save keeps what the file holds.
		writeFileSync(settingsPath, JSON.stringify({ logRetentionDays: 730 }));
		await saveSettings(full);

		// Downgrade safety: the file is a plain JSON superset of all pre-existing keys.
		const onDisk = JSON.parse(readFileSync(settingsPath, "utf-8"));
		for (const key of Object.keys(full) as (keyof GlobalSettings)[]) {
			expect(onDisk[key], `field "${key}" was not written to disk`).toEqual(full[key]);
		}

		const loaded = await loadSettings();
		for (const key of Object.keys(full) as (keyof GlobalSettings)[]) {
			expect(loaded[key], `field "${key}" was dropped by loadSettings`).toEqual(full[key]);
		}

		// Both readers or neither: the sync one used to be a hand-kept twin missing
		// `analyticsDistinctId`, so the value sat on disk and every synchronous
		// caller (webview preload, served HTML) got undefined.
		const loadedSync = loadSettingsSync();
		for (const key of Object.keys(full) as (keyof GlobalSettings)[]) {
			expect(loadedSync[key], `field "${key}" was dropped by loadSettingsSync`).toEqual(full[key]);
		}
	});

	it("drops malformed and multi-line agentEnvDefaults entries, and stores none when nothing is left", async () => {
		writeFileSync(settingsPath, JSON.stringify({ agentEnvDefaults: { GOOD: "{projectPath}/x", "BAD-KEY": "v", NUM: 1, MULTI: "a\nb" } }));
		expect((await loadSettings()).agentEnvDefaults).toEqual({ GOOD: "{projectPath}/x" });

		writeFileSync(settingsPath, JSON.stringify({ agentEnvDefaults: { "BAD-KEY": "v" } }));
		expect((await loadSettings()).agentEnvDefaults).toBeUndefined();
	});

	it("keeps chat selection auto-copy on unless an explicit false turns it off", async () => {
		for (const [stored, loaded] of [[undefined, undefined], [true, undefined], ["no", undefined], [false, false]] as const) {
			writeFileSync(settingsPath, JSON.stringify({ harnessAutoCopySelection: stored }));
			expect((await loadSettings()).harnessAutoCopySelection, String(stored)).toBe(loaded);
		}
	});

	it("reads the retention a prune may act on from the raw file, and refuses anything unclear", () => {
		expect(readLogRetentionForPrune()).toEqual({ days: 30 }); // no file
		const read = (contents: string) => {
			writeFileSync(settingsPath, contents);
			return readLogRetentionForPrune();
		};
		expect(read("{}")).toEqual({ days: 30 });
		expect(read(JSON.stringify({ logRetentionDays: 730 }))).toEqual({ days: 730 });
		expect(read(JSON.stringify({ logRetentionDays: "forever" }))).toEqual({ days: null });
		for (const bad of ["{ not json", "null", "[]", JSON.stringify({ logRetentionDays: "90" }), JSON.stringify({ logRetentionDays: 0 }), JSON.stringify({ logRetentionDays: -5 }), JSON.stringify({ logRetentionDays: 1.5 }), JSON.stringify({ logRetentionDays: null })]) {
			expect(read(bad), bad).toBeNull();
		}
	});

	describe("host-owned logRetentionDays", () => {
		const onDisk = () => JSON.parse(readFileSync(settingsPath, "utf-8"));

		beforeEach(() => {
			vi.spyOn(Bun, "write").mockImplementation(async (target, data) => {
				writeFileSync(String(target), String(data), "utf-8");
				return 0;
			});
		});

		it("keeps an on-disk forever through an ordinary save whose snapshot is stale", async () => {
			writeFileSync(settingsPath, JSON.stringify({ logRetentionDays: "forever" }));
			await saveSettings(makeSettings());
			expect(onDisk().logRetentionDays).toBe("forever");
			await saveSettings(makeSettings({ logRetentionDays: 30 }));
			expect(onDisk().logRetentionDays).toBe("forever");
			expect(readLogRetentionForPrune()).toEqual({ days: null });
		});

		it("keeps an unknown on-disk value verbatim, so the prune still skips", async () => {
			writeFileSync(settingsPath, JSON.stringify({ logRetentionDays: "90" }));
			await saveSettings(makeSettings());
			expect(onDisk().logRetentionDays).toBe("90");
			expect(readLogRetentionForPrune()).toBeNull();
		});

		it("omits the field when the file has none or is unreadable", async () => {
			await saveSettings(makeSettings({ logRetentionDays: 365 }));
			expect("logRetentionDays" in onDisk()).toBe(false);
			writeFileSync(settingsPath, "{ not json");
			await saveSettings(makeSettings({ logRetentionDays: 365 }));
			expect("logRetentionDays" in onDisk()).toBe(false);
		});

		it("does not let a delayed favorite save undo a retention change", async () => {
			writeFileSync(settingsPath, JSON.stringify({}));
			const snapshot = await loadSettings(); // the favorite toggle's load: retention absent
			await saveSettings(makeSettings(), { value: "forever", expectedCurrent: 30 });
			await saveSettings({ ...snapshot, favorites: [{ agentId: "a", configId: "c", uses: 1, lastUsedAt: 1 }] });
			expect(onDisk().logRetentionDays).toBe("forever");
			expect(onDisk().favorites).toHaveLength(1);
			expect(readLogRetentionForPrune()).toEqual({ days: null });
		});

		it("writes the new retention when the stored one is what the caller saw, 30 as an absent key", async () => {
			writeFileSync(settingsPath, JSON.stringify({ logRetentionDays: 365 }));
			await saveSettings(makeSettings(), { value: 90, expectedCurrent: 365 });
			expect(onDisk().logRetentionDays).toBe(90);
			await saveSettings(makeSettings(), { value: 30, expectedCurrent: 90 });
			expect("logRetentionDays" in onDisk()).toBe(false);
			await saveSettings(makeSettings(), { value: "forever", expectedCurrent: 30 });
			expect(onDisk().logRetentionDays).toBe("forever");
		});

		it("lets an explicit choice replace an unknown stored value", async () => {
			writeFileSync(settingsPath, JSON.stringify({ logRetentionDays: "90" }));
			await saveSettings(makeSettings(), { value: 90, expectedCurrent: 30 });
			expect(onDisk().logRetentionDays).toBe(90);
			expect(readLogRetentionForPrune()).toEqual({ days: 90 });
		});

		it.each([
			["another value", JSON.stringify({ logRetentionDays: "forever" }), 30],
			["an unreadable file", "{ not json", 30],
		])("refuses and writes nothing when the file holds %s", async (_name, contents, expectedCurrent) => {
			writeFileSync(settingsPath, contents);
			await expect(saveSettings(makeSettings(), { value: 90, expectedCurrent })).rejects.toBeInstanceOf(LogRetentionChangedError);
			expect(readFileSync(settingsPath, "utf-8")).toBe(contents);
		});
	});

	it("keeps the beige theme through a load", () => {
		writeFileSync(settingsPath, JSON.stringify({ theme: "beige" }));
		expect(loadSettingsSync().theme).toBe("beige");
	});

	it("reads settings.json strictly: missing is empty, anything but a plain object is refused", () => {
		expect(readSettingsFileStrict()).toEqual({});
		writeFileSync(settingsPath, JSON.stringify({ theme: "dark" }));
		expect(readSettingsFileStrict()).toEqual({ theme: "dark" });
		for (const bad of ["{ not json", "null", "[]", "42"]) {
			writeFileSync(settingsPath, bad);
			expect(readSettingsFileStrict(), bad).toBeNull();
		}
	});

	it("creates the settings directory before writing the file", async () => {
		// Remove the directory so saveSettings must create it from scratch
		rmSync(TEST_HOME, { recursive: true, force: true });

		vi.spyOn(Bun, "write").mockImplementation(async (target, data) => {
			writeFileSync(String(target), String(data), "utf-8");
			return 0;
		});

		await saveSettings(makeSettings({ defaultAgentId: "builtin-codex" }));

		expect(existsSync(settingsPath)).toBe(true);
		expect(JSON.parse(readFileSync(settingsPath, "utf-8"))).toEqual({
			...makeSettings({ defaultAgentId: "builtin-codex" }),
			playSoundOnTaskNeedsYou: false,
		});
	});
});

describe("Auto settings survive an older build's save", () => {
	const settingsPath = join(TEST_HOME, "settings.json");
	const sidecarPath = join(TEST_HOME, "auto-account-exclusions.json");

	beforeEach(() => {
		rmSync(TEST_HOME, { recursive: true, force: true });
		mkdirSync(TEST_HOME, { recursive: true });
		vi.spyOn(Bun, "write").mockImplementation(async (target, data) => {
			writeFileSync(String(target), String(data), "utf-8");
			return 0;
		});
	});

	afterEach(() => {
		vi.restoreAllMocks();
		rmSync(TEST_HOME, { recursive: true, force: true });
	});

	it("keeps them when an older build rewrites settings.json without the key", async () => {
		await saveSettings(makeSettings({ autoAccountExclusions: ["system:claude", "cl-1"] }));
		expect(JSON.parse(readFileSync(sidecarPath, "utf-8"))).toEqual({ version: 1, keys: ["system:claude", "cl-1"] });
		// What an older build's whitelist loader writes back on startup.
		const onDisk = JSON.parse(readFileSync(settingsPath, "utf-8"));
		delete onDisk.autoAccountExclusions;
		writeFileSync(settingsPath, JSON.stringify(onDisk));
		expect((await loadSettings()).autoAccountExclusions).toEqual(["system:claude", "cl-1"]);
		expect(loadSettingsSync().autoAccountExclusions).toEqual(["system:claude", "cl-1"]);
	});

	it("a cleared list stays cleared even while settings.json still carries a stale copy", async () => {
		await saveSettings(makeSettings({ autoAccountExclusions: ["cl-1"] }));
		await saveSettings(makeSettings({ autoAccountExclusions: undefined }));
		writeFileSync(settingsPath, JSON.stringify({ ...JSON.parse(readFileSync(settingsPath, "utf-8")), autoAccountExclusions: ["cl-1"] }));
		expect((await loadSettings()).autoAccountExclusions).toBeUndefined();
	});

	it("reads the settings.json copy when there is no sidecar yet, or one of an unknown version", async () => {
		writeFileSync(settingsPath, JSON.stringify(makeSettings({ autoAccountExclusions: ["system:codex"] })));
		expect((await loadSettings()).autoAccountExclusions).toEqual(["system:codex"]);
		writeFileSync(sidecarPath, JSON.stringify({ version: 2, keys: [] }));
		expect((await loadSettings()).autoAccountExclusions).toEqual(["system:codex"]);
	});

	it("brings Auto back after an older build's save dropped it, and never after the user cleared it", async () => {
		const dev3 = makeSettings({ defaultLaunchAgentId: "builtin-dev3", coordinatorLaunchAgentId: "builtin-dev3" });
		const accounts = ({ defaultLaunchAccountId, coordinatorLaunchAccountId }: GlobalSettings) => [defaultLaunchAccountId, coordinatorLaunchAccountId];
		const olderBuildSaves = (settings: object) => writeFileSync(settingsPath, JSON.stringify(settings), "utf-8");
		await saveSettings({ ...dev3, defaultLaunchAccountId: "auto", coordinatorLaunchAccountId: "acc-1" });
		olderBuildSaves(dev3);
		expect(accounts(await loadSettings())).toEqual(["auto", "acc-1"]);
		expect(accounts(loadSettingsSync())).toEqual(["auto", "acc-1"]);
		// Another agent picked there wins over the remembered account.
		olderBuildSaves(makeSettings({}));
		expect(accounts(await loadSettings())).toEqual([undefined, undefined]);
		await saveSettings(dev3);
		expect(accounts(await loadSettings())).toEqual([undefined, undefined]);
	});

	it("keeps the settings.json copy for builds that read it but predate the sidecar", async () => {
		await saveSettings(makeSettings({ autoAccountExclusions: ["cl-1"] }));
		expect(JSON.parse(readFileSync(settingsPath, "utf-8")).autoAccountExclusions).toEqual(["cl-1"]);
	});
});

describe("the retired global approvals toggle (read once by the legacy import)", () => {
	const settingsPath = join(TEST_HOME, "settings.json");
	const sidecarPath = join(TEST_HOME, "harness-approvals.json");

	beforeEach(() => {
		rmSync(TEST_HOME, { recursive: true, force: true });
		mkdirSync(TEST_HOME, { recursive: true });
		vi.spyOn(Bun, "write").mockImplementation(async (target, data) => {
			writeFileSync(String(target), String(data), "utf-8");
			return 0;
		});
	});

	afterEach(() => {
		vi.restoreAllMocks();
		rmSync(TEST_HOME, { recursive: true, force: true });
	});

	it("is neither stored nor written any more: modes live on each variant", async () => {
		writeFileSync(settingsPath, JSON.stringify({ ...makeSettings(), harnessApprovals: true }));
		await saveSettings(await loadSettings());
		expect(JSON.parse(readFileSync(settingsPath, "utf-8")).harnessApprovals).toBeUndefined();
		expect(existsSync(sidecarPath)).toBe(false);
	});

	it("reads the sidecar first, as the toggle did, then the settings.json copy", () => {
		expect(legacyHarnessApprovalsOn(TEST_HOME)).toBe(false);
		writeFileSync(settingsPath, JSON.stringify({ harnessApprovals: true }));
		expect(legacyHarnessApprovalsOn(TEST_HOME)).toBe(true);
		writeFileSync(sidecarPath, JSON.stringify({ version: 1, enabled: false }));
		expect(legacyHarnessApprovalsOn(TEST_HOME)).toBe(false);
		writeFileSync(sidecarPath, JSON.stringify({ version: 2, enabled: false }));
		expect(legacyHarnessApprovalsOn(TEST_HOME)).toBe(true);
	});
});
