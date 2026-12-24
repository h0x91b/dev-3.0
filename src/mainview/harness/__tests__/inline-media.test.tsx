import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HarnessReplyMarkdown } from "../../components/pr-review/markdown";
import { I18nProvider } from "../../i18n";
import { resetPluginsForTests } from "../../plugins/runtime";
import { AttachmentPreviewHost, closeAttachmentPreview } from "../AttachmentPreview";

const PNG = "data:image/png;base64,AAAA";
const request = vi.hoisted(() => ({
	readHarnessImage: vi.fn(async (_: { src: string }): Promise<{ dataUrl: string | null }> => ({ dataUrl: null })),
	getHarnessMediaUrl: vi.fn(async (_: { src: string }): Promise<{ url: string; path: string } | null> => null),
	resolveTaskPrRefs: vi.fn(async () => ({})),
}));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));

const fence = (html: string) => `Found:\n\n\`\`\`dev3\n${html}\n\`\`\`\n\nDone.`;
const view = (body: string, streaming = false) => (
	<I18nProvider>
		<HarnessReplyMarkdown projectId="p1" taskId="t1" body={body} streaming={streaming} />
		<AttachmentPreviewHost />
	</I18nProvider>
);
const media = (src: string, rest = "") => `<media src="${src}" ${rest}/>`;
const A = "https://cdn.example.com/a.png?sig=SECRET-A";
const B = "https://cdn.example.com/b.png?sig=SECRET-B";

const frames = () => screen.queryAllByTestId<HTMLIFrameElement>("harness-media-frame");
/** What the page inside the frame would report. */
const report = (frame: HTMLIFrameElement, event: Record<string, unknown>) =>
	act(() => {
		window.dispatchEvent(new MessageEvent("message", { source: frame.contentWindow, data: { dev3Media: event } }));
	});
const loaded = (kind: string) => ({ state: "loaded", kind, width: 640, height: 360 });

beforeEach(() => {
	resetPluginsForTests();
	request.readHarnessImage.mockClear().mockResolvedValue({ dataUrl: null });
	request.getHarnessMediaUrl.mockClear().mockResolvedValue(null);
	HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.setAttribute("open", ""); };
	HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.removeAttribute("open"); };
});
afterEach(() => {
	act(() => closeAttachmentPreview());
	vi.restoreAllMocks();
});

