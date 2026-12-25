import { describe, it, expect, vi, beforeEach } from "vitest";
import {
	LARGE_TEXT_PASTE_THRESHOLD,
	isLargeTextPaste,
	textCharLength,
	uploadPastedText,
} from "../uploadPastedText";
import { api } from "../../rpc";

vi.mock("../../rpc", () => ({
	api: { request: { uploadFileBase64: vi.fn() } },
}));

const mockedApi = api as unknown as {
	request: { uploadFileBase64: ReturnType<typeof vi.fn> };
};

describe("isLargeTextPaste", () => {
	it("counts characters language-independently — Cyrillic is not penalized for byte size", () => {
		// A Cyrillic paragraph well under the character threshold must NOT be saved
		// to a file, even though its UTF-8 byte size is ~2x its character count.
		const text = "Короткий абзац на русском языке для проверки порога вставки. ".repeat(100);
		expect(textCharLength(text)).toBeLessThan(LARGE_TEXT_PASTE_THRESHOLD);
		expect(isLargeTextPaste(text)).toBe(false);
	});
});

describe("uploadPastedText", () => {
	beforeEach(() => {
		mockedApi.request.uploadFileBase64.mockReset();
	});

	it("uploads the text as a pasted-text.txt file and returns its path", async () => {
		mockedApi.request.uploadFileBase64.mockResolvedValue({ path: "/tmp/uploads/upload-1-abcd-pasted-text.txt" });

		const path = await uploadPastedText("p1", "hello world");

		expect(path).toBe("/tmp/uploads/upload-1-abcd-pasted-text.txt");
		expect(mockedApi.request.uploadFileBase64).toHaveBeenCalledWith({
			projectId: "p1",
			base64: btoa("hello world"),
			filename: "pasted-text.txt",
			mimeType: "text/plain",
		});
	});
});
