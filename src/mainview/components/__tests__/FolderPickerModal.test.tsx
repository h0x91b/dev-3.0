import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import FolderPickerHost from "../FolderPickerModal";
import { openFilePicker, openFolderPicker } from "../../folder-picker";
import { I18nProvider } from "../../i18n";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			listDirectory: vi.fn(),
			createDirectory: vi.fn(),
		},
	},
}));

import { api } from "../../rpc";

const mockedApi = vi.mocked(api, true);

function mockListing(path: string, entries: Array<{ name: string; isDir: boolean }>) {
	return {
		path,
		parent: path === "/" ? null : path.slice(0, path.lastIndexOf("/")) || "/",
		home: "/Users/test",
		entries: entries.map((e) => ({
			name: e.name,
			path: `${path === "/" ? "" : path}/${e.name}`,
			isDir: e.isDir,
		})),
	};
}

function renderHost() {
	return render(
		<I18nProvider>
			<FolderPickerHost />
		</I18nProvider>,
	);
}

describe("FolderPickerHost", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.removeItem("dev3-folder-picker-recent");
	});

	it("opens on request, loads the initial listing, and resolves with the selected path on Select", async () => {
		const user = userEvent.setup();
		mockedApi.request.listDirectory.mockResolvedValue(
			mockListing("/Users/test", [
				{ name: "projects", isDir: true },
				{ name: "Downloads", isDir: true },
			]),
		);

		renderHost();
		const picked = openFolderPicker();

		const backdrop = await screen.findByTestId("folder-picker-backdrop");
		expect(backdrop).toBeInTheDocument();

		// Select is disabled until the user explicitly clicks a folder
		expect(screen.getByText("Select")).toBeDisabled();
		await screen.findByText("projects");
		await user.click(screen.getByText("projects"));
		await waitFor(() => expect(screen.getByText("Select")).not.toBeDisabled());
		await user.click(screen.getByText("Select"));

		await expect(picked).resolves.toBe("/Users/test/projects");
	});

	it("selects the folder a typed path opens, never answers with the one before it, and never confirms on Enter", async () => {
		const user = userEvent.setup();
		mockedApi.request.listDirectory.mockImplementation(async ({ path } = {}) => mockListing(path ?? "/Users/test", []));

		renderHost();
		const done = vi.fn();
		const picked = openFolderPicker();
		void picked.then(done);
		const field = await screen.findByLabelText("Paste or type a path");
		await waitFor(() => expect(field).toHaveValue("/Users/test"));
		await user.click(screen.getByTestId("folder-picker-current-row"));
		expect(screen.getByText("Select")).not.toBeDisabled();

		await user.clear(field);
		await user.type(field, "/Users/test/ext");
		expect(screen.getByText("Select")).toBeDisabled();

		await user.keyboard("{Enter}{Enter}");
		await waitFor(() => expect(screen.getByText("Select")).not.toBeDisabled());
		expect(done).not.toHaveBeenCalled();
		await user.click(screen.getByText("Select"));
		await expect(picked).resolves.toBe("/Users/test/ext");
	});

	it("opened for an extension, answers only through the review button of one it can install", async () => {
		const user = userEvent.setup();
		const manifest = { id: "good", name: "Good", version: "1.0.0", publisher: "Someone", engines: { dev3: "^1.4.0" }, contributes: { boardViews: [] }, agent: "agent.js" as const };
		const good = { manifest, compatible: true };
		const bad = { problem: "index.js is missing" };
		mockedApi.request.listDirectory.mockImplementation(async ({ path } = {}) => {
			const listing = mockListing(path ?? "/Users/test", path === "/x" ? [{ name: "bad", isDir: true }, { name: "good", isDir: true }] : []);
			return {
				...listing,
				entries: listing.entries.map((entry) => ({ ...entry, extension: entry.name === "good" ? good : bad })),
				...(path === "/x/good" ? { extension: good } : path === "/x/bad" ? { extension: bad } : {}),
			};
		});

		renderHost();
		const done = vi.fn();
		const picked = openFolderPicker({ find: "extension" });
		void picked.then(done);
		const field = await screen.findByLabelText("Paste or type a path");
		await waitFor(() => expect(field).toHaveValue("/Users/test"));
		expect(screen.queryByTestId("extension-card-review")).toBeNull();

		await user.clear(field);
		await user.type(field, "/x/bad{Enter}");
		expect(await screen.findByText(/index.js is missing/)).toBeInTheDocument();
		expect(screen.queryByTestId("extension-card-review")).toBeNull();

		await user.clear(field);
		await user.type(field, "/x{Enter}");
		await user.click(await screen.findByRole("button", { name: /Good/ }));
		await screen.findByTestId("extension-card-review");
		await user.keyboard("{Enter}");
		expect(done).not.toHaveBeenCalled();
		await user.click(screen.getByTestId("extension-card-review"));
		await expect(picked).resolves.toBe("/x/good");
	});

	it("resolves with null when the user cancels", async () => {
		const user = userEvent.setup();
		mockedApi.request.listDirectory.mockResolvedValue(
			mockListing("/Users/test", []),
		);

		renderHost();
		const picked = openFolderPicker();
		await screen.findByTestId("folder-picker-backdrop");

		await user.click(screen.getByText("Cancel"));
		await expect(picked).resolves.toBeNull();
	});

	it("creates a new folder inside the highlighted folder, not the tree root", async () => {
		const user = userEvent.setup();
		mockedApi.request.listDirectory.mockImplementation(async ({ path }) =>
			path === "/Users/test/projects/web"
				? mockListing("/Users/test/projects/web", [])
				: mockListing("/Users/test/projects", [{ name: "web", isDir: true }]),
		);
		mockedApi.request.createDirectory.mockResolvedValue({
			ok: true,
			path: "/Users/test/projects/web/api",
		});

		renderHost();
		openFolderPicker({ initialPath: "/Users/test/projects", allowCreateFolder: true });
		await screen.findByTestId("folder-picker-backdrop");

		await user.click(await screen.findByText("web"));
		await user.click(await screen.findByText("New folder in web"));
		await user.type(screen.getByPlaceholderText("Folder name"), "api");
		await user.click(screen.getByText("Create"));

		await waitFor(() =>
			expect(mockedApi.request.createDirectory).toHaveBeenCalledWith({
				parentPath: "/Users/test/projects/web",
				name: "api",
			}),
		);
	});
});

