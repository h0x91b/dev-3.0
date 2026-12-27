/** Runs in the model worker: picks the loader, then turns the three.js scene into a `ModelDoc`. */
import {
	Box3, BufferGeometry, Color, Mesh, MeshStandardMaterial, Object3D, Points, PointsMaterial, Vector3, LoadingManager,
	type BufferAttribute, type InstancedMesh, type InterleavedBufferAttribute, type Material, type MeshPhongMaterial, type SkinnedMesh, type Texture,
} from "three";
import { DOMParser } from "linkedom";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { ThreeMFLoader } from "three/examples/jsm/loaders/3MFLoader.js";
import { ColladaLoader } from "three/examples/jsm/loaders/ColladaLoader.js";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";
import { MTLLoader } from "three/examples/jsm/loaders/MTLLoader.js";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { PLYLoader } from "three/examples/jsm/loaders/PLYLoader.js";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { TGALoader } from "three/examples/jsm/loaders/TGALoader.js";
import { USDLoader } from "three/examples/jsm/loaders/USDLoader.js";
import type {
	AttributeDoc, DecoderName, GeometryDoc, ImageDoc, MapKind, MaterialDoc, MaterialType, ModelDoc, NodeDoc, NumberArray, ObjectKind, TextureDoc, TextureFact, ToWorker, UpAxis,
} from "./model-doc";
import { decodePicture, WorkerImage, type ModelFileSpace } from "./worker-sandbox";

type ParseJob = Extract<ToWorker, { type: "parse" }>;
type AskDecoder = (name: DecoderName) => Promise<{ js: string; wasm: string }>;

interface Loaded {
	root: Object3D;
	/** The way up the data stands after its loader is done with it. */
	up: UpAxis;
	metersPerUnit: number | null;
	animations: number;
	/** The colours were in a file that is missing: what the loader made up is not the model's. */
	colourless?: boolean;
	textureFact?: (texture: Texture) => Partial<TextureFact> | undefined;
}

/** Mid grey, so light and shade both read on a model that brings no colour. */
const PLAIN = 0x9ba1a9;
/** A model without a material of its own. */
const plainMaterial = (values: ConstructorParameters<typeof MeshStandardMaterial>[0] = {}) => new MeshStandardMaterial({ color: PLAIN, roughness: 0.65, metalness: 0, ...values });

const text = (bytes: ArrayBuffer) => new TextDecoder().decode(bytes);

function gltfJson(job: ParseJob): { extensionsUsed?: string[]; images?: { mimeType?: string; uri?: string; bufferView?: number; name?: string }[]; bufferViews?: { byteLength: number }[]; textures?: { source?: number; extensions?: Record<string, { source?: number }> }[] } {
	const { main, ext } = job;
	if (ext === "gltf") return JSON.parse(text(main));
	return JSON.parse(new TextDecoder().decode(new Uint8Array(main, 20, new DataView(main).getUint32(12, true))));
}

