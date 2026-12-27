/** A parsed model as plain data: what the worker hands to the page, and all the page ever knows of the file. */

export type NumberArray = Float32Array | Float64Array | Uint32Array | Int32Array | Uint16Array | Int16Array | Uint8Array | Int8Array | Uint8ClampedArray;

/** Vertex data in `buffers[buffer]`; `stride` 0 means tightly packed. */
export interface AttributeDoc {
	buffer: number;
	itemSize: number;
	normalized: boolean;
	offset: number;
	stride: number;
}

export interface GeometryDoc {
	attributes: Record<string, AttributeDoc>;
	index?: AttributeDoc;
	morphs: Record<string, AttributeDoc[]>;
	morphRelative: boolean;
	groups: { start: number; count: number; materialIndex?: number }[];
}

export type ImageDoc =
	| { kind: "bitmap"; bitmap: ImageBitmap }
	| { kind: "data"; data: NumberArray; width: number; height: number }
	| { kind: "compressed"; mipmaps: { data: NumberArray; width: number; height: number }[]; width: number; height: number };

export interface TextureDoc {
	image: number;
	/** Plain `Texture` fields by their own names. */
	values: Record<string, number | boolean | string>;
	offset: [number, number];
	repeat: [number, number];
	center: [number, number];
}

export type MaterialType = "MeshStandardMaterial" | "MeshPhysicalMaterial" | "MeshBasicMaterial" | "PointsMaterial" | "LineBasicMaterial";

export interface MaterialDoc {
	type: MaterialType;
	values: Record<string, number | boolean | string>;
	colors: Record<string, [number, number, number]>;
	vectors: Record<string, [number, number]>;
	textures: Record<string, number>;
}

export type ObjectKind = "mesh" | "skinned" | "instanced" | "points" | "line" | "lineSegments" | "lineLoop";

export interface NodeDoc {
	parent: number;
	name: string;
	matrix: number[];
	object?: {
		kind: ObjectKind;
		geometry: number;
		materials: number[];
		/** More than one material: `groups` picks. */
		grouped: boolean;
		morphInfluences?: number[];
		skin?: { bones: number[]; inverses: number[][]; bindMatrix: number[] };
		instances?: { count: number; matrix: AttributeDoc; color?: AttributeDoc };
	};
}

/** The single maps a viewer can show alone. */
export type MapKind = "baseColor" | "roughness" | "metallic" | "normal" | "ao" | "emissive";

export interface TextureFact {
	name: string;
	width: number;
	height: number;
	/** As stored in the file: "PNG", "KTX2"… */
	format: string;
	/** Bytes in the file, when the file says. */
	bytes?: number;
}

export interface ModelFacts {
	triangles: number;
	vertices: number;
	meshes: number;
	points: number;
	/** Along the file's own axes, in its own units. */
	size: [number, number, number];
	/** Metres per unit when the format fixes it; null when the file does not say. */
	metersPerUnit: number | null;
	animations: number;
	skinned: boolean;
	materials: { name: string; maps: { map: string; texture: number }[] }[];
	textures: TextureFact[];
	/** Maps at least one material really has. */
	maps: MapKind[];
	/** Largest side textures were cut to for this device; null when shown in full. */
	reducedTo: number | null;
}

export type UpAxis = "y" | "z";

export interface ModelDoc {
	buffers: NumberArray[];
	images: ImageDoc[];
	textures: TextureDoc[];
	materials: MaterialDoc[];
	geometries: GeometryDoc[];
	nodes: NodeDoc[];
	box: { min: [number, number, number]; max: [number, number, number] };
	up: UpAxis;
	facts: ModelFacts;
	/** Side files the model names that are not beside it. */
	missing: string[];
	/** Web addresses inside the model: named, never fetched. */
	external: string[];
}

export type GpuFormats = Record<"astcSupported" | "astcHDRSupported" | "etc1Supported" | "etc2Supported" | "dxtSupported" | "bptcSupported" | "pvrtcSupported", boolean>;

export type DecoderName = "draco" | "basis";

export type ToWorker =
	| { type: "parse"; ext: string; main: ArrayBuffer; files: { name: string; bytes: ArrayBuffer }[]; gpu: GpuFormats; maxTexture: number }
	| { type: "decoder"; name: DecoderName; js: ArrayBuffer; wasm: ArrayBuffer };

export type FromWorker =
	| { type: "need"; name: DecoderName }
	| { type: "progress"; done: number; total: number }
	| { type: "done"; doc: ModelDoc }
	/** `missing` when the model cannot be built without a file it names. */
	| { type: "failed"; error: string; missing: string[] };
