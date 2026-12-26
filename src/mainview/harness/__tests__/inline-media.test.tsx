import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HarnessReplyMarkdown } from "../../components/pr-review/markdown";
import { I18nProvider } from "../../i18n";
import { resetPluginsForTests } from "../../plugins/runtime";

const request = vi.hoisted(() => ({
	readHarnessImage: vi.fn(async (_: { src: string }): Promise<{ dataUrl: string | null; version?: string }> => ({ dataUrl: null })),
	getHarnessMediaUrl: vi.fn(async (_: { src: string }): Promise<{ url: string; path: string } | null> => null),
	keepHarnessMedia: vi.fn(async (_: { taskId: string; items: { src: string; version?: string }[] }): Promise<{ task: unknown; ids: (string | null)[] }> => ({ task: {}, ids: [null] })),
	resolveTaskPrRefs: vi.fn(async () => ({})),
}));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));

const fence = (html: string) => `Found:\n\n\`\`\`dev3\n${html}\n\`\`\`\n\nDone.`;
const view = (body: string, streaming = false) => (
	<I18nProvider>
		<HarnessReplyMarkdown projectId="p1" taskId="t1" body={body} streaming={streaming} />
	</I18nProvider>
);
const media = (src: string, rest = "") => `<media src="${src}" ${rest}/>`;
const A = "https://cdn.example.com/a.png?sig=SECRET-A";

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
	request.keepHarnessMedia.mockClear();
});
afterEach(() => {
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
});

describe("opening a file in the task's media viewer", () => {
	const item = (id: string) => ({ id, storedPath: `/m/${id}.png`, originalPath: id, name: id, mime: "image/png", bytes: 1, createdAt: 1 });
	const opened = () => {
		const events: CustomEvent[] = [];
		const listen = (event: Event) => void events.push(event as CustomEvent);
		window.addEventListener("dev3:openImageViewer", listen);
		return { events, stop: () => window.removeEventListener("dev3:openImageViewer", listen) };
	};

	it("opens on the clicked picture's own copy, for this chat", async () => {
		request.readHarnessImage.mockImplementation(async ({ src }) => ({ dataUrl: `data:image/png;base64,${src}`, version: `image:${src}` }));
		request.keepHarnessMedia.mockResolvedValue({ task: { sharedImages: [item("a"), item("other"), item("b")] }, ids: ["a", "b"] });
		const { events, stop } = opened();
		render(view(fence(media("a.png") + media("b.png"))));
		await screen.findAllByTestId("harness-media-open");
		await act(async () => { fireEvent.click(screen.getAllByTestId("harness-media-open")[0]); });
		stop();
		expect(request.keepHarnessMedia.mock.calls[0][0]).toMatchObject({ taskId: "t1", items: [{ src: "a.png", version: "image:a.png" }, { src: "b.png", version: "image:b.png" }] });
		const { images, index, from } = events[0].detail;
		expect(images.map((each: { id: string }) => each.id)).toEqual(["other", "a", "b"]);
		expect(images[index].id).toBe("a");
		expect(from).toEqual({ conversation: "t1", mediaIds: ["a", "b"] });
	});

	it("never asks for a web file's copy before the reader loaded and opened it", async () => {
		request.readHarnessImage.mockResolvedValue({ dataUrl: "data:image/png;base64,AA", version: "image:a.png" });
		request.keepHarnessMedia.mockResolvedValue({ task: { sharedImages: [item("a")] }, ids: ["a"] });
		render(view(fence(media("a.png") + media(A))));
		fireEvent.click(await screen.findByTestId("harness-media-open"));
		await act(async () => {});
		fireEvent.click(screen.getByTestId("harness-media-load"));
		await act(async () => {});
		expect(request.keepHarnessMedia.mock.calls.flatMap(([call]) => call.items.map((each) => each.src))).toEqual(["a.png"]);
	});
});
