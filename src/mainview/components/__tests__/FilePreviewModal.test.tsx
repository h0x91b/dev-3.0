import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import FilePreviewModal from "../FilePreviewModal";
import { I18nProvider } from "../../i18n";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";
import type { FilePreviewResult } from "../../../shared/types";
import { installFileViewerBuiltins } from "../../file-viewers/__tests__/install-builtins";

const readFilePreview = vi.fn<(params: { path: string }) => Promise<FilePreviewResult>>();
const getFileMediaUrl = vi.fn(async ({ path }: { path: string }) => ({ url: `/file/tok${path}`, path: `/file/tok${path}` }));

const mermaid = vi.hoisted(() => ({ initialize: vi.fn(), render: vi.fn() }));

vi.mock("@streamdown/mermaid", () => ({
	createMermaidPlugin: () => ({
		name: "mermaid",
		type: "diagram",
		language: "mermaid",
		getMermaid: (config?: unknown) => {
			if (config) mermaid.initialize(config);
			return mermaid;
		},
	}),
}));

// isElectrobun=false — the browser/remote case, where host-side open actions
// must not render (they would act invisibly on the host machine).
vi.mock("../../rpc", () => ({
	isElectrobun: false,
	api: {
		request: {
			get readFilePreview() {
				return readFilePreview;
			},
			get getFileMediaUrl() {
				return getFileMediaUrl;
			},
			openTerminalPath: vi.fn(),
			createFileLink: vi.fn(),
			openFileOnWindowsHost: vi.fn(async () => {}),
		},
	},
}));

const fileOpen = vi.hoisted(() => ({
	windowsHostOpenAvailable: vi.fn(async () => false),
	openFileInNewTab: vi.fn(async (_path: string) => {}),
	downloadFile: vi.fn(async (_path: string) => {}),
}));
vi.mock("../../file-open-browser", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../file-open-browser")>()),
	...fileOpen,
}));

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock("../../toast", () => ({ toast }));

const writeClipboardText = vi.hoisted(() => vi.fn(async (_text: string) => "clipboard" as const));
vi.mock("../../utils/clipboard-write", () => ({ writeClipboardText }));

import { api } from "../../rpc";

installImmediateIntersectionObserver();
// The bodies come from the fileViewers slot, as in the app.
beforeEach(installFileViewerBuiltins);

function renderModal(path = "/wt/docs/guide.md", line?: number, onClose = vi.fn()) {
	return {
		onClose,
		...render(
			<I18nProvider>
				<FilePreviewModal path={path} line={line} onClose={onClose} />
			</I18nProvider>,
		),
	};
}

function codeLine(n: number): HTMLElement {
	return screen.getByTestId("file-preview-code").querySelector<HTMLElement>(`[data-preview-line="${n}"]`)!;
}

/** The find shortcut on a non-mac test environment (`isMac()` is false here). */
async function pressFind(user: ReturnType<typeof userEvent.setup>) {
	await user.keyboard("{Control>}f{/Control}");
}

