/**
 * The camera as a turntable: where it looks, from which side, how far. Angles are degrees; `azimuth` 0 is the front
 * (+Z), 90 the right (+X), and `elevation` 90 the top. The model always stands with its up axis along +Y here, so
 * the names of the sides mean the same for a Y-up and a Z-up file.
 */

export type Vec3 = readonly [number, number, number];
export type Projection = "perspective" | "orthographic";

export interface OrbitState {
	azimuth: number;
	elevation: number;
	distance: number;
	target: Vec3;
}

/** A side of the view cube: -1, 0 or 1 along right, up and front. One is a face, two an edge, three a corner. */
export type CubeSide = readonly [x: -1 | 0 | 1, y: -1 | 0 | 1, z: -1 | 0 | 1];

export const FOV = 35;
export const MIN_DISTANCE = 0.02;
export const MAX_DISTANCE = 80;
/** Three quarters from the front, a little above: the view a model opens in. */
export const HOME = { azimuth: 35, elevation: 27 } as const;

const RAD = Math.PI / 180;
const HALF = Math.tan((FOV / 2) * RAD);
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
/** To (-180, 180]. */
const turn = (degrees: number) => degrees - 360 * Math.ceil((degrees - 180) / 360);

/** Right, up and towards-the-camera, in the world. */
export function axes({ azimuth, elevation }: Pick<OrbitState, "azimuth" | "elevation">): { right: Vec3; up: Vec3; back: Vec3 } {
	const [sa, ca, se, ce] = [Math.sin(azimuth * RAD), Math.cos(azimuth * RAD), Math.sin(elevation * RAD), Math.cos(elevation * RAD)];
	return { right: [ca, 0, -sa], up: [-se * sa, ce, -se * ca], back: [ce * sa, se, ce * ca] };
}

export function rotate(state: OrbitState, azimuth: number, elevation: number): OrbitState {
	return { ...state, azimuth: turn(state.azimuth + azimuth), elevation: clamp(state.elevation + elevation, -90, 90) };
}

/** Half the height the camera sees at its target, in both projections. */
export const halfHeight = (distance: number) => distance * HALF;

/** Moves the target by a drag of `x`, `y` in view heights, so the point under the pointer stays there. */
export function pan(state: OrbitState, x: number, y: number): OrbitState {
	const { right, up } = axes(state);
	const height = 2 * halfHeight(state.distance);
	return { ...state, target: state.target.map((value, i) => clamp(value - right[i] * x * height + up[i] * y * height, -20, 20)) as unknown as Vec3 };
}

/** Zooms by `factor` (below 1 is closer) towards a point of the view: -1…1 across, -1…1 up. */
export function zoom(state: OrbitState, factor: number, at: { x: number; y: number }, aspect: number): OrbitState {
	const distance = clamp(state.distance * factor, MIN_DISTANCE, MAX_DISTANCE);
	const kept = 1 - distance / state.distance;
	const { right, up } = axes(state);
	const half = halfHeight(state.distance);
	return { ...state, distance, target: state.target.map((value, i) => value + (right[i] * at.x * half * aspect + up[i] * at.y * half) * kept) as unknown as Vec3 };
}

/** The angles that look at a side of the cube straight on. From above or below the model keeps its nearest square turn. */
export function anglesOf([x, y, z]: CubeSide, from: Pick<OrbitState, "azimuth">): { azimuth: number; elevation: number } {
	if (x === 0 && z === 0) return { azimuth: turn(Math.round(from.azimuth / 90) * 90), elevation: y * 90 };
	return { azimuth: Math.atan2(x, z) / RAD, elevation: Math.atan2(y, Math.hypot(x, z)) / RAD };
}

/** Distance and target that show the whole box from the angles the camera has now. `half` is half the box's size. */
export function fit(state: OrbitState, half: Vec3, aspect: number, projection: Projection): OrbitState {
	const { right, up, back } = axes(state);
	const extent = (axis: Vec3) => Math.abs(axis[0]) * half[0] + Math.abs(axis[1]) * half[1] + Math.abs(axis[2]) * half[2];
	const flat = Math.max(extent(up) / HALF, extent(right) / (HALF * aspect));
	let distance = flat;
	if (projection === "perspective") {
		const dot = (axis: Vec3, corner: Vec3) => axis[0] * corner[0] + axis[1] * corner[1] + axis[2] * corner[2];
		distance = 0;
		for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
			const corner: Vec3 = [sx * half[0], sy * half[1], sz * half[2]];
			distance = Math.max(distance, dot(back, corner) + Math.max(Math.abs(dot(up, corner)) / HALF, Math.abs(dot(right, corner)) / (HALF * aspect)));
		}
	}
	return { ...state, distance: clamp(distance * 1.12, MIN_DISTANCE, MAX_DISTANCE), target: [0, 0, 0] };
}

/** Part of the way from one view to another, the short way round. `t` is 0…1. */
export function between(from: OrbitState, to: OrbitState, t: number): OrbitState {
	const eased = t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
	const mix = (a: number, b: number) => a + (b - a) * eased;
	return {
		azimuth: t >= 1 ? turn(to.azimuth) : turn(from.azimuth + turn(to.azimuth - from.azimuth) * eased),
		elevation: mix(from.elevation, to.elevation),
		distance: from.distance * (to.distance / from.distance) ** eased,
		target: [mix(from.target[0], to.target[0]), mix(from.target[1], to.target[1]), mix(from.target[2], to.target[2])],
	};
}