async function loadGltf(job: ParseJob, files: ModelFileSpace, ask: AskDecoder): Promise<Loaded> {
	const json = gltfJson(job);
	const used = new Set(json.extensionsUsed ?? []);
	const loader = new GLTFLoader(files.manager).setMeshoptDecoder(MeshoptDecoder);
	const cleanUp: (() => void)[] = [];
	if (used.has("KHR_draco_mesh_compression")) {
		const draco = new DRACOLoader(new LoadingManager()).setDecoderPath((await ask("draco")) as never);
		loader.setDRACOLoader(draco);
		cleanUp.push(() => draco.dispose());
	}
	if (used.has("KHR_texture_basisu")) {
		const program = await ask("basis");
		const manager = new LoadingManager();
		manager.setURLModifier((url) => (url.endsWith("basis_transcoder.js") ? program.js : url.endsWith("basis_transcoder.wasm") ? program.wasm : files.resolve(url)));
		const basis = new KTX2Loader(manager).setTranscoderPath("basis/");
		(basis as unknown as { workerConfig: unknown }).workerConfig = job.gpu;
		loader.setKTX2Loader(basis);
		cleanUp.push(() => basis.dispose());
	}
	try {
		const gltf = await loader.parseAsync(job.main, "");
		// `scene` is the file's default one; a file of loose nodes may have none.
		const root = gltf.scene ?? gltf.scenes[0] ?? new Object3D();
		return {
			root, up: "y", metersPerUnit: 1, animations: gltf.animations.length,
			textureFact: (texture) => {
				const at = gltf.parser.associations.get(texture)?.textures;
				const def = at === undefined ? undefined : json.textures?.[at];
				const source = def && (Object.values(def.extensions ?? {}).find((each) => each?.source !== undefined)?.source ?? def.source);
				const image = source === undefined ? undefined : json.images?.[source];
				if (!image) return undefined;
				const beside = image.uri && !image.uri.startsWith("data:") ? files.blob(image.uri) : undefined;
				return {
					name: image.name || (image.uri && !image.uri.startsWith("data:") ? image.uri : "") || texture.name,
					format: formatName(image.mimeType ?? image.uri ?? ""),
					bytes: image.bufferView === undefined ? beside?.size : json.bufferViews?.[image.bufferView]?.byteLength,
				};
			},
		};
	} finally {
		for (const each of cleanUp) each();
	}
}

async function loadObj(job: ParseJob, files: ModelFileSpace): Promise<Loaded> {
	const source = text(job.main);
	const loader = new OBJLoader(files.manager);
	for (const [, name] of source.slice(0, 1024 * 1024).matchAll(/^[ \t]*mtllib[ \t]+([^\r\n]+)/gm)) {
		const file = files.blob(name.trim());
		if (!file) {
			files.missing.add(name.trim());
			continue;
		}
		const materials = new MTLLoader(files.manager).parse(await file.text(), "");
		materials.preload();
		loader.setMaterials(materials);
		break;
	}
	return { root: loader.parse(source), up: "y", metersPerUnit: null, animations: 0, colourless: (loader as { materials?: unknown }).materials == null };
}

function loadPly(job: ParseJob): Loaded {
	const geometry = new PLYLoader().parse(job.main);
	const colours = geometry.hasAttribute("color");
	const cloud = !geometry.index;
	if (!cloud && !geometry.hasAttribute("normal")) geometry.computeVertexNormals();
	const root = new Object3D();
	root.add(cloud ? new Points(geometry, new PointsMaterial({ size: 2, sizeAttenuation: false, color: colours ? 0xffffff : PLAIN, vertexColors: colours })) : new Mesh(geometry, plainMaterial(colours ? { color: 0xffffff, vertexColors: true } : {})));
	return { root, up: "z", metersPerUnit: null, animations: 0 };
}

function loadStl(job: ParseJob): Loaded {
	const geometry = new STLLoader().parse(job.main) as BufferGeometry & { hasColors?: boolean };
	const root = new Object3D();
	root.add(new Mesh(geometry, plainMaterial(geometry.hasColors ? { color: 0xffffff, vertexColors: true } : {})));
	return { root, up: "z", metersPerUnit: null, animations: 0 };
}

const THREE_MF_UNITS: Record<string, number> = { micron: 1e-6, millimeter: 1e-3, centimeter: 1e-2, inch: 0.0254, foot: 0.3048, meter: 1 };

