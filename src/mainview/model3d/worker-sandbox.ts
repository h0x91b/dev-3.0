/**
 * What a model may reach while it is parsed: the files the page handed over, and nothing else. Loaders ask for
 * addresses the model names, so every one is resolved here, and the worker's own network calls are taken away.
 */
import { LoadingManager } from "three";

/** No scheme a browser can fetch: a loader that gets it reports the file as not loaded. */
const ABSENT = "dev3-absent:file";
const LOCAL = /^(?:blob|data):/i;

const lastPart = (path: string) => path.slice(path.lastIndexOf("/") + 1);

function plain(url: string): string {
	let path = url.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "").replace(/[?#].*$/, "");
	try {
		path = decodeURIComponent(path);
	} catch {
		// Not encoded: use it as written.
	}
	return path;
}

export class ModelFileSpace {
	readonly manager = new LoadingManager();
	readonly missing = new Set<string>();
	readonly external = new Set<string>();
	private readonly byPath = new Map<string, Blob>();
	private readonly byName = new Map<string, Blob>();
	private readonly urls = new Map<Blob, string>();
	private pending = 0;
	private waiters: (() => void)[] = [];

	constructor(files: readonly { name: string; bytes: ArrayBuffer }[], onProgress: (done: number, total: number) => void) {
		for (const { name, bytes } of files) {
			const blob = new Blob([bytes]);
			this.byPath.set(name, blob);
			this.byName.set(lastPart(name).toLowerCase(), blob);
		}
		this.manager.setURLModifier((url) => this.resolve(url));
		const { itemStart, itemEnd } = this.manager;
		let done = 0;
		let total = 0;
		this.manager.itemStart = (url) => {
			this.pending++;
			total++;
			itemStart(url);
		};
		this.manager.itemEnd = (url) => {
			itemEnd(url);
			onProgress(++done, total);
			if (--this.pending === 0) for (const wake of this.waiters.splice(0)) wake();
		};
	}

	blob(url: string): Blob | undefined {
		const path = plain(url);
		return this.byPath.get(path) ?? this.byName.get(lastPart(path).toLowerCase());
	}

	/** An address a loader may fetch: one of the model's own files, or bytes already inside it. */
	resolve(url: string): string {
		if (LOCAL.test(url)) return url;
		if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(url) && !/^file:/i.test(url)) {
			this.external.add(url);
			return ABSENT;
		}
		const blob = this.blob(url);
		if (!blob) {
			this.missing.add(lastPart(plain(url)) || url);
			return ABSENT;
		}
		let local = this.urls.get(blob);
		if (!local) this.urls.set(blob, (local = URL.createObjectURL(blob)));
		return local;
	}

	/** Resolves when every file the loaders asked for has arrived or failed. */
	idle(): Promise<void> {
		return this.pending === 0 ? Promise.resolve() : new Promise((resolve) => this.waiters.push(resolve));
	}
}

const NETWORK = ["XMLHttpRequest", "WebSocket", "EventSource", "WebTransport", "importScripts", "indexedDB", "caches"];

/** Leaves the worker able to read bytes it already holds, and no way to reach anything else. */
export function closeNetwork(scope: Record<string, unknown> & { fetch: typeof fetch }): void {
	const readLocal = scope.fetch.bind(scope);
	const local = (input: RequestInfo | URL, init?: RequestInit) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		return LOCAL.test(url) ? readLocal(input, init) : Promise.reject(new TypeError("A model cannot load anything from outside itself"));
	};
	Object.defineProperty(scope, "fetch", { value: local, configurable: false, writable: false });
	for (const name of NETWORK) {
		try {
			Object.defineProperty(scope, name, { value: undefined, configurable: false, writable: false });
		} catch {
			// Not in this engine.
		}
	}
}

/**
 * The `<img>` that `TextureLoader` creates, in a worker that has no DOM. It keeps the file, so the picture can be
 * decoded once the texture says whether it is flipped.
 */
export class WorkerImage {
	width = 0;
	height = 0;
	complete = false;
	crossOrigin = "";
	file: Blob | null = null;
	bitmap: ImageBitmap | null = null;
	private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

	addEventListener(type: string, listener: (event: unknown) => void): void {
		this.listeners.set(type, (this.listeners.get(type) ?? new Set()).add(listener));
	}

	removeEventListener(type: string, listener: (event: unknown) => void): void {
		this.listeners.get(type)?.delete(listener);
	}

	set src(url: string) {
		void this.read(url).then(
			() => this.tell("load"),
			(error) => this.tell("error", error),
		);
	}

	private async read(url: string): Promise<void> {
		this.file = await (await fetch(url)).blob();
		this.bitmap = await decodePicture(this.file, false);
		this.width = this.bitmap.width;
		this.height = this.bitmap.height;
		this.complete = true;
	}

	private tell(type: string, detail?: unknown): void {
		// `ImageLoader` reads the picture from `this`.
		for (const listener of [...(this.listeners.get(type) ?? [])]) listener.call(this, detail);
	}
}

/** The picture's own numbers: no colour profile applied, no alpha multiplied in, because a map may hold data. */
export function decodePicture(file: Blob, flipped: boolean): Promise<ImageBitmap> {
	return createImageBitmap(file, { imageOrientation: flipped ? "flipY" : "from-image", premultiplyAlpha: "none", colorSpaceConversion: "none" });
}