describe("<media> from the web", () => {
	it("loads nothing by itself: a card names the file and its host", async () => {
		const { container } = render(view(fence(media(A, 'alt="Before"'))));
		const card = await screen.findByTestId("harness-media-card");
		expect(card).toHaveTextContent("Before");
		expect(card).toHaveTextContent("cdn.example.com");
		expect(container.querySelector("iframe, img, video, audio")).toBeNull();
		expect(container.innerHTML).not.toContain("SECRET-A");
		expect(request.readHarnessImage).not.toHaveBeenCalled();
	});

	it("loads in a locked frame, and the address is in no attribute of the page", async () => {
		const { container } = render(view(fence(media(A))));
		fireEvent.click(await screen.findByTestId("harness-media-load"));
		const [frame] = frames();
		expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
		expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
		expect(frame.hasAttribute("src")).toBe(false);
		expect(frame.srcdoc).toContain("img-src https://cdn.example.com;");
		const post = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
		report(frame, { state: "ready" });
		expect(post.mock.calls[0][0]).toMatchObject({ src: A, kind: "image" });
		report(frame, loaded("image"));
		expect(container.innerHTML).not.toContain("SECRET-A");
	});

	it("asks for the frame without credentials where the engine can, and by CORS where it promises nothing", async () => {
		// happy-dom is neither Chromium nor WebKit, like Firefox.
		render(view(fence(media(A))));
		fireEvent.click(await screen.findByTestId("harness-media-load"));
		const [frame] = frames();
		const post = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
		vi.spyOn(navigator, "vendor", "get").mockReturnValue("");
		report(frame, { state: "ready" });
		expect(post.mock.calls[0][0]).toMatchObject({ cors: true, videoFirst: false });
		report(frame, { state: "failed", reason: "unavailable" });
		expect(await screen.findByRole("link", { name: "Open link" })).toHaveAttribute("href", A);
		expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
	});

	it("listens to its own frame only", async () => {
		render(view(fence(media(A))));
		fireEvent.click(await screen.findByTestId("harness-media-load"));
		act(() => {
			window.dispatchEvent(new MessageEvent("message", { source: window, data: { dev3Media: loaded("image") } }));
		});
		expect(screen.getByTestId("harness-media-card").dataset.phase).toBe("loading");
	});

	it("keeps neighbours in one gallery, loads them with one click, and pages through them in the viewer", async () => {
		render(view(fence(`${media(A, 'alt="Before"')}\n${media(B, 'alt="After"')}<p>later</p>${media("https://cdn.example.com/c.png")}`)));
		expect(await screen.findAllByTestId("harness-media-group")).toHaveLength(2);
		fireEvent.click(screen.getByTestId("harness-media-load-all"));
		expect(frames()).toHaveLength(2);
		for (const frame of frames()) report(frame, loaded("image"));
		fireEvent.click(screen.getAllByTestId("harness-media-open")[1]);
		expect(await screen.findByTestId("harness-attachment-preview-position")).toHaveTextContent("2 of 2");
		expect(screen.getByTestId("harness-attachment-preview-label")).toHaveTextContent("After");
		const preview = screen.getByTestId("harness-attachment-preview-remote");
		expect(within(preview).getByTestId("harness-media-frame")).toHaveAttribute("sandbox", "allow-scripts");
		expect(screen.getByTestId("harness-attachment-preview-link")).toHaveClass("ph-no-capture");
	});

	it("shows what the file turned out to be, whatever the hint said", async () => {
		render(view(fence(media("https://cdn.example.com/9f8a", 'type="image" alt="Clip"'))));
		fireEvent.click(await screen.findByTestId("harness-media-load"));
		report(frames()[0], loaded("video"));
		expect(screen.getByTestId("harness-media-figure").dataset.kind).toBe("video");
		expect(screen.queryByTestId("harness-media-open")).toBeNull();
	});

	it("expands a video in place, with the same frame, and folds on an Escape from inside it", async () => {
		render(view(fence(media("https://cdn.example.com/a.mp4", 'alt="Clip"'))));
		fireEvent.click(await screen.findByTestId("harness-media-load"));
		const [frame] = frames();
		report(frame, loaded("video"));
		fireEvent.click(screen.getByTestId("harness-media-expand"));
		expect(screen.getByTestId("harness-media-stage")).toHaveAttribute("open");
		expect(frames()[0]).toBe(frame);
		report(frame, { state: "escape" });
		expect(screen.getByTestId("harness-media-stage")).not.toHaveAttribute("open");
		expect(frames()[0]).toBe(frame);
	});

	it("says why it failed: retry for a dead link, none for a redirect, and nothing sent while offline", async () => {
		// An engine that keeps cookies out by itself, so the failure is the link's own.
		vi.spyOn(navigator, "vendor", "get").mockReturnValue("Apple Computer, Inc.");
		render(view(fence(media(A))));
		fireEvent.click(await screen.findByTestId("harness-media-load"));
		report(frames()[0], { state: "failed", reason: "unavailable" });
		expect(screen.getByTestId("harness-media-card")).toHaveTextContent(/may have expired/);
		vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		expect(screen.getByTestId("harness-media-card")).toHaveTextContent(/offline/);
		expect(frames()).toHaveLength(0);
		vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		report(frames()[0], { state: "failed", reason: "redirect" });
		expect(screen.getByTestId("harness-media-card")).toHaveTextContent(/another address/);
		expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
	});

	it("tries WebKit's video element first unless the name says it is a picture", async () => {
		vi.spyOn(navigator, "vendor", "get").mockReturnValue("Apple Computer, Inc.");
		render(view(fence(`${media("https://cdn.example.com/signed", 'type="image"')}${media(A)}`)));
		fireEvent.click(await screen.findByTestId("harness-media-load-all"));
		const asked = frames().map((frame) => {
			const post = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
			report(frame, { state: "ready" });
			return (post.mock.calls[0][0] as { videoFirst: boolean }).videoFirst;
		});
		expect(asked).toEqual([true, false]);
	});

	it("refuses http, private and odd addresses without a Load button", async () => {
		render(view(fence(["http://example.com/a.png", "https://192.168.1.1/a.png", "data:image/png;base64,AAAA"].map((src) => media(src)).join(""))));
		const cards = await screen.findAllByTestId("harness-media-card");
		expect(cards.map((card) => card.dataset.phase)).toEqual(["insecure", "local", "address"]);
		expect(screen.queryByTestId("harness-media-load")).toBeNull();
		expect(within(cards[0]).getByRole("link")).toHaveAttribute("rel", "noopener noreferrer");
		expect(within(cards[2]).queryByRole("link")).toBeNull();
	});

	it("keeps links out of click analytics", async () => {
		render(view(fence(media("http://example.com/a.png?sig=1"))));
		expect((await screen.findByRole("link", { name: "Open link" })).closest(".ph-no-capture")).not.toBeNull();
	});

	it("keeps a loaded file when the stream ends, and asks again when the reply is opened anew", async () => {
		const body = fence(`<div class="card">${media(A)}${media(B)}</div>`);
		const first = render(view(body.slice(0, body.indexOf(B)), true));
		fireEvent.click(await screen.findByTestId("harness-media-load"));
		first.rerender(view(body));
		await waitFor(() => expect(screen.getAllByTestId("harness-media-card")).toHaveLength(2));
		expect(screen.getAllByTestId("harness-media-card").map((card) => card.dataset.phase)).toEqual(["loading", "idle"]);
		first.unmount();
		render(view(body));
		await screen.findAllByTestId("harness-media-card");
		expect(frames()).toHaveLength(0);
	});
});

describe("<media> from the task's worktree", () => {
	it("shows a picture at once and opens it in the same viewer", async () => {
		request.readHarnessImage.mockResolvedValue({ dataUrl: PNG });
		render(view(fence(media("shots/a.png", 'alt="Shot"'))));
		expect(await screen.findByTestId("harness-media-image")).toHaveAttribute("src", PNG);
		expect(request.readHarnessImage).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", src: "shots/a.png" });
		fireEvent.click(screen.getByTestId("harness-media-open"));
		expect(await screen.findByTestId("harness-attachment-preview-image")).toHaveAttribute("src", PNG);
	});

	it("says a refused or missing file cannot be shown", async () => {
		vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("maybe");
		render(view(fence(`${media("nope.png")}${media("nope.mp3")}`)));
		await waitFor(() => expect(screen.getAllByText(/Couldn't show this file/)).toHaveLength(2));
	});
});
