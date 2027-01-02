import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const { TEST_HOME } = vi.hoisted(() => ({
	TEST_HOME: require("node:fs").mkdtempSync(
		require("node:path").join(require("node:os").tmpdir(), "dev3-settings-test-"),
	),
}));

vi.mock("../paths", () => ({
	DEV3_HOME: TEST_HOME,
}));

/** Runs once between the first read of a file and what the caller makes of it. */
const afterRead = vi.hoisted(() => ({ once: null as (() => void) | null }));
vi.mock("node:fs/promises", async (original) => {
	const actual = await original<typeof import("node:fs/promises")>();
	const readFile = async (...args: Parameters<typeof actual.readFile>) => {
		try {
			return await actual.readFile(...args);
		} finally {
			const act = afterRead.once;
			afterRead.once = null;
			act?.();
		}
	};
	return { ...actual, readFile, default: { ...actual, readFile } };
});

const agent = (id: string, bedrock: object) => ({ id, name: id, baseCommand: "claude", configurations: [], llmProvider: "bedrock", providerConfig: { bedrock } });
vi.mock("../agents", () => ({
	getAllAgents: async () => [agent("a", { profiles: [{ name: "og", awsProfile: "og" }], defaultProfile: "og" }), agent("bare", { profiles: [] })],
}));

import { NO_AWS_PROFILE_ACCOUNT } from "../../shared/favorites";
import { saveSettings, loadSettings, loadSettingsSync, LogRetentionChangedError, readLogRetentionForPrune, recordFavoriteUsages, type GlobalSettings } from "../settings";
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

	it("counts a launch that names no AWS profile for the one the agent falls back to, None only without a default", async () => {
		const favorites = [["a", NO_AWS_PROFILE_ACCOUNT], ["a", "og"], ["bare", NO_AWS_PROFILE_ACCOUNT]].map(([agentId, account]) => ({ agentId, configId: "c", uses: 0, lastUsedAt: 1, account }));
		writeFileSync(settingsPath, JSON.stringify(makeSettings({ favorites })));
		vi.spyOn(Bun, "write").mockImplementation((async (path: string, text: string) => writeFileSync(path, text)) as never);
		await recordFavoriteUsages([{ agentId: "a", configId: "c" }, { agentId: "bare", configId: "c" }]);
		expect(JSON.parse(readFileSync(settingsPath, "utf-8")).favorites.map(({ uses }: { uses: number }) => uses)).toEqual([0, 1, 1]);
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
		afterRead.once = () => writeFileSync(settingsPath, JSON.stringify(winner));
		const loaded = await loadSettings();
		expect(loaded.simplifiedMode).toBe(false);
		expect(loaded.personalHiddenControls).toEqual(["builtin:session.bug-hunters", "bug-hunters"]);
		expect(JSON.parse(readFileSync(settingsPath, "utf-8"))).toEqual(winner);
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
			defaultAgentStock: true,
			firstStartSkipped: true,
			defaultLaunchAgentId: "builtin-dev3",
			defaultLaunchConfigId: "dev3-ask-changes|model=anthropic/fable-5",
			defaultLaunchAccountId: "auto",
			dev3ProviderAccounts: { anthropic: { accountId: "auto" }, openai: { accountId: "acc-1", key: true } },
			dev3DefaultModel: { provider: "anthropic", id: "fable-5" },
			coordinatorPrompt: "Coordinate, do not code.",
			coordinatorAgentId: "builtin-codex",
			coordinatorConfigId: "codex-default",
			coordinatorLaunchAgentId: "builtin-dev3",
			coordinatorLaunchConfigId: "dev3-ask-changes|model=anthropic/fable-5",
			coordinatorLaunchAccountId: "acc-1",
			staticAccessCode: "correct-horse-battery-staple",
			remoteTunnel: { provider: "custom", command: "ngrok http {port} --log stdout", urlPattern: "https://\\S+" },
			remotePort: 41234,
			localNetworkAccess: false,
			agentLaunchAutoApproveMinutes: 2,
			agentLaunchLimitMinutes: 0,
			startJobsAtOnce: true,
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
			windowsGit: "system",
			codexFullScreen: false,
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
			codexChatWithPermissionHooks: true,
			harnessResponseStyle: "rich",
			harnessAutoCopySelection: false,
			coordinatorQuestions: "both",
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

		it("does not let a delayed favorite save undo a retention change", async () => {
			writeFileSync(settingsPath, JSON.stringify({}));
			const snapshot = await loadSettings(); // the favorite toggle's load: retention absent
			await saveSettings(makeSettings(), { value: "forever", expectedCurrent: 30 });
			await saveSettings({ ...snapshot, favorites: [{ agentId: "a", configId: "c", uses: 1, lastUsedAt: 1 }] });
			expect(onDisk().logRetentionDays).toBe("forever");
			expect(onDisk().favorites).toHaveLength(1);
			expect(readLogRetentionForPrune()).toEqual({ days: null });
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

	it("brings Auto back after an older build's save dropped it, and never after the user cleared it", async () => {
		const dev3 = makeSettings({ defaultLaunchAgentId: "builtin-dev3", coordinatorLaunchAgentId: "builtin-dev3" });
		const accounts = ({ defaultLaunchAccountId, coordinatorLaunchAccountId }: GlobalSettings) => [defaultLaunchAccountId, coordinatorLaunchAccountId];
		const olderBuildSaves = (settings: object) => writeFileSync(settingsPath, JSON.stringify(settings), "utf-8");
		await saveSettings({ ...dev3, defaultLaunchAccountId: "auto", coordinatorLaunchAccountId: "acc-1" });
		olderBuildSaves(dev3);
		expect(accounts(await loadSettings())).toEqual(["auto", "acc-1"]);
		expect(accounts(loadSettingsSync())).toEqual(["auto", "acc-1"]);
		// Another agent picked there ends the coordinator's own account; the default of every dev3 launch stands.
		olderBuildSaves(makeSettings({}));
		expect(accounts(await loadSettings())).toEqual(["auto", undefined]);
		await saveSettings(dev3);
		expect(accounts(await loadSettings())).toEqual([undefined, undefined]);
	});
});

describe("local network access", () => {
	it("stays off when an older build's save drops the key, and on when nobody chose", async () => {
		const settingsPath = join(TEST_HOME, "settings.json");
		rmSync(TEST_HOME, { recursive: true, force: true });
		mkdirSync(TEST_HOME, { recursive: true });
		const write = vi.spyOn(Bun, "write").mockImplementation(async (target, data) => {
			writeFileSync(String(target), String(data), "utf-8");
			return 0;
		});
		try {
			writeFileSync(settingsPath, JSON.stringify({ localNetworkAccess: "no" }));
			expect(loadSettingsSync().localNetworkAccess).toBeUndefined();

			await saveSettings(makeSettings({ localNetworkAccess: false }));
			writeFileSync(settingsPath, JSON.stringify(makeSettings({})));
			expect(loadSettingsSync().localNetworkAccess).toBe(false);

			await saveSettings(makeSettings({ localNetworkAccess: true }));
			writeFileSync(settingsPath, JSON.stringify(makeSettings({})));
			expect(loadSettingsSync().localNetworkAccess).toBeUndefined();
		} finally {
			write.mockRestore();
			rmSync(TEST_HOME, { recursive: true, force: true });
		}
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