describe("FilePreviewModal", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.removeItem("dev3-file-preview-wrap");
		localStorage.removeItem("dev3-file-preview-expanded");
		mermaid.render.mockResolvedValue({
			svg: '<svg data-testid="rendered-mermaid"></svg>',
			diagramType: "flowchart-v2",
		});
	});

	it("hands the file to this browser instead: open in a new tab and download", async () => {
		readFilePreview.mockResolvedValue({ kind: "text", content: "# Hi\n", truncated: false, size: 5 });
		renderModal("/wt/docs/guide.md");
		fireEvent.click(await screen.findByText("Open in new tab"));
		expect(fileOpen.openFileInNewTab).toHaveBeenCalledWith("/wt/docs/guide.md");
		fireEvent.click(screen.getByText("Download"));
		expect(fileOpen.downloadFile).toHaveBeenCalledWith("/wt/docs/guide.md");
		expect(screen.queryByText("Open on Windows")).not.toBeInTheDocument();
	});

	it("never offers Open on Windows for a script, which Windows would run", async () => {
		fileOpen.windowsHostOpenAvailable.mockResolvedValueOnce(true);
		readFilePreview.mockResolvedValue({ kind: "text", content: "console.log(1)", truncated: false, size: 14 });
		renderModal("/wt/scripts/build.js");
		expect(await screen.findByText("Download")).toBeInTheDocument();
		await waitFor(() => expect(fileOpen.windowsHostOpenAvailable).toHaveBeenCalled());
		expect(screen.queryByText("Open on Windows")).not.toBeInTheDocument();
	});

	it("soft-wraps source lines by default and copies the file unchanged either way", async () => {
		const user = userEvent.setup();
		const longLine = `const value = "${"x".repeat(300)}";`;
		readFilePreview.mockResolvedValue({ kind: "text", content: `${longLine}\nnext`, truncated: false, size: 320 });
		renderModal("/wt/src/long.ts");
		await waitFor(() => expect(screen.getByTestId("file-preview-code")).toHaveAttribute("data-syntax", "true"));
		const lineText = () => codeLine(1).lastElementChild!;
		expect(lineText()).toHaveTextContent(longLine, { normalizeWhitespace: false });

		const wrap = screen.getByRole("button", { name: "Wrap lines" });
		expect(wrap).toHaveAttribute("aria-pressed", "true");
		expect(lineText().className).toContain("whitespace-pre-wrap");

		await user.click(wrap);
		expect(wrap).toHaveAttribute("aria-pressed", "false");
		expect(lineText().className).toMatch(/(^|\s)whitespace-pre(\s|$)/);
		expect(localStorage.getItem("dev3-file-preview-wrap")).toBe("0");

		await user.click(screen.getByText("Copy content"));
		expect(writeClipboardText).toHaveBeenCalledWith(`${longLine}\nnext`);
	});

	describe("find in file (Cmd/Ctrl+F)", () => {
		it("opens the find bar, counts matches and steps through them", async () => {
			const user = userEvent.setup();
			readFilePreview.mockResolvedValue({
				kind: "text",
				content: "alpha\nbeta\nalpha",
				truncated: false,
				size: 16,
			});
			renderModal("/wt/src/a.ts");
			await waitFor(() => expect(screen.getByText("beta")).toBeInTheDocument());
			expect(screen.queryByTestId("find-bar")).not.toBeInTheDocument();

			await pressFind(user);
			const input = await screen.findByRole("textbox", { name: "Find in file" });
			expect(input).toHaveFocus();

			await user.type(input, "alpha");
			await waitFor(() => expect(screen.getByTestId("find-bar-count")).toHaveTextContent("1/2"));

			await user.keyboard("{Enter}");
			expect(screen.getByTestId("find-bar-count")).toHaveTextContent("2/2");
			// Wraps back to the first match rather than stopping at the end.
			await user.keyboard("{Enter}");
			expect(screen.getByTestId("find-bar-count")).toHaveTextContent("1/2");

			await user.keyboard("{Shift>}{Enter}{/Shift}");
			expect(screen.getByTestId("find-bar-count")).toHaveTextContent("2/2");
		});
	});

	it("says a refused path is outside the allowed folders, not missing, and offers no open actions", async () => {
		readFilePreview.mockResolvedValue({ kind: "outside-allowed" });
		renderModal("/srv/elsewhere/notes.md");
		await waitFor(() =>
			expect(screen.getByText("This file is outside the folders dev3 can open.")).toBeInTheDocument(),
		);
		expect(screen.queryByText(/File not found/)).not.toBeInTheDocument();
		expect(screen.queryByText("Open folder")).not.toBeInTheDocument();
		expect(screen.queryByText("Open in new tab")).not.toBeInTheDocument();
		expect(screen.queryByText("Download")).not.toBeInTheDocument();
	});
});

