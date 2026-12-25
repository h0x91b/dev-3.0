import { render, screen } from "@testing-library/react";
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
});
