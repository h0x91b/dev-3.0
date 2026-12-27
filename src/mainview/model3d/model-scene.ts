/**
 * One model on one canvas. Draws only when something changed, and `dispose` gives everything back to the GPU.
 */
import {
	AmbientLight, BufferGeometry, Color, DirectionalLight, Euler, Float32BufferAttribute, LineBasicMaterial, LineSegments, Material, Mesh, NeutralToneMapping, Object3D, OrthographicCamera, PCFShadowMap,
	PerspectiveCamera, PlaneGeometry, PMREMGenerator, Quaternion, Raycaster, Scene, ShadowMaterial, Vector2, Vector3, WebGLRenderer, type Texture, type WebGLRenderTarget,
} from "three";
import type { ReviewModelSpot, ReviewModelView } from "../../shared/review";
import { buildModel, type BuiltModel } from "./build-model";
import type { GpuFormats, MapKind, ModelDoc, UpAxis } from "./model-doc";
import { between, fit, FOV, halfHeight, HOME, type OrbitState, type Vec3 } from "./orbit";
import { clayMaterial, edgesOf, hiddenMaterial, mapMaterial, normalsMaterial } from "./surfaces";
import { KEY_LIGHTS, surroundings } from "./surroundings";
import { DEFAULT_OPTIONS, SHADING_MODES, type LightPreset, type ShadingMode, type SurfaceView, type ViewOptions } from "./view-options";

const TURN_MS = 380;
/** The model is scaled so that half its largest side is this long; every other distance here is relative to it. */
const HALF_SIZE = 1;
const SHADOW_REACH = 2.6;
/** A stored preview is seen in both themes. */
const PREVIEW_GROUND = 0x2a2e36;

/** A black model on a near-black page has no outline: there the stage takes this grey instead. */
const DARK_PAGE_GROUND = "#5a5f69";
const STILL_SIDE = 1600;

const tuple = (vector: Vector3): Vec3 => [vector.x, vector.y, vector.z];

export class NoWebGlError extends Error {}

const nextFrame = () => new Promise<void>((resolve) => {
	// A hidden window gets no frames, and loading must still end.
	const timer = setTimeout(resolve, 100);
	requestAnimationFrame(() => { clearTimeout(timer); resolve(); });
});

export interface ModelSceneOptions {
	/** Draw at this size, once, for a still picture. */
	still?: { width: number; height: number };
	/** The page's own colours, read when the theme changes. */
	colors?: () => { background: string; line: string };
	onCamera?: (state: OrbitState) => void;
	onContextLost?: () => void;
}

export class ModelScene {
	readonly canvas: HTMLCanvasElement;
	private readonly renderer: WebGLRenderer;
	private readonly scene = new Scene();
	private readonly perspective = new PerspectiveCamera(FOV);
	private readonly orthographic = new OrthographicCamera();
	private readonly key = new DirectionalLight();
	private readonly ground = new Mesh(new PlaneGeometry(1, 1), new ShadowMaterial({ opacity: 0.3 }));
	/** Turns the file's own up axis to the scene's. */
	private readonly stand = new Object3D();
	private readonly environments = new Map<LightPreset, WebGLRenderTarget>();
	private readonly extra = new Map<string, Material>();
	private readonly edges: Mesh[] = [];
	private readonly originals = new Map<Object3D, Material | Material[]>();
	private readonly line = new LineBasicMaterial({ transparent: true });
	private grid: LineSegments | null = null;
	private model: BuiltModel | null = null;
	private doc: ModelDoc | null = null;
	private options: ViewOptions = DEFAULT_OPTIONS;
	private surface: SurfaceView = "textured";
	private up: UpAxis = "y";
	private half: Vec3 = [1, 1, 1];
	private state: OrbitState = { ...HOME, distance: 4, target: [0, 0, 0] };
	/** Width by height of the picture a comment was drawn on; the camera steps back until it fits the stage. */
	private framed: number | null = null;
	private readonly ray = new Raycaster();
	private frame = 0;
	private turn: { from: OrbitState; to: OrbitState; since: number } | null = null;
	private size = { width: 1, height: 1 };
	private disposed = false;
	/** Until its shaders are built nothing is drawn: one early frame would make the page wait for all of them. */
	private ready = false;
	/** Whole pictures drawn, for tests of "stops when nothing moves". */
	frames = 0;

