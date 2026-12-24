import { act, fireEvent, render, screen } from "@testing-library/react";
import TaskImageViewer from "../TaskImageViewer";
import { I18nProvider } from "../../i18n";
import type { SharedImage } from "../../../shared/types";

vi.mock("../../rpc", () => ({
	api: { request: new Proxy({} as Record<string, unknown>, { get: (known, name: string) => (known[name] ??= vi.fn(async () => (name === "readImageBase64" ? { dataUrl: "data:image/png;base64,AAAA" } : {}))) }) },
}));

const img = (id: string) => ({ id, storedPath: `/w/${id}.png`, originalPath: `/t/${id}.png`, name: `${id}.png`, mime: "image/png", bytes: 1, createdAt: 1 }) as SharedImage;
const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
const touch = (pointerId: number, clientX: number, clientY: number) => ({ pointerId, clientX, clientY, button: 0, pointerType: "touch" });
const zoomIn = () => fireEvent.click(screen.getByTestId("media-zoom-in"));
/** The picture's transform as [x, y, scale]. */
const view = (el: HTMLElement) => el.style.transform.match(/translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+)\)/)!.slice(1).map(Number);

let resizeCallbacks: (() => void)[] = [];
const resized = () => act(() => resizeCallbacks.forEach((callback) => callback()));

beforeEach(() => {
	localStorage.removeItem("dev3-media-annotate");
	resizeCallbacks = [];
	HTMLElement.prototype.setPointerCapture = () => {};
	vi.stubGlobal("ResizeObserver", class {
		constructor(callback: () => void) { resizeCallbacks.push(callback); }
		observe() {}
		unobserve() {}
		disconnect() {}
	});
});
afterEach(() => { vi.unstubAllGlobals(); });

async function openImage() {
	render(
		<I18nProvider>
			<TaskImageViewer images={[img("a"), img("b")]} initialIndex={0} onClose={vi.fn()} taskId="t1" projectId="p1" task={{ id: "t1" } as never} />
		</I18nProvider>,
	);
	return screen.findByTestId("viewer-main-image");
}

/** A 400x300 stage; a 200x300 picture leaves 100px of empty margin on each side. */
async function openFitted(naturalWidth = 200) {
	const image = await openImage();
	Object.defineProperty(image, "naturalWidth", { value: naturalWidth, configurable: true });
	Object.defineProperty(image, "naturalHeight", { value: 300, configurable: true });
	const stage = image.parentElement as HTMLElement;
	stage.getBoundingClientRect = image.getBoundingClientRect = () => rect(0, 0, 400, 300);
	fireEvent.load(image);
	const layer = screen.getByTestId("review-markers");
	layer.getBoundingClientRect = () => rect(100, 0, 200, 300);
	return { image, stage, layer };
}

async function openCompare() {
	await openImage();
	fireEvent.keyDown(window, { key: "v", code: "KeyV" });
	const image = await screen.findByTestId("compare-a-image");
	let width = 500;
	for (const side of ["a", "b"]) screen.getByTestId(`compare-pane-${side}`).getBoundingClientRect = () => rect(0, 0, width, 400);
	resized();
	return { image, resize: (next: number) => { width = next; resized(); } };
}

