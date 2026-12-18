import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import FilePreviewModal from "../FilePreviewModal";
import { highlightFileLines, SYNTAX_MAX_CHARS, SYNTAX_MAX_LINE_CHARS, SYNTAX_MAX_LINES } from "../file-preview-syntax";
import { I18nProvider } from "../../i18n";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";
import type { FilePreviewResult } from "../../../shared/types";
import { FIRST_FRAME_TIME } from "../../utils/video-first-frame";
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

	it("hides host-side open actions in browser mode but keeps copy actions", async () => {
		readFilePreview.mockResolvedValue({ kind: "text", content: "# Hi\n", truncated: false, size: 5 });
		renderModal();
		await waitFor(() => expect(screen.getByText("Copy content")).toBeInTheDocument());
		expect(screen.getByText("Copy path")).toBeInTheDocument();
		expect(screen.queryByText("Open folder")).not.toBeInTheDocument();
		expect(screen.queryByText("Open in default app")).not.toBeInTheDocument();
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

	it("offers Download but not a new tab for a binary the browser cannot show", async () => {
		readFilePreview.mockResolvedValue({ kind: "binary", size: 2048 });
		renderModal("/wt/build/app.bin");
		expect(await screen.findByText("Download")).toBeInTheDocument();
		expect(screen.queryByText("Open in new tab")).not.toBeInTheDocument();
	});

	it("offers Open on Windows only when the WSL host can, and confirms it", async () => {
		fileOpen.windowsHostOpenAvailable.mockResolvedValueOnce(true);
		readFilePreview.mockResolvedValue({ kind: "text", content: "<p>x</p>", truncated: false, size: 8 });
		renderModal("/wt/report/index.html");
		fireEvent.click(await screen.findByText("Open on Windows"));
		await waitFor(() => expect(api.request.openFileOnWindowsHost).toHaveBeenCalledWith({ path: "/wt/report/index.html" }));
		await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Opened on Windows", expect.anything()));
	});

	it("never offers Open on Windows for a script, which Windows would run", async () => {
		fileOpen.windowsHostOpenAvailable.mockResolvedValueOnce(true);
		readFilePreview.mockResolvedValue({ kind: "text", content: "console.log(1)", truncated: false, size: 14 });
		renderModal("/wt/scripts/build.js");
		expect(await screen.findByText("Download")).toBeInTheDocument();
		await waitFor(() => expect(fileOpen.windowsHostOpenAvailable).toHaveBeenCalled());
		expect(screen.queryByText("Open on Windows")).not.toBeInTheDocument();
	});

	it("tells the user when the browser blocked the new tab", async () => {
		const { PopupBlockedError } = await vi.importActual<typeof import("../../file-open-browser")>("../../file-open-browser");
		fileOpen.openFileInNewTab.mockRejectedValueOnce(new PopupBlockedError());
		readFilePreview.mockResolvedValue({ kind: "text", content: "x", truncated: false, size: 1 });
		renderModal("/wt/a.md");
		fireEvent.click(await screen.findByText("Open in new tab"));
		await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Your browser blocked the new tab. Allow pop-ups for this site and try again.", expect.anything()));
	});

	it("names the failure in a toast when the link cannot be made", async () => {
		fileOpen.downloadFile.mockRejectedValueOnce(new Error("File not found"));
		readFilePreview.mockResolvedValue({ kind: "text", content: "x", truncated: false, size: 1 });
		renderModal("/wt/a.txt");
		fireEvent.click(await screen.findByText("Download"));
		await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't open the file: File not found", expect.anything()));
	});

	it("shows filename and directory as separate header lines", async () => {
		readFilePreview.mockResolvedValue({ kind: "text", content: "x", truncated: false, size: 1 });
		renderModal("/wt/docs/guide.md");
		expect(screen.getByRole("heading", { name: "guide.md" })).toBeInTheDocument();
		expect(screen.getByText("/wt/docs")).toBeInTheDocument();
	});

	it("renders markdown by default with a Raw toggle", async () => {
		readFilePreview.mockResolvedValue({
			kind: "text",
			content: "# Title\nbody",
			truncated: false,
			size: 12,
		});
		renderModal("/wt/docs/guide.md");
		await waitFor(() =>
			expect(screen.getByRole("heading", { name: "Title", level: 1 })).toBeInTheDocument(),
		);
		expect(screen.getByRole("button", { name: "Raw" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Rendered" })).toHaveAttribute("aria-pressed", "true");
	});

	it("renders a .mmd file as a Mermaid diagram, with the same Raw toggle", async () => {
		const user = userEvent.setup();
		readFilePreview.mockResolvedValue({
			kind: "text",
			content: "flowchart LR\nA --> B\n",
			truncated: false,
			size: 22,
		});
		renderModal("/wt/docs/chart.mmd");

		await waitFor(() => expect(mermaid.render).toHaveBeenCalled());
		expect(mermaid.render).toHaveBeenCalledWith(
			expect.stringMatching(/^mermaid-/),
			"flowchart LR\nA --> B\n",
		);
		expect(screen.getByTestId("rendered-mermaid")).toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: "Raw" }));
		expect(screen.getByText("flowchart LR")).toBeInTheDocument();
		expect(screen.queryByTestId("rendered-mermaid")).not.toBeInTheDocument();
	});

	it("renders code with line numbers and highlights the target line", async () => {
		readFilePreview.mockResolvedValue({
			kind: "text",
			content: "one\ntwo\nthree",
			truncated: false,
			size: 13,
		});
		renderModal("/wt/src/a.ts", 2);
		await waitFor(() => expect(screen.getByText("two")).toBeInTheDocument());
		expect(screen.getByText("3")).toBeInTheDocument(); // gutter
		expect(screen.getByText("two").parentElement?.className).toContain("bg-accent/10");
		expect(screen.getByText("one").parentElement?.className).not.toContain("bg-accent/10");
		// No markdown toggle for non-markdown files.
		expect(screen.queryByRole("button", { name: "Raw" })).not.toBeInTheDocument();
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

	it("highlights source by file language without changing the text or the copy", async () => {
		const user = userEvent.setup();
		const content = 'const greeting = "<b>hi</b>"; // say hi\n/** doc\n * more */\nexport function f(a: number) { return a + 1; }';
		readFilePreview.mockResolvedValue({ kind: "text", content, truncated: false, size: content.length });
		renderModal("/wt/src/peek.ts");
		await waitFor(() => expect(screen.getByTestId("file-preview-code")).toHaveAttribute("data-syntax", "true"));

		const code = screen.getByTestId("file-preview-code");
		expect(code).toHaveAttribute("data-theme");
		expect(codeLine(1).querySelector(".hljs-keyword")).toHaveTextContent("const");
		expect(codeLine(1).querySelector(".hljs-string")).toHaveTextContent('"<b>hi</b>"');
		expect(codeLine(1).querySelector("b")).toBeNull();
		// A block comment keeps its colour on the line it continues onto.
		expect(codeLine(3).querySelector(".hljs-comment")).toHaveTextContent("* more */");
		content.split("\n").forEach((raw, i) => {
			expect(codeLine(i + 1).lastElementChild!.textContent).toBe(raw);
		});

		await user.click(screen.getByText("Copy content"));
		expect(writeClipboardText).toHaveBeenCalledWith(content);
	});

	it("skips highlighting past the size limits instead of stalling", () => {
		expect(highlightFileLines("const a = 1;", "/wt/a.ts")).not.toBeNull();
		expect(highlightFileLines(`const a = "${"x".repeat(SYNTAX_MAX_LINE_CHARS)}";`, "/wt/a.ts")).toBeNull();
		expect(highlightFileLines("x\n".repeat(SYNTAX_MAX_LINES + 1), "/wt/a.ts")).toBeNull();
		expect(highlightFileLines("a".repeat(SYNTAX_MAX_CHARS + 1), "/wt/a.ts")).toBeNull();
	});

	it("keeps an unknown file type as plain text", async () => {
		readFilePreview.mockResolvedValue({ kind: "text", content: "const x = 1;", truncated: false, size: 12 });
		renderModal("/wt/notes/data.unknownext");
		await waitFor(() => expect(screen.getByText("const x = 1;")).toBeInTheDocument());
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(screen.getByTestId("file-preview-code")).toHaveAttribute("data-syntax", "false");
		expect(screen.getByTestId("file-preview-code").querySelector("[class^=hljs]")).toBeNull();
	});

	it("highlights Markdown only in its source view", async () => {
		const user = userEvent.setup();
		readFilePreview.mockResolvedValue({ kind: "text", content: "# Title\nbody", truncated: false, size: 12 });
		renderModal("/wt/docs/guide.md");
		await waitFor(() => expect(screen.getByRole("heading", { name: "Title", level: 1 })).toBeInTheDocument());
		await user.click(screen.getByRole("button", { name: "Raw" }));
		await waitFor(() => expect(screen.getByTestId("file-preview-code")).toHaveAttribute("data-syntax", "true"));
		expect(codeLine(1).querySelector(".hljs-section")).toHaveTextContent("# Title");
	});

	it("remembers the wrap choice for the next preview", async () => {
		localStorage.setItem("dev3-file-preview-wrap", "0");
		readFilePreview.mockResolvedValue({ kind: "text", content: "one", truncated: false, size: 3 });
		renderModal("/wt/src/a.ts");
		await waitFor(() => expect(screen.getByText("one")).toBeInTheDocument());
		expect(screen.getByRole("button", { name: "Wrap lines" })).toHaveAttribute("aria-pressed", "false");
		expect(screen.getByTestId("file-preview-code")).toHaveAttribute("data-wrap", "false");
	});

	it("offers line wrapping only while markdown shows its source", async () => {
		const user = userEvent.setup();
		readFilePreview.mockResolvedValue({ kind: "text", content: "# Title\nbody", truncated: false, size: 12 });
		renderModal("/wt/docs/guide.md");
		await waitFor(() => expect(screen.getByRole("heading", { name: "Title", level: 1 })).toBeInTheDocument());
		expect(screen.queryByRole("button", { name: "Wrap lines" })).not.toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: "Raw" }));
		expect(screen.getByRole("button", { name: "Wrap lines" })).toHaveAttribute("aria-pressed", "true");
		expect(screen.getByRole("button", { name: "Rendered" })).toHaveAttribute("aria-pressed", "false");
	});

	it("hugs the content by default and keeps a notice compact", async () => {
		readFilePreview.mockResolvedValue({ kind: "text", content: "# Title\nbody", truncated: false, size: 12 });
		const { unmount } = renderModal("/wt/docs/guide.md");
		await waitFor(() => expect(screen.getByRole("heading", { name: "Title", level: 1 })).toBeInTheDocument());
		const dialog = screen.getByRole("dialog");
		expect(dialog).toHaveAttribute("data-size", "fit");
		expect(dialog.className).toContain("sm:max-h-[calc(100dvh-4rem)]");
		expect(dialog.className).not.toContain("sm:h-[calc(100dvh-4rem)]");
		expect(screen.getByRole("button", { name: "Expand" })).toHaveAttribute("aria-pressed", "false");
		unmount();

		readFilePreview.mockResolvedValue({ kind: "binary", size: 2048 });
		renderModal("/wt/bin/tool");
		await waitFor(() => expect(screen.getByText(/Binary file/)).toBeInTheDocument());
		expect(screen.getByRole("dialog")).toHaveAttribute("data-size", "notice");
		expect(screen.getByRole("dialog").className).toContain("max-w-xl");
		expect(screen.queryByTestId("file-preview-expand")).not.toBeInTheDocument();
	});

	it("expands to the screen on request and restores again", async () => {
		const user = userEvent.setup();
		readFilePreview.mockResolvedValue({ kind: "text", content: "# Title\nbody", truncated: false, size: 12 });
		renderModal("/wt/docs/guide.md");
		await waitFor(() => expect(screen.getByRole("heading", { name: "Title", level: 1 })).toBeInTheDocument());

		await user.click(screen.getByRole("button", { name: "Expand" }));
		const dialog = screen.getByRole("dialog");
		expect(dialog).toHaveAttribute("data-size", "expanded");
		expect(dialog.className).toContain("sm:w-[calc(100vw-4rem)]");
		expect(dialog.className).toContain("sm:h-[calc(100dvh-4rem)]");
		expect(localStorage.getItem("dev3-file-preview-expanded")).toBe("1");

		await user.click(screen.getByRole("button", { name: "Restore size" }));
		expect(dialog).toHaveAttribute("data-size", "fit");
		expect(localStorage.getItem("dev3-file-preview-expanded")).toBe("0");
	});

	it("remembers the expanded choice for the next preview", async () => {
		localStorage.setItem("dev3-file-preview-expanded", "1");
		readFilePreview.mockResolvedValue({ kind: "text", content: "one", truncated: false, size: 3 });
		renderModal("/wt/src/a.ts");
		await waitFor(() => expect(screen.getByText("one")).toBeInTheDocument());
		expect(screen.getByRole("dialog")).toHaveAttribute("data-size", "expanded");
		expect(screen.getByRole("button", { name: "Restore size" })).toHaveAttribute("aria-pressed", "true");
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

		it("finds text inside rendered markdown, not only the raw source", async () => {
			const user = userEvent.setup();
			readFilePreview.mockResolvedValue({
				kind: "text",
				content: "# Title\n\nsome **needle** in prose",
				truncated: false,
				size: 30,
			});
			renderModal("/wt/docs/guide.md");
			await waitFor(() =>
				expect(screen.getByRole("heading", { name: "Title", level: 1 })).toBeInTheDocument(),
			);

			await pressFind(user);
			await user.type(await screen.findByRole("textbox", { name: "Find in file" }), "needle");
			await waitFor(() => expect(screen.getByTestId("find-bar-count")).toHaveTextContent("1/1"));
		});

		it("reports zero matches instead of hiding the counter", async () => {
			const user = userEvent.setup();
			readFilePreview.mockResolvedValue({ kind: "text", content: "alpha", truncated: false, size: 5 });
			renderModal("/wt/src/a.ts");
			await waitFor(() => expect(screen.getByText("alpha")).toBeInTheDocument());

			await pressFind(user);
			await user.type(await screen.findByRole("textbox", { name: "Find in file" }), "zzz");
			await waitFor(() => expect(screen.getByTestId("find-bar-count")).toHaveTextContent("0/0"));
		});

		it("closes the find bar on Escape and the modal only on the next one", async () => {
			const user = userEvent.setup();
			const onClose = vi.fn();
			readFilePreview.mockResolvedValue({ kind: "text", content: "alpha", truncated: false, size: 5 });
			renderModal("/wt/src/a.ts", undefined, onClose);
			await waitFor(() => expect(screen.getByText("alpha")).toBeInTheDocument());

			await pressFind(user);
			await screen.findByTestId("find-bar");
			await user.keyboard("{Escape}");
			expect(screen.queryByTestId("find-bar")).not.toBeInTheDocument();
			expect(onClose).not.toHaveBeenCalled();

			await user.keyboard("{Escape}");
			expect(onClose).toHaveBeenCalledTimes(1);
		});

		it("closes the find bar from its own close button", async () => {
			const user = userEvent.setup();
			readFilePreview.mockResolvedValue({ kind: "text", content: "alpha", truncated: false, size: 5 });
			renderModal("/wt/src/a.ts");
			await waitFor(() => expect(screen.getByText("alpha")).toBeInTheDocument());

			await pressFind(user);
			await user.click(await screen.findByTestId("find-bar-close"));
			expect(screen.queryByTestId("find-bar")).not.toBeInTheDocument();
		});

		// The board's own ⌘F handlers listen on the window and would otherwise steal
		// the key behind the modal — that was the whole reported bug.
		it("keeps the shortcut from reaching window-level find handlers", async () => {
			const user = userEvent.setup();
			const seenCodes: string[] = [];
			const boardFind = (event: KeyboardEvent) => seenCodes.push(event.code);
			window.addEventListener("keydown", boardFind);
			try {
				readFilePreview.mockResolvedValue({ kind: "text", content: "alpha", truncated: false, size: 5 });
				renderModal("/wt/src/a.ts");
				await waitFor(() => expect(screen.getByText("alpha")).toBeInTheDocument());

				await pressFind(user);
				await screen.findByTestId("find-bar");
				// The bare Control keydown still passes through; the ⌘/Ctrl+F one must not.
				expect(seenCodes).not.toContain("KeyF");
			} finally {
				window.removeEventListener("keydown", boardFind);
			}
		});
	});

	it("shows the not-found state without any open actions", async () => {
		readFilePreview.mockResolvedValue({ kind: "not-found" });
		renderModal("/nope/missing.txt");
		await waitFor(() =>
			expect(screen.getByText(/File not found/)).toBeInTheDocument(),
		);
		expect(screen.queryByText("Copy content")).not.toBeInTheDocument();
		expect(screen.queryByText("Open folder")).not.toBeInTheDocument();
		expect(screen.queryByText("Open in new tab")).not.toBeInTheDocument();
		expect(screen.queryByText("Download")).not.toBeInTheDocument();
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

	// Held behind the agent's open prompt: the host's toast says it waits, so no "sent" toast.
	it("claims no success for a comment held behind the agent's prompt", async () => {
		const user = userEvent.setup();
		reviewApi().sendAgentMessageNow.mockResolvedValue({ spilledPath: null, status: "held", reason: "behind-prompt" });
		toast.success.mockClear();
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

		await waitFor(() => expect(reviewApi().markReviewCommentsSent).toHaveBeenCalledTimes(1));
		expect(toast.success).not.toHaveBeenCalled();
	});

	it("shows no selection button without a project", async () => {
		render(<I18nProvider><FilePreviewModal path="/wt/src/a.ts" taskId="t1" onClose={vi.fn()} /></I18nProvider>);
		await waitFor(() => expect(screen.getByText("two")).toBeInTheDocument());
		selectLines(screen.getByText("two"), screen.getByText("two"), "two");
		fireEvent.mouseUp(screen.getByText("two"));
		expect(screen.queryByTestId("file-preview-comment-selection")).not.toBeInTheDocument();
	});
});

describe("FilePreviewModal image review", () => {
	it("lets a click on a previewed image become a region comment anchored by the file path", async () => {
		const reviewApi = api.request as unknown as Record<string, ReturnType<typeof vi.fn>>;
		for (const name of ["addReviewComment", "markReviewCommentsSent", "sendAgentMessageNow"]) reviewApi[name] = vi.fn().mockResolvedValue({ spilledPath: null });
		readFilePreview.mockResolvedValue({ kind: "image", dataUrl: "data:image/png;base64,AAAA", size: 10 } as FilePreviewResult);
		const user = userEvent.setup();
		render(
			<I18nProvider>
				<FilePreviewModal path="/wt/shots/after.png" taskId="t1" projectId="p1" task={{ id: "t1" }} onClose={vi.fn()} />
			</I18nProvider>,
		);
		const img = await screen.findByAltText("after.png");
		Object.defineProperty(img, "clientWidth", { value: 400, configurable: true });
		Object.defineProperty(img, "clientHeight", { value: 200, configurable: true });
		fireEvent.load(img);
		await user.click(screen.getByTestId("file-preview-comment-mode"));
		const overlay = await screen.findByTestId("file-image-review-overlay");
		overlay.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 200, right: 400, bottom: 200, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
		fireEvent.pointerDown(overlay, { button: 0, clientX: 200, clientY: 100, pointerId: 1 });
		fireEvent.pointerUp(overlay, { clientX: 200, clientY: 100, pointerId: 1 });
		expect(await screen.findByTestId("file-review-composer")).toHaveTextContent("after.png · x 47%–53%, y 47%–53%");
		await user.type(screen.getByPlaceholderText("Leave a comment on this line..."), "Cut off here");
		await user.click(screen.getByRole("button", { name: "Add comment" }));
		expect(reviewApi.addReviewComment).toHaveBeenCalledWith(expect.objectContaining({
			comment: expect.objectContaining({
				anchor: expect.objectContaining({ kind: "image-region", imageId: "/wt/shots/after.png", path: "/wt/shots/after.png", name: "after.png" }),
			}),
		}));
		expect(screen.getByTestId("file-image-review-region")).toBeInTheDocument();
	});

	it("leaves a previewed image alone until comment mode is on", async () => {
		readFilePreview.mockResolvedValue({ kind: "image", dataUrl: "data:image/png;base64,AAAA", size: 10 } as FilePreviewResult);
		render(
			<I18nProvider>
				<FilePreviewModal path="/wt/shots/after.png" taskId="t1" projectId="p1" task={{ id: "t1" }} onClose={vi.fn()} />
			</I18nProvider>,
		);
		const img = await screen.findByAltText("after.png");
		fireEvent.load(img);
		expect(screen.queryByTestId("file-image-review-overlay")).not.toBeInTheDocument();
		expect(screen.queryByTestId("file-review")).not.toBeInTheDocument();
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

	it("plays a 7 MB MP3 from a stream link with native controls instead of calling it too large", async () => {
		readFilePreview.mockResolvedValue({ kind: "media", media: "audio", mime: "audio/mpeg", size: 7 * MB });
		renderModal("/cache/vodka.mp3");
		const audio = await screen.findByTestId("file-preview-audio");
		expect(getFileMediaUrl).toHaveBeenCalledWith({ path: "/cache/vodka.mp3" });
		expect(audio.tagName).toBe("AUDIO");
		expect(audio).toHaveAttribute("src", "/file/tok/cache/vodka.mp3");
		expect(audio).toHaveAttribute("controls");
		expect(audio).toHaveAttribute("preload", "metadata");
		expect(audio).not.toHaveAttribute("autoplay");
		expect(audio).toHaveAttribute("aria-label", "vodka.mp3");
		expect(canPlay).toHaveBeenCalledWith("audio/mpeg");
		expect(screen.queryByText(/too large/)).not.toBeInTheDocument();
		expect(screen.getByText("MP3 · 7 MB")).toBeInTheDocument();
		// The fallbacks stay: the remote footer still hands the file to the browser.
		expect(screen.getByText("Open in new tab")).toBeInTheDocument();
		expect(screen.getByText("Download")).toBeInTheDocument();
		expect(screen.getByRole("dialog")).toHaveAttribute("data-size", "notice");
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

	it("releases the old file when the preview switches to another one", async () => {
		readFilePreview.mockImplementation(async ({ path }) => ({ kind: "media", media: path.endsWith(".mp4") ? "video" : "audio", mime: path.endsWith(".mp4") ? "video/mp4" : "audio/mpeg", size: MB }));
		const view = renderModal("/cache/vodka.mp3");
		const audio = await screen.findByTestId("file-preview-audio");
		view.rerender(
			<I18nProvider>
				<FilePreviewModal path="/cache/clip.mp4" onClose={view.onClose} />
			</I18nProvider>,
		);
		const video = await screen.findByTestId("file-preview-video");
		expect(audio).not.toHaveAttribute("src");
		expect(pause).toHaveBeenCalled();
		expect(video).toHaveAttribute("src", "/file/tok/cache/clip.mp4");
		expect(getFileMediaUrl).toHaveBeenLastCalledWith({ path: "/cache/clip.mp4" });
	});

	it("plays video inline in the content-sized dialog, expandable, and says when only the sound can play", async () => {
		readFilePreview.mockResolvedValue({ kind: "media", media: "video", mime: "video/mp4", size: 120 * MB });
		renderModal("/cache/clip.mp4");
		const video = await screen.findByTestId("file-preview-video");
		expect(video).toHaveAttribute("controls");
		expect(video).toHaveAttribute("playsinline");
		expect(video).not.toHaveAttribute("autoplay");
		expect(screen.getByRole("dialog")).toHaveAttribute("data-size", "fit");
		expect(screen.getByTestId("file-preview-expand")).toBeInTheDocument();
		Object.defineProperty(video, "videoWidth", { value: 0, configurable: true });
		fireEvent.loadedMetadata(video);
		expect(screen.getByText(/No playable video track/)).toBeInTheDocument();
	});

	it("seeks a paused video off zero on metadata so WebKit paints its first frame", async () => {
		readFilePreview.mockResolvedValue({ kind: "media", media: "video", mime: "video/mp4", size: 3 * MB });
		renderModal("/cache/clip.mp4");
		const video = (await screen.findByTestId("file-preview-video")) as HTMLVideoElement;
		let time = 0;
		Object.defineProperty(video, "videoWidth", { value: 1280, configurable: true });
		Object.defineProperty(video, "currentTime", { configurable: true, get: () => time, set: (v: number) => { time = v; } });
		fireEvent.loadedMetadata(video);
		expect(video.currentTime).toBe(FIRST_FRAME_TIME);
	});

	it("does not promise a codec the engine refuses — no stream, the external-open fallbacks stay", async () => {
		canPlay.mockReturnValue("");
		readFilePreview.mockResolvedValue({ kind: "media", media: "video", mime: "video/quicktime", size: 40 * MB });
		// Every DOM state the message is part of, so a browser could never paint it in a screen-wide dialog.
		const sizesWithMessage = new Set<string | null>();
		const observer = new MutationObserver(() => {
			if (screen.queryByTestId("file-preview-media-error")) sizesWithMessage.add(screen.getByRole("dialog").getAttribute("data-size"));
		});
		observer.observe(document.body, { subtree: true, childList: true, attributes: true });
		renderModal("/cache/take.mov");
		expect(await screen.findByText("This app can't play MOV files. Open it in another app instead.")).toBeInTheDocument();
		await waitFor(() => expect(sizesWithMessage.size).toBeGreaterThan(0));
		observer.disconnect();
		expect([...sizesWithMessage]).toEqual(["notice"]);
		expect(getFileMediaUrl).not.toHaveBeenCalled();
		expect(screen.queryByTestId("file-preview-video")).not.toBeInTheDocument();
		// One line of text is a notice, not a stage: no screen-wide dialog, no Expand.
		expect(screen.getByRole("dialog")).toHaveAttribute("data-size", "notice");
		expect(screen.queryByTestId("file-preview-expand")).not.toBeInTheDocument();
		expect(screen.getByText("Download")).toBeInTheDocument();
	});

	it("mints one fresh link when the stream fails, resuming where it was, and gives up after that", async () => {
		readFilePreview.mockResolvedValue({ kind: "media", media: "video", mime: "video/mp4", size: 3 * MB });
		renderModal("/cache/clip.mp4");
		const first = (await screen.findByTestId("file-preview-video")) as HTMLVideoElement;
		Object.defineProperty(first, "currentTime", { configurable: true, get: () => 7.5, set: () => {} });
		getFileMediaUrl.mockResolvedValueOnce({ url: "/file/fresh/clip.mp4", path: "/file/fresh/clip.mp4" });
		fireEvent.error(first);
		await waitFor(() => expect(screen.getByTestId("file-preview-video")).toHaveAttribute("src", "/file/fresh/clip.mp4"));
		const second = screen.getByTestId("file-preview-video") as HTMLVideoElement;
		let time = 0;
		Object.defineProperty(second, "currentTime", { configurable: true, get: () => time, set: (v: number) => { time = v; } });
		Object.defineProperty(second, "videoWidth", { value: 1280, configurable: true });
		fireEvent.loadedMetadata(second);
		expect(second.currentTime).toBe(7.5);
		fireEvent.error(second);
		expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't play this file");
	});

	it("does not re-mint for a file the engine failed to decode", async () => {
		readFilePreview.mockResolvedValue({ kind: "media", media: "video", mime: "video/mp4", size: 3 * MB });
		renderModal("/cache/garbled.mp4");
		const video = await screen.findByTestId("file-preview-video");
		getFileMediaUrl.mockClear();
		Object.defineProperty(video, "error", { configurable: true, get: () => ({ code: 3 }) });
		fireEvent.error(video);
		expect(screen.getByRole("alert")).toHaveTextContent("Couldn't play this file");
		expect(getFileMediaUrl).not.toHaveBeenCalled();
	});

	it("reports a damaged file or a refused stream instead of a silent player", async () => {
		readFilePreview.mockResolvedValue({ kind: "media", media: "audio", mime: "audio/mpeg", size: MB });
		const { unmount } = renderModal("/cache/broken.mp3");
		fireEvent.error(await screen.findByTestId("file-preview-audio"));
		// The host hands back the same link, so it is the file, not an evicted link: no retry.
		expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't play this file");
		unmount();

		getFileMediaUrl.mockRejectedValueOnce(new Error("Path is outside the allowed directories"));
		renderModal("/cache/elsewhere.mp3");
		expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't stream this file: Path is outside the allowed directories");
	});
});
