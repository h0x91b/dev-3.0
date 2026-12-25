import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryItem } from "../../../../shared/library";
import { I18nProvider } from "../../../i18n";
import { setSensitiveProjectIds } from "../../../sensitive-projects";
import { setStreamerMode } from "../../../streamer-mode";
import LibraryScreen from "../LibraryScreen";

vi.mock("../../../rpc", () => ({
	isElectrobun: true,
	api: {
		request: {
			getLibrary: vi.fn(),
			getAgents: vi.fn(async () => [{ id: "claude", name: "Claude" }]),
			previewSharedMediaDelete: vi.fn(),
			deleteSharedMedia: vi.fn(),
			openTerminalPath: vi.fn(async () => {}),
		},
	},
}));
const confirmMock = vi.hoisted(() => ({ confirm: vi.fn(async (_opts: { title: string; message: string; danger?: boolean }) => true) }));
vi.mock("../../../confirm", () => confirmMock);
vi.mock("../../../hooks/useNarrowViewport", () => ({ useNarrowViewport: () => false }));

import { api } from "../../../rpc";
const mockGet = api.request.getLibrary as unknown as ReturnType<typeof vi.fn>;

const NOW = Date.now();

function item(over: Partial<LibraryItem>): LibraryItem {
	return {
		key: "k", kind: "image", projectId: "p1", projectName: "dev-3.0", taskId: "t1", taskSeq: 12, taskTitle: "Fix login race",
		taskStatus: "completed", agentId: "claude", title: "Shot", name: "shot.png", createdAt: NOW, bytes: 1024, versions: 1,
		unread: false, missing: false, goneBytes: 0, live: false, order: 0, ...over,
	};
}

const ITEMS: LibraryItem[] = [
	item({
		key: "r1", kind: "report", title: "Login race audit", versions: 3, unread: true, bytes: 2048,
		artifact: { id: "a1", kind: "html", title: "Login race audit", name: "index.html", storedPath: "/s/a1/index.html", originalPath: "/o", bytes: 2048, createdAt: NOW, assets: [], isUnread: true },
	}),
	item({
		key: "v1", kind: "video", title: "Promo cut", projectId: "p2", projectName: "video-edit", taskId: "t2", taskSeq: 3, taskTitle: "Render promo",
		taskStatus: "in-progress", bytes: 0, goneBytes: 300 * 1024 * 1024, createdAt: NOW - 3 * 86_400_000, missing: true,
		image: { id: "m1", storedPath: "/s/m1.mp4", originalPath: "/o", name: "cut.mp4", mime: "video/mp4", bytes: 1, createdAt: NOW },
	}),
];

async function renderScreen(items = ITEMS, projectId: string | null = null) {
	mockGet.mockResolvedValue({ items, generatedAt: new Date(NOW).toISOString() });
	const onOpenTask = vi.fn();
	render(
		<I18nProvider>
			<LibraryScreen projectId={projectId} onOpenTask={onOpenTask} />
		</I18nProvider>,
	);
	await act(async () => {});
	return { onOpenTask };
}

beforeEach(() => {
	mockGet.mockReset();
	confirmMock.confirm.mockReset().mockResolvedValue(true);
});
afterEach(() => {
	setSensitiveProjectIds([], true);
	setStreamerMode(false);
});