describe("FolderPickerHost file mode", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.removeItem("dev3-folder-picker-recent");
	});

	it("lists files, resolves with the picked file, and never asks the backend to hide them", async () => {
		const user = userEvent.setup();
		mockedApi.request.listDirectory.mockResolvedValue(
			mockListing("/opt/homebrew/bin", [
				{ name: "lib", isDir: true },
				{ name: "claude", isDir: false },
			]),
		);

		renderHost();
		const picked = openFilePicker({ initialPath: "/opt/homebrew/bin" });
		await screen.findByTestId("folder-picker-backdrop");

		expect(mockedApi.request.listDirectory).toHaveBeenCalledWith({
			path: "/opt/homebrew/bin",
			includeFiles: true,
			showHidden: true,
		});

		await user.click(await screen.findByText("claude"));
		await waitFor(() => expect(screen.getByText("Select")).not.toBeDisabled());
		await user.click(screen.getByText("Select"));
		await expect(picked).resolves.toBe("/opt/homebrew/bin/claude");
	});
});

describe("FolderPickerHost confined to a project root", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.setItem("dev3-folder-picker-recent", JSON.stringify(["/Users/test/elsewhere"]));
	});

	afterEach(() => {
		localStorage.removeItem("dev3-folder-picker-recent");
	});

	it("resolves with a path relative to the root, not an absolute one", async () => {
		const user = userEvent.setup();
		mockedApi.request.listDirectory.mockResolvedValue(
			mockListing("/Users/test/repo", [{ name: "packages", isDir: true }]),
		);

		renderHost();
		const picked = openFolderPicker({ confineTo: "/Users/test/repo" });
		await screen.findByTestId("folder-picker-backdrop");

		await user.click(await screen.findByText("packages"));
		await waitFor(() => expect(screen.getByText("Select")).not.toBeDisabled());
		await user.click(screen.getByText("Select"));

		await expect(picked).resolves.toBe("packages");
	});

	it("refuses a typed path that escapes the root and says so", async () => {
		const user = userEvent.setup();
		mockedApi.request.listDirectory.mockImplementation(async ({ path }) =>
			mockListing(path ?? "/Users/test/repo", []),
		);

		renderHost();
		openFolderPicker({ confineTo: "/Users/test/repo" });
		await screen.findByTestId("folder-picker-backdrop");
		// The backdrop is on screen from the first render, while the path input stays
		// empty until the initial listing lands. Clearing before that is a no-op, the
		// root then arrives, and "/etc" gets typed onto the END of it — which IS inside
		// the root, so no refusal ever appears. That was the ubuntu CI flake.
		await waitFor(() =>
			expect(screen.getByLabelText("Paste or type a path")).toHaveValue("/Users/test/repo"),
		);

		await user.clear(screen.getByLabelText("Paste or type a path"));
		await user.type(screen.getByLabelText("Paste or type a path"), "/etc{Enter}");

		expect(await screen.findByText(/outside the project/)).toBeInTheDocument();
		// And it stayed put rather than showing /etc's contents.
		expect(mockedApi.request.listDirectory).not.toHaveBeenCalledWith(
			expect.objectContaining({ path: "/etc" }),
		);
	});
});

