import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExplorerEntry, ExplorerListing } from "../../../shared/types";
import { I18nProvider } from "../../i18n";

const shell = vi.hoisted(() => ({ desktop: false }));

vi.mock("../../rpc", () => ({
	get isElectrobun() {
		return shell.desktop;
	},
	api: {
		request: {
			listExplorerDirectory: vi.fn(),
			openTerminalPath: vi.fn(),
			openFileBrowser: vi.fn(),
		},
	},
}));

import { api } from "../../rpc";
import FileExplorerFrame from "../FileExplorerFrame";
import { quoteForShell } from "../../utils/quoteForShell";
import { installFileMenuBuiltins } from "../../file-menu/__tests__/install-builtins";
import { OPEN_FILE_PREVIEW_EVENT } from "../../terminal-path-open";
import { subscribeTerminalPaste } from "../../terminal-paste-request";
import { _resetFileExplorerPrefs, setFileExplorerMode } from "../../file-explorer-prefs";

const mockedApi = vi.mocked(api, true);

function entry(relPath: string, kind: ExplorerEntry["kind"], ignored = false): ExplorerEntry {
	return { name: relPath.split("/").pop()!, path: `/wt/${relPath}`, relPath, kind, ignored };
}

const TREE: Record<string, ExplorerEntry[]> = {
	"": [
		entry("src", "directory"),
		entry("node_modules", "directory", true),
		{ ...entry("skills", "directory"), linkTarget: "/Users/someone/shared/skills" },
		entry("README.md", "file"),
	],
	src: [entry("src/index.ts", "file"), entry("src/lib", "directory")],
	"src/lib": [entry("src/lib/util.ts", "file")],
	node_modules: [entry("node_modules/react", "directory")],
};

function serveTree() {
	mockedApi.request.listExplorerDirectory.mockImplementation(async ({ relPath }: { relPath?: string }) => {
		const rel = relPath ?? "";
		return { root: "/wt", relPath: rel, entries: TREE[rel] ?? [] } satisfies ExplorerListing;
	});
}

let mounts = 0;
function FakeTerminal() {
	useEffect(() => {
		mounts += 1;
	}, []);
	return <div data-testid="fake-terminal">terminal</div>;
}

function renderFrame(taskId: string | null = "task-1") {
	return render(
		<I18nProvider>
			<FileExplorerFrame projectId="proj-1" taskId={taskId} rootLabel="feat/branch" enabled>
				<FakeTerminal />
			</FileExplorerFrame>
		</I18nProvider>,
	);
}

beforeEach(async () => {
	await installFileMenuBuiltins();
	vi.clearAllMocks();
	localStorage.removeItem("dev3-file-explorer");
	_resetFileExplorerPrefs();
	mounts = 0;
	serveTree();
	// The terminals the frame sits beside: Insert is offered only where one listens.
	const stops = ["task-1", "project-proj-1"].map((target) => subscribeTerminalPaste(target, () => {}));
	stopTerminals = () => stops.forEach((stop) => stop());
});

let stopTerminals = () => {};

afterEach(() => {
	localStorage.removeItem("dev3-file-explorer");
	stopTerminals();
});

