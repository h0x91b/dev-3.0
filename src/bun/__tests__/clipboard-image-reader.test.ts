import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("../logger", () => ({
	createLogger: () => ({ info: vi.fn(), debug: vi.fn(), error: vi.fn(), warn: vi.fn() }),
}));
vi.mock("bun:ffi", () => ({ suffix: "so" }));
const inlineFormats = vi.fn(() => ["image"]);
const inlineImage = vi.fn(() => new Uint8Array([9, 9]));
vi.mock("../electrobun-platform", () => ({
	Utils: { clipboardAvailableFormats: () => inlineFormats(), clipboardReadImage: () => inlineImage() },
}));

import { configureClipboardImageWorker, readHostClipboardImage } from "../clipboard-image-reader";

const origPlatform = process.platform;
let dir: string;

/** A worker script standing in for the bundled one; `block(ms)` holds the thread like a GTK wait. */
function worker(name: string, body: string): string {
	const path = join(dir, name);
	writeFileSync(path, [
		`const { parentPort, workerData } = require("node:worker_threads");`,
		`const block = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);`,
		body,
	].join("\n"));
	return path;
}

const waitFor = async (check: () => boolean, ms = 3000) => {
	const end = Date.now() + ms;
	while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
};

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "clipboard-reader-"));
	Object.defineProperty(process, "platform", { value: "linux", writable: true });
	inlineFormats.mockClear();
	inlineImage.mockClear();
});

afterEach(() => {
	Object.defineProperty(process, "platform", { value: origPlatform, writable: true });
	configureClipboardImageWorker(null);
	rmSync(dir, { recursive: true, force: true });
});

describe("readHostClipboardImage on Linux (worker)", () => {
	it("times out, stays busy until the wedged thread exits, drops the late reply, then recovers", async () => {
		const path = worker("wedged.cjs", `block(600); parentPort.postMessage({ ok: true, formats: ["image"], image: new Uint8Array([7]) });`);
		configureClipboardImageWorker(path);
		const started = Date.now();
		await expect(
			readHostClipboardImage(100),
			"cause: a stalled clipboard owner left the paste hanging. fix: reject after the host-side deadline",
		).rejects.toThrow(/timed out/);
		expect(Date.now() - started).toBeLessThan(400);

		await expect(
			readHostClipboardImage(100),
			"cause: a second read started while a worker was still wedged in GTK. fix: keep the single-flight slot until the worker exits",
		).rejects.toThrow(/still in progress/);

		// The wedged worker finishes; its late reply is ignored and frees the slot.
		configureClipboardImageWorker(worker("ok2.cjs", `parentPort.postMessage({ ok: true, formats: [], image: null });`));
		await waitFor(() => false, 700);
		expect(await readHostClipboardImage(1000)).toEqual({ formats: [], image: null });
	});

	it("fails closed when the bundle is missing or unconfigured, never calling the FFI on the host thread", async () => {
		for (const path of [join(dir, "missing.js"), null]) {
			configureClipboardImageWorker(path);
			await expect(
				readHostClipboardImage(),
				"cause: a Linux build without the worker read the clipboard on the host thread, which a stalled owner froze for ~125 s. fix: reject instead of falling back to the direct call",
			).rejects.toThrow(/missing from this build/);
		}
		expect(inlineFormats).not.toHaveBeenCalled();
		expect(inlineImage).not.toHaveBeenCalled();
	});
});

