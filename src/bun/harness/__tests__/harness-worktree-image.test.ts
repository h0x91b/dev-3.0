import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { HARNESS_IMAGE_MAX_BYTES, imageMimeOf, readWorktreeImage } from "../worktree-image";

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
	it("reads an image inside the worktree, by a relative or a root-relative path", async () => {
		expect(await readWorktreeImage(worktree, "docs/shot.png")).toBe(asDataUrl(PNG));
		expect(await readWorktreeImage(worktree, "/docs/shot.png")).toBe(asDataUrl(PNG));
		expect(await readWorktreeImage(worktree, "./docs/../docs/shot.png?v=2#x")).toBe(asDataUrl(PNG));
		expect(await readWorktreeImage(worktree, "docs/sh%6Ft.png")).toBe(asDataUrl(PNG));
	});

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

	it("follows a symlink that stays inside, and a worktree that is itself reached through a link", async () => {
		symlinkSync(join(worktree, "docs", "shot.png"), join(worktree, "latest.png"));
		expect(await readWorktreeImage(worktree, "latest.png")).toBe(asDataUrl(PNG));
		const linkedRoot = join(scratch, "linked-worktree");
		symlinkSync(worktree, linkedRoot);
		expect(await readWorktreeImage(linkedRoot, "docs/shot.png")).toBe(asDataUrl(PNG));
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

	it("names the type from the bytes", () => {
		expect(imageMimeOf(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
		expect(imageMimeOf(Buffer.from("GIF89a..."))).toBe("image/gif");
		expect(imageMimeOf(Buffer.from("RIFF....WEBPVP8 "))).toBe("image/webp");
		expect(imageMimeOf(Buffer.from("\0\0\0\x1cftypavif"))).toBe("image/avif");
		expect(imageMimeOf(Buffer.from("\uFEFF  <svg/>"))).toBe("image/svg+xml");
		expect(imageMimeOf(Buffer.from("<?xml version='1.0'?><html/>"))).toBeNull();
		expect(imageMimeOf(Buffer.from("BM not an image"))).toBeNull();
	});
});