async function load(job: ParseJob, files: ModelFileSpace, ask: AskDecoder): Promise<Loaded> {
	files.manager.addHandler(/\.tga$/i, new TGALoader(files.manager));
	switch (job.ext) {
		case "glb":
		case "gltf": return loadGltf(job, files, ask);
		case "obj": return loadObj(job, files);
		case "stl": return loadStl(job);
		case "ply": return loadPly(job);
		case "fbx": {
			const root = new FBXLoader(files.manager).parse(job.main, "");
			const factor = Number((root.userData as { unitScaleFactor?: number }).unitScaleFactor ?? 1);
			return { root, up: "y", metersPerUnit: 0.01 * (factor > 0 ? factor : 1), animations: root.animations.length };
		}
		case "dae": {
			withXml();
			const result = new ColladaLoader(files.manager).parse(text(job.main), "");
			if (!result?.scene) throw new Error("Not a readable COLLADA file");
			return { root: result.scene, up: "y", metersPerUnit: 1, animations: result.scene.animations.length };
		}
		case "3mf": {
			withXml();
			const root = new ThreeMFLoader(files.manager).parse(job.main);
			return { root, up: "z", metersPerUnit: THREE_MF_UNITS[String((root.userData as { unit?: string }).unit ?? "millimeter")] ?? 1e-3, animations: 0 };
		}
		case "usdz": {
			const root = await new Promise<Object3D>((resolve, reject) => {
				new USDLoader(files.manager).parse(job.main, "", resolve, reject);
			});
			return { root, up: "y", metersPerUnit: 1, animations: root.animations.length };
		}
		default: throw new Error(`No reader for .${job.ext}`);
	}
}

/** The COLLADA and 3MF loaders read XML with the page's `DOMParser`, which a worker does not have. */
function withXml(): void {
	(self as unknown as { DOMParser: unknown }).DOMParser = DOMParser;
}

const FORMATS: [RegExp, string][] = [[/png/i, "PNG"], [/jpe?g/i, "JPEG"], [/webp/i, "WebP"], [/ktx2/i, "KTX2"], [/avif/i, "AVIF"], [/tga/i, "TGA"], [/bmp/i, "BMP"], [/gif/i, "GIF"]];
const formatName = (hint: string) => FORMATS.find(([pattern]) => pattern.test(hint))?.[1] ?? "";

/** Phong and Lambert do not see the environment light, so every lit material becomes a physical one. */
function physical(material: Material, bare: boolean): Material {
	const old = material as MeshPhongMaterial;
	if (!["MeshPhongMaterial", "MeshLambertMaterial", "MeshToonMaterial"].includes(material.type)) return material;
	const shininess = material.type === "MeshPhongMaterial" ? old.shininess : 0;
	const next = new MeshStandardMaterial({
		name: old.name, color: bare ? new Color(PLAIN) : old.color, map: old.map, alphaMap: old.alphaMap, aoMap: old.aoMap, aoMapIntensity: old.aoMapIntensity,
		emissive: old.emissive, emissiveMap: old.emissiveMap, emissiveIntensity: old.emissiveIntensity, normalMap: old.normalMap, bumpMap: old.bumpMap, bumpScale: old.bumpScale,
		transparent: old.transparent, opacity: old.opacity, side: old.side, vertexColors: old.vertexColors, alphaTest: old.alphaTest, flatShading: old.flatShading,
		// Blender's own reading of a specular exponent.
		roughness: Math.max(0.05, 1 - Math.sqrt(Math.min(1, Math.max(0, shininess) / 1000))), metalness: 0,
	});
	if (old.normalScale) next.normalScale.copy(old.normalScale);
	return next;
}

const SKIPPED_FIELDS = new Set(["uuid", "id", "type", "version", "defines", "userData", "precision", "blendColor"]);
/** glTF names are cleaned for animation paths ("Left arm" → "Left_arm"); a comment should name the part as its author did. */
const ownName = ({ name, userData }: Object3D): string => (typeof userData.name === "string" && userData.name ? userData.name : name);

const TEXTURE_FIELDS = ["name", "wrapS", "wrapT", "magFilter", "minFilter", "anisotropy", "format", "type", "rotation", "channel", "flipY", "colorSpace", "generateMipmaps", "premultiplyAlpha", "unpackAlignment"] as const;
const MAP_FIELDS: [MapKind, string][] = [["baseColor", "map"], ["roughness", "roughnessMap"], ["metallic", "metalnessMap"], ["normal", "normalMap"], ["ao", "aoMap"], ["emissive", "emissiveMap"]];

/** Counts every vertex a third time in one go: past this, corners of the boxes are close enough. */
const EXACT_BOX_VERTICES = 2_000_000;

