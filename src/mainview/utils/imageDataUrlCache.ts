// Base64 data URLs of local images by absolute path, shared by thumbnails and the lightbox.
// The limits bound images nobody shows: an entry a mounted view holds is pinned, since its
// string lives on in React state anyway. The newest entry always stays.
export const DATA_URL_CACHE_MAX = 30;
export const DATA_URL_CACHE_MAX_CHARS = 64 * 1024 * 1024;

const dataUrlCache = new Map<string, string>();
const pins = new Map<string, number>();
let cachedChars = 0;

function overLimit(): boolean {
	return dataUrlCache.size > DATA_URL_CACHE_MAX || cachedChars > DATA_URL_CACHE_MAX_CHARS;
}

/** Evict least-recently-used unpinned entries, never `keep`, until within both limits. */
function trim(keep?: string): void {
	if (!overLimit()) return;
	for (const [key, value] of dataUrlCache) {
		if (key === keep || pins.has(key)) continue;
		dataUrlCache.delete(key);
		cachedChars -= value.length;
		if (!overLimit()) return;
	}
}

/** Move key to the most-recently-used end and evict past either limit. */
export function cacheSet(key: string, value: string): void {
	const previous = dataUrlCache.get(key);
	if (previous !== undefined) {
		dataUrlCache.delete(key);
		cachedChars -= previous.length;
	}
	dataUrlCache.set(key, value);
	cachedChars += value.length;
	trim(key);
}

/** Read a key and mark it recently used. */
export function cacheGet(key: string): string | undefined {
	const value = dataUrlCache.get(key);
	if (value !== undefined) {
		dataUrlCache.delete(key);
		dataUrlCache.set(key, value);
	}
	return value;
}

export function cacheHas(key: string): boolean {
	return dataUrlCache.has(key);
}

/**
 * Keep `key` while a view shows it. Without this, a panel mounting more images than
 * the limit evicts its own first ones, and every remount reads them all again.
 */
export function retainDataUrl(key: string): () => void {
	pins.set(key, (pins.get(key) ?? 0) + 1);
	let released = false;
	return () => {
		if (released) return;
		released = true;
		const count = (pins.get(key) ?? 1) - 1;
		if (count > 0) pins.set(key, count);
		else pins.delete(key);
		trim();
	};
}

/** Entry count; a diagnostics hook. */
export function cacheSize(): number {
	return dataUrlCache.size;
}

/** Characters held; a diagnostics hook. */
export function cacheChars(): number {
	return cachedChars;
}

export function clearDataUrlCache(): void {
	dataUrlCache.clear();
	pins.clear();
	cachedChars = 0;
}
