import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, rmSync, truncateSync, writeFileSync } from "node:fs";

const TEST_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/shared-media-stream`);

vi.mock("../paths", () => ({
	DEV3_HOME: TEST_HOME,
	OPS_DIR: `${TEST_HOME}/ops`,
}));

const warn = vi.hoisted(() => vi.fn());
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() }) }));

import { isStoredSharedMediaPath, resetSharedMediaTokens, serveFileBytes, serveSharedMedia, sharedMediaUrlPath } from "../shared-media-stream";

const STORE = `${TEST_HOME}/worktrees/my-project/shared-images`;
const CLIP = `${STORE}/shared-1-abcd.mp4`;
const BYTES = Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 251));

function get(path: string, range?: string, method = "GET"): Promise<Response> {
	return serveSharedMedia(new Request(`http://x${path}`, { method, headers: range ? { range } : {} }), path);
}

beforeEach(() => {
	resetSharedMediaTokens();
	mkdirSync(STORE, { recursive: true });
	writeFileSync(CLIP, BYTES);
});

afterAll(() => rmSync(TEST_HOME, { recursive: true, force: true }));

describe("isStoredSharedMediaPath", () => {
	it("accepts only a clip directly inside a project's shared-images store", () => {
		expect(isStoredSharedMediaPath(CLIP)).toBe(true);
		expect(isStoredSharedMediaPath(`${STORE}/shot.png`)).toBe(false);
		expect(isStoredSharedMediaPath(`${STORE}/nested/x.mp4`)).toBe(false);
		expect(isStoredSharedMediaPath(`${TEST_HOME}/worktrees/my-project/uploads/x.mp4`)).toBe(false);
		expect(isStoredSharedMediaPath(`${STORE}/../../other/shared-images/x.mp4`)).toBe(false);
		expect(isStoredSharedMediaPath("/etc/passwd.mp4")).toBe(false);
		expect(isStoredSharedMediaPath("relative/shared-images/x.mp4")).toBe(false);
	});
});

describe("sharedMediaUrlPath", () => {
	it("mints one unguessable token per clip and refuses anything else", () => {
		const path = sharedMediaUrlPath(CLIP);
		expect(path).toMatch(/^\/shared-media\/[A-Za-z0-9_-]{32}$/);
		expect(sharedMediaUrlPath(CLIP)).toBe(path);
		expect(sharedMediaUrlPath(`${STORE}/missing.mp4`)).toBeNull();
		expect(sharedMediaUrlPath("/etc/hosts")).toBeNull();
	});
});

describe("token lifetime", () => {
	it("forgets a token once its clip is gone, and logs the miss", async () => {
		const url = sharedMediaUrlPath(CLIP)!;
		rmSync(CLIP);
		expect((await get(url)).status).toBe(404);
		writeFileSync(CLIP, BYTES);
		expect((await get(url)).status).toBe(404);
		expect(sharedMediaUrlPath(CLIP)).not.toBe(url);
		expect(warn).toHaveBeenCalledWith("shared-media 404", { reason: "clip gone", token: url.slice("/shared-media/".length, "/shared-media/".length + 6) });
	});
});

describe("serveSharedMedia", () => {
	it("answers a range with 206 and exactly those bytes, and an unsatisfiable one with 416", async () => {
		const res = await get(sharedMediaUrlPath(CLIP)!, "bytes=1000-1999");
		expect(res.status).toBe(206);
		expect(res.headers.get("content-range")).toBe("bytes 1000-1999/5000");
		expect(res.headers.get("content-length")).toBe("1000");
		expect(Buffer.from(await res.arrayBuffer()).equals(BYTES.subarray(1000, 2000))).toBe(true);

		const unsatisfiable = await get(sharedMediaUrlPath(CLIP)!, "bytes=5000-");
		expect(unsatisfiable.status).toBe(416);
		expect(unsatisfiable.headers.get("content-range")).toBe("bytes */5000");
	});

	it("streams a 300 MB clip's tail without reading the file into memory", async () => {
		truncateSync(CLIP, 300 * 1024 * 1024);
		const res = await get(sharedMediaUrlPath(CLIP)!, "bytes=-16");
		expect(res.status).toBe(206);
		expect(res.headers.get("content-range")).toBe(`bytes ${300 * 1024 * 1024 - 16}-${300 * 1024 * 1024 - 1}/${300 * 1024 * 1024}`);
		expect((await res.arrayBuffer()).byteLength).toBe(16);
	});
});

describe("serveFileBytes with a caller's handle", () => {
	/** A handle whose reads resolve only when the test says so, recording when it was closed. */
	function slowHandle(size: number) {
		const events: string[] = [];
		let release: () => void = () => {};
		const handle = {
			stat: async () => ({ size }),
			read: (buf: Uint8Array) => new Promise<{ bytesRead: number }>((resolve) => {
				release = () => {
					events.push("read settled");
					resolve({ bytesRead: buf.length });
				};
			}),
			close: async () => {
				events.push("closed");
			},
		};
		return { handle, events, settle: () => release() };
	}

	// Closing a Bun FileHandle during a pending read leaks the OS descriptor, so an
	// aborted download must not close until that read has settled.
	it("closes the file only after the in-flight read settles when the client aborts", async () => {
		const { handle, events, settle } = slowHandle(4 * 1024 * 1024);
		const onDone = vi.fn();
		const res = await serveFileBytes(new Request("http://x/f"), handle as never, { "Content-Type": "text/plain" }, { onDone });
		const reader = res.body!.getReader();
		void reader.read();
		await new Promise((r) => setTimeout(r, 0));
		const cancelled = reader.cancel();
		await new Promise((r) => setTimeout(r, 0));
		expect(events).toEqual([]);
		settle();
		await cancelled;
		expect(events).toEqual(["read settled", "closed"]);
		expect(onDone).toHaveBeenCalledTimes(1);
	});

	// Bun never cancels the body of a client that left before reading it; the request signal does fire.
	it("releases a streamed body that is never read once the client disconnects", async () => {
		const path = `${TEST_HOME}/big.bin`;
		writeFileSync(path, Buffer.alloc(3 * 1024 * 1024));
		const client = new AbortController();
		const onDone = vi.fn();
		await serveFileBytes(new Request("http://x/f", { signal: client.signal }), path, { "Content-Type": "application/octet-stream" }, { onDone, signal: client.signal });
		expect(onDone).not.toHaveBeenCalled();
		client.abort();
		await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
	});
});
