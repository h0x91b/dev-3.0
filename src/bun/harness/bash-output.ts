import { open } from "node:fs/promises";
import type { PiModule } from "./turn";

type Bash = ReturnType<PiModule["createBashTool"]>;

// Reserve half for the end, plus any bytes or lines the first two windows did not use.
async function sample(path: string, maxBytes: number, maxLines: number, totalLines: number): Promise<string> {
	const file = await open(path, "r");
	try {
		const { size } = await file.stat();
		const lines = Math.floor(maxLines / 4);
		// Invalid bytes can triple in size as replacement characters. Keep pi's bounded tail for binary logs.
		const decoder = () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
		if (size <= maxBytes) {
			const buffer = Buffer.alloc(size);
			if ((await file.read(buffer, 0, size, 0)).bytesRead !== size) throw new Error("Incomplete bash log");
			const rows = decoder().decode(buffer).split(/(?<=\n)/);
			if (rows.length <= maxLines) return rows.join("");
			const middle = Math.min(Math.floor((rows.length - lines) / 2), rows.length - 3 * lines);
			const tail = rows.length - 2 * lines;
			const gap = (from: number, to: number) => from < to ? `[Omitted lines ${from + 1}–${to}]\n` : "";
			return rows.slice(0, lines).join("") + gap(lines, middle) + rows.slice(middle, middle + lines).join("") + gap(middle + lines, tail) + rows.slice(tail).join("");
		}
		const quarter = Math.floor(maxBytes / 4);
		const middle = Math.min(Math.floor((size - quarter) / 2), size - 3 * quarter);
		const parts: string[] = [];
		let previous = 0;
		let bytesLeft = maxBytes;
		let linesLeft = maxLines;
		const take = async (offset: number, length: number, limit: number) => {
			const buffer = Buffer.alloc(length);
			const { bytesRead } = await file.read(buffer, 0, length, offset);
			if (bytesRead !== length) throw new Error("Incomplete bash log");
			let start = 0;
			if (offset > 0) while (start < length && (buffer[start] & 0xc0) === 0x80) start++;
			const decoded = decoder().decode(buffer.subarray(start), { stream: offset + length < size });
			let end = start + Buffer.byteLength(decoded);
			const breaks: number[] = [];
			for (let i = start; i < end - 1; i++) if (buffer[i] === 10) breaks.push(i + 1);
			if (breaks.length >= limit) {
				if (offset + length === size) start = breaks[breaks.length - limit];
				else end = breaks[limit - 1];
			}
			const count = Math.min(breaks.length + 1, limit);
			if (offset + start > previous) {
				const hint = offset + length === size ? `; tail starts on line ${totalLines - count + 1}` : "";
				parts.push(`\n[Omitted bytes ${previous + 1}–${offset + start}${hint}]\n`);
			}
			parts.push(buffer.toString("utf8", start, end));
			bytesLeft -= end - start;
			linesLeft -= count;
			previous = offset + end;
		};
		await take(0, quarter, lines);
		await take(middle, quarter, lines);
		const tail = Math.min(bytesLeft, size - previous);
		await take(size - tail, tail, linesLeft);
		return parts.join("");
	} finally {
		await file.close();
	}
}

/** Only change the final model-facing text. Streaming updates and structured results for scripts stay pi's. */
export function sampledBash(tool: Bash): Bash {
	return {
		...tool,
		description: tool.description.replace("truncated to last", "sampled from the start, middle and end within 32 KiB or 2000 lines on success. Failures show the last"),
		async execute(...args) {
			const result = await tool.execute(...args);
			const { truncation, fullOutputPath } = result.details ?? {};
			if (result.isError || !truncation?.truncated || !fullOutputPath) return result;
			try {
				const excerpt = await sample(fullOutputPath, truncation.maxBytes, truncation.maxLines, truncation.totalLines);
				const text = `${excerpt}\n\n[Full output: ${fullOutputPath}]`;
				return { ...result, content: [{ type: "text", text }] };
			} catch {
				// If the log was removed or cannot be decoded, pi still has the original tail.
				return result;
			}
		},
	};
}
