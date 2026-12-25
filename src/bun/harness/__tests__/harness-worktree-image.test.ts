import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { HARNESS_IMAGE_MAX_BYTES, readWorktreeImage, worktreeMediaPath } from "../worktree-image";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const asDataUrl = (bytes: Buffer, mime = "image/png") => `data:${mime};base64,${bytes.toString("base64")}`;

let scratch: string;
let worktree: string;
let outside: string;

beforeEach(() => {
	scratch = mkdtempSync(join(tmpdir(), "harness-worktree-image-"));
	worktree = join(scratch, "worktree");
	outside = join(scratch, "outside");
	mkdirSync(join(worktree, "docs"), { recursive: true });
	mkdirSync(outside);
	writeFileSync(join(worktree, "docs", "shot.png"), PNG);
	writeFileSync(join(outside, "secret.txt"), "TOP-SECRET-CANARY");
	writeFileSync(join(outside, "outside.png"), PNG);
});

describe("readWorktreeImage (review 2572 B1)", () => {
	it("refuses a symlink to a file outside the worktree, whatever its name says", async () => {
		symlinkSync(join(outside, "secret.txt"), join(worktree, "secret.png"));
		symlinkSync(join(outside, "outside.png"), join(worktree, "leak.png"));
		expect(await readWorktreeImage(worktree, "secret.png")).toBeNull();
		expect(await readWorktreeImage(worktree, "leak.png")).toBeNull();
	});

	it("refuses a file reached through a symlinked directory that leads outside", async () => {
		symlinkSync(outside, join(worktree, "assets"));
		expect(await readWorktreeImage(worktree, "assets/outside.png")).toBeNull();
	});

	it("refuses a path that climbs out, an absolute one elsewhere, the root itself and a missing file", async () => {
		expect(await readWorktreeImage(worktree, "../outside/outside.png")).toBeNull();
		expect(await readWorktreeImage(worktree, "%2e%2e/outside/outside.png")).toBeNull();
		expect(await readWorktreeImage(worktree, "docs/../../outside/outside.png")).toBeNull();
		expect(await readWorktreeImage(worktree, ".")).toBeNull();
		expect(await readWorktreeImage(worktree, "docs")).toBeNull();
		expect(await readWorktreeImage(worktree, "nope.png")).toBeNull();
		expect(await readWorktreeImage(worktree, "docs/shot.png\0x")).toBeNull();
	});

	it("serves only bytes that are an image, and none past the size cap", async () => {
		writeFileSync(join(worktree, "notes.png"), "just text");
		expect(await readWorktreeImage(worktree, "notes.png")).toBeNull();
		const big = Buffer.concat([PNG, Buffer.alloc(HARNESS_IMAGE_MAX_BYTES)]);
		writeFileSync(join(worktree, "big.png"), big);
		expect(await readWorktreeImage(worktree, "big.png")).toBeNull();
		const svg = Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>');
		writeFileSync(join(worktree, "logo.svg"), svg);
		expect(await readWorktreeImage(worktree, "logo.svg")).toBe(asDataUrl(svg, "image/svg+xml"));
	});
});

describe("worktreeMediaPath", () => {
	const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom\0\0\0\0isom")]);

	it("refuses anything outside the worktree, climbing or through a link", async () => {
		writeFileSync(join(outside, "clip.mp4"), MP4);
		symlinkSync(join(outside, "clip.mp4"), join(worktree, "leak.mp4"));
		symlinkSync(outside, join(worktree, "assets"));
		for (const src of ["../outside/clip.mp4", "%2e%2e/outside/clip.mp4", "leak.mp4", "assets/clip.mp4", join(outside, "clip.mp4")]) expect(await worktreeMediaPath(worktree, src), src).toBeNull();
	});
});
