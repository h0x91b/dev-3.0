/** The four light setups, built from plain shapes: no picture of a real place has to ship or load. */
import { BackSide, BoxGeometry, Color, Float32BufferAttribute, Mesh, MeshBasicMaterial, Scene, SphereGeometry } from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { LightPreset } from "./view-options";

export interface KeyLight {
	color: number;
	strength: number;
	/** Where it stands, from the model. */
	from: [number, number, number];
}

export const KEY_LIGHTS: Record<LightPreset, KeyLight> = {
	studio: { color: 0xffffff, strength: 1.3, from: [-1.1, 2, 1.5] },
	neutral: { color: 0xffffff, strength: 0.6, from: [0.6, 2.4, 1] },
	outdoor: { color: 0xfff1d6, strength: 3.2, from: [1.6, 1.9, 1.1] },
	dark: { color: 0xc9d8ff, strength: 0.5, from: [-1.4, 1.8, -1] },
};

type Panel = [color: number, power: number, size: [number, number, number], at: [number, number, number]];

/** A dark room with lamps: walls of one grey and glowing boxes. */
function room(wall: number, panels: Panel[]): Scene {
	const scene = new Scene();
	const box = new BoxGeometry();
	const add = (material: MeshBasicMaterial, size: [number, number, number], at: [number, number, number]) => {
		const mesh = new Mesh(box, material);
		mesh.scale.set(...size);
		mesh.position.set(...at);
		scene.add(mesh);
	};
	add(new MeshBasicMaterial({ color: new Color(wall, wall, wall), side: BackSide }), [20, 14, 20], [0, 3, 0]);
	for (const [color, power, size, at] of panels) add(new MeshBasicMaterial({ color: new Color(color).multiplyScalar(power) }), size, at);
	return scene;
}

function sky(): Scene {
	const scene = new Scene();
	const dome = new SphereGeometry(10, 48, 32);
	const height = dome.getAttribute("position");
	const colors: number[] = [];
	const [zenith, horizon, ground] = [new Color(0x3f7fd0).multiplyScalar(0.9), new Color(0xe8f0f8).multiplyScalar(1.25), new Color(0x9a9a92).multiplyScalar(0.62)];
	const color = new Color();
	for (let i = 0; i < height.count; i++) {
		const y = height.getY(i) / 10;
		if (y >= 0) color.copy(horizon).lerp(zenith, Math.min(1, y * 1.5) ** 0.6);
		else color.copy(horizon).lerp(ground, Math.min(1, -y * 4));
		colors.push(color.r, color.g, color.b);
	}
	dome.setAttribute("color", new Float32BufferAttribute(colors, 3));
	scene.add(new Mesh(dome, new MeshBasicMaterial({ vertexColors: true, side: BackSide })));
	const sun = new Mesh(new SphereGeometry(0.55, 16, 12), new MeshBasicMaterial({ color: new Color(1, 0.93, 0.78).multiplyScalar(60) }));
	sun.position.set(...KEY_LIGHTS.outdoor.from).setLength(9);
	scene.add(sun);
	return scene;
}

export function surroundings(preset: LightPreset): Scene {
	switch (preset) {
		case "neutral": return new RoomEnvironment();
		case "outdoor": return sky();
		case "dark": return room(0.012, [
			[0x9fc4ff, 9, [0.3, 5, 5], [-8, 3, -3]],
			[0xffc59a, 7, [0.3, 5, 4], [8, 2.5, -4]],
			[0xffffff, 1.2, [6, 0.2, 3], [0, 9, 3]],
		]);
		default: return room(0.16, [
			[0xffffff, 8, [6, 0.2, 5], [-3, 9.5, 2]],
			[0xffffff, 3, [0.2, 6, 6], [9.5, 3, 2]],
			[0xffffff, 7, [7, 4, 0.2], [0, 4, -9.5]],
			[0xffffff, 2, [4, 5, 0.2], [-5, 3, 9.5]],
		]);
	}
}