class DocWriter {
	readonly buffers: NumberArray[] = [];
	readonly images: ImageDoc[] = [];
	readonly textures: TextureDoc[] = [];
	readonly textureFacts: TextureFact[] = [];
	readonly materials: MaterialDoc[] = [];
	readonly geometries: GeometryDoc[] = [];
	readonly nodes: NodeDoc[] = [];
	readonly maps = new Set<MapKind>();
	readonly transfer = new Set<Transferable>();
	reducedTo: number | null = null;
	private readonly seen = new Map<unknown, number>();
	private readonly upgraded = new Map<Material, Material>();

	constructor(private readonly loaded: Loaded, private readonly maxTexture: number) {}

	private once<T>(key: unknown, list: T[], make: () => T): number {
		const known = this.seen.get(key);
		if (known !== undefined) return known;
		const at = list.push(make()) - 1;
		this.seen.set(key, at);
		return at;
	}

	private array(array: NumberArray): number {
		return this.once(array, this.buffers, () => {
			this.transfer.add(array.buffer as ArrayBuffer);
			return array;
		});
	}

	private attribute(attribute: BufferAttribute | InterleavedBufferAttribute): AttributeDoc {
		const { itemSize, normalized } = attribute;
		if ("data" in attribute) return { buffer: this.array(attribute.data.array as NumberArray), itemSize, normalized, offset: attribute.offset, stride: attribute.data.stride };
		return { buffer: this.array(attribute.array as NumberArray), itemSize, normalized, offset: 0, stride: 0 };
	}

	private geometry(geometry: BufferGeometry): number {
		return this.once(geometry, this.geometries, () => ({
			attributes: Object.fromEntries(Object.entries(geometry.attributes).map(([name, attribute]) => [name, this.attribute(attribute)])),
			...(geometry.index && { index: this.attribute(geometry.index) }),
			morphs: Object.fromEntries(Object.entries(geometry.morphAttributes).map(([name, list]) => [name, (list ?? []).map((each) => this.attribute(each))])),
			morphRelative: geometry.morphTargetsRelative,
			groups: geometry.groups.map(({ start, count, materialIndex }) => ({ start, count: Number.isFinite(count) ? count : Number.MAX_SAFE_INTEGER, materialIndex })),
		}));
	}

	private async bitmap(from: WorkerImage | ImageBitmap, flipped: boolean): Promise<ImageDoc> {
		let bitmap = from instanceof WorkerImage ? (flipped && from.file ? await decodePicture(from.file, true) : from.bitmap!) : from;
		const largest = Math.max(bitmap.width, bitmap.height);
		if (largest > this.maxTexture) {
			const scale = this.maxTexture / largest;
			const small = await createImageBitmap(bitmap, { resizeWidth: Math.max(1, Math.round(bitmap.width * scale)), resizeHeight: Math.max(1, Math.round(bitmap.height * scale)), resizeQuality: "medium", premultiplyAlpha: "none", colorSpaceConversion: "none" });
			bitmap.close();
			bitmap = small;
			this.reducedTo = this.maxTexture;
		}
		this.transfer.add(bitmap);
		return { kind: "bitmap", bitmap };
	}

	/** -1 for a texture whose picture never arrived: the material goes on without it. */
	private async texture(texture: Texture): Promise<number> {
		const known = this.seen.get(texture);
		if (known !== undefined) return known;
		const at = await this.addTexture(texture);
		this.seen.set(texture, at);
		return at;
	}

