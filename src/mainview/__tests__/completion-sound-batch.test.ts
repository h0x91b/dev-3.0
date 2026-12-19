import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type SoundsModule = typeof import("../task-sounds");

let sounds: SoundsModule;
let play: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
	vi.resetModules();
	sounds = await import("../task-sounds");
	play = vi.spyOn(window.HTMLMediaElement.prototype, "play").mockResolvedValue(undefined as unknown as void);
});

afterEach(() => {
	play.mockRestore();
});

async function settle(): Promise<void> {
	for (let i = 0; i < 20; i++) await Promise.resolve();
}

describe("one Complete click over several merged tasks", () => {
	it("plays one chime and hands every move the same batch id", async () => {
		sounds.startCompletionSoundBatch(["t1", "t2", "t3"]);
		const claims = ["t1", "t2", "t3"].map((taskId) => sounds.claimTaskCompletionSound(taskId, "completed"));
		await settle();

		expect(play).toHaveBeenCalledTimes(1);
		expect(new Set(claims.map((c) => c.soundBatchId)).size).toBe(1);
		expect(claims[0]!.soundBatchId).toMatch(/^[A-Za-z0-9-]{8,64}$/);
		// The UI owns the chime for all three, so the backend pushes none.
		expect(claims.every((c) => c.clientPlayedSound)).toBe(true);
	});

	it("lets the backend chime once when the UI could not play it", async () => {
		sounds.setTaskCompletionSoundEnabled(false);
		sounds.startCompletionSoundBatch(["t1", "t2"]);
		const claims = ["t1", "t2"].map((taskId) => sounds.claimTaskCompletionSound(taskId, "completed"));
		expect(claims.map((c) => c.clientPlayedSound)).toEqual([false, false]);
		expect(claims[0]!.soundBatchId).toBe(claims[1]!.soundBatchId);
	});

	it("leaves a completion outside the batch to chime on its own", async () => {
		sounds.startCompletionSoundBatch(["t1", "t2"]);
		sounds.claimTaskCompletionSound("t1", "completed");
		const solo = sounds.claimTaskCompletionSound("t9", "completed");
		await settle();
		expect(solo.soundBatchId).toBeUndefined();
		expect(play).toHaveBeenCalledTimes(2);
	});
});
