import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import TaskImageViewer from "../TaskImageViewer";
import { I18nProvider } from "../../i18n";
import { _resetReviewDrafts } from "../../review/review-drafts";
import { setShortcutOverrides } from "../../keymap-store";
import type { SharedImage } from "../../../shared/types";

vi.mock("../../rpc", () => ({
	api: { request: new Proxy({} as Record<string, unknown>, { get: (known, name: string) => (known[name] ??= vi.fn(async () => {
		if (name !== "readImageBase64") return {};
		return { dataUrl: "data:image/png;base64,AAAA" };
	})) }) },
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
	_resetReviewDrafts();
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
	it("shrinks a width-filled capture to the whole picture and a small image to native pixels", async () => {
		const user = userEvent.setup();
		const image = await openImage();
		const stage = image.parentElement as HTMLElement;
		stage.getBoundingClientRect = () => rect(0, 0, 1200, 550);
		Object.defineProperty(image, "naturalWidth", { value: 240, configurable: true });
		Object.defineProperty(image, "naturalHeight", { value: 1100, configurable: true });
		image.getBoundingClientRect = () => {
			const scale = Number(image.style.width.match(/([\d.]+) \*|\* ([\d.]+)\)/)?.slice(1).find(Boolean) ?? 1);
			return rect(0, 0, 1200 * scale, 5500 * scale);
		};
		fireEvent.load(image);
		expect(image.getBoundingClientRect().width).toBeCloseTo(480);
		await user.keyboard("0");
		expect(image.getBoundingClientRect().width).toBeCloseTo(1200);
		const minus = screen.getByTestId("media-zoom-out");
		for (let i = 0; i < 7; i++) await user.click(minus);
		expect(image.getBoundingClientRect().height).toBeCloseTo(550);
		await user.keyboard("{ArrowRight}");
		const small = await screen.findByTestId("viewer-main-image");
		Object.defineProperty(small, "naturalWidth", { value: 120, configurable: true });
		Object.defineProperty(small, "naturalHeight", { value: 55, configurable: true });
		fireEvent.load(small);
		expect(view(small)[2] * 1200).toBeCloseTo(240);
		await user.keyboard("-------");
		expect(view(small)[2] * 1200).toBeCloseTo(120);
	});

	it("zooms with the buttons and keys while annotating with the comments open", async () => {
		const { image } = await openFitted();
		fireEvent.click(screen.getByTestId("image-viewer-comment"));
		zoomIn();
		expect(view(image)[2]).toBeCloseTo(1.5);
		fireEvent.keyDown(window, { key: "+", code: "Equal", shiftKey: true });
		expect(view(image)[2]).toBeCloseTo(2.25);
		fireEvent.keyDown(window, { key: "-", code: "Minus" });
		expect(view(image)[2]).toBeCloseTo(1.5);
		fireEvent.keyDown(window, { key: "0", code: "Digit0" });
		expect(view(image)[2]).toBe(1);
		fireEvent.keyDown(window, { key: "+", code: "NumpadAdd" });
		expect(view(image)[2]).toBeCloseTo(1.5);
	});

	it("follows a WebKit trackpad pinch, which never arrives as a wheel", async () => {
		const { image, stage } = await openFitted(400);
		const gesture = (type: string, scale: number) => fireEvent(stage, Object.assign(new Event(type, { bubbles: true, cancelable: true }), { scale, clientX: 200, clientY: 150 }));
		gesture("gesturestart", 1);
		gesture("gesturechange", 1.5);
		gesture("gesturechange", 2);
		expect(view(image)[2]).toBeCloseTo(2);
	});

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

	it("leaves a typed + to the shortcut that owns its physical key, like the German thicker-line key", async () => {
		const { image } = await openFitted();
		fireEvent.keyDown(window, { key: "d", code: "KeyD" });
		fireEvent.keyDown(window, { key: "+", code: "BracketRight" });
		expect(view(image)[2]).toBe(1);
		expect(screen.getByTestId("stroke-width-thick")).toHaveAttribute("aria-checked", "true");
	});

	it("does not pinch with a finger whose lift was never reported", async () => {
		const { image, stage, layer } = await openFitted();
		fireEvent.pointerDown(layer, { ...touch(1, 150, 150), isPrimary: true });
		fireEvent.keyDown(window, { key: "m", code: "KeyM" });
		fireEvent.pointerUp(document, { ...touch(1, 150, 150), isPrimary: true });
		fireEvent.pointerDown(stage, { ...touch(2, 160, 150), isPrimary: true });
		fireEvent.pointerMove(stage, { ...touch(2, 180, 150), isPrimary: true });
		expect(view(image)[2]).toBe(1);
	});

	it("keeps the first marked spot of a zoomed comparison in place when the comments open", async () => {
		const { image, resize } = await openCompare();
		Object.defineProperty(image, "naturalWidth", { value: 500, configurable: true });
		Object.defineProperty(image, "naturalHeight", { value: 400, configurable: true });
		fireEvent.load(image);
		zoomIn(); zoomIn();
		const layer = screen.getAllByTestId("review-markers")[0];
		const px = (side: "left" | "top" | "width" | "height") => parseFloat(layer.style[side]);
		const middle = () => px("left") + 0.5 * px("width");
		fireEvent.wheel(screen.getByTestId("compare-pane-a"), { deltaX: 100, deltaY: 0 });
		layer.getBoundingClientRect = () => rect(px("left"), px("top"), px("width"), px("height"));
		const before = middle();
		fireEvent.pointerDown(layer, { button: 0, clientX: before, clientY: 200, pointerId: 1, pointerType: "mouse" });
		resize(400);
		expect(middle()).toBeCloseTo(before, 0);
		// Only that one resize is held: a later pan stays where the user put it.
		fireEvent.wheel(screen.getByTestId("compare-pane-a"), { deltaX: 30, deltaY: 0 });
		expect(middle()).toBeCloseTo(before - 30, 0);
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

	it.each([["a Nordic +", "+", "Minus", 2.25], ["a Turkish -", "-", "Equal", 1]])("follows the typed sign when its key is bound to the opposite zoom (%s)", async (_name, key, code, scale) => {
		const { image } = await openFitted();
		zoomIn();
		fireEvent.keyDown(window, { key, code });
		expect(view(image)[2]).toBeCloseTo(scale);
	});

	it.each([
		["zoom in moved to 0, reset cleared", { "media-zoom-reset": { primary: null, alias: null }, "media-zoom-in": { primary: "Digit0", alias: null } }, "0", "Digit0", 2.25],
		["zoom in on a key that types - on a French keyboard", { "media-zoom-in": { primary: "Digit6", alias: null } }, "-", "Digit6", 2.25],
		["zoom in cleared", { "media-zoom-in": { primary: null, alias: null } }, "+", "Equal", 1.5],
		["only the second zoom out key changed, + typed on its first", { "media-zoom-out": { alias: "KeyO" } }, "+", "Minus", 2.25],
		["zoom in cleared, + typed on the zoom out key", { "media-zoom-in": { primary: null, alias: null } }, "+", "Minus", 1.5],
	])("follows the user's own zoom shortcuts over the typed sign (%s)", async (_name, overrides, key, code, scale) => {
		setShortcutOverrides(overrides);
		try {
			const { image } = await openFitted();
			zoomIn();
			fireEvent.keyDown(window, { key, code });
			expect(view(image)[2]).toBeCloseTo(scale);
		} finally {
			setShortcutOverrides({});
		}
	});
});
