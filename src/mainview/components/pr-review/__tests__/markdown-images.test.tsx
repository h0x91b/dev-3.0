import { render, screen, waitFor } from "@testing-library/react";
import type { FilePreviewResult } from "../../../../shared/types";
import { resolveDiskImagePath } from "../markdown-images";
import { MarkdownDocument } from "../markdown";

const readFilePreview = vi.fn<(params: { path: string }) => Promise<FilePreviewResult>>();

vi.mock("../../../rpc", () => ({
	isElectrobun: false,
	api: {
		request: {
			get readFilePreview() {
				return readFilePreview;
			},
		},
	},
}));

const PNG_DATA_URL = "data:image/png;base64,AAAA";

beforeEach(() => {
	readFilePreview.mockReset();
	readFilePreview.mockImplementation(async () => ({ kind: "image", dataUrl: PNG_DATA_URL, size: 3 }));
});

describe("resolveDiskImagePath", () => {
	it("never escapes above the filesystem root", () => {
		expect(resolveDiskImagePath("../../../../etc/passwd", "/wt")).toBe("/etc/passwd");
		expect(resolveDiskImagePath("../shot.png", "C:\\repo\\docs")).toBe("C:/repo/shot.png");
	});
});

describe("markdown image sanitization", () => {
	it("ignores a hand-written token instead of reading it off disk", () => {
		const forged = "https://dev3.invalid/0/..%2F..%2F..%2Fetc%2Fpasswd";
		render(<MarkdownDocument body={`![x](${forged})`} imageBaseDir="/wt/docs" />);
		expect(readFilePreview).not.toHaveBeenCalled();
		expect(screen.getByAltText("x")).toHaveAttribute("src", forged);
	});
});

describe("MarkdownDocument images", () => {
	it("swaps a repo-relative image for the data URL read off disk", async () => {
		render(<MarkdownDocument body={"![board](screenshots/board.png)"} imageBaseDir="/wt/docs" />);
		await waitFor(() => expect(screen.getByAltText("board")).toHaveAttribute("src", PNG_DATA_URL));
		expect(readFilePreview).toHaveBeenCalledWith({ path: "/wt/docs/screenshots/board.png" });
		expect(screen.getByAltText("board").dataset.dev3MdImage).toBe("loaded");
	});
});

