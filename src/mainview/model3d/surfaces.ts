/** The ways a surface is drawn besides its own material: clay, normals, lines, and one map alone. */
import {
	BufferAttribute, BufferGeometry, Color, DoubleSide, InstancedMesh, LineBasicMaterial, Mesh, MeshBasicMaterial, MeshNormalMaterial, MeshStandardMaterial, SkinnedMesh,
	type Material, type MeshPhysicalMaterial, type Texture,
} from "three";
import type { MapKind } from "./model-doc";

const MAPS: Record<MapKind, { field: "map" | "roughnessMap" | "metalnessMap" | "normalMap" | "aoMap" | "emissiveMap"; pick: string }> = {
	baseColor: { field: "map", pick: "rgb" },
	roughness: { field: "roughnessMap", pick: "ggg" },
	metallic: { field: "metalnessMap", pick: "bbb" },
	normal: { field: "normalMap", pick: "rgb" },
	ao: { field: "aoMap", pick: "rrr" },
	emissive: { field: "emissiveMap", pick: "rgb" },
};

/** One map on the model, unlit, as the numbers in the file. Without a picture, the value the material holds instead. */
export function mapMaterial(source: Material, kind: MapKind): Material {
	const from = source as MeshPhysicalMaterial;
	const { field, pick } = MAPS[kind];
	const map = (from[field] as Texture | null | undefined) ?? null;
	const picture = kind === "baseColor" || kind === "emissive";
	const material = new MeshBasicMaterial({ map, side: from.side, toneMapped: false, alphaTest: from.alphaTest, transparent: picture && from.transparent, opacity: picture ? from.opacity : 1 });
	if (kind === "baseColor") {
		material.color.copy(from.color ?? new Color(1, 1, 1));
		material.vertexColors = from.vertexColors;
	} else if (kind === "emissive") material.color.copy(from.emissive ?? new Color(0)).multiplyScalar(map ? 1 : Math.min(1, from.emissiveIntensity ?? 1));
	// Colours below are numbers, not light: undo the encoding the renderer adds on the way out.
	else if (kind === "normal") material.color.set(map ? 0xffffff : 0x8080ff);
	else {
		const level = kind === "roughness" ? (from.roughness ?? 1) : kind === "metallic" ? (from.metalness ?? 0) : 1;
		material.color.setRGB(level, level, level, map ? undefined : "srgb");
	}
	if (map && !picture) {
		material.onBeforeCompile = (shader) => {
			shader.fragmentShader = shader.fragmentShader.replace("#include <map_fragment>", `diffuseColor.rgb = sRGBTransferEOTF( vec4( texture2D( map, vMapUv ).${pick} * diffuse, 1.0 ) ).rgb;`);
		};
		material.customProgramCacheKey = () => `dev3-map-${pick}`;
	}
	return material;
}

export const clayMaterial = (source: Material): Material =>
	new MeshStandardMaterial({ color: 0xb9bcc2, roughness: 0.62, metalness: 0, side: DoubleSide, flatShading: (source as MeshStandardMaterial).flatShading });
export const normalsMaterial = (source: Material): Material => new MeshNormalMaterial({ side: DoubleSide, flatShading: (source as MeshStandardMaterial).flatShading });

/** Draws nothing but keeps the object, whose children may still be seen. */
export function hiddenMaterial(): Material {
	const material = new MeshBasicMaterial();
	material.visible = false;
	return material;
}

/**
 * The edges of every triangle over the mesh's own vertices, so skin, morphs and instances still move them. three.js can
 * draw wireframes itself, but builds the edge list with `push` in one go, which stalls the page on a big mesh.
 */
export function edgesOf(mesh: Mesh, material: LineBasicMaterial): Mesh {
	const { geometry } = mesh;
	const vertices = geometry.getAttribute("position").count;
	const triangles = geometry.index;
	const corners = triangles ? triangles.count : vertices;
	const lines = vertices > 65_535 ? new Uint32Array(Math.floor(corners / 3) * 6) : new Uint16Array(Math.floor(corners / 3) * 6);
	const index = triangles?.array;
	for (let i = 0, at = 0; i + 2 < corners; i += 3) {
		const a = index ? index[i] : i;
		const b = index ? index[i + 1] : i + 1;
		const c = index ? index[i + 2] : i + 2;
		lines[at++] = a; lines[at++] = b;
		lines[at++] = b; lines[at++] = c;
		lines[at++] = c; lines[at++] = a;
	}
	const edges = new BufferGeometry();
	for (const name of ["position", "skinIndex", "skinWeight"]) {
		const attribute = geometry.getAttribute(name);
		if (attribute) edges.setAttribute(name, attribute);
	}
	if (geometry.morphAttributes.position) edges.morphAttributes.position = geometry.morphAttributes.position;
	edges.morphTargetsRelative = geometry.morphTargetsRelative;
	edges.setIndex(new BufferAttribute(lines, 1));

	let made: Mesh;
	if (mesh instanceof SkinnedMesh) {
		const skinned = new SkinnedMesh(edges, material);
		skinned.bind(mesh.skeleton, mesh.bindMatrix);
		made = skinned;
	} else if (mesh instanceof InstancedMesh) {
		const instanced = new InstancedMesh(edges, material, 0);
		instanced.instanceMatrix = mesh.instanceMatrix;
		instanced.count = mesh.count;
		made = instanced;
	} else made = new Mesh(edges, material);
	made.morphTargetInfluences = mesh.morphTargetInfluences;
	made.matrixAutoUpdate = false;
	made.matrix.copy(mesh.matrix);
	made.frustumCulled = false;
	// The renderer asks these flags, not the class, whether it draws triangles or lines.
	Object.assign(made, { isMesh: false, isLine: true, isLineSegments: true });
	return made;
}
