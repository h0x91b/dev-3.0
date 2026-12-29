/** Where the sidecar writes to dev3. */
import fs from "bare-fs";
import Pipe from "bare-pipe";

/**
 * On Windows Bun hands over two-way pipes. Bare's pipe stream reads from one as soon as it opens, and there a waiting
 * read holds back every write; with traffic both ways it stalls even without that read. Plain file writes do not.
 */
export function openOutput(onError: () => void): (bytes: Buffer) => void {
	if (Bare.platform === "win32") return fileOutput(onError);
	const pipe = new Pipe(1);
	pipe.on("error", onError);
	return (bytes) => void pipe.write(bytes);
}

function fileOutput(onError: () => void): (bytes: Buffer) => void {
	const waiting: Buffer[] = [];
	const writeFirst = () => {
		fs.write(1, waiting[0], 0, waiting[0].byteLength, (error, written) => {
			if (error) return onError();
			if (written < waiting[0].byteLength) waiting[0] = waiting[0].subarray(written);
			else waiting.shift();
			if (waiting.length > 0) writeFirst();
		});
	};
	return (bytes) => {
		if (bytes.byteLength > 0 && waiting.push(bytes) === 1) writeFirst();
	};
}
