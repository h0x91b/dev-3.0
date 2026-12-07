/**
 * Base64 data URLs of local images, keyed by absolute path, shared by every
 * thumbnail and the lightbox so a file is read from disk once.
 *
 * Bounded twice: by entry count, and by total characters, because one Retina
 * screenshot is several megabytes of base64 and agents share them all day.
 * The newest entry always stays, even when it alone exceeds the character budget.
 */
export const DATA_URL_CACHE_MAX = 30;
export const DATA_URL_CACHE_MAX_CHARS = 64 * 1024 * 1024;

const dataUrlCache = new Map<string, string>();
let cachedChars = 0;

/** Move key to the most-recently-used end and evict the oldest past either limit. */
export function cacheSet(key: string, value: string): void {
	const previous = dataUrlCache.get(key);
	if (previous !== undefined) {
		dataUrlCache.delete(key);
		cachedChars -= previous.length;
	}
	dataUrlCache.set(key, value);
	cachedChars += value.length;
	while (dataUrlCache.size > 1 && (dataUrlCache.size > DATA_URL_CACHE_MAX || cachedChars > DATA_URL_CACHE_MAX_CHARS)) {
		const [oldest, oldValue] = dataUrlCache.entries().next().value!;
		dataUrlCache.delete(oldest);
		cachedChars -= oldValue.length;
	}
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

export function cacheSize(): number {
	return dataUrlCache.size;
}

/** Total characters held, for diagnostics and tests. */
export function cacheChars(): number {
	return cachedChars;
}

export function clearDataUrlCache(): void {
	dataUrlCache.clear();
	cachedChars = 0;
}
