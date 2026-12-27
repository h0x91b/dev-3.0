/**
 * Reads a 3D model away from the page: a big file never stalls the UI, cancelling is `terminate()`, and whatever the
 * file holds is parsed where there is no network, no DOM and no dev3 bridge.
 */
import { closeNetwork, ModelFileSpace, WorkerImage } from "./worker-sandbox";
import type { DecoderName, FromWorker, ToWorker } from "./model-doc";
import { parseModel } from "./parse-model";

const scope = self as unknown as Record<string, unknown> & { fetch: typeof fetch; postMessage(message: FromWorker, transfer?: Transferable[]): void };
closeNetwork(scope);
scope.document = { createElementNS: () => new WorkerImage(), createElement: () => new WorkerImage() };
scope.window = scope;

const decoders = new Map<DecoderName, (files: { js: string; wasm: string }) => void>();

/** Decoder programs are dev3's own files: the page reads them, only for a model that needs one. */
function decoder(name: DecoderName): Promise<{ js: string; wasm: string }> {
	return new Promise((resolve) => {
		decoders.set(name, resolve);
		scope.postMessage({ type: "need", name });
	});
}

self.onmessage = async ({ data }: MessageEvent<ToWorker>) => {
	if (data.type === "decoder") {
		decoders.get(data.name)?.({ js: URL.createObjectURL(new Blob([data.js])), wasm: URL.createObjectURL(new Blob([data.wasm])) });
		return;
	}
	const files = new ModelFileSpace(data.files, (done, total) => scope.postMessage({ type: "progress", done, total }));
	try {
		const { doc, transfer } = await parseModel(data, files, decoder);
		scope.postMessage({ type: "done", doc }, transfer);
	} catch (error) {
		scope.postMessage({ type: "failed", error: error instanceof Error ? error.message : String(error), missing: [...files.missing] });
	}
};
