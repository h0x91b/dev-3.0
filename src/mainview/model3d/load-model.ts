/** Brings a model's files to the worker and its `ModelDoc` back, with progress and a way to stop. */
import basisJs from "three/examples/jsm/libs/basis/basis_transcoder.js?url";
import basisWasm from "three/examples/jsm/libs/basis/basis_transcoder.wasm?url";
import dracoWasm from "three/examples/jsm/libs/draco/gltf/draco_decoder.wasm?url";
import dracoJs from "three/examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js?url";
import type { DecoderName, FromWorker, GpuFormats, ModelDoc, ToWorker } from "./model-doc";
import ModelWorker from "./model-worker?worker&inline";

export interface ModelSource {
	ext: string;
	/** The model first, then its side files. */
	files: { name: string; bytes: number; url: () => Promise<string> }[];
}

export type LoadProgress = { step: "download"; done: number; total: number } | { step: "read"; done: number; total: number } | { step: "prepare"; done: number; total: number };

export class ModelLoadError extends Error {
	constructor(readonly reason: "download" | "read", message: string, readonly missing: readonly string[] = []) {
		super(message);
	}
}

const DECODERS: Record<DecoderName, { js: string; wasm: string }> = { draco: { js: dracoJs, wasm: dracoWasm }, basis: { js: basisJs, wasm: basisWasm } };
/** At once; a glTF may name dozens of textures. */
const PARALLEL = 6;

async function download(url: string, expected: number, signal: AbortSignal, onBytes: (count: number) => void): Promise<ArrayBuffer> {
	const res = await fetch(url, { signal, credentials: "same-origin" });
	if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
	let bytes = new Uint8Array(expected);
	let at = 0;
	const reader = res.body.getReader();
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (at + value.length > bytes.length) {
			const wider = new Uint8Array(Math.max(at + value.length, bytes.length * 2));
			wider.set(bytes.subarray(0, at));
			bytes = wider;
		}
		bytes.set(value, at);
		at += value.length;
		onBytes(value.length);
	}
	return at === bytes.length ? bytes.buffer : bytes.buffer.slice(0, at);
}

async function downloadAll(source: ModelSource, signal: AbortSignal, onProgress: (progress: LoadProgress) => void): Promise<ArrayBuffer[]> {
	const total = source.files.reduce((sum, file) => sum + file.bytes, 0);
	let done = 0;
	const out: ArrayBuffer[] = [];
	const queue = source.files.entries();
	const run = async () => {
		for (const [i, file] of queue) {
			out[i] = await download(await file.url(), file.bytes, signal, (count) => onProgress({ step: "download", done: (done += count), total }));
		}
	};
	await Promise.all(Array.from({ length: Math.min(PARALLEL, source.files.length) }, run));
	return out;
}

export async function loadModel(source: ModelSource, { gpu, maxTexture, signal, onProgress = () => {} }: { gpu: GpuFormats; maxTexture: number; signal: AbortSignal; onProgress?: (progress: LoadProgress) => void }): Promise<ModelDoc> {
	let bytes: ArrayBuffer[];
	try {
		bytes = await downloadAll(source, signal, onProgress);
	} catch (error) {
		signal.throwIfAborted();
		throw new ModelLoadError("download", String(error));
	}
	signal.throwIfAborted();
	const worker = new ModelWorker({ name: "dev3-model" });
	try {
		return await new Promise<ModelDoc>((resolve, reject) => {
			const post = (message: ToWorker, transfer: Transferable[]) => worker.postMessage(message, transfer);
			signal.addEventListener("abort", () => reject(signal.reason), { once: true });
			worker.onerror = (event) => reject(new ModelLoadError("read", event.message || "The model reader did not start"));
			worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
				if (data.type === "done") resolve(data.doc);
				else if (data.type === "failed") reject(new ModelLoadError("read", data.error, data.missing));
				else if (data.type === "progress") onProgress({ step: "read", done: data.done, total: data.total });
				else {
					const { js, wasm } = DECODERS[data.name];
					const never = new AbortController().signal;
					Promise.all([download(js, 0, never, () => {}), download(wasm, 0, never, () => {})]).then(
						([program, binary]) => post({ type: "decoder", name: data.name, js: program, wasm: binary }, [program, binary]),
						(error) => reject(new ModelLoadError("read", `The ${data.name} decoder did not load: ${error}`)),
					);
				}
			};
			onProgress({ step: "read", done: 0, total: 0 });
			const [main, ...sides] = bytes;
			post({ type: "parse", ext: source.ext, main, files: sides.map((each, i) => ({ name: source.files[i + 1].name, bytes: each })), gpu, maxTexture }, [main, ...sides]);
		});
	} finally {
		worker.terminate();
	}
}
