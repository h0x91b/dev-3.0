import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { startAutoClock } from "../../../../test-auto-clock";
import userEvent from "@testing-library/user-event";
import type { SharedArtifact } from "../../../shared/types";
import { I18nProvider } from "../../i18n";
import TaskArtifactViewer from "../TaskArtifactViewer";
import { _resetArtifactThemePrefs } from "../../artifact-theme-prefs";
import { useEscapeKey } from "../../hooks/useEscapeKey";

vi.mock("../../rpc", () => ({
	api: { request: { readArtifactContent: vi.fn(), readArtifactDownload: vi.fn(), openArtifactInBrowser: vi.fn(), createArtifactLink: vi.fn(), sendArtifactMessageToAgent: vi.fn() } },
}));

// Pin the platform so the ⌘F assertions don't depend on the host running them.
const platform = vi.hoisted(() => ({ remote: false }));
vi.mock("../../utils/platform", () => ({ isMac: () => true, isRemote: () => platform.remote }));

// No toast host is mounted in these tests — assert on the service instead.
vi.mock("../../toast", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
import { api } from "../../rpc";
const mockedApi = vi.mocked(api, true);
import { toast } from "../../toast";

function artifact(id: string, withAssets = false): SharedArtifact {
	return {
		id,
		kind: "html",
		title: `Artifact ${id}`,
		name: `${id}.html`,
		storedPath: `/wt/shared-artifacts/${id}/${id}.html`,
		originalPath: `/tmp/${id}.html`,
		bytes: 10,
		createdAt: 1,
		assets: withAssets
			? [{ name: "chart.png", storedPath: `/wt/shared-artifacts/${id}/chart.png`, originalPath: "/tmp/chart.png", mime: "image/png", bytes: 3 }]
			: [],
	};
}

beforeEach(() => {
	localStorage.removeItem("dev3-artifact-theme");
	_resetArtifactThemePrefs();
	vi.mocked(mockedApi.request.readArtifactContent).mockResolvedValue({
		html: '<!doctype html><html><head></head><body><img src="chart.png"></body></html>',
		assets: [{ name: "chart.png", mime: "image/png", dataUrl: "data:image/png;base64,AAA" }],
		downloadKind: "zip",
	});
	platform.remote = false;
	vi.mocked(mockedApi.request.openArtifactInBrowser).mockResolvedValue(undefined);
	vi.mocked(mockedApi.request.readArtifactDownload).mockResolvedValue({
		fileName: "b.zip",
		mime: "application/zip",
		base64: "UEsDBA==",
	});
});

function versioned(): SharedArtifact {
	return {
		...artifact("v"),
		groupKey: "title:report",
		version: 9,
		name: "newest.html",
		storedPath: "/wt/shared-artifacts/newest/newest.html",
		createdAt: 3_000,
		previousVersions: [
			{ version: 7, name: "seven.html", storedPath: "/wt/shared-artifacts/seven/seven.html", originalPath: "/tmp/seven.html", bytes: 7, createdAt: 1_000, assets: [] },
			{ version: 8, name: "eight.html", storedPath: "/wt/shared-artifacts/eight/eight.html", originalPath: "/tmp/eight.html", bytes: 8, createdAt: 2_000, assets: [] },
		],
	};
}

describe("TaskArtifactViewer versions", () => {
	it("lands on the newest version and switches to an older one", async () => {
		render(<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[versioned()]} initialIndex={0} onClose={vi.fn()} /></I18nProvider>);
		const picker = screen.getByTestId("artifact-version-picker");
		expect(picker).toHaveTextContent("v9");
		await waitFor(() => expect(mockedApi.request.readArtifactContent).toHaveBeenCalledWith({
			artifact: expect.objectContaining({ storedPath: "/wt/shared-artifacts/newest/newest.html" }),
		}));

		await userEvent.click(picker);
		const options = screen.getAllByTestId("artifact-version-option");
		// Newest first, and the dropped versions are stated rather than hidden.
		expect(options.map((option) => option.textContent?.slice(0, 2))).toEqual(["v9", "v8", "v7"]);
		expect(screen.getByTestId("artifact-versions-dropped")).toHaveTextContent("6");

		await userEvent.click(options[2]);
		expect(screen.getByTestId("artifact-version-picker")).toHaveTextContent("v7");
		// The older version is loaded through the same path, with ITS stored file.
		await waitFor(() => expect(mockedApi.request.readArtifactContent).toHaveBeenCalledWith({
			artifact: expect.objectContaining({ storedPath: "/wt/shared-artifacts/seven/seven.html", previousVersions: undefined }),
		}));
	});

	it("closes the version list on a click anywhere outside it", async () => {
		render(<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[versioned()]} initialIndex={0} onClose={vi.fn()} /></I18nProvider>);
		await userEvent.click(screen.getByTestId("artifact-version-picker"));
		expect(screen.getByTestId("artifact-version-list")).toBeInTheDocument();

		// The scrim is what catches it: a click landing on the sandboxed iframe never
		// reaches this document, so a window listener would leave the list open.
		await userEvent.click(screen.getByTestId("artifact-version-scrim"));
		expect(screen.queryByTestId("artifact-version-list")).not.toBeInTheDocument();
	});

	it("hides the picker for an artifact published once", () => {
		render(<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[artifact("a")]} initialIndex={0} onClose={vi.fn()} /></I18nProvider>);
		expect(screen.queryByTestId("artifact-version-picker")).not.toBeInTheDocument();
	});

	it("moving to another artifact lands on ITS newest version", async () => {
		render(<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[versioned(), artifact("plain")]} initialIndex={0} onClose={vi.fn()} /></I18nProvider>);
		await userEvent.click(screen.getByTestId("artifact-version-picker"));
		await userEvent.click(screen.getAllByTestId("artifact-version-option")[2]);
		expect(screen.getByTestId("artifact-version-picker")).toHaveTextContent("v7");

		await userEvent.click(screen.getByLabelText("Next artifact"));
		expect(screen.queryByTestId("artifact-version-picker")).not.toBeInTheDocument();
		await userEvent.click(screen.getByLabelText("Previous artifact"));
		expect(screen.getByTestId("artifact-version-picker")).toHaveTextContent("v9");
	});
});