describe("LibraryScreen", () => {
	it("hides a privacy-locked project's titles in streamer mode and keeps them out of search", async () => {
		setSensitiveProjectIds(["p2"], true);
		setStreamerMode(true);
		const user = userEvent.setup();
		await renderScreen();
		expect(screen.queryByText("Promo cut")).toBeNull();
		await user.type(screen.getByTestId("library-search"), "promo");
		expect(screen.queryAllByTestId("library-row")).toHaveLength(0);
	});

	describe("clean-up", () => {
		const clip = (id: string, taskId: string, over: Partial<LibraryItem> = {}) => item({
			key: `p1:${taskId}:${id}`, kind: "video", title: `Clip ${id}`, taskId, bytes: 20 * 1024 * 1024,
			image: { id, storedPath: `/pool/${id}.mp4`, originalPath: "/o", name: `${id}.mp4`, mime: "video/mp4", bytes: 20 * 1024 * 1024, createdAt: NOW },
			...over,
		});
		const CLIPS = [clip("c1", "t1"), clip("c2", "t2"), item({ key: "p1:t1:img", title: "Screenshot", image: { id: "img", storedPath: "/pool/s.png", originalPath: "/o", name: "s.png", mime: "image/png", bytes: 5, createdAt: NOW } })];
		const preview = api.request.previewSharedMediaDelete as unknown as ReturnType<typeof vi.fn>;
		const remove = api.request.deleteSharedMedia as unknown as ReturnType<typeof vi.fn>;
		const taskWith = (taskId: string, removedId: string) => ({
			id: taskId, seq: 12, title: "Fix login race", status: "completed",
			sharedVideos: [{ id: removedId, storedPath: `/pool/${removedId}.mp4`, originalPath: "/o", name: `${removedId}.mp4`, mime: "video/mp4", bytes: 20 * 1024 * 1024, createdAt: NOW, removedAt: NOW, removedBytes: 20 * 1024 * 1024 }],
		});

		beforeEach(() => {
			preview.mockReset().mockImplementation(async ({ mediaIds }: { mediaIds: string[] }) => ({ count: mediaIds.length, bytes: mediaIds.length * 20 * 1024 * 1024, freeableBytes: mediaIds.length * 20 * 1024 * 1024, failed: [], skipped: [] }));
			remove.mockReset().mockImplementation(async ({ taskId, mediaIds }: { taskId: string; mediaIds: string[] }) => ({
				task: taskWith(taskId, mediaIds[0]),
				summary: { count: mediaIds.length, bytes: 0, freeableBytes: mediaIds.length * 20 * 1024 * 1024, failed: [], skipped: [] },
			}));
		});

		it("offers selection only on clips and deletes a selection across tasks with one confirmation", async () => {
			const user = userEvent.setup();
			await renderScreen(CLIPS);
			expect(screen.getAllByTestId("library-row-select")).toHaveLength(2);
			await user.click(screen.getByRole("checkbox", { name: "Select Clip c1" }));
			const bar = screen.getByTestId("library-selection-bar");
			expect(bar).toHaveTextContent("1 clip selected");
			await user.click(within(bar).getByRole("button", { name: "Select all 2 shown" }));
			expect(bar).toHaveTextContent("2 clips selected");
			await user.click(screen.getByTestId("library-delete-selected"));
			expect(confirmMock.confirm).toHaveBeenCalledTimes(1);
			expect(confirmMock.confirm.mock.calls[0][0]).toMatchObject({ title: "Delete 2 clip files?", danger: true });
			expect(confirmMock.confirm.mock.calls[0][0].message).toContain("40 MB");
			expect(remove).toHaveBeenCalledTimes(2);
			expect(remove).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", mediaIds: ["c1"], skipRefused: true });
			expect(remove).toHaveBeenCalledWith({ projectId: "p1", taskId: "t2", mediaIds: ["c2"], skipRefused: true });
			expect(screen.queryByTestId("library-selection-bar")).toBeNull();
			expect(screen.getAllByText("Removed to free space")).toHaveLength(2);
			expect(screen.queryAllByTestId("library-row-select")).toHaveLength(0);
		});

		it("deletes nothing when the confirmation is declined", async () => {
			confirmMock.confirm.mockResolvedValue(false);
			const user = userEvent.setup();
			await renderScreen(CLIPS);
			await user.click(screen.getByRole("checkbox", { name: "Select Clip c1" }));
			await user.click(screen.getByTestId("library-delete-selected"));
			expect(remove).not.toHaveBeenCalled();
			expect(screen.getByTestId("library-selection-bar")).toHaveTextContent("1 clip selected");
		});

		it("never deletes a selected clip that the current filter hides", async () => {
			const user = userEvent.setup();
			await renderScreen(CLIPS);
			await user.click(screen.getByRole("checkbox", { name: "Select Clip c1" }));
			await user.type(screen.getByTestId("library-search"), "Clip c2");
			expect(screen.queryByTestId("library-selection-bar")).toBeNull();
			await user.click(screen.getByRole("checkbox", { name: "Select Clip c2" }));
			expect(screen.getByTestId("library-selection-bar")).toHaveTextContent("1 clip selected");
			await user.click(screen.getByTestId("library-delete-selected"));
			expect(remove).toHaveBeenCalledTimes(1);
			expect(remove).toHaveBeenCalledWith({ projectId: "p1", taskId: "t2", mediaIds: ["c2"], skipRefused: true });
			await user.clear(screen.getByTestId("library-search"));
			expect(screen.getByRole("checkbox", { name: "Select Clip c1" })).not.toBeChecked();
		});

		it("skips a clip the server refuses and still deletes the rest of its task", async () => {
			preview.mockImplementation(async ({ mediaIds }: { mediaIds: string[] }) => {
				const kept = mediaIds.filter((id) => id !== "c1");
				const skipped = mediaIds.includes("c1") ? [{ id: "c1", reason: "Stored file is shared with another record" }] : [];
				return { count: kept.length, bytes: kept.length * 20 * 1024 * 1024, freeableBytes: kept.length * 20 * 1024 * 1024, failed: [], skipped };
			});
			const user = userEvent.setup();
			await renderScreen([clip("c1", "t1"), clip("c3", "t1")]);
			await user.click(screen.getByRole("checkbox", { name: "Select Clip c1" }));
			await user.click(screen.getByRole("checkbox", { name: "Select Clip c3" }));
			await user.click(screen.getByTestId("library-delete-selected"));
			const dialog = confirmMock.confirm.mock.calls[0][0];
			expect(dialog.title).toBe("Delete 1 clip file?");
			expect(dialog.message).toContain("1 clip can't be deleted and is skipped: c1.mp4.");
			expect(remove).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", mediaIds: ["c3"], skipRefused: true });
		});
	});
});