describe("TaskImageViewer zoom", () => {
	it("keeps the spot just marked on a zoomed tall picture in place, sideways too, when the comments open", async () => {
		const image = await openImage();
		const stage = image.parentElement as HTMLElement;
		const stageWidth = () => (screen.queryByTestId("image-review") ? 700 : 1000);
		const width = () => stageWidth() * Number(image.style.width.match(/([\d.]+) \*|\* ([\d.]+)\)/)?.slice(1).find(Boolean) ?? 1);
		stage.getBoundingClientRect = () => rect(0, 0, stageWidth(), 600);
		image.getBoundingClientRect = () => rect(-stage.scrollLeft, -stage.scrollTop, width(), width() * 4);
		Object.defineProperty(image, "naturalWidth", { value: 1000, configurable: true });
		Object.defineProperty(image, "naturalHeight", { value: 4000, configurable: true });
		fireEvent.load(image);
		zoomIn(); zoomIn(); zoomIn();
		stage.scrollLeft = 1500;
		stage.scrollTop = 1000;
		fireEvent.scroll(stage);
		const layer = screen.getByTestId("review-markers");
		layer.getBoundingClientRect = () => image.getBoundingClientRect();
		const before = image.getBoundingClientRect();
		const spot = { x: (500 - before.left) / before.width, y: (300 - before.top) / before.height };
		fireEvent.pointerDown(layer, { button: 0, clientX: 500, clientY: 300, pointerId: 1, pointerType: "mouse" });
		const after = image.getBoundingClientRect();
		expect(after.width).toBeLessThan(before.width);
		expect(after.top + spot.y * after.height).toBeCloseTo(300, 0);
		expect(after.left + spot.x * after.width).toBeCloseTo(500, 0);
	});

	it.each([["beside the picture first", true], ["on the picture first", false]])("places no marker when a pinch has one finger beside the picture (%s)", async (_name, marginFirst) => {
		const { stage, layer } = await openFitted();
		const onMargin = () => fireEvent.pointerDown(stage, touch(1, 50, 150));
		const onPicture = () => fireEvent.pointerDown(layer, touch(2, 150, 150));
		if (marginFirst) { onMargin(); onPicture(); } else { onPicture(); onMargin(); }
		fireEvent.pointerMove(stage, touch(1, 10, 150));
		fireEvent.pointerUp(layer, touch(2, 150, 150));
		fireEvent.pointerUp(stage, touch(1, 10, 150));
		expect(screen.queryAllByTestId("review-marker")).toHaveLength(0);
		// The next plain tap still marks.
		fireEvent.pointerDown(layer, touch(3, 150, 150));
		fireEvent.pointerUp(layer, touch(3, 150, 150));
		expect(screen.queryAllByTestId("review-marker")).toHaveLength(1);
	});

	it("pulls a compared picture back to its edge when the panes get narrower", async () => {
		const { image, resize } = await openCompare();
		zoomIn(); zoomIn();
		fireEvent.wheel(screen.getByTestId("compare-pane-a"), { deltaX: -5000, deltaY: 0 });
		const [x, , scale] = view(image);
		expect(x).toBeCloseTo((500 * scale - 500) / 2);
		resize(300);
		expect(view(image)[0]).toBeLessThanOrEqual((300 * scale - 300) / 2);
	});

	it("turns zoom-in off at the maximum while comparing", async () => {
		const { image } = await openCompare();
		for (let i = 0; i < 8; i++) zoomIn();
		expect(view(image)[2]).toBe(6);
		expect(screen.getByTestId("media-zoom-in")).toHaveAttribute("aria-disabled", "true");
	});

	it.each([["the number pad", "NumpadAdd", "NumpadSubtract"], ["a German keyboard", "BracketRight", "Slash"]])("zooms with the typed + and - of %s", async (_name, plus, minus) => {
		const { image } = await openFitted();
		fireEvent.keyDown(window, { key: "+", code: plus });
		expect(view(image)[2]).toBeCloseTo(1.5);
		fireEvent.keyDown(window, { key: "-", code: minus });
		expect(view(image)[2]).toBeCloseTo(1);
	});

	it("pans sideways with Shift and a wheel that reports only a vertical delta", async () => {
		const { image, stage } = await openFitted();
		for (let i = 0; i < 4; i++) zoomIn();
		// The test DOM drops modifier keys from a WheelEvent.
		fireEvent(stage, Object.assign(new Event("wheel", { bubbles: true, cancelable: true }), { deltaY: 50, deltaX: 0, shiftKey: true }));
		expect(view(image)[0]).toBeCloseTo(-50);
		expect(view(image)[1]).toBeCloseTo(0);
	});

	it("does not carry a pinch in progress over to the next picture", async () => {
		const { stage } = await openFitted(400);
		fireEvent.keyDown(window, { key: "m", code: "KeyM" });
		fireEvent.pointerDown(stage, touch(1, 150, 150));
		fireEvent.pointerDown(stage, touch(2, 250, 150));
		fireEvent.pointerMove(stage, touch(2, 350, 150));
		fireEvent.keyDown(window, { key: "ArrowRight", code: "ArrowRight" });
		fireEvent.pointerMove(stage, touch(2, 351, 150));
		expect(view(screen.getByTestId("viewer-main-image"))[2]).toBe(1);
	});

	it("lets the bottom of a zoomed picture be scrolled clear of the zoom buttons", async () => {
		const { image, stage } = await openFitted(400);
		zoomIn();
		fireEvent.wheel(stage, { deltaY: 5000, deltaX: 0 });
		const [, y, scale] = view(image);
		const bottomEdge = 150 + y + (300 * scale) / 2;
		expect(bottomEdge).toBeLessThanOrEqual(300 - 56);
	});

	it("leaves a press on the stage's own scrollbar to the browser", async () => {
		const { image, stage } = await openFitted(400);
		Object.defineProperty(image, "naturalHeight", { value: 1600, configurable: true });
		fireEvent.load(image);
		fireEvent.keyDown(window, { key: "m", code: "KeyM" });
		zoomIn();
		Object.defineProperty(stage, "clientWidth", { value: 385, configurable: true });
		Object.defineProperty(stage, "clientHeight", { value: 285, configurable: true });
		const capture = vi.fn();
		stage.setPointerCapture = capture;
		fireEvent.pointerDown(stage, { pointerId: 1, pointerType: "mouse", button: 0, clientX: 392, clientY: 100 });
		expect(capture).not.toHaveBeenCalled();
		fireEvent.pointerDown(stage, { pointerId: 1, pointerType: "mouse", button: 0, clientX: 200, clientY: 100 });
		expect(capture).toHaveBeenCalledTimes(1);
	});
});
