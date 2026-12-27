/** Turns a `ModelDoc` back into three.js objects on the page. No file is parsed here. */
import {
	Bone, BufferAttribute, BufferGeometry, CompressedTexture, DataTexture, InstancedBufferAttribute, InstancedMesh, InterleavedBuffer, InterleavedBufferAttribute, Line, LineBasicMaterial, LineLoop, LineSegments,
	Matrix4, Mesh, MeshBasicMaterial, MeshPhysicalMaterial, MeshStandardMaterial, Object3D, Points, PointsMaterial, Skeleton, SkinnedMesh, Texture, TextureSource,
	type CompressedPixelFormat, type Material,
} from "three";
import type { AttributeDoc, MaterialDoc, ModelDoc, TextureDoc } from "./model-doc";

export interface BuiltModel {
	root: Object3D;
	/** Every drawn object with the node it came from. */
	drawn: { object: Mesh | Points | Line; node: number }[];
	geometries: BufferGeometry[];
	materials: Material[];
	textures: Texture[];
	bitmaps: ImageBitmap[];
	skeletons: Skeleton[];
}

const MATERIALS = { MeshStandardMaterial, MeshPhysicalMaterial, MeshBasicMaterial, PointsMaterial, LineBasicMaterial };

export function buildModel(doc: ModelDoc): BuiltModel {
	const shared = new Map<number, InterleavedBuffer>();
	const attribute = ({ buffer, itemSize, normalized, offset, stride }: AttributeDoc) => {
		if (stride === 0) return new BufferAttribute(doc.buffers[buffer], itemSize, normalized);
		let data = shared.get(buffer);
		if (!data) shared.set(buffer, (data = new InterleavedBuffer(doc.buffers[buffer], stride)));
		return new InterleavedBufferAttribute(data, itemSize, offset, normalized);
	};
	const geometries = doc.geometries.map((each) => {
		const geometry = new BufferGeometry();
		for (const [name, value] of Object.entries(each.attributes)) geometry.setAttribute(name, attribute(value));
		if (each.index) geometry.setIndex(attribute(each.index) as BufferAttribute);
		for (const [name, list] of Object.entries(each.morphs)) geometry.morphAttributes[name as "position"] = list.map(attribute);
		geometry.morphTargetsRelative = each.morphRelative;
		for (const { start, count, materialIndex } of each.groups) geometry.addGroup(start, count, materialIndex);
		return geometry;
	});

	// Textures that share a picture share its upload.
	const sources = doc.images.map((image) => new TextureSource(image.kind === "bitmap" ? image.bitmap : image.kind === "data" ? { data: image.data, width: image.width, height: image.height } : { width: image.width, height: image.height }));
	const textures = doc.textures.map((each) => buildTexture(doc, each, sources[each.image]));
	const materials = doc.materials.map((each) => buildMaterial(each, textures));

	const drawn: BuiltModel["drawn"] = [];
	const skeletons: Skeleton[] = [];
	const bones = new Set(doc.nodes.flatMap((node) => node.object?.skin?.bones ?? []));
	const objects = doc.nodes.map(({ object, name, matrix }, node) => {
		const built = buildObject(object);
		built.name = name;
		built.matrixAutoUpdate = false;
		built.matrix.fromArray(matrix);
		return built;

		function buildObject(part: typeof object): Object3D {
			if (!part) return bones.has(node) ? new Bone() : new Object3D();
			const geometry = geometries[part.geometry];
			const own = part.materials.map((at) => materials[at]);
			const material = part.grouped ? own : own[0];
			let made: Mesh | Points | Line;
			if (part.kind === "points") made = new Points(geometry, material as Material);
			else if (part.kind === "line") made = new Line(geometry, material as Material);
			else if (part.kind === "lineLoop") made = new LineLoop(geometry, material as Material);
			else if (part.kind === "lineSegments") made = new LineSegments(geometry, material as Material);
			else if (part.kind === "skinned") made = new SkinnedMesh(geometry, material);
			else if (part.kind === "instanced" && part.instances) {
				const { count, matrix: matrices, color } = part.instances;
				const instanced = new InstancedMesh(geometry, material, 0);
				instanced.instanceMatrix = new InstancedBufferAttribute(doc.buffers[matrices.buffer], 16);
				if (color) instanced.instanceColor = new InstancedBufferAttribute(doc.buffers[color.buffer], color.itemSize, color.normalized);
				instanced.count = count;
				made = instanced;
			} else made = new Mesh(geometry, material);
			if (part.morphInfluences && "morphTargetInfluences" in made) made.morphTargetInfluences = [...part.morphInfluences];
			// The page draws one model that is nearly always all in view, and a posed or morphed part leaves its rest box.
			made.frustumCulled = false;
			drawn.push({ object: made, node });
			return made;
		}
	});
	const root = new Object3D();
	doc.nodes.forEach(({ parent }, at) => (parent < 0 ? root : objects[parent]).add(objects[at]));
	doc.nodes.forEach(({ object }, at) => {
		if (!object?.skin) return;
		const { bones: own, inverses, bindMatrix } = object.skin;
		const skeleton = new Skeleton(own.map((bone) => objects[bone] as Bone), inverses.map((each) => new Matrix4().fromArray(each)));
		skeletons.push(skeleton);
		(objects[at] as SkinnedMesh).bind(skeleton, new Matrix4().fromArray(bindMatrix));
	});
	return { root, drawn, geometries, materials, textures, skeletons, bitmaps: doc.images.flatMap((image) => (image.kind === "bitmap" ? [image.bitmap] : [])) };
}

function buildTexture(doc: ModelDoc, { image, values, offset, repeat, center }: TextureDoc, source: TextureSource<unknown>): Texture {
	const picture = doc.images[image];
	const texture = picture.kind === "compressed"
		? new CompressedTexture(picture.mipmaps as never, picture.width, picture.height, values.format as CompressedPixelFormat)
		: picture.kind === "data" ? new DataTexture() : new Texture();
	texture.source = source;
	Object.assign(texture, values);
	texture.offset.fromArray(offset);
	texture.repeat.fromArray(repeat);
	texture.center.fromArray(center);
	texture.needsUpdate = true;
	return texture;
}

function buildMaterial({ type, values, colors, vectors, textures: used }: MaterialDoc, textures: readonly Texture[]): Material {
	const material = new MATERIALS[type]() as unknown as Material & Record<string, unknown>;
	Object.assign(material, values);
	for (const [name, value] of Object.entries(colors)) (material[name] as { fromArray?(value: number[]): void } | undefined)?.fromArray?.(value);
	for (const [name, value] of Object.entries(vectors)) (material[name] as { fromArray?(value: number[]): void } | undefined)?.fromArray?.(value);
	for (const [name, at] of Object.entries(used)) material[name] = textures[at];
	return material;
}
