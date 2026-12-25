import { describe, it, expect, vi } from "vitest";
import { imageFilesFromClipboard } from "../clipboardImageFiles";

function pngFile(name: string): File {
	return new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], name, { type: "image/png" });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const asClipboard = (v: unknown) => v as any;

describe("imageFilesFromClipboard", () => {
	it("takes image files straight off the event", () => {
		const file = pngFile("image.png");
		expect(
			imageFilesFromClipboard(asClipboard({ files: [file] })),
			"cause: the paste event's own image file was ignored, so the paste falls back to reading the host clipboard. fix: return clipboardData.files entries whose type starts with image/",
		).toEqual([file]);
	});

	it("does not take the same image from both files and items", () => {
		// Chromium populates both for one pasted bitmap; using both attaches it twice.
		const file = pngFile("image.png");
		const getAsFile = vi.fn(() => file);
		const result = imageFilesFromClipboard(
			asClipboard({ files: [file], items: [{ kind: "file", type: "image/png", getAsFile }] }),
		);
		expect(
			result.length,
			"cause: one pasted image produced two uploads. fix: only consult items when the files list yielded nothing",
		).toBe(1);
		expect(
			getAsFile,
			"cause: items were read even though files already had the image. fix: return early after the files branch",
		).not.toHaveBeenCalled();
	});
});
