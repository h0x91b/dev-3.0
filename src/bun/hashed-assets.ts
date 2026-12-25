/**
 * Delivery of the UI's build output to a browser page. Vite names every file under `/assets/` after its content, so a
 * copy can never go stale: it is kept for a year and never asked for again. `index.html`, which names them, is not.
 */
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { gzip } from "node:zlib";

const HASHED_ASSET = /^\/assets\/[^/]+-[\w-]{8}\.\w+$/;
const COMPRESSIBLE = new Set([".js", ".css", ".svg", ".json"]);
const compress = promisify(gzip);

/** Compressed once per file: the bundle costs a few hundred milliseconds of CPU. */
const compressed = new Map<string, Promise<Buffer<ArrayBuffer>>>();

function gzipped(filePath: string): Promise<Buffer<ArrayBuffer>> {
	const known = compressed.get(filePath);
	if (known) return known;
	const next = readFile(filePath).then((body) => compress(body) as Promise<Buffer<ArrayBuffer>>);
	compressed.set(filePath, next);
	next.catch(() => compressed.delete(filePath));
	return next;
}

export function isHashedAsset(pathname: string): boolean {
	return HASHED_ASSET.test(pathname);
}

function acceptsGzip(acceptEncoding: string | null): boolean {
	return (acceptEncoding ?? "").split(",").some((entry) => /^\s*gzip\s*(;\s*q=(?!0(\.0*)?\s*$).*)?$/i.test(entry));
}

/** The body stays in memory, never a `Bun.file`: see `decisions/2026/07/07/remote-static-sendfile-lan-headerless.md`. */
export async function serveHashedAsset(filePath: string, ext: string, contentType: string, acceptEncoding: string | null): Promise<Response> {
	const headers: Record<string, string> = { "Content-Type": contentType, "Cache-Control": "public, max-age=31536000, immutable" };
	if (!COMPRESSIBLE.has(ext)) return new Response(await readFile(filePath), { headers });
	headers.Vary = "Accept-Encoding";
	if (!acceptsGzip(acceptEncoding)) return new Response(await readFile(filePath), { headers });
	return new Response(await gzipped(filePath), { headers: { ...headers, "Content-Encoding": "gzip" } });
}
