/**
 * Where Mermaid draws: a hidden same-origin iframe whose own Content-Security-Policy lets nothing load
 * (`default-src 'none'`). Mermaid measures text in a live document, so labels from a reply are laid out there,
 * never in the app's document, where an `<img>` in a label would fetch the moment it is parsed. Mermaid itself
 * runs in the iframe's realm too (its IIFE build, injected with a nonce), so its DOM calls all land there.
 * The frame is created on the first diagram and removed after IDLE_MS without one: the library is ~3 MB of heap.
 */

interface MermaidApi {
	initialize(config: Record<string, unknown>): void;
	render(id: string, text: string): Promise<{ svg: string }>;
	parse(text: string, options?: { suppressErrors?: boolean }): Promise<unknown>;
}

export type MermaidRenderResult = { ok: true; svg: string } | { ok: false; error: string };

const IDLE_MS = 60_000;

let frame: Promise<{ iframe: HTMLIFrameElement; mermaid: MermaidApi }> | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let queue: Promise<unknown> = Promise.resolve();
let pending = 0;

function randomNonce(): string {
	const bytes = new Uint8Array(16);
	crypto.getRandomValues(bytes);
	return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The frame's own policy: its inline scripts only with this nonce, inline styles, and no network of any kind. */
export function hostPolicy(nonce: string): string {
	return `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'`;
}

async function createFrame(): Promise<{ iframe: HTMLIFrameElement; mermaid: MermaidApi }> {
	const { default: library } = await import("mermaid/dist/mermaid.min.js?raw");
	const nonce = randomNonce();
	const iframe = document.createElement("iframe");
	iframe.setAttribute("aria-hidden", "true");
	iframe.setAttribute("tabindex", "-1");
	iframe.setAttribute("inert", "");
	iframe.dataset.dev3MermaidHost = "";
	// Laid out (text is measured) but never seen or reached.
	iframe.style.cssText = "position:fixed;left:-20000px;top:0;width:1600px;height:1200px;border:0;visibility:hidden;pointer-events:none;contain:strict;";
	const font = getComputedStyle(document.body).fontFamily.replace(/[<>{};]/g, "").replace(/"/g, "'");
	iframe.srcdoc = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${hostPolicy(nonce)}"><style>body{margin:0;font-family:${font};font-size:14px}</style></head><body></body></html>`;
	const loaded = new Promise<void>((resolve) => iframe.addEventListener("load", () => resolve(), { once: true }));
	document.body.appendChild(iframe);
	await loaded;
	const doc = iframe.contentDocument;
	const win = iframe.contentWindow as (Window & { mermaid?: MermaidApi }) | null;
	if (!doc || !win) throw new Error("diagram host unavailable");
	const script = doc.createElement("script");
	script.setAttribute("nonce", nonce);
	script.textContent = library;
	doc.head.appendChild(script);
	if (!win.mermaid) throw new Error("diagram library failed to start");
	return { iframe, mermaid: win.mermaid };
}

function scheduleIdle(): void {
	if (idleTimer) clearTimeout(idleTimer);
	idleTimer = setTimeout(() => {
		idleTimer = null;
		if (pending > 0 || !frame) return;
		const current = frame;
		frame = null;
		void current.then(({ iframe }) => iframe.remove(), () => {});
	}, IDLE_MS);
}

function messageOf(err: unknown): string {
	const text = err instanceof Error ? err.message : typeof err === "string" ? err : (err as { message?: string })?.message ?? String(err);
	return text.split("\n").slice(0, 6).join("\n").slice(0, 600);
}

/**
 * Draw one diagram. Calls are serialized (Mermaid keeps global state) and each one initializes with its own
 * configuration, so two themes never mix.
 */
export function renderMermaid(id: string, source: string, config: Record<string, unknown>): Promise<MermaidRenderResult> {
	pending++;
	if (idleTimer) clearTimeout(idleTimer);
	const run = queue.then(async (): Promise<MermaidRenderResult> => {
		try {
			frame ??= createFrame();
			const { mermaid, iframe } = await frame;
			mermaid.initialize({ ...config, startOnLoad: false });
			await mermaid.parse(source);
			const { svg } = await mermaid.render(id, source);
			// Mermaid leaves its scratch container behind when a render throws; never let them pile up.
			iframe.contentDocument?.querySelectorAll(`[id^="d${id}"], #${CSS.escape(id)}`).forEach((node) => node.remove());
			return { ok: true, svg };
		} catch (err) {
			if (frame) {
				const current = await frame.catch(() => null);
				current?.iframe.contentDocument?.querySelectorAll(`[id^="d${id}"]`).forEach((node) => node.remove());
				if (!current) frame = null;
			}
			return { ok: false, error: messageOf(err) };
		} finally {
			pending--;
			scheduleIdle();
		}
	});
	queue = run.catch(() => undefined);
	return run;
}

/** For tests and teardown: drop the frame now. */
export function disposeMermaidHost(): void {
	if (idleTimer) clearTimeout(idleTimer);
	idleTimer = null;
	const current = frame;
	frame = null;
	void current?.then(({ iframe }) => iframe.remove(), () => {});
}