	constructor(private readonly setup: ModelSceneOptions = {}) {
		this.canvas = document.createElement("canvas");
		try {
			this.renderer = new WebGLRenderer({ canvas: this.canvas, antialias: true, powerPreference: "high-performance", preserveDrawingBuffer: false });
		} catch (error) {
			throw new NoWebGlError(error instanceof Error ? error.message : String(error));
		}
		const { renderer } = this;
		// The defaults are a whole model wide.
		this.ray.params.Points.threshold = 0.01;
		this.ray.params.Line.threshold = 0.01;
		renderer.debug.checkShaderErrors = false;
		renderer.toneMapping = NeutralToneMapping;
		renderer.shadowMap.enabled = true;
		renderer.shadowMap.type = PCFShadowMap;
		renderer.shadowMap.autoUpdate = false;
		renderer.setPixelRatio(setup.still ? 1 : Math.min(window.devicePixelRatio || 1, 2));
		this.canvas.addEventListener("webglcontextlost", this.lost);
		this.key.castShadow = true;
		this.key.shadow.mapSize.set(setup.still ? 512 : 2048, setup.still ? 512 : 2048);
		this.key.shadow.radius = 5;
		this.key.shadow.normalBias = 0.02;
		Object.assign(this.key.shadow.camera, { left: -SHADOW_REACH, right: SHADOW_REACH, top: SHADOW_REACH, bottom: -SHADOW_REACH, near: 0.1, far: 12 });
		this.ground.rotation.x = -Math.PI / 2;
		this.ground.scale.setScalar(12);
		this.ground.receiveShadow = true;
		this.scene.add(this.key, this.key.target, this.ground, this.stand, new AmbientLight(0xffffff, 0));
		if (setup.still) this.resize(setup.still.width, setup.still.height);
	}

	/** What compressed textures this GPU reads, for the worker to choose by. */
	get gpu(): GpuFormats {
		const has = (name: string) => this.renderer.extensions.has(name);
		return {
			astcSupported: has("WEBGL_compressed_texture_astc"), astcHDRSupported: false, etc1Supported: has("WEBGL_compressed_texture_etc1"), etc2Supported: has("WEBGL_compressed_texture_etc"),
			dxtSupported: has("WEBGL_compressed_texture_s3tc"), bptcSupported: has("EXT_texture_compression_bptc"), pvrtcSupported: has("WEBGL_compressed_texture_pvrtc"),
		};
	}

	get maxTexture(): number {
		return this.renderer.capabilities.maxTextureSize;
	}

	/** Objects the GPU still holds; zero after `dispose`. */
	get held(): { geometries: number; textures: number } {
		const { geometries, textures } = this.renderer.info.memory;
		return { geometries, textures };
	}

	get camera(): OrbitState {
		return this.state;
	}

	get aspect(): number {
		return this.size.width / this.size.height;
	}

	/** Builds the model and uploads it a texture a frame, so the page keeps answering. False when it was closed meanwhile. */
	async show(doc: ModelDoc, up: UpAxis, surface: SurfaceView, options: ViewOptions, progress?: (done: number, total: number) => void): Promise<boolean> {
		const model = buildModel(doc);
		this.model = model;
		this.doc = doc;
		this.up = up;
		for (const { object } of model.drawn) {
			this.originals.set(object, object.material);
			object.castShadow = true;
		}
		// The first shader builds on a cold machine take a while: each step below gets a frame of its own.
		await nextFrame();
		if (this.disposed) return false;
		this.apply(options);
		const anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
		for (const [i, texture] of model.textures.entries()) {
			texture.anisotropy = Math.max(texture.anisotropy, anisotropy);
			await nextFrame();
			if (this.disposed) return false;
			this.renderer.initTexture(texture);
			progress?.(i + 1, model.textures.length);
		}
		// On the GPU now: the decoded copies would only double the memory.
		for (const bitmap of model.bitmaps) bitmap.close();
		this.standUp();
		this.stand.add(model.root);
		this.setSurface(surface);
		this.state = fit({ ...HOME, distance: 1, target: [0, 0, 0] }, this.half, this.aspect, options.projection);
		await nextFrame();
		if (this.disposed) return false;
		await this.renderer.compileAsync(this.scene, this.lens());
		if (this.disposed) return false;
		this.ready = true;
		this.changed();
		return true;
	}

