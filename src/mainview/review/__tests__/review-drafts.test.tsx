import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UnsentTextStore } from "../../../bun/unsent-text";
import type { SharedImage } from "../../../shared/types";
import TaskImageViewer from "../../components/TaskImageViewer";
import { I18nProvider } from "../../i18n";
import { _resetUnsentText, startUnsentText } from "../../unsent-text";
import { _resetReviewDrafts } from "../review-drafts";

const request = vi.hoisted(() => ({ addReviewComment: vi.fn(), listUnsentText: vi.fn(), saveUnsentText: vi.fn() }) as Record<string, ReturnType<typeof vi.fn>>);
vi.mock("../../rpc", () => ({
	api: { request: new Proxy(request, { get: (known, name: string) => (known[name] ??= vi.fn(async () => (name === "readImageBase64" ? { dataUrl: "data:image/png;base64,AAAA" } : {}))) }) },
}));

const picture = (id: string) => ({ id, storedPath: `/w/${id}.png`, originalPath: `/t/${id}.png`, name: `${id}.png`, mime: "image/png", bytes: 1, createdAt: 1 }) as SharedImage;
const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
const box = () => screen.getByTestId<HTMLElement>("image-review-composer").querySelector("textarea") as HTMLTextAreaElement;
let disk: UnsentTextStore;

beforeEach(() => {
	_resetUnsentText();
	_resetReviewDrafts();
	HTMLElement.prototype.setPointerCapture = () => {};
	disk = new UnsentTextStore(mkdtempSync(join(tmpdir(), "review-drafts-")));
	request.listUnsentText.mockImplementation(async () => ({ entries: disk.list() }));
	request.saveUnsentText.mockImplementation(async (params: Parameters<UnsentTextStore["save"]>[0]) => {
		const saved = disk.save(params);
		await disk.written(params.key);
		return saved;
	});
	request.addReviewComment.mockReset();
});

async function open(index = 0) {
	const view = render(
		<I18nProvider>
			<TaskImageViewer images={[picture("a"), picture("b")]} initialIndex={index} onClose={vi.fn()} taskId="t1" projectId="p1" task={{ id: "t1" } as never} />
		</I18nProvider>,
	);
	const image = await screen.findByTestId("viewer-main-image");
	Object.defineProperty(image, "naturalWidth", { value: 400, configurable: true });
	Object.defineProperty(image, "naturalHeight", { value: 300, configurable: true });
	(image.parentElement as HTMLElement).getBoundingClientRect = image.getBoundingClientRect = () => rect(0, 0, 400, 300);
	fireEvent.load(image);
	screen.getByTestId("review-markers").getBoundingClientRect = () => rect(0, 0, 400, 300);
	return view;
}
function writeComment() {
	const layer = screen.getByTestId("review-markers");
	fireEvent.pointerDown(layer, { pointerId: 1, clientX: 100, clientY: 100, button: 0 });
	fireEvent.pointerUp(layer, { pointerId: 1, clientX: 100, clientY: 100, button: 0 });
	fireEvent.change(box(), { target: { value: "half a thought" } });
}
/** The page dies without a word and starts again on the same disk. */
async function restart(view: { unmount: () => void }) {
	view.unmount();
	_resetUnsentText();
	_resetReviewDrafts();
	await startUnsentText();
}

describe("a review comment being written", () => {
	it("comes back with its marker on its own picture after a kill, and on no other", async () => {
		const view = await open();
		writeComment();
		await waitFor(() => expect(JSON.stringify(disk.list())).toContain("half a thought"));
		await restart(view);
		const other = await open(1);
		expect(screen.queryByTestId("image-review-composer")).toBeNull();
		other.unmount();
		await open();
		expect(box().value).toBe("half a thought");
		request.addReviewComment.mockResolvedValue({});
		fireEvent.submit(box().form as HTMLFormElement);
		await waitFor(() => expect(request.addReviewComment.mock.calls[0]?.[0].comment).toMatchObject({ body: "half a thought", anchor: { imageId: "a", points: [{ n: 1 }] } }));
		await waitFor(() => expect(disk.list()).toEqual([]));
	});

	it("stays in the box when dev3 refuses the comment", async () => {
		await open();
		writeComment();
		request.addReviewComment.mockRejectedValue(new Error("disk full"));
		await act(async () => void fireEvent.submit(box().form as HTMLFormElement));
		await waitFor(() => expect(box().value).toBe("half a thought"));
		await waitFor(() => expect(JSON.stringify(disk.list())).toContain("half a thought"));
	});
});
