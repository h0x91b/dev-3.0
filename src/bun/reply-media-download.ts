/**
 * Fetches one web file the user expanded in a dev3 Agent reply, after they had loaded it there. The address comes from
 * text an agent wrote, so a name that resolves to anything but a public address is refused on the very lookup the
 * connection uses, and a redirect may not leave the origin (`decisions/2026/12/26/inline-media-in-the-media-viewer.md`).
 */
import { lookup } from "node:dns";
import { createWriteStream } from "node:fs";
import { open, unlink } from "node:fs/promises";
import { request } from "node:https";
import type { IncomingMessage } from "node:http";
import { BlockList, isIPv4, isIPv6 } from "node:net";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileLinkExt, previewMediaKind } from "../shared/file-link-types";
import { mediaSource } from "../shared/inline-media-source";
import { MAX_SHARED_IMAGE_BYTES, MAX_SHARED_MEDIA_BYTES } from "../shared/types";
import { IMAGE_EXT, imageMimeOf, isMediaContainer } from "./harness/worktree-image";

const MAX_REDIRECTS = 3;
const IDLE_MS = 20_000;

const blocked = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) blocked.addSubnet(net, bits, "ipv4");
const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
/** Ranges inside 2000::/3 that carry an IPv4 address or never leave a site. */
const tunnelV6 = new BlockList();
for (const [net, bits] of [["2001::", 32], ["2001:db8::", 32], ["2002::", 16]] as const) tunnelV6.addSubnet(net, bits, "ipv6");

export function isPublicAddress(address: string): boolean {
	if (isIPv4(address)) return !blocked.check(address, "ipv4");
	return isIPv6(address) && publicV6.check(address, "ipv6") && !tunnelV6.check(address, "ipv6");
}

type LookupDone = (error: Error | null, address?: string | { address: string; family: number }[], family?: number) => void;

function publicLookup(host: string, options: { all?: boolean }, done: LookupDone): void {
	lookup(host, { all: true }, (error, found) => {
		if (error) return done(error);
		if (found.length === 0 || found.some(({ address }) => !isPublicAddress(address))) return done(new Error("The host is not on the public internet"));
		if (options.all) return done(null, found);
		done(null, found[0].address, found[0].family);
	});
}

function get(url: string): Promise<IncomingMessage> {
	return new Promise((resolve, reject) => {
		const req = request(url, { lookup: publicLookup as never, headers: { "User-Agent": "Mozilla/5.0", Accept: "image/*,video/*,audio/*,*/*;q=0.5" } }, resolve);
		req.setTimeout(IDLE_MS, () => req.destroy(new Error("The host stopped answering")));
		req.on("error", reject);
		req.end();
	});
}

async function follow(url: string): Promise<IncomingMessage> {
	let at = url;
	for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
		const source = mediaSource(at);
		if (source.at !== "web" || source.origin !== new URL(url).origin) throw new Error("The link leads to another address");
		const res = await get(source.url);
		const status = res.statusCode ?? 0;
		if (status >= 300 && status < 400 && res.headers.location) {
			res.destroy();
			at = new URL(res.headers.location, source.url).href;
			continue;
		}
		if (status === 200) return res;
		res.destroy();
		throw new Error(`The host answered ${status}`);
	}
	throw new Error("Too many redirects");
}

/** What the file is by its first bytes, as a stored extension; null for anything that is not a picture or a clip. */
function extensionOf(head: Buffer, url: string, type: string): string | null {
	const image = imageMimeOf(head);
	if (image) return IMAGE_EXT[image];
	if (!isMediaContainer(head)) return null;
	const named = fileLinkExt(new URL(url).pathname);
	if (previewMediaKind(named ? `x${named}` : "")) return named.slice(1);
	const latin = (from: number, to: number) => head.toString("latin1", from, to);
	if (head[0] === 0x1a) return "webm";
	if (latin(0, 4) === "OggS") return "ogg";
	if (latin(0, 4) === "fLaC") return "flac";
	if (latin(0, 4) === "RIFF") return "wav";
	if (latin(4, 8) === "ftyp") return latin(8, 11) === "M4A" || type.startsWith("audio/") ? "m4a" : "mp4";
	if (latin(0, 3) === "ID3" || head[0] === 0xff) return "mp3";
	return "mov";
}

/** Downloads `url` to `target` (removed again on any failure) and says what it is. */
export async function downloadReplyMedia(url: string, target: string): Promise<{ ext: string; bytes: number }> {
	const res = await follow(url);
	let bytes = 0;
	try {
		const cap = new Transform({
			transform(chunk: Buffer, _encoding, next) {
				bytes += chunk.length;
				next(bytes > MAX_SHARED_MEDIA_BYTES ? new Error("The file is too large") : null, chunk);
			},
		});
		await pipeline(res, cap, createWriteStream(target, { flags: "wx" }));
		const expected = Number(res.headers["content-length"]);
		if (!res.headers["content-encoding"] && Number.isFinite(expected) && expected !== bytes) throw new Error("The file arrived incomplete");
		const file = await open(target, "r");
		let head: Buffer;
		try {
			head = Buffer.alloc(512);
			head = head.subarray(0, (await file.read(head, 0, head.length, 0)).bytesRead);
		} finally {
			await file.close();
		}
		const ext = extensionOf(head, url, res.headers["content-type"] ?? "");
		if (!ext) throw new Error("Not a picture, video or sound");
		if (!previewMediaKind(`x.${ext}`) && bytes > MAX_SHARED_IMAGE_BYTES) throw new Error("The picture is too large");
		return { ext, bytes };
	} catch (error) {
		res.destroy();
		await unlink(target).catch(() => {});
		throw error;
	}
}
