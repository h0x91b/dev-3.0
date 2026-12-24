import { writeFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";

const chunk = (type: string, data: Buffer) => {
	const len = Buffer.alloc(4);
	len.writeUInt32BE(data.length);
	const body = Buffer.concat([Buffer.from(type), data]);
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(crc32(body) >>> 0);
	return Buffer.concat([len, body, crc]);
};

/** A synthetic picture a person can tell apart: a dusk sky over hills ("new"), or the same with a sun ("edit"). */
export function picturePng(width: number, height: number, kind: "new" | "edit"): Buffer {
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	ihdr[9] = 2;
	const rows = Buffer.alloc((width * 3 + 1) * height);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const sky = y / height;
			let rgb = [40 + 180 * sky, 50 + 80 * sky, 110 + 30 * sky];
			if (kind === "edit" && Math.hypot(x - width * 0.68, y - height * 0.45) < height * 0.14) rgb = [255, 214, 120];
			if (y > height * (0.66 + 0.08 * Math.sin((x / width) * 7))) rgb = [38, 66, 84];
			if (y > height * (0.8 + 0.05 * Math.sin((x / width) * 11 + 2))) rgb = [18, 34, 48];
			rows.set(rgb.map(Math.round), y * (width * 3 + 1) + 1 + x * 3);
		}
	}
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

/** A valid grayscale PNG, size × size, built without a dependency. */
export function writePng(path: string, size: number): void {
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(size, 0);
	ihdr.writeUInt32BE(size, 4);
	ihdr[8] = 8;
	ihdr[9] = 0;
	const rows = Buffer.alloc((size + 1) * size, 0x80);
	for (let y = 0; y < size; y++) rows[y * (size + 1)] = 0;
	writeFileSync(
		path,
		Buffer.concat([
			Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
			chunk("IHDR", ihdr),
			chunk("IDAT", deflateSync(rows)),
			chunk("IEND", Buffer.alloc(0)),
		]),
	);
}