describe("TaskArtifactViewer", () => {
	it("loads the latest artifact into a sandboxed iframe", async () => {
		render(<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[artifact("a"), artifact("b", true)]} initialIndex={1} onClose={vi.fn()} /></I18nProvider>);
		expect(screen.getByText("Artifact b")).toBeInTheDocument();
		const frame = await screen.findByTitle("Artifact b");
		expect(frame).toHaveAttribute("sandbox", "allow-scripts allow-popups");
		await waitFor(() => expect(frame.getAttribute("srcdoc")).toContain("data:image/png;base64,AAA"));
	});

	it("opens the latest artifact when the list updates while the viewer is open", async () => {
		const { rerender } = render(
			<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[artifact("a"), artifact("b")]} initialIndex={1} onClose={vi.fn()} /></I18nProvider>,
		);

		rerender(
			<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[artifact("a"), artifact("b"), artifact("c")]} initialIndex={2} onClose={vi.fn()} /></I18nProvider>,
		);

		expect(screen.getByText("Artifact c")).toBeInTheDocument();
		expect(screen.getByText("3 / 3")).toBeInTheDocument();
		const frame = await screen.findByTitle("Artifact c");
		expect(frame).toBeInTheDocument();
	});

	it("follows a republish that reorders a list of the same length", async () => {
		const { rerender } = render(
			<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[artifact("a"), artifact("b"), artifact("c")]} initialIndex={2} onClose={vi.fn()} /></I18nProvider>,
		);
		await userEvent.click(screen.getByLabelText("Previous artifact"));
		expect(screen.getByText("Artifact b")).toBeInTheDocument();

		// Re-publishing "a" moves its row to the end; the length never changes, so the
		// viewer has to key on the list itself to land on what was just published.
		rerender(
			<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[artifact("b"), artifact("c"), artifact("a")]} initialIndex={2} onClose={vi.fn()} /></I18nProvider>,
		);

		expect(screen.getByText("Artifact a")).toBeInTheDocument();
		expect(screen.getByText("3 / 3")).toBeInTheDocument();
	});

	it("toggles fullscreen and closes", async () => {
		const onClose = vi.fn();
		render(<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[artifact("a")]} initialIndex={0} onClose={onClose} /></I18nProvider>);
		await userEvent.click(screen.getByTestId("artifact-viewer-fullscreen"));
		expect(screen.getByTestId("artifact-viewer")).toHaveAttribute("data-fullscreen", "true");
		await userEvent.click(screen.getByTestId("artifact-viewer-close"));
		expect(onClose).toHaveBeenCalledOnce();
	});

	async function withHostTheme(hostTheme: "light" | "dark", body: () => Promise<void>) {
		const previousTheme = document.documentElement.dataset.theme;
		document.documentElement.dataset.theme = hostTheme;
		try {
			await body();
		} finally {
			if (previousTheme) document.documentElement.dataset.theme = previousTheme;
			else delete document.documentElement.dataset.theme;
		}
	}

	function lastThemeSent(postMessage: { mock: { calls: unknown[][] } }) {
		const sent = postMessage.mock.calls.map(([message]) => message as { type?: string; theme?: string }).filter((message) => message.type === "dev3-artifact-theme");
		return sent[sent.length - 1]?.theme;
	}

	async function openViewer() {
		const view = render(<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[artifact("a")]} initialIndex={0} onClose={vi.fn()} /></I18nProvider>);
		const frame = await screen.findByTitle("Artifact a") as HTMLIFrameElement;
		const postMessage = vi.spyOn(frame.contentWindow!, "postMessage");
		fireEvent.load(frame);
		return { view, frame, postMessage, theme: screen.getByTestId("artifact-viewer-theme") };
	}

	it.each(["light", "dark"] as const)("opens light with no saved choice under dev3 %s, without saving one", async (hostTheme) => {
		await withHostTheme(hostTheme, async () => {
			const { frame, postMessage, theme } = await openViewer();
			expect(theme).toHaveAccessibleName("Artifact theme: Light");
			expect(frame.getAttribute("srcdoc")).toMatch(/<html[^>]*data-theme="light"/);
			await waitFor(() => expect(postMessage).toHaveBeenCalledWith({ type: "dev3-artifact-theme", theme: "light" }, "*"));
			expect(localStorage.getItem("dev3-artifact-theme")).toBeNull();
		});
	});

	it.each(["light", "dark"] as const)("cycles all three modes under dev3 %s and saves each pick", async (hostTheme) => {
		await withHostTheme(hostTheme, async () => {
			const { postMessage, theme } = await openViewer();
			const order = hostTheme === "light" ? ["dark", "follow", "light"] : ["follow", "dark", "light"];
			const names = { light: "Light", dark: "Dark", follow: "Follow dev3" } as const;
			for (const mode of order as Array<keyof typeof names>) {
				await userEvent.click(theme);
				expect(theme).toHaveAccessibleName(`Artifact theme: ${names[mode]}`);
				expect(localStorage.getItem("dev3-artifact-theme")).toBe(mode);
				const sent = mode === "follow" ? hostTheme : mode;
				await waitFor(() => expect(lastThemeSent(postMessage)).toBe(sent));
			}
		});
	});

	it("keeps the pick across a reopen and a restart, never resetting it to light", async () => {
		await withHostTheme("light", async () => {
			const first = await openViewer();
			await userEvent.click(first.theme);
			expect(first.theme).toHaveAccessibleName("Artifact theme: Dark");
			first.view.unmount();

			const reopened = await openViewer();
			expect(reopened.theme).toHaveAccessibleName("Artifact theme: Dark");
			reopened.view.unmount();

			_resetArtifactThemePrefs();
			const restarted = await openViewer();
			expect(restarted.theme).toHaveAccessibleName("Artifact theme: Dark");
			expect(restarted.frame.getAttribute("srcdoc")).toMatch(/<html[^>]*data-theme="dark"/);
			await waitFor(() => expect(restarted.postMessage).toHaveBeenCalledWith({ type: "dev3-artifact-theme", theme: "dark" }, "*"));
			expect(localStorage.getItem("dev3-artifact-theme")).toBe("dark");
		});
	});

	it("ignores a corrupt saved value without overwriting it", async () => {
		localStorage.setItem("dev3-artifact-theme", "sepia");
		_resetArtifactThemePrefs();
		const { theme } = await openViewer();
		expect(theme).toHaveAccessibleName("Artifact theme: Light");
		expect(localStorage.getItem("dev3-artifact-theme")).toBe("sepia");
	});

	it("a saved Follow dev3 tracks the app theme as it changes", async () => {
		localStorage.setItem("dev3-artifact-theme", "follow");
		_resetArtifactThemePrefs();
		await withHostTheme("dark", async () => {
			const { frame, postMessage, theme } = await openViewer();
			expect(theme).toHaveAccessibleName("Artifact theme: Follow dev3");
			expect(frame.getAttribute("srcdoc")).toMatch(/<html[^>]*data-theme="dark"/);
			await waitFor(() => expect(lastThemeSent(postMessage)).toBe("dark"));
			document.documentElement.dataset.theme = "light";
			await waitFor(() => expect(lastThemeSent(postMessage)).toBe("light"));
			document.documentElement.dataset.theme = "dark";
			await waitFor(() => expect(lastThemeSent(postMessage)).toBe("dark"));
			expect(localStorage.getItem("dev3-artifact-theme")).toBe("follow");
		});
	});

	// The lightbox is modal, so it owns Escape wherever focus sits — including on
	// the terminal behind the scrim, which the user cannot reach anyway.
	it("owns Escape while open, whatever holds focus", async () => {
		const onClose = vi.fn();
		render(<I18nProvider><button type="button">Terminal</button><TaskArtifactViewer taskId="t1" artifacts={[artifact("a")]} initialIndex={0} onClose={onClose} /></I18nProvider>);
		await waitFor(() => expect(screen.getByTestId("artifact-viewer")).toBeInTheDocument());
		screen.getByRole("button", { name: "Terminal" }).focus();
		fireEvent.keyDown(window, { key: "Escape" });
		expect(onClose).toHaveBeenCalledOnce();
	});

	it("closes when the scrim behind the card is clicked, but not the card itself", async () => {
		const onClose = vi.fn();
		render(<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[artifact("a")]} initialIndex={0} onClose={onClose} /></I18nProvider>);
		const card = await screen.findByTestId("artifact-viewer");
		await userEvent.click(card);
		expect(onClose).not.toHaveBeenCalled();
		await userEvent.click(card.parentElement as HTMLElement);
		expect(onClose).toHaveBeenCalledOnce();
	});

	it("saves an artifact image to Downloads when the sandboxed iframe requests it", async () => {
		const dataUrl = "data:image/png;base64,iVBORw0KGgo=";
		vi.mocked(mockedApi.request.readArtifactContent).mockResolvedValueOnce({
			html: '<img src="charts/chart.png">',
			assets: [{ name: "charts/chart.png", mime: "image/png", dataUrl }],
			downloadKind: "html",
		});
		const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:img");
		const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
		let savedName = "";
		const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
			savedName = this.download;
		});

		render(<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[artifact("a")]} initialIndex={0} onClose={vi.fn()} /></I18nProvider>);
		const frame = await screen.findByTitle("Artifact a") as HTMLIFrameElement;
		await waitFor(() => expect(frame.getAttribute("srcdoc")).toContain(dataUrl));

		const foreign = new MessageEvent("message", { data: { type: "dev3-artifact-save-image", src: dataUrl, alt: "" } });
		window.dispatchEvent(foreign);
		expect(click).not.toHaveBeenCalled();

		const event = new MessageEvent("message", { data: { type: "dev3-artifact-save-image", src: dataUrl, alt: "" } });
		Object.defineProperty(event, "source", { value: frame.contentWindow });
		window.dispatchEvent(event);

		await waitFor(() => expect(click).toHaveBeenCalled());
		expect(createObjectURL).toHaveBeenCalled();
		expect(savedName).toBe("chart.png");

		createObjectURL.mockRestore();
		revokeObjectURL.mockRestore();
		click.mockRestore();
	});

	async function openFind(artifactList = [artifact("a")]) {
		render(<I18nProvider><button type="button">Terminal</button><TaskArtifactViewer taskId="t1" artifacts={artifactList} initialIndex={0} onClose={vi.fn()} /></I18nProvider>);
		const frame = await screen.findByTitle(`Artifact ${artifactList[0].id}`) as HTMLIFrameElement;
		const postMessage = vi.spyOn(frame.contentWindow!, "postMessage");
		return { frame, postMessage };
	}

	/** Fake a reply from the sandboxed document for the newest query token. */
	function replyFromFrame(frame: HTMLIFrameElement, token: number, matches: number, index: number) {
		const event = new MessageEvent("message", { data: { type: "dev3-artifact-find-result", token, matches, index } });
		Object.defineProperty(event, "source", { value: frame.contentWindow });
		window.dispatchEvent(event);
	}

	it("opens find on ⌘F while the lightbox is open, and searches the sandboxed document", async () => {
		startAutoClock();
		const { frame, postMessage } = await openFind();

		screen.getByRole("button", { name: "Terminal" }).focus();
		fireEvent.keyDown(window, { code: "KeyF", metaKey: true });
		expect(screen.getByTestId("find-bar")).toBeInTheDocument();

		// A pause between keys: without the debounce each key would search by itself.
		await userEvent.type(screen.getByPlaceholderText("Find in artifact"), "revenue", { delay: 0 });
		await waitFor(() => expect(postMessage).toHaveBeenCalledWith(
			expect.objectContaining({ type: "dev3-artifact-find", query: "revenue" }),
			"*",
		));

		replyFromFrame(frame, 1, 3, 0);
		await waitFor(() => expect(screen.getByTestId("find-bar-count")).toHaveTextContent("1/3"));

		await userEvent.click(screen.getByRole("button", { name: /next match/i }));
		expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "dev3-artifact-find-step", delta: 1 }), "*");
	});

	// Regression: the magnifier shipped as an EMPTY button once — the Nerd Font glyph
	// was lost in editing, so the control rendered as a blank box.
	it("renders an actual magnifier glyph on the header toggle and in the bar", async () => {
		render(<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[artifact("a")]} initialIndex={0} onClose={vi.fn()} /></I18nProvider>);
		await screen.findByTitle("Artifact a");
		const toggle = screen.getByTestId("artifact-viewer-search");
		expect(toggle).toHaveTextContent("\uf002");
		await userEvent.click(toggle);
		expect(screen.getByTestId("find-bar")).toHaveTextContent("\uf002");
	});

	it("opens find when the artifact relays its own ⌘F, and the header magnifier toggles it", async () => {
		const { frame } = await openFind();

		const relay = new MessageEvent("message", { data: { type: "dev3-artifact-find-open" } });
		Object.defineProperty(relay, "source", { value: frame.contentWindow });
		window.dispatchEvent(relay);
		await waitFor(() => expect(screen.getByTestId("find-bar")).toBeInTheDocument());

		await userEvent.click(screen.getByTestId("artifact-viewer-search"));
		expect(screen.queryByTestId("find-bar")).not.toBeInTheDocument();
		await userEvent.click(screen.getByTestId("artifact-viewer-search"));
		expect(screen.getByTestId("find-bar")).toBeInTheDocument();
	});

	it("keeps Escape and the arrow keys off artifact history while find is open", async () => {
		const onClose = vi.fn();
		render(<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[artifact("a"), artifact("b")]} initialIndex={0} onClose={onClose} /></I18nProvider>);
		await screen.findByTitle("Artifact a");
		screen.getByTestId("artifact-viewer-close").focus();
		fireEvent.keyDown(window, { code: "KeyF", metaKey: true });
		expect(screen.getByTestId("find-bar")).toBeInTheDocument();

		// Arrows belong to the query caret, not to the artifact history.
		fireEvent.keyDown(window, { key: "ArrowRight" });
		expect(screen.getByText("Artifact a")).toBeInTheDocument();

		// Escape unwinds one layer: find first, the viewer only after.
		fireEvent.keyDown(window, { key: "Escape" });
		expect(screen.queryByTestId("find-bar")).not.toBeInTheDocument();
		expect(onClose).not.toHaveBeenCalled();
		// Focus must land back on the toggle, never on the iframe — key events inside
		// the sandboxed document never reach this window, so the next Escape would die.
		expect(document.activeElement).toBe(screen.getByTestId("artifact-viewer-search"));
		fireEvent.keyDown(window, { key: "Escape" });
		expect(onClose).toHaveBeenCalledOnce();
	});

	// Regression: the app-level Escape handler is a bubble listener registered at root
	// mount, so it used to run FIRST and navigate out of the task workspace while the
	// viewer merely closed itself — one keypress, two layers gone (decision 181).
	it("consumes Escape and the arrow keys before the app-level handler sees them", async () => {
		const appLevel = vi.fn();
		window.addEventListener("keydown", appLevel);
		try {
			const onClose = vi.fn();
			render(<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[artifact("a"), artifact("b")]} initialIndex={0} onClose={onClose} /></I18nProvider>);
			await screen.findByTitle("Artifact a");
			const close = screen.getByTestId("artifact-viewer-close");
			close.focus();

			// Dispatched on the focused element, like a real keypress — the viewer's
			// capture listener must stop it before it bubbles up to window.
			fireEvent.keyDown(close, { key: "ArrowRight" });
			expect(screen.getByText("Artifact b")).toBeInTheDocument();
			fireEvent.keyDown(close, { key: "Escape" });
			expect(onClose).toHaveBeenCalledOnce();
			expect(appLevel).not.toHaveBeenCalled();
		} finally {
			window.removeEventListener("keydown", appLevel);
		}
	});

	it("hands the stored artifact file to the OS browser on desktop", async () => {
		render(<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[artifact("a")]} initialIndex={0} onClose={vi.fn()} /></I18nProvider>);
		await screen.findByTitle("Artifact a");
		await userEvent.click(screen.getByTestId("artifact-viewer-open-browser"));
		expect(mockedApi.request.openArtifactInBrowser).toHaveBeenCalledWith({ artifact: artifact("a") });
	});

	// A real browser returns null from window.open when `noopener` is passed, so the
	// old blob path reported failure for a tab that had opened. The mock returns a
	// tab only for the no-features call, which is the one the viewer must make.
	it("opens the stored artifact through a sandboxed link in remote mode, without touching the host", async () => {
		platform.remote = true;
		vi.mocked(mockedApi.request.openArtifactInBrowser).mockClear();
		vi.mocked(mockedApi.request.createArtifactLink).mockResolvedValue({ viewUrl: "/file/tok/a.html" });
		const tab = { opener: window as unknown, location: { replace: vi.fn() }, close: vi.fn() };
		const openSpy = vi.fn((_url?: string, _target?: string, features?: string) => (features?.includes("noopener") ? null : tab));
		window.open = openSpy as unknown as typeof window.open;
		vi.mocked(toast.error).mockClear();
		render(<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[artifact("a")]} initialIndex={0} onClose={vi.fn()} /></I18nProvider>);
		await screen.findByTitle("Artifact a");
		await userEvent.click(screen.getByTestId("artifact-viewer-open-browser"));
		await waitFor(() => expect(tab.location.replace).toHaveBeenCalledWith(new URL("/file/tok/a.html", window.location.href).href));
		expect(mockedApi.request.createArtifactLink).toHaveBeenCalledWith({ artifact: artifact("a") });
		expect(mockedApi.request.openArtifactInBrowser).not.toHaveBeenCalled();
		expect(tab.opener).toBeNull();
		expect(toast.error).not.toHaveBeenCalled();
	});

	it("labels the download HTML when the host folds a bundled artifact into one page", async () => {
		vi.mocked(mockedApi.request.readArtifactContent).mockResolvedValueOnce({
			html: '<!doctype html><html><head></head><body><img src="chart.png"></body></html>',
			assets: [{ name: "chart.png", mime: "image/png", dataUrl: "data:image/png;base64,AAA" }],
			downloadKind: "html",
		});
		render(<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[artifact("b", true)]} initialIndex={0} onClose={vi.fn()} /></I18nProvider>);
		expect(await screen.findByRole("button", { name: /download html/i })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /download zip/i })).toBeNull();
	});

	it("requests ZIP download when the artifact has assets", async () => {
		const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
		const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
		render(<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[artifact("b", true)]} initialIndex={0} onClose={vi.fn()} /></I18nProvider>);
		await userEvent.click(screen.getByRole("button", { name: /download zip/i }));
		await waitFor(() => expect(mockedApi.request.readArtifactDownload).toHaveBeenCalled());
		expect(createObjectURL).toHaveBeenCalled();
		expect(click).toHaveBeenCalled();
		createObjectURL.mockRestore();
		click.mockRestore();
	});
	describe("lightbox", () => {
		// The popup replaced a docked, drag-resizable panel; there is no dock to go
		// back to, so it always opens windowed with the fullscreen toggle available.
		// decisions/2026/09/05/artifact-popup-replaces-resizable-panel.md
		it("opens windowed over a scrim, with a fullscreen toggle", async () => {
			render(<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[artifact("a")]} initialIndex={0} onClose={vi.fn()} /></I18nProvider>);
			const card = await screen.findByTestId("artifact-viewer");
			expect(card).toHaveAttribute("data-fullscreen", "false");
			expect(card).toHaveAttribute("aria-modal", "true");
			expect(card.parentElement).toHaveClass("fixed", "inset-0");
			expect(screen.getByTestId("artifact-viewer-fullscreen")).toBeInTheDocument();
			expect(document.documentElement).toHaveAttribute("data-artifact-viewer", "open");
		});

		it("unwinds fullscreen before closing on Escape", async () => {
			const onClose = vi.fn();
			render(<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[artifact("a")]} initialIndex={0} onClose={onClose} /></I18nProvider>);
			await screen.findByTestId("artifact-viewer");
			await userEvent.click(screen.getByTestId("artifact-viewer-fullscreen"));
			expect(screen.getByTestId("artifact-viewer")).toHaveAttribute("data-fullscreen", "true");
			fireEvent.keyDown(window, { key: "Escape" });
			expect(screen.getByTestId("artifact-viewer")).toHaveAttribute("data-fullscreen", "false");
			expect(onClose).not.toHaveBeenCalled();
			fireEvent.keyDown(window, { key: "Escape" });
			expect(onClose).toHaveBeenCalledOnce();
		});

		it("wins Escape against the modal that opened it", async () => {
			const onCloseModal = vi.fn();
			const onCloseViewer = vi.fn();
			function ModalWithViewer() {
				// Registers its capture-phase Escape FIRST, like the archived task modal.
				useEscapeKey(onCloseModal);
				return <TaskArtifactViewer taskId="t1" artifacts={[artifact("a")]} initialIndex={0} onClose={onCloseViewer} />;
			}
			render(<I18nProvider><ModalWithViewer /></I18nProvider>);
			await waitFor(() => expect(screen.getByTestId("artifact-viewer")).toBeInTheDocument());
			fireEvent.keyDown(window, { key: "Escape" });
			expect(onCloseViewer).toHaveBeenCalled();
			expect(onCloseModal).not.toHaveBeenCalled();
		});
	});
});

