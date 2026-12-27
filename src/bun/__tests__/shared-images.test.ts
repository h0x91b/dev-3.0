import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TEST_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/shared-images`);

vi.mock("../paths", () => ({
	DEV3_HOME: TEST_HOME,
	OPS_DIR: `${TEST_HOME}/ops`,
}));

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
});