	/** Which file axis points up. The camera and the cube stay as they are; the model turns. */
	setUp(up: UpAxis): void {
		this.up = up;
		this.standUp();
		this.redrawShadow();
		this.reset(false);
	}

	private standUp(): void {
		if (!this.doc) return;
		const min = new Vector3(...this.doc.box.min);
		const max = new Vector3(...this.doc.box.max);
		const size = max.clone().sub(min);
		const scale = (2 * HALF_SIZE) / Math.max(size.x, size.y, size.z, Number.MIN_VALUE);
		const rotation = new Quaternion().setFromEuler(new Euler(this.up === "z" ? -Math.PI / 2 : 0, 0, 0));
		const centre = min.add(max).multiplyScalar(-scale / 2).applyQuaternion(rotation);
		this.stand.position.copy(centre);
		this.stand.quaternion.copy(rotation);
		this.stand.scale.setScalar(scale);
		this.half = (this.up === "z" ? [size.x, size.z, size.y] : [size.x, size.y, size.z]).map((side) => (side * scale) / 2) as unknown as Vec3;
		this.ground.position.y = -this.half[1] - 0.002;
		this.layGrid(scale);
	}

	/** A square of the grid is 1, 2 or 5 times a power of ten of the file's own units. */
	private layGrid(scale: number): void {
		this.grid?.geometry.dispose();
		this.grid?.removeFromParent();
		const wanted = 0.25 / scale;
		const power = 10 ** Math.floor(Math.log10(wanted));
		const step = ([1, 2, 5, 10].find((each) => each * power >= wanted) ?? 10) * power * scale;
		const count = Math.ceil(2.4 / step);
		const reach = count * step;
		const points: number[] = [];
		for (let i = -count; i <= count; i++) points.push(i * step, 0, -reach, i * step, 0, reach, -reach, 0, i * step, reach, 0, i * step);
		const geometry = new BufferGeometry().setAttribute("position", new Float32BufferAttribute(points, 3));
		const material = (this.grid?.material as LineBasicMaterial | undefined) ?? new LineBasicMaterial({ transparent: true, opacity: 0.22, depthWrite: false });
		this.grid = new LineSegments(geometry, material);
		this.grid.position.y = -this.half[1] - 0.003;
		this.scene.add(this.grid);
		this.paint();
	}

	apply(options: ViewOptions): void {
		this.options = options;
		const light = KEY_LIGHTS[options.light];
		let environment = this.environments.get(options.light);
		if (!environment) {
			const maker = new PMREMGenerator(this.renderer);
			const place = surroundings(options.light);
			environment = maker.fromScene(place, options.light === "outdoor" ? 0.01 : 0.03);
			place.traverse((object) => {
				if (!(object instanceof Mesh)) return;
				object.geometry.dispose();
				(object.material as Material).dispose();
			});
			maker.dispose();
			this.environments.set(options.light, environment);
		}
		const turn = (options.lightTurn * Math.PI) / 180;
		this.scene.environment = environment.texture;
		this.scene.environmentRotation.set(0, turn, 0);
		this.scene.backgroundRotation.set(0, turn, 0);
		this.scene.environmentIntensity = options.lightStrength;
		this.scene.backgroundIntensity = 1;
		this.scene.backgroundBlurriness = 0.25;
		this.key.color.set(light.color);
		this.key.intensity = light.strength * options.lightStrength;
		this.key.position.set(...light.from).setLength(6).applyAxisAngle(new Vector3(0, 1, 0), turn);
		this.renderer.toneMappingExposure = 2 ** options.exposure;
		this.paint();
		this.redrawShadow();
	}