describe("TaskArtifactViewer agent messages", () => {
	async function openViewer(props: Partial<{ artifacts: SharedArtifact[]; taskStatus: "in-progress" | "completed" }> = {}) {
		render(
			<I18nProvider>
				<TaskArtifactViewer
					taskId="task-7"
					taskStatus={props.taskStatus ?? "in-progress"}
					artifacts={props.artifacts ?? [versioned()]}
					initialIndex={0}
					onClose={vi.fn()}
				/>
			</I18nProvider>,
		);
		const frame = await screen.findByTitle("Artifact v") as HTMLIFrameElement;
		await waitFor(() => expect(frame.getAttribute("srcdoc")).toContain("data-dev3-artifact-bridge"));
		return { frame, postMessage: vi.spyOn(frame.contentWindow!, "postMessage") };
	}

	function send(frame: HTMLIFrameElement, text = "Option B") {
		const event = new MessageEvent("message", { data: { type: "dev3-artifact-send", id: 4, text } });
		Object.defineProperty(event, "source", { value: frame.contentWindow });
		window.dispatchEvent(event);
	}

	beforeEach(() => {
		vi.mocked(toast.success).mockReset();
		vi.mocked(toast.error).mockReset();
		vi.mocked(mockedApi.request.sendArtifactMessageToAgent).mockReset();
		vi.mocked(mockedApi.request.sendArtifactMessageToAgent).mockResolvedValue({ spilledPath: null, status: "delivered" });
	});

	it("delivers a send request to the owning task, names the artifact, and confirms it", async () => {
		const { frame, postMessage } = await openViewer();
		send(frame);

		await waitFor(() => expect(mockedApi.request.sendArtifactMessageToAgent).toHaveBeenCalledWith({
			taskId: "task-7",
			text: "Option B",
			artifactTitle: "Artifact v",
			version: 9,
			versionCount: 9,
		}));
		await waitFor(() => expect(postMessage).toHaveBeenCalledWith({ type: "dev3-artifact-send-result", id: 4, ok: true }, "*"));
		await waitFor(() => expect(vi.mocked(toast.success)).toHaveBeenCalledWith("Sent to the agent", { taskId: "task-7" }));
	});

	// Held behind the agent's open prompt: the host's own toast says it waits, so no "Sent".
	it("tells the frame a send is held behind a prompt and claims no success", async () => {
		vi.mocked(mockedApi.request.sendArtifactMessageToAgent).mockResolvedValueOnce({ spilledPath: null, status: "held", reason: "behind-prompt" });
		const { frame, postMessage } = await openViewer();
		send(frame);

		await waitFor(() => expect(postMessage).toHaveBeenCalledWith({ type: "dev3-artifact-send-result", id: 4, ok: true, held: true }, "*"));
		expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
	});

	it("reports a delivery failure into the frame and to the user", async () => {
		vi.mocked(mockedApi.request.sendArtifactMessageToAgent).mockRejectedValueOnce(new Error("no live agent session"));
		const { frame, postMessage } = await openViewer();
		send(frame);

		await waitFor(() => expect(postMessage).toHaveBeenCalledWith(
			expect.objectContaining({ type: "dev3-artifact-send-result", id: 4, ok: false, reason: "failed" }),
			"*",
		));
		await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledWith("Couldn't send that to the agent", { taskId: "task-7" }));
	});

	it("bakes the capability in on the newest version and out on an older one", async () => {
		const { frame } = await openViewer();
		expect(frame.getAttribute("srcdoc")).toContain('"canSend":true');

		await userEvent.click(screen.getByTestId("artifact-version-picker"));
		await userEvent.click(screen.getAllByTestId("artifact-version-option")[2]);
		await waitFor(() => expect(
			(screen.getByTitle("Artifact v") as HTMLIFrameElement).getAttribute("srcdoc"),
		).toContain('"canSend":false'));
	});

	it("bakes the capability out for a task that already finished", async () => {
		const { frame } = await openViewer({ taskStatus: "completed" });
		expect(frame.getAttribute("srcdoc")).toContain('"canSend":false');
	});
});

