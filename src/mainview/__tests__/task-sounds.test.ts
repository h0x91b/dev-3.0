import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type SoundsModule = typeof import("../task-sounds");

// The module keeps its retry listeners on `window` for the app's whole life, so
// resetting the module registry is not enough — a previous test's listeners would
// still answer the next test's gesture. Track and drop them between tests.
const installedListeners: Array<[string, EventListenerOrEventListenerObject]> = [];
const realAddEventListener = window.addEventListener.bind(window);

// Every test gets a fresh module instance: the pending queue and the
// autoplay-blocked flag are module-level globals.
async function loadModule(): Promise<SoundsModule> {
	vi.resetModules();
	return await import("../task-sounds");
}

// Playback is async and the fire-and-forget callers (`playTaskCompletionSound`,
// the push handler, the queue flush) are not awaitable, so drain enough
// microtasks for the whole chain to land.
async function settle(): Promise<void> {
	for (let i = 0; i < 20; i++) await Promise.resolve();
}

async function gesture(): Promise<void> {
	window.dispatchEvent(new Event("pointerdown"));
	await settle();
}

let play: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	installedListeners.length = 0;
	window.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, opts?: unknown) => {
		installedListeners.push([type, listener]);
		realAddEventListener(type as keyof WindowEventMap, listener as EventListener, opts as AddEventListenerOptions);
	}) as typeof window.addEventListener;
	play = vi.spyOn(window.HTMLMediaElement.prototype, "play").mockResolvedValue(undefined as unknown as void);
});

afterEach(() => {
	window.addEventListener = realAddEventListener;
	for (const [type, listener] of installedListeners) window.removeEventListener(type, listener);
	installedListeners.length = 0;
	play.mockRestore();
});

describe("completion sound playback", () => {
	it("plays locally and reports the UI owns the sound when enabled", async () => {
		const mod = await loadModule();
		mod.setTaskCompletionSoundEnabled(true);
		expect(mod.playTaskCompletionSound("completed")).toBe(true);
		await settle();
		expect(play).toHaveBeenCalledTimes(1);
	});

	it("does not play and reports false when the setting is disabled", async () => {
		const mod = await loadModule();
		mod.setTaskCompletionSoundEnabled(false);
		expect(mod.playTaskCompletionSound("completed")).toBe(false);
		await settle();
		expect(play).not.toHaveBeenCalled();
	});
});

// Autoplay policy: desktop Chrome in remote mode refuses playback when the
// `taskSound` push lands seconds after the user's "Approve" click, long after
// its transient activation expired (#1018). The sound is queued and retried on
// the next interaction.
describe("autoplay refusal (remote desktop browsers)", () => {
	it("collapses a declined sound and its echoing push into one chime", async () => {
		play.mockRejectedValue(new Error("NotAllowedError"));
		const mod = await loadModule();
		mod.initTaskSoundPlayback();
		await mod.playTaskSound("completed");
		mod.playTaskSoundFromPush("completed");
		await settle();
		expect(mod.taskSoundDiagnostics().queued).toBe(1);

		play.mockResolvedValue(undefined as unknown as void);
		await gesture();
		expect(mod.taskSoundDiagnostics().queued).toBe(0);
	});
});
