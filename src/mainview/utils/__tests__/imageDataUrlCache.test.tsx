import { render, renderHook, waitFor } from "@testing-library/react";
import {
	DATA_URL_CACHE_MAX,
	DATA_URL_CACHE_MAX_CHARS,
	cacheChars,
	cacheGet,
	cacheSet,
	cacheSize,
	clearDataUrlCache,
	retainDataUrl,
} from "../imageDataUrlCache";
import { useImageDataUrl } from "../useImageDataUrl";
import { api } from "../../rpc";

vi.mock("../../rpc", () => ({
	api: { request: { readImageBase64: vi.fn() } },
}));

beforeEach(() => {
	clearDataUrlCache();
	vi.mocked(api.request.readImageBase64).mockReset();
});

describe("image data URL cache", () => {
	it("stores and retrieves values", () => {
		cacheSet("a", "data-a");
		expect(cacheGet("a")).toBe("data-a");
		expect(cacheGet("missing")).toBeUndefined();
	});

	it("evicts the oldest entries past the entry limit", () => {
		for (let i = 0; i < DATA_URL_CACHE_MAX + 5; i++) cacheSet(`key-${i}`, `val-${i}`);
		expect(cacheSize()).toBe(DATA_URL_CACHE_MAX);
		for (let i = 0; i < 5; i++) expect(cacheGet(`key-${i}`)).toBeUndefined();
		expect(cacheGet(`key-${DATA_URL_CACHE_MAX + 4}`)).toBe(`val-${DATA_URL_CACHE_MAX + 4}`);
	});

	it("promotes a key on read", () => {
		for (let i = 0; i < DATA_URL_CACHE_MAX; i++) cacheSet(`key-${i}`, `val-${i}`);
		cacheGet("key-0");
		cacheSet("new-key", "new-val");
		expect(cacheGet("key-0")).toBe("val-0");
		expect(cacheGet("key-1")).toBeUndefined();
	});

	it("replacing a key keeps one entry and its new size", () => {
		cacheSet("a", "v1");
		cacheSet("a", "v22");
		expect(cacheSize()).toBe(1);
		expect(cacheChars()).toBe(3);
		expect(cacheGet("a")).toBe("v22");
	});

	it("evicts past the character budget even under the entry limit", () => {
		const big = "x".repeat(Math.floor(DATA_URL_CACHE_MAX_CHARS / 3));
		for (let i = 0; i < 4; i++) cacheSet(`shot-${i}`, big);
		expect(cacheSize()).toBe(3);
		expect(cacheChars()).toBeLessThanOrEqual(DATA_URL_CACHE_MAX_CHARS);
		expect(cacheGet("shot-0")).toBeUndefined();
	});

	it("keeps the newest entry even when it alone exceeds the budget", () => {
		cacheSet("small", "s");
		cacheSet("huge", "x".repeat(DATA_URL_CACHE_MAX_CHARS + 1));
		expect(cacheSize()).toBe(1);
		expect(cacheGet("huge")).toBeDefined();
	});
});

describe("pinned entries", () => {
	it("never evicts an image a view still shows", () => {
		const release = retainDataUrl("key-0");
		for (let i = 0; i < DATA_URL_CACHE_MAX + 5; i++) cacheSet(`key-${i}`, `val-${i}`);
		expect(cacheGet("key-0")).toBe("val-0");
		expect(cacheGet("key-1")).toBeUndefined();
		release();
	});

	it("trims back to the limit once the last holder lets go", () => {
		const releases = Array.from({ length: DATA_URL_CACHE_MAX + 5 }, (_, i) => retainDataUrl(`key-${i}`));
		for (let i = 0; i < DATA_URL_CACHE_MAX + 5; i++) cacheSet(`key-${i}`, `val-${i}`);
		expect(cacheSize()).toBe(DATA_URL_CACHE_MAX + 5);
		const second = retainDataUrl("key-0");
		for (const release of releases) release();
		expect(cacheSize()).toBe(DATA_URL_CACHE_MAX);
		expect(cacheGet("key-0")).toBe("val-0");
		second();
		second();
		expect(cacheSize()).toBe(DATA_URL_CACHE_MAX);
	});
});

describe("useImageDataUrl", () => {
	// A shared-outputs panel mounts every thumbnail at once; a plain LRU smaller than the
	// panel evicted its own first images and read all of them again on every remount.
	it("does not re-read a whole panel of more images than the limit when it remounts", async () => {
		const count = DATA_URL_CACHE_MAX + 10;
		vi.mocked(api.request.readImageBase64).mockImplementation(async ({ path }) => ({ dataUrl: `data:image/png;base64,${path}` }));
		const loaded = new Set<string>();
		function Thumb({ path }: { path: string }) {
			const { dataUrl } = useImageDataUrl(path);
			if (dataUrl) loaded.add(path);
			return null;
		}
		const Panel = () => <>{Array.from({ length: count }, (_, i) => <Thumb key={i} path={`/shot-${i}.png`} />)}</>;
		const first = render(<Panel />);
		await waitFor(() => expect(loaded.size).toBe(count));
		expect(cacheSize()).toBe(count);
		first.unmount();
		expect(cacheSize()).toBe(DATA_URL_CACHE_MAX);
		loaded.clear();
		render(<Panel />);
		await waitFor(() => expect(loaded.size).toBe(count));
		expect(api.request.readImageBase64).toHaveBeenCalledTimes(count + (count - DATA_URL_CACHE_MAX));
	});

	// Every thumbnail ever shown used to stay in memory for the whole session.
	it("does not keep more images than the shared cache allows", async () => {
		vi.mocked(api.request.readImageBase64).mockImplementation(async ({ path }) => ({ dataUrl: `data:image/png;base64,${path}` }));
		const { result, rerender } = renderHook(({ path }) => useImageDataUrl(path), { initialProps: { path: "/img-0.png" } });
		for (let i = 0; i < DATA_URL_CACHE_MAX + 10; i++) {
			rerender({ path: `/img-${i}.png` });
			await waitFor(() => expect(result.current.dataUrl).toBe(`data:image/png;base64,/img-${i}.png`));
		}
		expect(cacheSize()).toBe(DATA_URL_CACHE_MAX);
	});

	it("serves a cached image without reading it again", async () => {
		cacheSet("/cached.png", "data:image/png;base64,AAAA");
		const { result } = renderHook(() => useImageDataUrl("/cached.png"));
		expect(result.current.dataUrl).toBe("data:image/png;base64,AAAA");
		expect(result.current.loading).toBe(false);
		expect(api.request.readImageBase64).not.toHaveBeenCalled();
	});
});
