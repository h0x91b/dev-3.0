import { open } from "node:fs/promises";
import type { PiModule } from "./turn";

type Bash = ReturnType<PiModule["createBashTool"]>;

// Give half the budget to the end (failures), and split the rest between the start and middle.
async function sample(path: string, maxBytes: number, maxLines: number): Promise<string> {
	const file = await open(path, "r");
	try {
		const { size } = await file.stat();
		const lines = Math.floor(maxLines / 4);
		if (size <= maxBytes) {
			const buffer = Buffer.alloc(size);
			if ((await file.read(buffer, 0, size, 0)).bytesRead !== size) throw new Error("Incomplete bash log");
			const rows = buffer.toString("utf8").split(/(?<=\n)/);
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
		for (const [offset, length, limit] of [[0, quarter, lines], [middle, quarter, lines], [size - 2 * quarter, 2 * quarter, 2 * lines]]) {
			const buffer = Buffer.alloc(length);
			const { bytesRead } = await file.read(buffer, 0, length, offset);
			if (bytesRead !== length) throw new Error("Incomplete bash log");
			let start = 0;
			let end = length;
			if (offset > 0) while (start < end && (buffer[start] & 0xc0) === 0x80) start++;
			if (offset + length < size) {
				const decoded = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer.subarray(start), { stream: true });
				end = start + Buffer.byteLength(decoded);
			}
			const breaks: number[] = [];
			for (let i = start; i < end - 1; i++) if (buffer[i] === 10) breaks.push(i + 1);
			if (breaks.length >= limit) {
				if (offset + length === size) start = breaks[breaks.length - limit];
				else end = breaks[limit - 1];
			}
			if (offset + start > previous) parts.push(`\n[Omitted bytes ${previous + 1}–${offset + start}]\n`);
			parts.push(buffer.toString("utf8", start, end));
			previous = offset + end;
		}
		return parts.join("");
	} finally {
		await file.close();
	}
}

/** Only change the final model-facing text. Streaming updates and structured results for scripts stay pi's. */
export function sampledBash(tool: Bash): Bash {
	return {
		...tool,
		description: tool.description.replace("truncated to last", "sampled from the start, middle and end (25/25/50%) within"),
		async execute(...args) {
			const result = await tool.execute(...args);
			const { truncation, fullOutputPath } = result.details ?? {};
			if (!truncation?.truncated || !fullOutputPath) return result;
			try {
				const excerpt = await sample(fullOutputPath, truncation.maxBytes, truncation.maxLines);
				const structured = result.structuredContent;
				const exit = structured && typeof structured === "object" && "exit_code" in structured ? structured.exit_code : undefined;
				if (result.isError && typeof exit !== "number") return result;
				const status = result.isError ? `\n\nCommand exited with code ${exit}` : "";
				const text = `${excerpt}\n\n[Full output: ${fullOutputPath}]${status}`;
				return { ...result, content: [{ type: "text", text }] };
			} catch {
				// If the log was removed or cannot be decoded, pi still has the original tail.
				return result;
			}
		},
	};
}
