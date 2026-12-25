import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TEST_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/shared-images`);

vi.mock("../paths", () => ({
	DEV3_HOME: TEST_HOME,
	OPS_DIR: `${TEST_HOME}/ops`,
}));

import { MAX_SHARED_MEDIA_BYTES } from "../../shared/types";
import { SharedImageError, saveSharedClip, saveSharedImage, sharedImagesDir } from "../shared-images";

const SRC_DIR = mkdtempSync(join(tmpdir(), "dev3-shared-src-"));

afterAll(() => {
	rmSync(TEST_HOME, { recursive: true, force: true });
	rmSync(SRC_DIR, { recursive: true, force: true });
});

describe("saveSharedImage", () => {
	beforeEach(() => {
		rmSync(sharedImagesDir({ path: "/my/project" }), { recursive: true, force: true });
	});

	it("copies the file into the project worktree shared-images dir", () => {
		const src = join(SRC_DIR, "screenshot.png");
		writeFileSync(src, "PNGDATA");
		const rec = saveSharedImage({ path: "/my/project" }, src);

		expect(rec.storedPath.startsWith(`${TEST_HOME}/worktrees/my-project/shared-images/`)).toBe(true);
		expect(rec.storedPath.endsWith(".png")).toBe(true);
		expect(rec.name).toBe("screenshot.png");
		expect(rec.mime).toBe("image/png");
		expect(rec.originalPath).toBe(src);
		expect(rec.bytes).toBe(Buffer.byteLength("PNGDATA"));
		expect(rec.isUnread).toBe(true);
		expect(existsSync(rec.storedPath)).toBe(true);
		expect(readFileSync(rec.storedPath, "utf8")).toBe("PNGDATA");
	});

	it("rejects a relative path, a path containing .., a missing file and an unsupported type", () => {
		expect(() => saveSharedImage({ path: "/my/project" }, "rel/a.png")).toThrow(SharedImageError);
		expect(() => saveSharedImage({ path: "/my/project" }, "/a/../b.png")).toThrow(SharedImageError);
		expect(() => saveSharedImage({ path: "/my/project" }, join(SRC_DIR, "nope.png"))).toThrow(/File not found/);
		const src = join(SRC_DIR, "notes.txt");
		writeFileSync(src, "hi");
		expect(() => saveSharedImage({ path: "/my/project" }, src)).toThrow(/Unsupported image type/);
	});
});

const MP4_HEAD = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(16)]);

describe("saveSharedClip", () => {
	beforeEach(() => {
		rmSync(sharedImagesDir({ path: "/my/project" }), { recursive: true, force: true });
	});

	it("rejects a renamed file whose container signature is missing", async () => {
		const src = join(SRC_DIR, "fake.mp4");
		writeFileSync(src, "definitely not a movie");
		await expect(saveSharedClip({ path: "/my/project" }, src)).rejects.toThrow(/Not a real MP4 file/);
		const webm = join(SRC_DIR, "fake.webm");
		writeFileSync(webm, MP4_HEAD);
		await expect(saveSharedClip({ path: "/my/project" }, webm)).rejects.toThrow(/Not a real WEBM file/);
	});

	it("caps clips at exactly 300 MB: one byte below and at the cap copy, one byte over is refused with exact sizes", async () => {
		expect(MAX_SHARED_MEDIA_BYTES).toBe(300 * 1024 * 1024);
		const src = join(SRC_DIR, "long.mp4");
		for (const size of [MAX_SHARED_MEDIA_BYTES - 1, MAX_SHARED_MEDIA_BYTES]) {
			writeFileSync(src, MP4_HEAD);
			truncateSync(src, size);
			const rec = await saveSharedClip({ path: "/my/project" }, src);
			expect(rec.bytes).toBe(size);
			rmSync(rec.storedPath);
		}
		writeFileSync(src, MP4_HEAD);
		truncateSync(src, MAX_SHARED_MEDIA_BYTES + 1);
		await expect(saveSharedClip({ path: "/my/project" }, src)).rejects.toThrow(
			"Media file too large (314,572,801 bytes; max 300 MB = 314,572,800 bytes)",
		);
		await expect(saveSharedClip({ path: "/my/project" }, src)).rejects.toThrow(/Trim or re-encode/);
		rmSync(src);
	});
});