describe("FilePreviewModal review comments", () => {
	const reviewApi = () => (api.request as unknown as Record<string, ReturnType<typeof vi.fn>>);

	beforeEach(() => {
		for (const name of ["addReviewComment", "updateReviewComment", "deleteReviewComment", "markReviewCommentsSent", "reopenReviewComment", "sendAgentMessageNow"]) {
			reviewApi()[name] = vi.fn().mockResolvedValue({ spilledPath: null });
		}
		readFilePreview.mockResolvedValue({ kind: "text", content: "one\ntwo\nthree", truncated: false, size: 13 });
	});

	function selectLines(from: HTMLElement, to: HTMLElement, text: string) {
		const range = document.createRange();
		range.setStart(from.firstChild ?? from, 0);
		range.setEnd(to.firstChild ?? to, (to.textContent ?? "").length);
		const selection = window.getSelection()!;
		selection.removeAllRanges();
		selection.addRange(range);
		selection.toString = () => text;
		range.getBoundingClientRect = () => ({ left: 40, top: 20, bottom: 50, right: 200, width: 160, height: 30, x: 40, y: 20, toJSON: () => ({}) }) as DOMRect;
	}

	it("offers a comment on a text selection and stores it with the path, line range and excerpt", async () => {
		const user = userEvent.setup();
		render(
			<I18nProvider>
				<FilePreviewModal path="/wt/src/a.ts" taskId="t1" projectId="p1" task={{ id: "t1" }} onClose={vi.fn()} />
			</I18nProvider>,
		);
		await waitFor(() => expect(screen.getByTestId("file-preview-code")).toHaveAttribute("data-syntax", "true"));
		expect(screen.queryByTestId("file-review")).not.toBeInTheDocument();

		selectLines(screen.getByText("two"), screen.getByText("three"), "two\nthree");
		const body = screen.getByText("two").closest("[data-preview-line]")!.parentElement!.parentElement as HTMLElement;
		fireEvent.mouseUp(body);
		const button = await screen.findByTestId("file-preview-comment-selection");
		await user.click(button);

		const composer = await screen.findByTestId("file-review-composer");
		expect(composer).toHaveTextContent("a.ts:2–3 · two");
		await user.type(screen.getByPlaceholderText("Leave a comment on this line..."), "Rename these");
		await user.click(screen.getByRole("button", { name: "Add comment" }));

		expect(reviewApi().addReviewComment).toHaveBeenCalledWith(expect.objectContaining({
			taskId: "t1",
			projectId: "p1",
			comment: expect.objectContaining({
				body: "Rename these",
				anchor: { kind: "file-range", path: "/wt/src/a.ts", startLine: 2, endLine: 3, excerpt: "two\nthree" },
			}),
		}));
		expect(screen.getByTestId("file-review-thread")).toHaveTextContent("Rename these");
		expect(screen.getByText("two").parentElement).toHaveAttribute("data-commented", "true");
		expect(screen.getByText("one").parentElement).not.toHaveAttribute("data-commented");
	});

	it("sends a selection comment to the agent on the send shortcut", async () => {
		const user = userEvent.setup();
		render(
			<I18nProvider>
				<FilePreviewModal path="/wt/src/a.ts" taskId="t1" projectId="p1" task={{ id: "t1" }} onClose={vi.fn()} />
			</I18nProvider>,
		);
		await waitFor(() => expect(screen.getByTestId("file-preview-code")).toHaveAttribute("data-syntax", "true"));

		selectLines(screen.getByText("two"), screen.getByText("three"), "two\nthree");
		fireEvent.mouseUp(screen.getByText("two").closest("[data-preview-line]")!.parentElement!.parentElement as HTMLElement);
		await user.click(await screen.findByTestId("file-preview-comment-selection"));
		await screen.findByTestId("file-review-composer");
		await user.type(screen.getByPlaceholderText("Leave a comment on this line..."), "Rename these");
		await user.keyboard("{Control>}{Enter}{/Control}");

		await waitFor(() => expect(reviewApi().sendAgentMessageNow).toHaveBeenCalledTimes(1));
		const { text } = reviewApi().sendAgentMessageNow.mock.calls[0][0] as { text: string };
		expect(text).toContain("<comment>Rename these</comment>");
		await waitFor(() => expect(reviewApi().markReviewCommentsSent).toHaveBeenCalledTimes(1));
	});
});

describe("FilePreviewModal audio and video", () => {
	const MB = 1024 * 1024;
	let canPlay: ReturnType<typeof vi.spyOn>;
	let pause: ReturnType<typeof vi.spyOn>;
	let load: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		vi.clearAllMocks();
		canPlay = vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("maybe");
		pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
		load = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
	});
	afterEach(() => {
		canPlay.mockRestore();
		pause.mockRestore();
		load.mockRestore();
	});

	it("stops playback and drops the stream when the preview closes", async () => {
		readFilePreview.mockResolvedValue({ kind: "media", media: "audio", mime: "audio/mpeg", size: 7 * MB });
		const { unmount } = renderModal("/cache/vodka.mp3");
		const audio = await screen.findByTestId("file-preview-audio");
		unmount();
		expect(pause).toHaveBeenCalled();
		expect(audio).not.toHaveAttribute("src");
		expect(load).toHaveBeenCalled();
	});
});