	private async addTexture(texture: Texture): Promise<number> {
		const picture = texture.image as WorkerImage | ImageBitmap | { data?: NumberArray; width: number; height: number } | null;
		const compressed = texture as Texture & { isCompressedTexture?: boolean; mipmaps?: { data: NumberArray; width: number; height: number }[] };
		if (!picture || !picture.width || !picture.height) return -1;
		const { width, height } = picture;
		const values = Object.fromEntries(TEXTURE_FIELDS.flatMap((name) => (texture[name] === null || texture[name] === undefined ? [] : [[name, texture[name]]]))) as TextureDoc["values"];
		let key: unknown = texture.source;
		let make: () => Promise<ImageDoc> | ImageDoc;
		if (compressed.isCompressedTexture && compressed.mipmaps?.length) {
			make = () => {
				for (const { data } of compressed.mipmaps!) this.transfer.add(data.buffer as ArrayBuffer);
				return { kind: "compressed", mipmaps: compressed.mipmaps!, width, height };
			};
		} else if (picture instanceof WorkerImage || picture instanceof ImageBitmap) {
			const flipped = texture.flipY && picture instanceof WorkerImage;
			// The GPU ignores the flip flag for a bitmap, so it is flipped here instead.
			values.flipY = false;
			key = flipped ? `${texture.source.uuid}/flipped` : texture.source;
			make = () => this.bitmap(picture, flipped);
		} else if (picture.data) {
			const { data } = picture;
			make = () => {
				this.transfer.add(data.buffer as ArrayBuffer);
				return { kind: "data", data, width, height };
			};
		} else return -1;
		let image = this.seen.get(key);
		if (image === undefined) {
			image = this.images.push(await make()) - 1;
			this.seen.set(key, image);
		}
		const fact = this.loaded.textureFact?.(texture);
		this.textureFacts.push({
			name: fact?.name || texture.name || "", width, height,
			format: fact?.format || formatName(picture instanceof WorkerImage ? (picture.file?.type ?? "") : "") || formatName(texture.name) || (compressed.isCompressedTexture ? "KTX2" : ""),
			bytes: fact?.bytes ?? (picture instanceof WorkerImage ? picture.file?.size : undefined),
		});
		return this.textures.push({ image, values, offset: [texture.offset.x, texture.offset.y], repeat: [texture.repeat.x, texture.repeat.y], center: [texture.center.x, texture.center.y] }) - 1;
	}

	private async material(source: Material): Promise<number> {
		const known = this.seen.get(source);
		if (known !== undefined) return known;
		const material = this.upgraded.get(source) ?? physical(source, this.loaded.colourless === true);
		this.upgraded.set(source, material);
		const type: MaterialType = (["MeshStandardMaterial", "MeshPhysicalMaterial", "MeshBasicMaterial", "PointsMaterial", "LineBasicMaterial"] as const).find((each) => each === material.type) ?? "MeshStandardMaterial";
		const doc: MaterialDoc = { type, values: {}, colors: {}, vectors: {}, textures: {} };
		for (const [name, value] of Object.entries(material) as [string, unknown][]) {
			if (SKIPPED_FIELDS.has(name) || name.startsWith("is") || value === null || value === undefined) continue;
			if (typeof value === "number" || typeof value === "boolean" || typeof value === "string") doc.values[name] = value;
			else if ((value as Color).isColor) doc.colors[name] = (value as Color).toArray() as [number, number, number];
			else if ((value as Texture).isTexture) {
				const at = await this.texture(value as Texture);
				if (at !== -1) doc.textures[name] = at;
			} else if ((value as { isVector2?: boolean }).isVector2) doc.vectors[name] = (value as { toArray(): number[] }).toArray() as [number, number];
		}
		for (const [map, field] of MAP_FIELDS) if (doc.textures[field] !== undefined) this.maps.add(map);
		const at = this.materials.push(doc) - 1;
		this.seen.set(source, at);
		return at;
	}

