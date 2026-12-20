import { base64Bytes, base64ImageFacts, imageDimensions } from "../image-size";

const bytes = (...parts: (number[] | string | Buffer)[]) => new Uint8Array(Buffer.concat(parts.map((part) => (typeof part === "string" ? Buffer.from(part, "latin1") : Buffer.from(part)))));
const u16be = (value: number) => [value >> 8, value & 0xff];
const u16le = (value: number) => [value & 0xff, value >> 8];

describe("imageDimensions", () => {
	it("reads a JPEG's frame after its metadata segments", () => {
		const app0 = [0xff, 0xe0, ...u16be(16), ...new Array(14).fill(0)];
		const sof = [0xff, 0xc0, ...u16be(17), 8, ...u16be(600), ...u16be(800), 3];
		expect(imageDimensions(bytes([0xff, 0xd8], app0, sof, new Array(20).fill(0)))).toEqual({ width: 800, height: 600 });
		// A huffman table (C4) is not a frame.
		const dht = [0xff, 0xc4, ...u16be(4), 0, 0];
		expect(imageDimensions(bytes([0xff, 0xd8], dht, sof, new Array(20).fill(0)))).toEqual({ width: 800, height: 600 });
	});

	it("reads each WebP flavour", () => {
		const lossy = bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 ", new Array(10).fill(0), u16le(640), u16le(480));
		expect(imageDimensions(lossy)).toEqual({ width: 640, height: 480 });
		const bits = (640 - 1) | ((480 - 1) << 14);
		const lossless = bytes("RIFF", [0, 0, 0, 0], "WEBPVP8L", [0, 0, 0, 0, 0x2f], [bits & 0xff, (bits >> 8) & 0xff, (bits >> 16) & 0xff, (bits >>> 24) & 0xff], new Array(8).fill(0));
		expect(imageDimensions(lossless)).toEqual({ width: 640, height: 480 });
		const extended = bytes("RIFF", [0, 0, 0, 0], "WEBPVP8X", new Array(8).fill(0), [0x7f, 0x02, 0x00, 0xdf, 0x01, 0x00]);
		expect(imageDimensions(extended)).toEqual({ width: 640, height: 480 });
	});

	it("places nothing it does not know, and never a zero size", () => {
		expect(imageDimensions(bytes("not an image at all, just text"))).toBeNull();
		expect(imageDimensions(bytes([0xff, 0xd8, 0x00, 0x00, 0, 0, 0, 0, 0, 0]))).toBeNull();
		expect(imageDimensions(bytes("GIF89a", [0, 0, 5, 0]))).toBeNull();
		expect(imageDimensions(new Uint8Array())).toBeNull();
	});
});

describe("base64 sizes", () => {
	it("counts the decoded bytes without decoding, padding included", () => {
		for (const length of [0, 1, 2, 3, 4, 100]) expect(base64Bytes(Buffer.alloc(length, 9).toString("base64"))).toBe(length);
	});

	it("reads the pixel size from the head alone", () => {
		const gif = Buffer.concat([Buffer.from("GIF89a"), Buffer.from(u16le(1920)), Buffer.from(u16le(1080)), Buffer.alloc(400_000)]).toString("base64");
		expect(base64ImageFacts(gif)).toEqual({ bytes: 400_010, width: 1920, height: 1080 });
	});
});
