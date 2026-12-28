import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const { TEST_HOME } = vi.hoisted(() => ({
	TEST_HOME: require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "dev3-settings-memory-")),
}));
vi.mock("../paths", () => ({ DEV3_HOME: TEST_HOME }));

import { loadSettings, saveSettings } from "../settings";
import { forgetSettingsInMemory, settingsInMemory } from "../settings-memory";

/** How another dev3 writes: a whole new file under the old name. */
function writtenElsewhere(text: string): void {
	writeFileSync(join(TEST_HOME, "other.tmp"), text);
	renameSync(join(TEST_HOME, "other.tmp"), join(TEST_HOME, "settings.json"));
}

describe("settings kept in memory", () => {
	beforeEach(() => {
		mkdirSync(TEST_HOME, { recursive: true });
		forgetSettingsInMemory();
	});
	afterEach(() => rmSync(TEST_HOME, { recursive: true, force: true }));

	it("follows a save by another dev3 within about a second, and keeps the last good settings over a broken file", async () => {
		writtenElsewhere(JSON.stringify({ preventSleepWhileRunning: true }));
		expect(settingsInMemory().preventSleepWhileRunning).toBe(true);

		writtenElsewhere(JSON.stringify({ preventSleepWhileRunning: false }));
		await vi.waitFor(() => expect(settingsInMemory().preventSleepWhileRunning).toBe(false), { timeout: 2_500 });

		writtenElsewhere("{broken");
		await new Promise((done) => setTimeout(done, 1_200));
		expect(settingsInMemory().preventSleepWhileRunning).toBe(false);
	});

	it("shows this process its own save at once", async () => {
		writtenElsewhere(JSON.stringify({ preventSleepWhileRunning: true }));
		expect(settingsInMemory().preventSleepWhileRunning).toBe(true);
		vi.spyOn(Bun, "write").mockImplementation((async (path: string, text: string) => writeFileSync(path, text)) as never);
		await saveSettings({ ...(await loadSettings()), preventSleepWhileRunning: false });
		expect(settingsInMemory().preventSleepWhileRunning).toBe(false);
	});
});