	async write(root: Object3D): Promise<void> {
		const at = new Map<Object3D, number>();
		const order: Object3D[] = [];
		root.traverse((object) => at.set(object, order.push(object) - 1));
		for (const object of order) {
			object.updateMatrix();
			const node: NodeDoc = { parent: object === root ? -1 : (at.get(object.parent!) ?? -1), name: ownName(object), matrix: object.matrix.toArray() };
			this.nodes.push(node);
			const drawn = object as unknown as SkinnedMesh & InstancedMesh & { isPoints?: boolean; isLine?: boolean; isLineSegments?: boolean; isLineLoop?: boolean };
			const kind: ObjectKind | null = drawn.isSkinnedMesh ? "skinned" : drawn.isInstancedMesh ? "instanced" : drawn.isMesh ? "mesh" : drawn.isPoints ? "points" : drawn.isLineSegments ? "lineSegments" : drawn.isLineLoop ? "lineLoop" : drawn.isLine ? "line" : null;
			if (!kind || !drawn.geometry?.getAttribute("position") || !object.visible) continue;
			const sources = Array.isArray(drawn.material) ? (drawn.material as Material[]) : [drawn.material as Material];
			const materials: number[] = [];
			for (const each of sources) materials.push(await this.material(each));
			node.object = {
				kind, geometry: this.geometry(drawn.geometry), materials, grouped: Array.isArray(drawn.material),
				...(drawn.morphTargetInfluences?.length && { morphInfluences: [...drawn.morphTargetInfluences] }),
				...(kind === "skinned" && { skin: { bones: drawn.skeleton.bones.map((bone) => at.get(bone) ?? 0), inverses: drawn.skeleton.boneInverses.map((each) => each.toArray()), bindMatrix: drawn.bindMatrix.toArray() } }),
				...(kind === "instanced" && { instances: { count: drawn.count, matrix: this.attribute(drawn.instanceMatrix), ...(drawn.instanceColor && { color: this.attribute(drawn.instanceColor) }) } }),
			};
		}
	}
}

function countFacts(root: Object3D): Pick<ModelDoc["facts"], "triangles" | "vertices" | "meshes" | "points" | "skinned"> {
	const facts = { triangles: 0, vertices: 0, meshes: 0, points: 0, skinned: false };
	root.traverse((object) => {
		const mesh = object as InstancedMesh & SkinnedMesh & { isPoints?: boolean };
		const position = mesh.geometry?.getAttribute?.("position");
		if (!position) return;
		if (mesh.isPoints) facts.points += position.count;
		if (!mesh.isMesh) return;
		const times = mesh.isInstancedMesh ? mesh.count : 1;
		facts.meshes++;
		facts.vertices += position.count * times;
		facts.triangles += Math.floor((mesh.geometry.index?.count ?? position.count) / 3) * times;
		if (mesh.isSkinnedMesh) facts.skinned = true;
	});
	return facts;
}

export async function parseModel(job: ParseJob, files: ModelFileSpace, ask: AskDecoder): Promise<{ doc: ModelDoc; transfer: Transferable[] }> {
	const loaded = await load(job, files, ask);
	await files.idle();
	const { root } = loaded;
	root.updateMatrixWorld(true);
	const counted = countFacts(root);
	if (counted.meshes + counted.points === 0 && !hasLines(root)) throw new Error("The file holds no geometry");
	const box = new Box3().setFromObject(root, counted.vertices <= EXACT_BOX_VERTICES);
	if (box.isEmpty() || ![...box.min.toArray(), ...box.max.toArray()].every(Number.isFinite)) throw new Error("The model has no usable size");
	const writer = new DocWriter(loaded, job.maxTexture);
	await writer.write(root);
	const size = box.getSize(new Vector3()).toArray() as [number, number, number];
	return {
		doc: {
			buffers: writer.buffers, images: writer.images, textures: writer.textures, materials: writer.materials, geometries: writer.geometries, nodes: writer.nodes,
			box: { min: box.min.toArray() as [number, number, number], max: box.max.toArray() as [number, number, number] },
			up: loaded.up,
			missing: [...files.missing], external: [...files.external],
			facts: {
				...counted, size, metersPerUnit: loaded.metersPerUnit, animations: loaded.animations, reducedTo: writer.reducedTo,
				materials: writer.materials.map((each) => ({ name: String(each.values.name ?? ""), maps: Object.entries(each.textures).map(([map, texture]) => ({ map, texture })) })),
				textures: writer.textureFacts, maps: MAP_FIELDS.map(([map]) => map).filter((map) => writer.maps.has(map)),
			},
		},
		transfer: [...writer.transfer],
	};
}

function hasLines(root: Object3D): boolean {
	let found = false;
	root.traverse((object) => { found ||= (object as { isLine?: boolean }).isLine === true; });
	return found;
}
