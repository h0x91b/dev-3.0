import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ImageLightbox } from "../ImageLightbox";
import { clearDataUrlCache } from "../../utils/imageDataUrlCache";
import { I18nProvider } from "../../i18n";
import { api } from "../../rpc";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			readImageBase64: vi.fn().mockResolvedValue(null),
			openImageFile: vi.fn(),
			copyImageToClipboard: vi.fn().mockResolvedValue(undefined),
			revealImageFile: vi.fn().mockResolvedValue(undefined),
		},
	},
}));

vi.mock("../../utils/platform", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../utils/platform")>()),
	isRemote: () => false,
}));

const paths = ["/img1.png", "/img2.png", "/img3.png"];

function renderLightbox(
	currentIndex = 0,
	onClose = vi.fn(),
) {
	return render(
		<I18nProvider>
			<ImageLightbox paths={paths} currentIndex={currentIndex} onClose={onClose} />
		</I18nProvider>,
	);
}

describe("ImageLightbox keyboard shortcuts", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("Escape calls onClose", async () => {
		const onClose = vi.fn();
		renderLightbox(0, onClose);
		await userEvent.keyboard("{Escape}");
		expect(onClose).toHaveBeenCalled();
	});

	it("ArrowRight advances to the next image", async () => {
		renderLightbox(0);
		expect(screen.getByText("1 / 3")).toBeInTheDocument();
		await userEvent.keyboard("{ArrowRight}");
		expect(screen.getByText("2 / 3")).toBeInTheDocument();
	});

	it("ArrowLeft goes to the previous image", async () => {
		renderLightbox(1);
		expect(screen.getByText("2 / 3")).toBeInTheDocument();
		await userEvent.keyboard("{ArrowLeft}");
		expect(screen.getByText("1 / 3")).toBeInTheDocument();
	});

	it("ArrowRight does nothing on the last image", async () => {
		renderLightbox(2);
		await userEvent.keyboard("{ArrowRight}");
		expect(screen.getByText("3 / 3")).toBeInTheDocument();
	});

	it("ArrowLeft does nothing on the first image", async () => {
		renderLightbox(0);
		await userEvent.keyboard("{ArrowLeft}");
		expect(screen.getByText("1 / 3")).toBeInTheDocument();
	});

	it("ArrowRight advances multiple times", async () => {
		renderLightbox(0);
		await userEvent.keyboard("{ArrowRight}");
		await userEvent.keyboard("{ArrowRight}");
		expect(screen.getByText("3 / 3")).toBeInTheDocument();
	});
});

describe("ImageLightbox download", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		clearDataUrlCache();
		vi.mocked(api.request.readImageBase64).mockResolvedValue({ dataUrl: "data:image/png;base64,AAAA" });
	});

	function spyDownload() {
		vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:img");
		vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
		const names: string[] = [];
		vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
			names.push(this.download);
		});
		return names;
	}

	it("saves the shown image under its file name", async () => {
		const names = spyDownload();
		renderLightbox(1);
		await screen.findByRole("img");
		await userEvent.click(screen.getByTestId("lightbox-download"));
		expect(names).toEqual(["img2.png"]);
	});

	// The native "Save Image As…" is dead in this shell — right-click must offer ours.
	it("saves from the right-click menu over the image", async () => {
		const names = spyDownload();
		renderLightbox(0);
		const image = await screen.findByRole("img");
		fireEvent.contextMenu(image);
		await userEvent.click(screen.getByTestId("image-save-menu-download"));
		expect(names).toEqual(["img1.png"]);
		expect(screen.queryByTestId("image-save-menu")).toBeNull();
	});

	it("copies the image and reveals its file from the right-click menu", async () => {
		renderLightbox(2);
		fireEvent.contextMenu(await screen.findByRole("img"));
		await userEvent.click(screen.getByTestId("image-save-menu-copy-image"));
		await waitFor(() => expect(api.request.copyImageToClipboard).toHaveBeenCalledWith({ pngBase64: "AAAA" }));
		fireEvent.contextMenu(screen.getByRole("img"));
		await userEvent.click(screen.getByTestId("image-save-menu-reveal"));
		expect(api.request.revealImageFile).toHaveBeenCalledWith({ path: "/img3.png" });
	});

	it("closes the right-click menu on Escape without closing the lightbox", async () => {
		const onClose = vi.fn();
		renderLightbox(0, onClose);
		fireEvent.contextMenu(await screen.findByRole("img"));
		fireEvent.keyDown(window, { key: "Escape" });
		expect(screen.queryByTestId("image-save-menu")).toBeNull();
		expect(onClose).not.toHaveBeenCalled();
	});
});
