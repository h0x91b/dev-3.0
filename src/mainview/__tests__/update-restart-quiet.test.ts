import { beforeEach, describe, expect, it } from "vitest";
import { artifactActivity, resetArtifactActivity } from "../artifact-activity";
import { UPDATE_RESTART_QUIET_MS, secondsUntilUpdateQuiet } from "../update-restart-quiet";
import { resetUserInputActivity, userInput } from "../user-input-activity";

const NOW = 1_000_000;

beforeEach(() => {
	resetUserInputActivity();
	resetArtifactActivity();
});

describe("secondsUntilUpdateQuiet", () => {
	it("is 0 on a page nobody has touched", () => {
		expect(secondsUntilUpdateQuiet(NOW)).toBe(0);
	});

	it("counts the quiet window down from the last deliberate input, rounding up", () => {
		userInput.lastDeliberateInputAt = NOW - 12_500;
		expect(secondsUntilUpdateQuiet(NOW)).toBe(18);
		userInput.lastDeliberateInputAt = NOW;
		expect(secondsUntilUpdateQuiet(NOW)).toBe(UPDATE_RESTART_QUIET_MS / 1000);
	});

	it("is 0 once the window has passed", () => {
		userInput.lastDeliberateInputAt = NOW - UPDATE_RESTART_QUIET_MS - 1;
		expect(secondsUntilUpdateQuiet(NOW)).toBe(0);
	});

	it("ignores pointer movement and scrolling", () => {
		userInput.lastInputAt = NOW;
		expect(secondsUntilUpdateQuiet(NOW)).toBe(0);
	});

	it("counts input inside an artifact frame", () => {
		artifactActivity.lastInputAt = NOW - 10_000;
		expect(secondsUntilUpdateQuiet(NOW)).toBe(20);
	});

	it("takes the later of the two inputs", () => {
		userInput.lastDeliberateInputAt = NOW - 25_000;
		artifactActivity.lastInputAt = NOW - 5_000;
		expect(secondsUntilUpdateQuiet(NOW)).toBe(25);
	});

	it("stays at the full window while a key is held, however long ago it went down", () => {
		const press = new KeyboardEvent("keydown", { code: "AltLeft", altKey: true, bubbles: true });
		const realNow = Date.now();
		document.body.dispatchEvent(press);
		userInput.lastDeliberateInputAt = realNow - 120_000;
		expect(secondsUntilUpdateQuiet(realNow + 60_000)).toBe(UPDATE_RESTART_QUIET_MS / 1000);
	});
});
