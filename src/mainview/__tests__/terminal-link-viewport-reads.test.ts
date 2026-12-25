// Counts full-screen WASM copies on the REAL ghostty-web terminal. Array-backed
// buffer mocks make every row read free, which is how a repaint that copied the
// whole screen once per row (2 × 70 copies at 221×70, #1962) went unnoticed.
import { init, Terminal } from "ghostty-web";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createDeepLinkProvider } from "../terminal-deep-links";
import { createFilePathLinkProvider, type BufferRange } from "../terminal-file-links";
import { sharedScanLinks } from "../terminal-link-underlines";

const COLS = 100;
const ROWS = 30;
const LONG_PATH = `/work/${Array.from({ length: 14 }, (_, i) => `segment-${i}`).join("/")}/final.ts`;
const DEEP_LINK = "dev3://task/aade54c6-ff41-42ec-a904-2e5184b18ab0";

function stubCanvas(): void {
	const metrics = { width: 8, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 3, fontBoundingBoxAscent: 11, fontBoundingBoxDescent: 3 };
	const fake = new Proxy({} as Record<PropertyKey, unknown>, {
		get: (target, key) => {
			if (key in target) return target[key];
			if (key === "measureText") return () => metrics;
			if (key === "getImageData" || key === "createImageData") return () => ({ data: new Uint8ClampedArray(4) });
			return () => {};
		},
		set: (target, key, value) => {
			target[key] = value;
			return true;
		},
	});
	(HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => fake;
}

const open: Terminal[] = [];

function openTerminal() {
	const term = new Terminal({ cols: COLS, rows: ROWS, scrollback: 1000 });
	term.open(document.body.appendChild(document.createElement("div")));
	open.push(term);
	const wasm = term.wasmTerm!;
	const real = wasm.getViewport.bind(wasm);
	const reads = { count: 0 };
	wasm.getViewport = () => {
		reads.count += 1;
		return real();
	};
	const write = (data: string) => new Promise<void>((done) => term.write(data, () => done()));
	return { term, reads, write };
}

function providers(term: Terminal) {
	const filePaths = createFilePathLinkProvider({
		term,
		resolvePaths: async (paths) => Object.fromEntries(paths.map((p) => [p, p.includes("/") ? { path: p, kind: "file" as const } : null])),
		onActivate: () => {},
	});
	const deepLinks = createDeepLinkProvider({ term, onActivate: () => {} });
	return { filePaths, deepLinks };
}

function screenRows(term: Terminal): number[] {
	const scrollback = term.buffer.active.length - term.rows;
	return Array.from({ length: term.rows }, (_, row) => scrollback + row);
}

const vendorProviders = new WeakMap<Terminal, ReturnType<typeof providers>>();

/** The same links read through the vendor's own per-row `getLine`, as before #1962. */
function vendorPathLinks(term: Terminal, ys: number[]): BufferRange[] {
	let pair = vendorProviders.get(term);
	if (!pair) {
		// No `wasmTerm`: every row goes through `buffer.active.getLine`.
		pair = providers({ buffer: term.buffer } as Terminal);
		vendorProviders.set(term, pair);
	}
	return [...pair.filePaths.linksForRows(ys), ...pair.deepLinks.linksForRows(ys)];
}

const key = (r: BufferRange) => `${r.start.y}:${r.start.x}-${r.end.y}:${r.end.x}`;

async function fillScreen(write: (data: string) => Promise<void>, lines = ROWS) {
	for (let i = 0; i < lines; i++) {
		const kind = i % 4;
		if (kind === 0) await write(`  read src/mainview/file-${i}.ts:${i} and moved on\r\n`);
		else if (kind === 1) await write(`  ${LONG_PATH}\r\n`); // wider than COLS: soft-wraps
		else if (kind === 2) await write(`open ${DEEP_LINK} to review\r\n`);
		else await write(`plain prose with no links at all, line ${i}\r\n`);
	}
}

/** Resolve every candidate once, so the scans below see links, not just queued lookups. */
async function warm(feed: (ys: number[]) => BufferRange[], ys: number[]) {
	feed(ys);
	await new Promise((r) => setTimeout(r, 40));
}

beforeAll(async () => {
	await init();
	stubCanvas();
});

afterEach(() => {
	for (const term of open.splice(0)) term.dispose();
});

describe("link underline scans on the real terminal", () => {
	it("finds exactly the links the vendor's per-row reads find, wrapped paths and deep links included", async () => {
		const { term, write } = openTerminal();
		await fillScreen(write, ROWS * 2);
		const { filePaths, deepLinks } = providers(term);
		const feed = sharedScanLinks(term, [filePaths, deepLinks]);
		await warm(feed, screenRows(term));
		await warm((ys) => vendorPathLinks(term, ys), screenRows(term));

		const ours = feed(screenRows(term));
		// A wrapped path is one link split across two rows of the screen.
		const wrapped = ours.filter((r) => r.start.x === 0 && r.end.x > 10);
		expect(wrapped.length).toBeGreaterThan(0);
		expect(ours.map(key).sort()).toEqual(vendorPathLinks(term, screenRows(term)).map(key).sort());
	});
});