// Republishing swaps the whole document, which used to take the user's half-typed
// answer with it and leave no trace that anything was lost.
describe("TaskArtifactViewer unsent input", () => {
	const DRAFT = [{ key: "answer", value: "a long answer I do not want to retype" }];

	function republished(): SharedArtifact {
		const before = versioned();
		return {
			...before,
			version: 10,
			name: "tenth.html",
			storedPath: "/wt/shared-artifacts/tenth/tenth.html",
			createdAt: 4_000,
			previousVersions: [
				...(before.previousVersions ?? []),
				{ version: 9, name: "newest.html", storedPath: "/wt/shared-artifacts/newest/newest.html", originalPath: "/tmp/newest.html", bytes: 9, createdAt: 3_000, assets: [] },
			],
		};
	}

	function view(artifacts: SharedArtifact[]) {
		return (
			<I18nProvider>
				<TaskArtifactViewer taskId="task-9" taskStatus="in-progress" artifacts={artifacts} initialIndex={0} onClose={vi.fn()} />
			</I18nProvider>
		);
	}

	async function frameOf(): Promise<HTMLIFrameElement> {
		const frame = await screen.findByTitle("Artifact v") as HTMLIFrameElement;
		await waitFor(() => expect(frame.getAttribute("srcdoc")).toContain("data-dev3-artifact-bridge"));
		return frame;
	}

	function relay(frame: HTMLIFrameElement, data: Record<string, unknown>) {
		const event = new MessageEvent("message", { data });
		Object.defineProperty(event, "source", { value: frame.contentWindow });
		window.dispatchEvent(event);
	}

	it("keeps the answer, offers the version it belongs to, and sends from there", async () => {
		const { rerender } = render(view([versioned()]));
		const frame = await frameOf();
		relay(frame, { type: "dev3-artifact-draft", fields: DRAFT });

		// The agent answers by republishing — the document under the user is replaced.
		rerender(view([republished()]));
		await waitFor(() => expect(screen.getByTestId("artifact-version-picker")).toHaveTextContent("v10"));

		const notice = await screen.findByTestId("artifact-draft-notice");
		expect(notice).toHaveTextContent("unsent answer on version 9");

		await userEvent.click(screen.getByTestId("artifact-draft-restore"));
		await waitFor(() => expect(screen.getByTestId("artifact-version-picker")).toHaveTextContent("v9"));

		// Back on version 9 the values go in, and the form is not a dead end: the
		// question on screen is the one being answered, so sending stays allowed.
		const back = await frameOf();
		const postMessage = vi.spyOn(back.contentWindow!, "postMessage");
		fireEvent.load(back);
		expect(postMessage).toHaveBeenCalledWith({ type: "dev3-artifact-draft-restore", draft: { fields: DRAFT, custom: undefined } }, "*");
		expect(back.getAttribute("srcdoc")).toContain('"canSend":true');
	});

	it("tells the frame the capability moved instead of rebuilding the document", async () => {
		render(view([versioned()]));
		// Park on an older version, where sending is refused and the document says so.
		// Options run newest first: 9, 8, 7.
		await userEvent.click(screen.getByTestId("artifact-version-picker"));
		await userEvent.click(screen.getAllByTestId("artifact-version-option")[2]);
		const frame = await frameOf();
		await waitFor(() => expect(frame.getAttribute("srcdoc")).toContain('"canSend":false'));
		const postMessage = vi.spyOn(frame.contentWindow!, "postMessage");

		// Typing here earns the capability back — and must not cost the document.
		relay(frame, { type: "dev3-artifact-draft", fields: DRAFT });

		await waitFor(() => expect(postMessage).toHaveBeenCalledWith({ type: "dev3-artifact-can-send", canSend: true }, "*"));
		expect(frame.getAttribute("srcdoc")).toContain('"canSend":false');
	});

	it("drops the offer when the form goes back to its defaults", async () => {
		const { rerender } = render(view([versioned()]));
		const frame = await frameOf();
		relay(frame, { type: "dev3-artifact-draft", fields: DRAFT });
		relay(frame, { type: "dev3-artifact-draft", fields: [] });

		rerender(view([republished()]));
		await waitFor(() => expect(screen.getByTestId("artifact-version-picker")).toHaveTextContent("v10"));
		expect(screen.queryByTestId("artifact-draft-notice")).toBeNull();
	});

	it("hides the notice on request without throwing the answer away", async () => {
		const { rerender } = render(view([versioned()]));
		relay(await frameOf(), { type: "dev3-artifact-draft", fields: DRAFT });
		rerender(view([republished()]));

		await userEvent.click(await screen.findByTestId("artifact-draft-dismiss"));
		expect(screen.queryByTestId("artifact-draft-notice")).toBeNull();

		// The draft is still there — reaching version 9 by hand restores it.
		// Options run newest first: 10, 9, 8, 7.
		await userEvent.click(screen.getByTestId("artifact-version-picker"));
		await userEvent.click(screen.getAllByTestId("artifact-version-option")[1]);
		const back = await frameOf();
		const postMessage = vi.spyOn(back.contentWindow!, "postMessage");
		fireEvent.load(back);
		expect(postMessage).toHaveBeenCalledWith({ type: "dev3-artifact-draft-restore", draft: { fields: DRAFT, custom: undefined } }, "*");
	});
});

