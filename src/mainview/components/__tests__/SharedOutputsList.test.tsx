import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SharedImage, Task } from "../../../shared/types";
import { I18nProvider } from "../../i18n";
import SharedOutputsList from "../SharedOutputsList";

vi.mock("../../rpc", () => ({ api: { request: { deleteSharedMedia: vi.fn(), previewSharedMediaDelete: vi.fn(), readImageBase64: vi.fn(async () => null), getSharedMediaUrl: vi.fn(async () => null) } } }));
const confirmMock = vi.hoisted(() => ({ confirm: vi.fn(async (_options: { title: string; message: string; danger?: boolean }) => true) }));
vi.mock("../../confirm", () => confirmMock);
import { api } from "../../rpc";

const MB = 1024 * 1024;
function video(id: string, bytes: number, createdAt: number, removedAt?: number): SharedImage {
	return { ...image(id), storedPath: `/wt/shared-images/${id}.mp4`, name: `${id}.mp4`, mime: "video/mp4", bytes, createdAt, ...(removedAt ? { removedAt } : {}) };
}

function image(id: string, caption?: string): SharedImage {
	return {
		id,
		storedPath: `/wt/shared-images/${id}.png`,
		originalPath: `/tmp/${id}.png`,
		name: `${id}.png`,
		mime: "image/png",
		bytes: 10,
		caption,
		createdAt: 1_780_000_000_000,
	};
}

function renderList(task: Partial<Task>) {
	return render(
		<I18nProvider>
			<SharedOutputsList task={{ id: "task-1", ...task } as Task} projectId="project-1" />
		</I18nProvider>,
	);
}

describe("SharedOutputsList", () => {
	describe("delete older large clips", () => {
		it("labels the sweep with the disk it really frees and deletes after a confirmation", async () => {
			const preview = vi.mocked(api.request.previewSharedMediaDelete);
			const request = vi.mocked(api.request.deleteSharedMedia);
			preview.mockReset();
			request.mockReset();
			confirmMock.confirm.mockClear();
			// 400 MB stored, but one of the two is a clone of a live original.
			preview.mockResolvedValue({ count: 2, bytes: 400 * MB, freeableBytes: 200 * MB, failed: [], skipped: [] });
			request.mockResolvedValue({ task: { id: "task-1" } as Task, summary: { count: 2, bytes: 400 * MB, freeableBytes: 200 * MB, failed: [], skipped: [] } });
			renderList({ sharedVideos: [video("v1", 200 * MB, 1), video("v2", 200 * MB, 2), video("v3", 300 * MB, 3), video("tiny", 1 * MB, 4), video("gone", 300 * MB, 0, 5)] });
			const button = screen.getByTestId("shared-media-delete-older");
			expect(button).toHaveTextContent("Delete older clips");
			await vi.waitFor(() => expect(button).toHaveTextContent("Free 200 MB · delete older clips"));
			expect(preview).toHaveBeenCalledWith({ projectId: "project-1", taskId: "task-1", mediaIds: ["v1", "v2"], skipRefused: true });
			await userEvent.click(button);
			await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
			expect(request).toHaveBeenLastCalledWith({ projectId: "project-1", taskId: "task-1", mediaIds: ["v1", "v2"], skipRefused: true });
			expect(confirmMock.confirm).toHaveBeenCalledWith(expect.objectContaining({ danger: true, title: "Delete 2 older clips?" }));
		});

		it("opens one confirmation however fast the button is clicked", async () => {
			const preview = vi.mocked(api.request.previewSharedMediaDelete);
			preview.mockReset();
			preview.mockResolvedValue({ count: 1, bytes: 200 * MB, freeableBytes: 200 * MB, failed: [], skipped: [] });
			confirmMock.confirm.mockClear();
			let answer: (ok: boolean) => void = () => {};
			confirmMock.confirm.mockImplementationOnce(() => new Promise<boolean>((resolve) => { answer = resolve; }));
			renderList({ sharedVideos: [video("v1", 200 * MB, 1), video("v2", 200 * MB, 2)] });
			const button = screen.getByTestId("shared-media-delete-older");
			await userEvent.click(button);
			await userEvent.click(button);
			await vi.waitFor(() => expect(confirmMock.confirm).toHaveBeenCalledTimes(1));
			answer(false);
			await new Promise((resolve) => setTimeout(resolve, 0));
			expect(confirmMock.confirm).toHaveBeenCalledTimes(1);
		});
	});
});
