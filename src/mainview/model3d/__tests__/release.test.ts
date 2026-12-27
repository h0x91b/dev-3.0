import { afterEach, expect, it, vi } from "vitest";
import { buildModel } from "../build-model";
import type { ModelDoc } from "../model-doc";
import { loadModel } from "../load-model";
import { ModelScene } from "../model-scene";

const gpu = vi.hoisted(() => ({ dispose: vi.fn(), forceContextLoss: vi.fn() }));
const worker = vi.hoisted(() => ({ terminate: vi.fn(), postMessage: vi.fn() }));
vi.mock("three", async (original) => ({
	...(await original<typeof import("three")>()),
	WebGLRenderer: class {
		debug = {};
		shadowMap = {};
		setPixelRatio() {}
		setSize() {}
		dispose = gpu.dispose;
		forceContextLoss = gpu.forceContextLoss;
	},
}));
vi.mock("../model-worker?worker&inline", () => ({ default: class { terminate = worker.terminate; postMessage = worker.postMessage; } }));
afterEach(() => vi.unstubAllGlobals());

it("frees everything it put on the GPU when the viewer closes", () => {
	const bitmap = { width: 1, height: 1, close: vi.fn() } as unknown as ImageBitmap;
	const doc = {
		buffers: [new Float32Array(9)], images: [{ kind: "bitmap", bitmap }],
		textures: [{ image: 0, values: {}, offset: [0, 0], repeat: [1, 1], center: [0, 0] }],
		materials: [{ type: "MeshStandardMaterial", values: {}, colors: {}, vectors: {}, textures: { map: 0 } }],
		geometries: [{ attributes: { position: { buffer: 0, itemSize: 3, normalized: false, offset: 0, stride: 0 } }, morphs: {}, morphRelative: false, groups: [] }],
		nodes: [{ parent: -1, name: "", matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], object: { kind: "mesh", geometry: 0, materials: [0], grouped: false } }],
	} as unknown as ModelDoc;
	const model = buildModel(doc);
	const freed: string[] = [];
	model.geometries[0].addEventListener("dispose", () => freed.push("geometry"));
	model.textures[0].addEventListener("dispose", () => freed.push("texture"));
	model.materials[0].addEventListener("dispose", () => freed.push("material"));
	const scene = new ModelScene();
	document.body.append(scene.canvas);
	(scene as unknown as { model: typeof model }).model = model;
	scene.dispose();
	expect(freed.sort()).toEqual(["geometry", "material", "texture"]);
	expect(bitmap.close).toHaveBeenCalled();
	expect(gpu.forceContextLoss).toHaveBeenCalledTimes(1);
	expect(document.querySelector("canvas")).toBeNull();
});

it("ends the parser when loading is stopped", async () => {
	vi.stubGlobal("fetch", async () => new Response("glTF"));
	const stop = new AbortController();
	const loading = loadModel({ ext: "glb", files: [{ name: "a.glb", bytes: 4, url: async () => "/a.glb" }] }, { gpu: {} as never, maxTexture: 1, signal: stop.signal });
	loading.catch(() => {});
	await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalled());
	expect(worker.terminate).not.toHaveBeenCalled();
	stop.abort();
	await expect(loading).rejects.toThrow();
	expect(worker.terminate).toHaveBeenCalledTimes(1);
});