describe("TaskArtifactViewer comment mode", () => {
	const reviewApi = () => mockedApi.request as unknown as Record<string, ReturnType<typeof vi.fn>>;

	beforeEach(() => {
		for (const name of ["addReviewComment", "updateReviewComment", "deleteReviewComment", "markReviewCommentsSent", "reopenReviewComment", "sendAgentMessageNow"]) {
			reviewApi()[name] = vi.fn().mockResolvedValue({ spilledPath: null });
		}
		vi.mocked(toast.success).mockReset();
		vi.mocked(toast.error).mockReset();
	});

	async function openViewer(task?: { id: string; review?: unknown[] }) {
		render(
			<I18nProvider>
				<TaskArtifactViewer
					taskId="task-7"
					projectId="proj-1"
					task={task as never}
					taskStatus="in-progress"
					artifacts={[versioned()]}
					initialIndex={0}
					onClose={vi.fn()}
				/>
			</I18nProvider>,
		);
		const frame = await screen.findByTitle("Artifact v") as HTMLIFrameElement;
		await waitFor(() => expect(frame.getAttribute("srcdoc")).toContain("data-dev3-artifact-comments"));
		return { frame, postMessage: vi.spyOn(frame.contentWindow!, "postMessage") };
	}

	function fromFrame(frame: HTMLIFrameElement, data: Record<string, unknown>) {
		const event = new MessageEvent("message", { data });
		Object.defineProperty(event, "source", { value: frame.contentWindow });
		window.dispatchEvent(event);
	}

	it("hides the toggle when the viewer has no project to store comments in", async () => {
		render(<I18nProvider><TaskArtifactViewer taskId="task-7" artifacts={[versioned()]} initialIndex={0} onClose={vi.fn()} /></I18nProvider>);
		await screen.findByTitle("Artifact v");
		expect(screen.queryByTestId("artifact-viewer-comment")).not.toBeInTheDocument();
	});

	it("turns comment mode on in the frame, takes a pick, and stores the comment with an artifact anchor", async () => {
		const { frame, postMessage } = await openViewer({ id: "task-7" });
		await userEvent.click(screen.getByTestId("artifact-viewer-comment"));
		await waitFor(() => expect(postMessage).toHaveBeenCalledWith({ type: "dev3-artifact-comment-mode", on: true }, "*"));
		expect(screen.getByTestId("artifact-review")).toBeInTheDocument();

		fromFrame(frame, { type: "dev3-artifact-comment-pick", pick: { selector: ".kpi:nth-of-type(2)", text: "Agent success 94.2%", heading: "Overview" } });
		const composer = await screen.findByTestId("artifact-review-composer");
		expect(composer).toHaveTextContent("Artifact v · Overview › Agent success 94.2%");

		await userEvent.type(screen.getByPlaceholderText("Leave a comment on this line..."), "Wrong number");
		await userEvent.click(screen.getByRole("button", { name: "Add comment" }));

		expect(reviewApi().addReviewComment).toHaveBeenCalledWith(expect.objectContaining({
			taskId: "task-7",
			projectId: "proj-1",
			comment: expect.objectContaining({
				body: "Wrong number",
				anchor: { kind: "artifact-element", artifactId: "v", version: 9, title: "Artifact v", selector: ".kpi:nth-of-type(2)", text: "Agent success 94.2%", heading: "Overview" },
			}),
		}));
		expect(screen.getByTestId("artifact-review-thread")).toHaveTextContent("Wrong number");
		// The frame is told to draw the new pin.
		await waitFor(() => expect(postMessage).toHaveBeenCalledWith(
			expect.objectContaining({ type: "dev3-artifact-comment-pins", pins: [expect.objectContaining({ n: 1, selector: ".kpi:nth-of-type(2)", resolved: false })] }),
			"*",
		));
	});

	it("sends a picked comment to the agent on the send shortcut", async () => {
		const { frame } = await openViewer({ id: "task-7" });
		await userEvent.click(screen.getByTestId("artifact-viewer-comment"));
		fromFrame(frame, { type: "dev3-artifact-comment-pick", pick: { selector: ".kpi", text: "Agent success 94.2%", heading: "Overview" } });
		await screen.findByTestId("artifact-review-composer");
		await userEvent.type(screen.getByPlaceholderText("Leave a comment on this line..."), "Wrong number");
		await userEvent.keyboard("{Meta>}{Enter}{/Meta}");

		await waitFor(() => expect(reviewApi().sendAgentMessageNow).toHaveBeenCalledTimes(1));
		const { text } = reviewApi().sendAgentMessageNow.mock.calls[0][0] as { text: string };
		expect(text).toContain("<comment>Wrong number</comment>");
		await waitFor(() => expect(reviewApi().markReviewCommentsSent).toHaveBeenCalledTimes(1));
	});

	it("draws pins from the task record, marks the ones the frame cannot place, and sends unsent comments as one prompt", async () => {
		const review = [
			{ id: "a1", body: "Wrong number", createdAt: "2026-09-15T10:00:00.000Z", anchor: { kind: "artifact-element", artifactId: "v", version: 9, title: "Artifact v", selector: ".kpi", text: "94.2%", heading: "Overview" } },
			{ id: "a2", body: "Legend unreadable", createdAt: "2026-09-15T10:01:00.000Z", sentAt: "2026-09-15T10:02:00.000Z", anchor: { kind: "artifact-element", artifactId: "v", version: 8, title: "Artifact v", selector: ".pie", text: "Pipeline", heading: null } },
			{ id: "other", body: "not mine", createdAt: "2026-09-15T10:03:00.000Z", anchor: { kind: "diff-line", fileId: "f", filePath: "f", side: "newFile", startLine: 1, endLine: 1 } },
		];
		const { frame, postMessage } = await openViewer({ id: "task-7", review });
		// The first pins post raced the spy; the document's load re-sends them.
		fireEvent.load(frame);
		await waitFor(() => expect(postMessage).toHaveBeenCalledWith(
			expect.objectContaining({ type: "dev3-artifact-comment-pins", pins: [expect.objectContaining({ id: "a1", n: 1 }), expect.objectContaining({ id: "a2", n: 2 })] }),
			"*",
		));

		await userEvent.click(screen.getByTestId("artifact-viewer-comment"));
		expect(screen.getAllByTestId("artifact-review-thread")).toHaveLength(2);
		fromFrame(frame, { type: "dev3-artifact-comment-placed", unmatched: ["a2"], matched: 1 });
		await waitFor(() => expect(screen.getAllByTestId("artifact-review-thread")[1]).toHaveAttribute("data-outdated", "true"));
		expect(screen.getAllByTestId("artifact-review-thread")[1]).toHaveTextContent("Not found in this version");

		await userEvent.click(screen.getByTestId("artifact-review-send-all"));
		await waitFor(() => expect(reviewApi().sendAgentMessageNow).toHaveBeenCalledTimes(1));
		const { text } = reviewApi().sendAgentMessageNow.mock.calls[0][0] as { text: string };
		expect(text).toContain('<review id="a1">');
		expect(text).toContain('<artifact title="Artifact v" version="9" selector=".kpi" heading="Overview">');
		expect(text).not.toContain("Legend unreadable");
		expect(text).toContain("dev3 review resolve <id>");
		await waitFor(() => expect(reviewApi().markReviewCommentsSent).toHaveBeenCalledWith({ taskId: "task-7", projectId: "proj-1", commentIds: ["a1"] }));
	});

	it("a pin click focuses its thread and Escape leaves comment mode before closing", async () => {
		const onClose = vi.fn();
		render(
			<I18nProvider>
				<TaskArtifactViewer taskId="task-7" projectId="proj-1" task={{ id: "task-7" }} taskStatus="in-progress" artifacts={[versioned()]} initialIndex={0} onClose={onClose} />
			</I18nProvider>,
		);
		const frame = await screen.findByTitle("Artifact v") as HTMLIFrameElement;
		fromFrame(frame, { type: "dev3-artifact-comment-focus", id: "a1" });
		await waitFor(() => expect(screen.getByTestId("artifact-review")).toBeInTheDocument());
		fireEvent.keyDown(window, { key: "Escape" });
		await waitFor(() => expect(screen.queryByTestId("artifact-review")).not.toBeInTheDocument());
		expect(onClose).not.toHaveBeenCalled();
		fireEvent.keyDown(window, { key: "Escape" });
		expect(onClose).toHaveBeenCalled();
	});
});