describe("FileExplorerFrame", () => {
	it("never remounts the content when the mode changes", async () => {
		renderFrame();
		expect(mounts).toBe(1);
		act(() => setFileExplorerMode("pinned"));
		await screen.findByTestId("file-explorer-pinned");
		act(() => setFileExplorerMode("autohide"));
		await screen.findByTestId("file-explorer-rail");
		act(() => setFileExplorerMode("hidden"));
		expect(screen.queryByTestId("file-explorer")).not.toBeInTheDocument();
		expect(mounts).toBe(1);
	});

	it("lists the root with ignored entries dimmed and loads a folder on expand", async () => {
		setFileExplorerMode("pinned");
		renderFrame();
		const ignored = await screen.findByRole("treeitem", { name: /node_modules/ });
		expect(ignored.className).toContain("text-fg-muted");
		expect(mockedApi.request.listExplorerDirectory).toHaveBeenCalledWith({ projectId: "proj-1", taskId: "task-1", relPath: "", insideIgnored: false });

		await userEvent.click(screen.getByRole("treeitem", { name: /^src/ }));
		expect(await screen.findByRole("treeitem", { name: /index\.ts/ })).toBeInTheDocument();
		expect(screen.getByRole("treeitem", { name: /^src/ })).toHaveAttribute("aria-expanded", "true");
	});

	it("opens a clicked file in the in-app preview", async () => {
		setFileExplorerMode("pinned");
		const onPreview = vi.fn();
		window.addEventListener(OPEN_FILE_PREVIEW_EVENT, onPreview);
		renderFrame();
		await userEvent.click(await screen.findByRole("treeitem", { name: /README\.md/ }));
		window.removeEventListener(OPEN_FILE_PREVIEW_EVENT, onPreview);
		expect((onPreview.mock.calls[0][0] as CustomEvent).detail).toMatchObject({ path: "/wt/README.md", taskId: "task-1", returnFocus: "opener" });
	});

	it("inserts a relative path into the task terminal from the context menu", async () => {
		setFileExplorerMode("pinned");
		const onPaste = vi.fn();
		window.addEventListener("dev3:requestTerminalPaste", onPaste);
		renderFrame();
		fireEvent.contextMenu(await screen.findByRole("treeitem", { name: /README\.md/ }));
		await userEvent.click(screen.getByRole("menuitem", { name: "Insert path in terminal" }));
		window.removeEventListener("dev3:requestTerminalPaste", onPaste);
		expect((onPaste.mock.calls[0][0] as CustomEvent).detail).toEqual({ target: "task-1", text: "README.md " });
	});

	it("on the Repo screen inserts into the project terminal, and offers no host-side open in a browser", async () => {
		setFileExplorerMode("pinned");
		const onPaste = vi.fn();
		window.addEventListener("dev3:requestTerminalPaste", onPaste);
		renderFrame(null);
		fireEvent.contextMenu(await screen.findByRole("treeitem", { name: /README\.md/ }));
		const labels = screen.getAllByRole("menuitem").map((item) => item.textContent);
		expect(labels).toEqual(["Open preview", "Insert path in terminal", "Copy relative path", "Copy path"]);
		expect(screen.getByTestId("file-explorer-menu-title")).toHaveTextContent("README.md");
		await userEvent.click(screen.getByRole("menuitem", { name: "Insert path in terminal" }));
		window.removeEventListener("dev3:requestTerminalPaste", onPaste);
		expect((onPaste.mock.calls[0][0] as CustomEvent).detail).toEqual({ target: "project-proj-1", text: "README.md " });
	});
});

describe("quoteForShell", () => {
	it("leaves plain paths alone and quotes anything a shell would read", () => {
		expect(quoteForShell("src/app/index.ts")).toBe("src/app/index.ts");
		expect(quoteForShell("src/components/a;b.tsx")).toBe("'src/components/a;b.tsx'");
		expect(quoteForShell("src/(old).tsx")).toBe("'src/(old).tsx'");
		expect(quoteForShell("my file.md")).toBe("'my file.md'");
		expect(quoteForShell("it's.md")).toBe("'it'\\''s.md'");
	});

	it("never passes a control byte through, so a file name cannot end the terminal's bracketed paste", () => {
		const quoted = quoteForShell("evil\u001b[201~; rm -rf ~\r.md");
		expect(quoted).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
		// Each control byte becomes an unquoted `?`, which a POSIX shell still globs to the real file.
		expect(quoted).toBe("evil?'[201~; rm -rf ~'?.md");
		expect(quoteForShell("a\u0007b\u009bc")).toBe("a?b?c");
	});
});
