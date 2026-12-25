import { renderHook, waitFor } from "@testing-library/react";
import { DATA_URL_CACHE_MAX, cacheGet, cacheSet, cacheSize, clearDataUrlCache, retainDataUrl } from "../imageDataUrlCache";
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
	it("evicts the oldest entries past the entry limit", () => {
		for (let i = 0; i < DATA_URL_CACHE_MAX + 5; i++) cacheSet(`key-${i}`, `val-${i}`);
		expect(cacheSize()).toBe(DATA_URL_CACHE_MAX);
		for (let i = 0; i < 5; i++) expect(cacheGet(`key-${i}`)).toBeUndefined();
		expect(cacheGet(`key-${DATA_URL_CACHE_MAX + 4}`)).toBe(`val-${DATA_URL_CACHE_MAX + 4}`);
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
});