	/** Background and lines, from the options and the page's theme. */
	paint(): void {
		const { backdrop, light } = this.options;
		const page = this.setup.colors?.() ?? { background: "#16181d", line: "#c8ccd2" };
		const luminance = ({ r, g, b }: Color) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
		const own = luminance(new Color(page.background)) < 0.1 ? DARK_PAGE_GROUND : page.background;
		const color = new Color(backdrop === "light" ? "#f1f2f4" : backdrop === "dark" ? "#0d0e11" : own);
		this.scene.background = backdrop === "surroundings" ? (this.environments.get(light)?.texture ?? color) : color;
		// Lines read against what is behind them, not against the page.
		const bright = backdrop === "surroundings" ? light === "outdoor" : luminance(color) > 0.25;
		const ink = backdrop === "theme" ? page.line : bright ? "#1f2329" : "#d5d9e0";
		if (this.grid) (this.grid.material as LineBasicMaterial).color.set(ink);
		this.line.color.set(this.surface === "texturedWire" ? (bright ? "#0b0d10" : "#ffffff") : ink);
		this.line.opacity = this.surface === "texturedWire" ? 0.28 : 0.6;
		this.invalidate();
	}

	setSurface(surface: SurfaceView): void {
		this.surface = surface;
		const lines = surface === "wireframe" || surface === "texturedWire";
		if (lines && this.edges.length === 0 && this.model) {
			for (const { object } of this.model.drawn) {
				if (!(object instanceof Mesh)) continue;
				const edges = edgesOf(object, this.line);
				(object.parent ?? this.stand).add(edges);
				this.edges.push(edges);
			}
		}
		for (const each of this.edges) each.visible = lines;
		for (const [object, original] of this.originals) {
			const mesh = object as Mesh;
			if (!(object instanceof Mesh)) continue;
			mesh.material = Array.isArray(original) ? original.map((each) => this.covered(each, surface)) : this.covered(original, surface);
		}
		for (const material of this.model?.materials ?? []) {
			// Pushes the faces back a hair, so the lines on them are not half buried.
			Object.assign(material, { polygonOffset: surface === "texturedWire", polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
		}
		this.paint();
		this.redrawShadow();
	}

	private covered(source: Material, surface: SurfaceView): Material {
		if (surface === "textured" || surface === "texturedWire") return source;
		const shading = SHADING_MODES.includes(surface as ShadingMode);
		const key = surface === "wireframe" ? "hidden" : `${surface}/${source.uuid}`;
		let made = this.extra.get(key);
		if (!made) {
			made = surface === "wireframe" ? hiddenMaterial() : surface === "solid" ? clayMaterial(source) : surface === "normals" ? normalsMaterial(source) : shading ? source : mapMaterial(source, surface as MapKind);
			this.extra.set(key, made);
		}
		return made;
	}

	/** Moves the camera at once. A turn under way ends here. */
	look(state: OrbitState): void {
		this.turn = null;
		this.state = this.framed === null ? state : { ...state, distance: state.distance * this.stepBack };
		this.framed = null;
		this.changed();
	}

	/** Turns smoothly to a view; at once for a reader who asked for less motion. */
	turnTo(state: OrbitState, framed: number | null = null): void {
		// One step back becomes the other's distance, so nothing jumps.
		const distance = this.state.distance * this.stepBack;
		this.framed = framed;
		this.state = { ...this.state, distance: distance / this.stepBack };
		if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
			this.turn = null;
			this.state = state;
			return this.changed();
		}
		this.turn = { from: this.state, to: state, since: performance.now() };
		this.invalidate();
	}

	reset(smooth = true): void {
		const state = fit({ ...this.state, ...HOME }, this.half, this.aspect, this.options.projection);
		if (smooth) this.turnTo(state);
		else this.look(state);
	}

	/** Shows the whole model from the side the camera is on, or from `angles`. */
	frameModel(angles: Pick<OrbitState, "azimuth" | "elevation"> = this.turn?.to ?? this.state): void {
		this.turnTo(fit({ ...this.state, azimuth: angles.azimuth, elevation: angles.elevation }, this.half, this.aspect, this.options.projection));
	}

	resize(width: number, height: number): void {
		if (width < 1 || height < 1 || (width === this.size.width && height === this.size.height)) return;
		this.size = { width, height };
		this.renderer.setSize(width, height, !this.setup.still);
		// Drawn in the same task: a resized canvas is blank until then.
		if (!this.ready) return;
		this.draw();
		this.setup.onCamera?.(this.state);
	}

	invalidate(): void {
		if (!this.ready || this.disposed || this.frame || this.setup.still) return;
		this.frame = requestAnimationFrame(() => {
			this.frame = 0;
			this.step();
		});
	}

	private changed(): void {
		this.setup.onCamera?.(this.state);
		this.invalidate();
	}

	private step(): void {
		if (this.disposed) return;
		if (this.turn) {
			const { from, to, since } = this.turn;
			const t = Math.min(1, (performance.now() - since) / TURN_MS);
			this.state = between(from, to, t);
			if (t >= 1) this.turn = null;
			this.changed();
		}
		this.draw();
	}

	/** The light always casts: switching that off would build every shader again. */
	private redrawShadow(): void {
		const { surface, options } = this;
		// A shadow says "a lit thing stands here", which a single map or bare lines do not.
		this.ground.visible = options.shadow && (surface === "textured" || surface === "solid" || surface === "texturedWire");
		this.renderer.shadowMap.needsUpdate = true;
		this.invalidate();
	}

	private lens(): PerspectiveCamera | OrthographicCamera {
		const { azimuth, elevation, distance, target } = this.state;
		const camera = this.options.projection === "perspective" ? this.perspective : this.orthographic;
		camera.quaternion.setFromEuler(new Euler((-elevation * Math.PI) / 180, (azimuth * Math.PI) / 180, 0, "YXZ"));
		camera.position.set(0, 0, distance).applyQuaternion(camera.quaternion).add(new Vector3(...target));
		if (camera instanceof PerspectiveCamera) {
			camera.aspect = this.aspect;
			camera.near = Math.max(distance * 0.01, distance - 25);
			camera.far = distance + 25;
		} else {
			const high = halfHeight(distance);
			Object.assign(camera, { top: high, bottom: -high, left: -high * this.aspect, right: high * this.aspect, near: distance - 30, far: distance + 30 });
		}
		camera.zoom = 1 / this.stepBack;
		camera.updateProjectionMatrix();
		camera.updateMatrixWorld();
		return camera;
	}

	private get stepBack(): number {
		return this.framed === null ? 1 : Math.max(1, this.framed / this.aspect);
	}

	/** Where a picture of this shape lies on the stage, in pixels: all of it when the camera is held to it. */
	frameOf(aspect: number, stepBack = this.stepBack): { left: number; top: number; width: number; height: number } {
		const { width, height } = this.size;
		const high = height / stepBack;
		return { left: (width - high * aspect) / 2, top: (height - high) / 2, width: high * aspect, height: high };
	}

	/** Width by height of the picture the camera is held to; the stage's own when it is free. */
	get shape(): number {
		return this.framed ?? this.aspect;
	}

	/** Ends a turn and keeps this very picture in sight while the stage narrows. */
	hold(): ReviewModelView {
		this.turn = null;
		this.framed ??= this.aspect;
		return this.view();
	}

	/** The view of now, in the viewer's terms and in the file's. */
	view(): ReviewModelView {
		const { azimuth, elevation, distance, target } = this.state;
		this.stand.updateWorldMatrix(true, false);
		const eye = this.stand.worldToLocal(this.lens().position.clone());
		return { azimuth, elevation, distance, target, projection: this.options.projection, up: this.up, surface: this.surface, aspect: this.shape, eye: tuple(eye), lookAt: tuple(this.stand.worldToLocal(new Vector3(...target))) };
	}

	/** Whether the camera stands where a view was taken from, so what was drawn over it fits. */
	isAt(view: ReviewModelView): boolean {
		const near = (a: number, b: number) => Math.abs(a - b) < 1e-4;
		const { azimuth, elevation, distance, target } = this.state;
		return !this.turn && this.framed === view.aspect && this.up === view.up && this.options.projection === view.projection
			&& near(azimuth, view.azimuth) && near(elevation, view.elevation) && near(distance, view.distance) && target.every((value, i) => near(value, view.target[i]));
	}

	/** What the surface is at a point of the view (-1…1 across, -1…1 up); null beside the model. */
	pick(at: { x: number; y: number }): ReviewModelSpot | null {
		if (!this.model) return null;
		this.ray.setFromCamera(new Vector2(at.x, at.y), this.lens());
		this.ray.far = Number.POSITIVE_INFINITY;
		const [hit] = this.ray.intersectObjects(this.model.drawn.map(({ object }) => object), false);
		if (!hit) return null;
		const { object, face, instanceId } = hit;
		const back = this.ray.ray.direction.clone().negate();
		const normal = face ? face.normal.clone() : null;
		if (normal && instanceId !== undefined) {
			const matrix = object.matrixWorld.clone();
			(object as unknown as { getMatrixAt(i: number, m: typeof matrix): void }).getMatrixAt(instanceId, matrix);
			normal.transformDirection(matrix);
		}
		const world = normal ? normal.transformDirection(object.matrixWorld) : back.clone();
		// The side that was clicked, also on a sheet seen from behind.
		if (world.dot(back) < 0) world.negate();
		const source = this.originals.get(object);
		const material = Array.isArray(source) ? source[face?.materialIndex ?? 0] : source;
		// A packed file keeps raw coordinates and lets the texture scale them: the place on the picture is what helps.
		const { map } = (material ?? {}) as { map?: Texture | null };
		const uv = (map?.channel === 1 ? hit.uv1 : hit.uv)?.clone();
		if (uv && map) {
			if (map.matrixAutoUpdate) map.updateMatrix();
			uv.applyMatrix3(map.matrix);
		}
		let named: Object3D | null = object;
		while (named && named !== this.stand && !named.name) named = named.parent;
		return {
			part: (named !== this.stand && named?.name) || null,
			material: material?.name || null,
			position: tuple(this.stand.worldToLocal(hit.point.clone())),
			normal: tuple(world.applyQuaternion(this.stand.quaternion.clone().invert())),
			...(uv ? { uv: [uv.x, uv.y] as const } : {}),
		};
	}

	/** Where a spot of the surface is on the stage, 0…1 from its top left, and whether it is turned away from the camera. */
	place({ position, normal }: ReviewModelSpot): { x: number; y: number; away: boolean } {
		const camera = this.lens();
		this.stand.updateWorldMatrix(true, false);
		const point = this.stand.localToWorld(new Vector3(...position));
		const out = new Vector3(...normal).applyQuaternion(this.stand.quaternion);
		const back = camera instanceof PerspectiveCamera ? camera.position.clone().sub(point) : new Vector3(0, 0, 1).applyQuaternion(camera.quaternion);
		const at = point.project(camera);
		return { x: (at.x + 1) / 2, y: (1 - at.y) / 2, away: out.dot(back) < 0 };
	}

	/** Whether the model itself stands between the camera and a spot. It reads every triangle: not for each frame. */
	covers(spot: ReviewModelSpot): boolean {
		const { x, y, away } = this.place(spot);
		if (away || !this.model) return away;
		this.ray.setFromCamera(new Vector2(x * 2 - 1, 1 - y * 2), this.lens());
		const point = this.stand.localToWorld(new Vector3(...spot.position));
		this.ray.far = Math.max(0, point.distanceTo(this.ray.ray.origin) - 0.008);
		return this.ray.intersectObjects(this.model.drawn.map(({ object }) => object), false).length > 0;
	}

	draw(): void {
		if (this.disposed) return;
		const above = this.state.elevation >= -1;
		if (this.grid) this.grid.visible = this.options.grid;
		const { ground } = this;
		const shown = ground.visible;
		ground.visible = shown && above;
		this.frames++;
		this.renderer.render(this.scene, this.lens());
		ground.visible = shown;
	}

	/** A picture of a view with everything as it is on stage, and where it shows each spot. The stage has its own back in the same task. */
	still(view: ReviewModelView, spots: readonly ReviewModelSpot[]): { canvas: HTMLCanvasElement; places: { x: number; y: number; hidden: boolean }[] } {
		const { state, size, options, up, framed, turn } = this;
		const ratio = this.renderer.getPixelRatio();
		const canvas = document.createElement("canvas");
		canvas.width = Math.round(view.aspect >= 1 ? STILL_SIDE : STILL_SIDE * view.aspect);
		canvas.height = Math.round(canvas.width / view.aspect);
		const stand = (way: UpAxis) => { this.up = way; this.standUp(); this.renderer.shadowMap.needsUpdate = true; };
		if (view.up !== up) stand(view.up);
		this.size = { width: canvas.width, height: canvas.height };
		this.options = { ...options, projection: view.projection };
		this.state = { azimuth: view.azimuth, elevation: view.elevation, distance: view.distance, target: view.target };
		this.framed = null;
		this.renderer.setPixelRatio(1);
		this.renderer.setSize(canvas.width, canvas.height, false);
		this.draw();
		// Read in the task that drew it: the buffer is not kept past it.
		canvas.getContext("2d")?.drawImage(this.canvas, 0, 0);
		const places = spots.map((spot) => { const { x, y } = this.place(spot); return { x, y, hidden: this.covers(spot) }; });
		Object.assign(this, { state, size, options, framed, turn });
		if (view.up !== up) stand(up);
		this.renderer.setPixelRatio(ratio);
		this.renderer.setSize(size.width, size.height, false);
		this.draw();
		return { canvas, places };
	}

	/** The view a model opens in, as a PNG on a plain ground. The stage has its own picture back in the same task. */
	async picture(width: number, height: number): Promise<Blob | null> {
		const { state, size, options, framed } = this;
		const { background } = this.scene;
		const ratio = this.renderer.getPixelRatio();
		const copy = document.createElement("canvas");
		copy.width = width;
		copy.height = height;
		this.size = { width, height };
		this.framed = null;
		this.options = { ...options, grid: false };
		this.scene.background = new Color(PREVIEW_GROUND);
		this.state = fit({ ...HOME, distance: 1, target: [0, 0, 0] }, this.half, width / height, options.projection);
		this.renderer.setPixelRatio(1);
		this.renderer.setSize(width, height, false);
		this.draw();
		// Read in the task that drew it: the buffer is not kept past it.
		copy.getContext("2d")?.drawImage(this.canvas, 0, 0);
		Object.assign(this, { state, size, options, framed });
		this.scene.background = background;
		this.renderer.setPixelRatio(ratio);
		this.renderer.setSize(size.width, size.height, false);
		this.draw();
		return new Promise((resolve) => copy.toBlob(resolve, "image/png"));
	}

	private readonly lost = (event: Event) => {
		event.preventDefault();
		if (!this.disposed) this.setup.onContextLost?.();
	};

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		cancelAnimationFrame(this.frame);
		this.canvas.removeEventListener("webglcontextlost", this.lost);
		const { model } = this;
		for (const edges of this.edges) edges.geometry.dispose();
		for (const geometry of model?.geometries ?? []) geometry.dispose();
		for (const texture of model?.textures ?? []) (texture as Texture).dispose();
		for (const bitmap of model?.bitmaps ?? []) bitmap.close();
		for (const skeleton of model?.skeletons ?? []) skeleton.dispose();
		for (const { object } of model?.drawn ?? []) if ("isInstancedMesh" in object) (object as unknown as { dispose(): void }).dispose();
		for (const material of [...(model?.materials ?? []), ...this.extra.values(), this.line]) material.dispose();
		for (const environment of this.environments.values()) environment.dispose();
		for (const flat of [this.ground, this.grid]) {
			flat?.geometry.dispose();
			(flat?.material as Material | undefined)?.dispose();
		}
		this.key.dispose();
		this.scene.clear();
		this.model = null;
		this.doc = null;
		this.originals.clear();
		this.renderer.dispose();
		// WebKit keeps a dropped context until a garbage collection that may be minutes away.
		this.renderer.forceContextLoss();
		this.canvas.width = 0;
		this.canvas.height = 0;
		this.canvas.remove();
	}
}
