import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const { TEST_HOME, build } = vi.hoisted(() => ({
	TEST_HOME: require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "dev3-canary-default-")),
	build: { channel: "canary" },
}));

vi.mock("../paths", () => ({ DEV3_HOME: TEST_HOME }));
vi.mock("../../shared/build-info.generated", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../shared/build-info.generated")>()),
	get BUILD_CHANNEL() {
		return build.channel;
	},
}));

import { loadSettings, loadSettingsSync, saveSettings } from "../settings";
import { ownHarnessOn } from "../../shared/own-harness";
import { ownHarnessEnabledSync } from "../../shared/project-task-files";

const settingsPath = join(TEST_HOME, "settings.json");
const optOutPath = join(TEST_HOME, "own-harness-opt-out.json");
const onDisk = () => JSON.parse(readFileSync(settingsPath, "utf-8")) as Record<string, unknown>;
const writeExisting = (extra: Record<string, unknown> = {}) =>
	writeFileSync(settingsPath, JSON.stringify({ defaultAgentId: "builtin-codex", defaultConfigId: "codex-default", updateChannel: "stable", ...extra }));

/** What the host, its synchronous readers and the CLI each decide; they must never disagree. */
async function verdict(channel: string): Promise<boolean> {
	build.channel = channel;
	const all = [ownHarnessOn(await loadSettings()), ownHarnessOn(loadSettingsSync()), ownHarnessEnabledSync(TEST_HOME)];
	expect(new Set(all).size).toBe(1);
	return all[0];
}

/** An unrelated change, the way every load-modify-save path does it. */
async function saveUnrelated(): Promise<void> {
	await saveSettings({ ...await loadSettings(), remoteConfirmTabClose: true });
}

async function choose(on: boolean): Promise<void> {
	await saveSettings({ ...await loadSettings(), experimentalOwnHarness: on });
}

/** Builds up to v1.68.0 load `false` as unset, so their next save drops it. */
function saveFromOlderBuild(): void {
	const { experimentalOwnHarness, ...rest } = onDisk();
	writeFileSync(settingsPath, JSON.stringify(experimentalOwnHarness === true ? { ...rest, experimentalOwnHarness } : rest));
}

beforeEach(() => {
	rmSync(TEST_HOME, { recursive: true, force: true });
	mkdirSync(TEST_HOME, { recursive: true });
	build.channel = "canary";
	vi.spyOn(Bun, "write").mockImplementation(async (target, contents) => {
		writeFileSync(String(target), String(contents));
		return 0;
	});
});

afterAll(() => {
	vi.restoreAllMocks();
	rmSync(TEST_HOME, { recursive: true, force: true });
});

describe("dev3 Agent without a stored choice", () => {
	it("never writes the Canary default, so an unrelated save leaves stable off", async () => {
		writeExisting();
		expect(await verdict("canary")).toBe(true);
		await saveUnrelated();
		expect(onDisk()).toMatchObject({ remoteConfirmTabClose: true, defaultAgentId: "builtin-codex" });
		expect(onDisk()).not.toHaveProperty("experimentalOwnHarness");
		expect(existsSync(optOutPath)).toBe(false);
		expect(await verdict("canary")).toBe(true);
		expect(await verdict("stable")).toBe(false);
	});
});

describe("an explicit choice", () => {
	it("keeps an opt-out that an older build's save dropped from settings.json", async () => {
		await choose(false);
		saveFromOlderBuild();
		expect(onDisk()).not.toHaveProperty("experimentalOwnHarness");
		expect(await verdict("canary")).toBe(false);
		await saveUnrelated();
		expect(onDisk().experimentalOwnHarness).toBe(false);
	});

	it("keeps the opt-out while settings.json is unreadable", async () => {
		await choose(false);
		writeFileSync(settingsPath, "{ broken");
		expect(await verdict("canary")).toBe(false);
	});
});
