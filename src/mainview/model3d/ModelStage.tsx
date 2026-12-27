import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { ReviewMarker, ReviewModelView } from "../../shared/review";
import type { SharedImage } from "../../shared/types";
import { modelExt } from "../../shared/model-media";
import type { MarkerShape } from "../components/ReviewMarkerLayer";
import Tooltip from "../components/Tooltip";
import { useT } from "../i18n";
import { matchesShortcut, paletteShortcutKeys } from "../keymap";
import { api } from "../rpc";
import { drawMarkers } from "../utils/frame-still";
import { formatBytes } from "../utils/formatBytes";
import { isMac, isRemote } from "../utils/platform";
import { loadModel, ModelLoadError, type LoadProgress } from "./load-model";
import type { ModelDoc, UpAxis } from "./model-doc";
import ModelMarks, { isDrawing, type ModelMarking } from "./ModelMarks";
import ModelPanel from "./ModelPanel";
import ModelToolbar from "./ModelToolbar";
import { ModelScene, NoWebGlError } from "./model-scene";
import { anglesOf, pan, rotate, zoom } from "./orbit";
import { attachOrbitGestures } from "./orbit-gestures";
import { saveStageModelPreview } from "./save-preview";
import ViewCube, { placeCube, sideOf, VIEW_NAMES, type ViewName } from "./ViewCube";
import { readShading, readViewOptions, SHADING_MODES, writeShading, writeViewOptions, type SurfaceView, type ViewOptions } from "./view-options";
import "./model-viewer.css";

const ICON = "'JetBrainsMono Nerd Font Mono'";
/** A phone's GPU has no room for a dozen 4K textures; the picture stays sharp at its screen size. */
const SMALL_DEVICE_TEXTURE = 2048;
const STAGE_BUTTON = "flex h-10 w-10 items-center justify-center rounded-full outline-none transition-[background-color] hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-accent";

type Phase =
	| { is: "loading"; progress: LoadProgress | null }
	| { is: "ready"; doc: ModelDoc }
	| { is: "stopped" }
	| { is: "failed"; why: "webgl" | "lost" | "download" | "read"; detail: string; missing: readonly string[] };

/** Runs a key of the viewer on the model; true when it was one of the model's. */
export type ModelKeys = (e: KeyboardEvent) => boolean;

/** What the media viewer asks the stage while a comment is written or opened. */
export interface ModelReview {
	/** The comment's view, its markers as that view shows them, and the picture of it (base64 PNG). Null when no model is up. */
	capture(markers: readonly ReviewMarker[]): { view: ReviewModelView; points: ReviewMarker[]; still: () => Promise<string | null> } | null;
	/** Brings back the view a comment was written in. */
	open(view: ReviewModelView): void;
}

interface ModelStageProps {
	item: SharedImage;
	projectId?: string;
	taskId?: string;
	/** Where the viewer finds the model's keys while it is on stage. */
	keys: RefObject<ModelKeys | null>;
	/** Absent where nothing can be commented. */
	marking?: ModelMarking;
	review: RefObject<ModelReview | null>;
	/** The comments are open beside the stage. */
	asideOpen: boolean;
	/** A short line over the stage. */
	onHint: (text: string) => void;
	onMenu: (at: { x: number; y: number }) => void;
	onOpenInApp: () => void;
	/** Previous and next: over the picture, so the side panel never covers them. */
	children?: ReactNode;
}

const VIEW_KEYS: Record<ViewName, string> = { front: "model-view-front", back: "model-view-back", left: "model-view-left", right: "model-view-right", top: "model-view-top", bottom: "model-view-bottom" };

/** STL, PLY and OBJ do not say which way is up. The way a person set for a format stays for the next such file. */
const upKey = (ext: string) => `dev3-model-up-${ext}`;
const GUESSED_UP = new Set(["stl", "ply", "obj"]);
function savedUp(ext: string): UpAxis | null {
	try {
		const value = GUESSED_UP.has(ext) ? localStorage.getItem(upKey(ext)) : null;
		return value === "y" || value === "z" ? value : null;
	} catch {
		return null;
	}
}

/** A 3D model on the media viewer's stage: its toolbar, the picture with the view cube, and the side panel. */
export default function ModelStage({ item, projectId, taskId, keys, marking, review, asideOpen, onHint, onMenu, onOpenInApp, children }: ModelStageProps) {
	const t = useT();
	const hostRef = useRef<HTMLDivElement>(null);
	const viewRef = useRef<HTMLDivElement>(null);
	const cubeRef = useRef<HTMLDivElement>(null);
	const sceneRef = useRef<ModelScene | null>(null);
	const stopRef = useRef<AbortController | null>(null);
	const ext = modelExt(item.storedPath);
	const [phase, setPhase] = useState<Phase>({ is: "loading", progress: null });
	const [attempt, setAttempt] = useState(0);
	const [options, setOptions] = useState<ViewOptions>(readViewOptions);
	const [surface, setSurface] = useState<SurfaceView>(readShading);
	const [up, setUp] = useState<UpAxis>("y");
	const [panel, setPanel] = useState<"scene" | "facts" | null>(null);
	const [notesOpen, setNotesOpen] = useState(true);
	/** Where the draft's shapes were drawn, and where its newest point was pinned. */
	const [drawnView, setDrawnView] = useState<ReviewModelView | null>(null);
	const pinnedView = useRef<ReviewModelView | null>(null);
	const openLater = useRef<ReviewModelView | null>(null);
	const moved = useRef<(() => void) | null>(null);
	const live = useRef({ options, surface, onMenu, marking, up });
	live.current = { options, surface, onMenu, marking, up };

	useEffect(() => {
		const host = hostRef.current;
		if (!host) return;
		const stop = new AbortController();
		stopRef.current = stop;
		setPhase({ is: "loading", progress: null });
		setNotesOpen(true);
		// A way of drawing stays for the next model; a single map may not exist there.
		if (!SHADING_MODES.some((mode) => mode === live.current.surface)) { live.current.surface = readShading(); setSurface(live.current.surface); }
		let scene: ModelScene | null = null;
		const observer = new ResizeObserver(() => scene?.resize(host.clientWidth, host.clientHeight));
		const theme = new MutationObserver(() => scene?.paint());
		const run = async () => {
			scene = new ModelScene({
				colors: () => {
					const { backgroundColor, color } = getComputedStyle(host);
					return { background: backgroundColor, line: color };
				},
				onCamera: (state) => { if (cubeRef.current) placeCube(cubeRef.current, state); moved.current?.(); },
				onContextLost: () => {
					close();
					setPhase({ is: "failed", why: "lost", detail: "", missing: [] });
				},
			});
			scene.canvas.className = "absolute inset-0 h-full w-full";
			scene.resize(host.clientWidth, host.clientHeight);
			const small = Math.min(window.screen.width, window.screen.height) < 700;
			const doc = await loadModel(
				{
					ext,
					files: [{ name: item.name, storedPath: item.storedPath, bytes: item.bytes - (item.companions ?? []).reduce((sum, each) => sum + each.bytes, 0) }, ...(item.companions ?? [])].map(({ name, storedPath, bytes }) => ({
						name, bytes,
						url: async () => {
							const answer = await api.request.getSharedMediaUrl({ path: storedPath });
							if (!answer) throw new Error("The file is gone");
							return answer.url;
						},
					})),
				},
				{ gpu: scene.gpu, maxTexture: Math.min(scene.maxTexture, small ? SMALL_DEVICE_TEXTURE : Number.POSITIVE_INFINITY), signal: stop.signal, onProgress: (progress) => { if (!stop.signal.aborted) setPhase({ is: "loading", progress }); } },
			);
			const way = savedUp(ext) ?? doc.up;
			setUp(way);
			const shown = await scene.show(doc, way, live.current.surface, live.current.options, (done, total) => { if (!stop.signal.aborted) setPhase({ is: "loading", progress: { step: "prepare", done, total } }); });
			if (!shown || stop.signal.aborted) return;
			// The options may have moved while it loaded.
			scene.apply(live.current.options);
			scene.setSurface(live.current.surface);
			host.prepend(scene.canvas);
			sceneRef.current = scene;
			scene.resize(host.clientWidth, host.clientHeight);
			observer.observe(host);
			theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
			setPhase({ is: "ready", doc });
			if (projectId && taskId && !item.preview) void saveStageModelPreview(scene, { projectId, taskId, mediaId: item.id });
		};
		const close = () => {
			observer.disconnect();
			theme.disconnect();
			sceneRef.current = null;
			scene?.dispose();
			scene = null;
		};
		run().catch((error: unknown) => {
			close();
			if (stop.signal.aborted) return;
			const why = error instanceof NoWebGlError ? "webgl" : error instanceof ModelLoadError ? error.reason : "read";
			setPhase({ is: "failed", why, detail: error instanceof Error ? error.message : String(error), missing: error instanceof ModelLoadError ? error.missing : [] });
		});
		return () => {
			stop.abort();
			close();
		};
	// A stored file never changes: its id is what is on stage. The rest is read when it is needed.
	// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [item.id, attempt]);

	const pin = useCallback((at: { x: number; y: number }) => {
		const { marking } = live.current;
		const scene = sceneRef.current;
		if (!scene || !marking?.on || marking.tool !== "point") return;
		const spot = scene.pick(at);
		if (!spot) return onHint(t("modelViewer.pinOnModel"));
		pinnedView.current = scene.view();
		marking.onAdd({ x: (at.x + 1) / 2, y: (1 - at.y) / 2, spot });
	}, [onHint, t]);
	useEffect(() => {
		if (phase.is !== "ready" || !viewRef.current) return;
		return attachOrbitGestures(viewRef.current, () => sceneRef.current, {
			onMenu: (at) => live.current.onMenu(at),
			onClick: pin,
			drawing: () => { const { marking } = live.current; return !!marking?.on && marking.tool !== "point"; },
		});
	}, [phase.is, pin]);
	useEffect(() => { if (asideOpen) setPanel(null); }, [asideOpen]);

	/** Stands where a view was taken from. What it changes here lasts until the user picks something else. */
	const standAt = useCallback((view: ReviewModelView, surfaceToo: boolean, doc: ModelDoc) => {
		const scene = sceneRef.current;
		if (!scene) return;
		if (view.up !== live.current.up) { setUp(view.up); scene.setUp(view.up); }
		if (view.projection !== live.current.options.projection) {
			const all = { ...live.current.options, projection: view.projection };
			setOptions(all);
			scene.apply(all);
		}
		const known = [...SHADING_MODES, ...doc.facts.maps].find((each) => each === view.surface);
		if (surfaceToo && known && known !== live.current.surface) { setSurface(known); scene.setSurface(known); }
		scene.turnTo({ azimuth: view.azimuth, elevation: view.elevation, distance: view.distance, target: view.target }, view.aspect);
	}, []);
	const draw = (shape: MarkerShape) => {
		const scene = sceneRef.current;
		if (!scene || !marking || phase.is !== "ready") return;
		if (drawnView && marking.draft.some(isDrawing)) {
			if (!scene.isAt(drawnView)) {
				standAt(drawnView, false, phase.doc);
				onHint(t("modelViewer.backToDrawing"));
				return;
			}
		} else setDrawnView(scene.hold());
		marking.onAdd(shape);
	};
	useEffect(() => {
		review.current = {
			capture: (markers) => {
				const scene = sceneRef.current;
				if (!scene) return null;
				const view = { ...((markers.some(isDrawing) ? drawnView : pinnedView.current) ?? scene.view()), surface: live.current.surface };
				const { canvas, places } = scene.still(view, markers.flatMap(({ spot }) => (spot ? [spot] : [])));
				const pins = places[Symbol.iterator]();
				const points = markers.map((marker) => {
					if (!marker.spot) return marker;
					const { hidden = false, x = 0, y = 0 } = pins.next().value ?? {};
					const round = (value: number) => Math.round(value * 10000) / 10000;
					return { ...marker, x: round(x), y: round(y), spot: { ...marker.spot, ...(hidden ? { hidden } : {}) } };
				});
				return {
					view, points,
					still: async () => {
						const context = canvas.getContext("2d");
						if (!context) return null;
						for (const marker of points) {
							context.globalAlpha = marker.spot && "hidden" in marker.spot ? 0.45 : 1;
							drawMarkers(context, canvas.width, canvas.height, [marker]);
						}
						return canvas.toDataURL("image/png").replace(/^data:image\/png;base64,/, "");
					},
				};
			},
			open: (view) => {
				if (phase.is === "ready") standAt(view, true, phase.doc);
				else openLater.current = view;
			},
		};
		if (phase.is === "ready" && openLater.current) {
			standAt(openLater.current, true, phase.doc);
			openLater.current = null;
		}
		return () => { review.current = null; };
	}, [review, drawnView, phase, standAt]);

	const change = useCallback((next: Partial<ViewOptions>) => {
		const all = { ...live.current.options, ...next };
		setOptions(all);
		writeViewOptions(all);
		sceneRef.current?.apply(all);
	}, []);
	const show = useCallback((next: SurfaceView) => {
		setSurface(next);
		writeShading(next);
		sceneRef.current?.setSurface(next);
	}, []);
	const turnUp = (next: UpAxis) => {
		setUp(next);
		sceneRef.current?.setUp(next);
		try {
			if (GUESSED_UP.has(ext)) localStorage.setItem(upKey(ext), next);
		} catch {
			// It lasts for this viewer only.
		}
	};
	const view = useCallback((name: ViewName) => {
		const scene = sceneRef.current;
		// Not the nearest turn, as on the cube: from above, front is always at the bottom.
		scene?.frameModel(anglesOf(sideOf(name), name === "top" || name === "bottom" ? { ...scene.camera, azimuth: 0 } : scene.camera));
	}, []);
	const zoomBy = useCallback((factor: number) => {
		const scene = sceneRef.current;
		scene?.look(zoom(scene.camera, factor, { x: 0, y: 0 }, scene.aspect));
	}, []);
	const flip = useCallback(() => change({ projection: live.current.options.projection === "perspective" ? "orthographic" : "perspective" }), [change]);

	useEffect(() => {
		keys.current = (e) => {
			const scene = sceneRef.current;
			if (!scene) return false;
			const bare = { typing: false };
			const name = VIEW_NAMES.find((each) => matchesShortcut(e, VIEW_KEYS[each], bare));
			if (name) view(name);
			else if (matchesShortcut(e, "media-zoom-reset", bare)) scene.reset();
			else if (matchesShortcut(e, "model-fit", bare)) scene.frameModel();
			else if (matchesShortcut(e, "model-projection", bare)) flip();
			else if (matchesShortcut(e, "media-zoom-in", bare) || e.key === "+") zoomBy(1 / 1.25);
			else if (matchesShortcut(e, "media-zoom-out", bare)) zoomBy(1.25);
			else if (e.shiftKey && !e.metaKey && !e.ctrlKey && e.key.startsWith("Arrow")) {
				const [x, y] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key] ?? [0, 0];
				scene.look(e.altKey ? pan(scene.camera, x * 0.05, -y * 0.05) : rotate(scene.camera, x * 15, y * 15));
			} else return false;
			return true;
		};
		return () => { keys.current = null; };
	}, [keys, view, flip, zoomBy]);

	const ready = phase.is === "ready" ? phase.doc : null;
	const notes = useMemo(() => (ready ? [
		...(ready.missing.length ? [t.plural("modelViewer.missing", ready.missing.length, { names: ready.missing.slice(0, 4).join(", ") + (ready.missing.length > 4 ? "…" : "") })] : []),
		...(ready.external.length ? [t.plural("modelViewer.external", ready.external.length)] : []),
		...(ready.facts.reducedTo ? [t("modelViewer.reduced", { size: String(ready.facts.reducedTo) })] : []),
	] : []), [ready, t]);
	const keyHint = (id: string) => paletteShortcutKeys(id, isMac(), isRemote()) || undefined;

	return (
		<div className="absolute inset-0 flex min-h-0 max-sm:flex-col" data-testid="model-stage" data-phase={phase.is}>
			<div className="flex min-h-0 min-w-0 flex-1 flex-col">
				<ModelToolbar
					disabled={!ready}
					maps={ready?.facts.maps ?? []}
					surface={surface}
					onSurface={show}
					projection={options.projection}
					onProjection={flip}
					panel={panel}
					onPanel={(next) => setPanel((now) => (now === next ? null : next))}
				/>
				<div className="relative min-h-0 flex-1">
					<div ref={viewRef} className="absolute inset-0 touch-none select-none">
					{/* The canvas sits in here; its colours are the page's own, which the scene reads. */}
					<div
						ref={hostRef}
						role="img"
						aria-label={t("modelViewer.stageLabel", { name: item.caption || item.name })}
						data-testid="model-canvas-host"
						className={`absolute inset-0 overflow-hidden bg-base text-fg-2 ${!ready ? "" : marking?.on && marking.tool === "point" ? "cursor-crosshair" : "cursor-grab active:cursor-grabbing"}`}
					/>
					{ready && marking && sceneRef.current && <ModelMarks scene={sceneRef.current} marking={marking} drawnView={drawnView} onDraw={draw} moved={moved} />}
					</div>
					{ready && (
						<>
							<div className="absolute right-2 top-2 z-20 flex flex-col items-end max-sm:right-0 max-sm:top-0">
								<ViewCube
									cubeRef={(node) => { if (node && sceneRef.current) placeCube(node, sceneRef.current.camera); cubeRef.current = node; }}
									onSide={(side) => { const scene = sceneRef.current; scene?.frameModel(anglesOf(side, scene.camera)); }}
									onTurn={(x, y) => { const scene = sceneRef.current; scene?.look(rotate(scene.camera, x, y)); }}
								/>
							</div>
							<div role="group" aria-label={t("modelViewer.camera")} data-testid="model-camera" className="absolute bottom-3 right-3 z-20 flex rounded-full bg-black/70 p-0.5 text-white backdrop-blur-sm">
								{([
									["model-zoom-out", "imageViewer.zoomOut", "\uf010", "media-zoom-out", () => zoomBy(1.25)],
									["model-fit", "modelViewer.fit", "\uf066", "model-fit", () => sceneRef.current?.frameModel()],
									["model-zoom-in", "imageViewer.zoomIn", "\uf00e", "media-zoom-in", () => zoomBy(1 / 1.25)],
									["model-reset", "modelViewer.reset", "\uf015", "media-zoom-reset", () => sceneRef.current?.reset()],
								] as const).map(([id, label, glyph, key, run]) => (
									<Tooltip key={id} content={t(label)} kbd={keyHint(key)}>
										<button type="button" aria-label={t(label)} data-testid={id} onClick={run} className={STAGE_BUTTON}>
											<span aria-hidden="true" className="text-xl leading-none" style={{ fontFamily: ICON }}>{glyph}</span>
										</button>
									</Tooltip>
								))}
							</div>
						</>
					)}
					{children}
					{ready && notes.length > 0 && notesOpen && (
						<div role="status" data-testid="model-notes" className="absolute bottom-3 left-3 z-20 flex max-w-[min(28rem,calc(100%-14rem))] items-start gap-2 rounded-xl border border-warning/40 bg-overlay px-3 py-2 text-xs leading-relaxed text-fg-2 shadow-lg shadow-black/20 max-sm:bottom-16 max-sm:max-w-[calc(100%-1.5rem)]">
							<span aria-hidden="true" className="mt-0.5 text-sm leading-none text-warning" style={{ fontFamily: ICON }}>{"\uf071"}</span>
							<div className="min-w-0 space-y-1 break-words">{notes.map((note) => <p key={note}>{note}</p>)}</div>
							<button type="button" aria-label={t("modelViewer.hideNotes")} data-testid="model-notes-close" onClick={() => setNotesOpen(false)} className="relative -mr-1 flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md text-fg-3 outline-none hover:bg-overlay-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-accent">
								<span aria-hidden="true" className="text-sm leading-none" style={{ fontFamily: ICON }}>{"\uf00d"}</span>
							</button>
						</div>
					)}
					{!ready && (
						<div className="absolute inset-0 z-10 flex items-center justify-center p-4">
							<StageNotice phase={phase} name={item.name} onStop={() => { stopRef.current?.abort(); setPhase({ is: "stopped" }); }} onRetry={() => setAttempt((n) => n + 1)} onOpenInApp={onOpenInApp} />
						</div>
					)}
				</div>
			</div>
			{panel && ready && (
				<ModelPanel tab={panel} onTab={setPanel} onClose={() => setPanel(null)} options={options} onChange={change} up={up} onUp={turnUp} facts={ready.facts} fileBytes={item.bytes} onView={view} viewKey={(name) => keyHint(VIEW_KEYS[name])} />
			)}
		</div>
	);
}

/** What the stage says while there is no model on it: how far it is, or why not and what to do. */
function StageNotice({ phase, name, onStop, onRetry, onOpenInApp }: { phase: Phase; name: string; onStop: () => void; onRetry: () => void; onOpenInApp: () => void }) {
	const t = useT();
	const button = "rounded-lg border border-edge px-3 py-1.5 text-xs font-semibold text-fg-2 outline-none transition-[background-color,color,transform] hover:bg-elevated-hover hover:text-fg active:scale-[0.96] focus-visible:ring-2 focus-visible:ring-accent [@media(pointer:coarse)]:min-h-[44px]";
	if (phase.is === "ready") return null;
	if (phase.is === "loading") {
		const { progress } = phase;
		const part = progress && progress.total > 0 ? Math.min(1, progress.done / progress.total) : null;
		const label = !progress || progress.step === "download"
			? t("modelViewer.downloading", { done: formatBytes(progress?.done ?? 0), total: formatBytes(progress?.total ?? 0) })
			: t(progress.step === "read" ? "modelViewer.reading" : "modelViewer.preparing");
		return (
			<div className="flex w-full max-w-xs flex-col items-center gap-3 text-center" data-testid="model-loading">
				<span role="status" className="text-sm text-fg-2">{progress ? label : t("imageViewer.loading")}</span>
				<div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={part === null ? undefined : Math.round(part * 100)} className="h-1.5 w-full overflow-hidden rounded-full bg-edge">
					<div className={`h-full rounded-full bg-accent ${part === null ? "w-1/3 motion-safe:animate-pulse" : "transition-[width] duration-150"}`} style={part === null ? undefined : { width: `${part * 100}%` }} />
				</div>
				<button type="button" data-testid="model-stop" onClick={onStop} className={button}>{t("modelViewer.stop")}</button>
			</div>
		);
	}
	const failed = phase.is === "failed" ? phase : null;
	// A missing picture never stops a model; the file that holds its shape does.
	const needed = failed ? failed.missing.filter((file) => !/\.(png|jpe?g|webp|ktx2|tga|bmp|tiff?|gif)$/i.test(file)) : [];
	const text = !failed ? t("modelViewer.stopped")
		: failed.why === "webgl" ? t("modelViewer.noWebgl")
			: failed.why === "lost" ? t("modelViewer.contextLost")
				: failed.why === "download" ? t("modelViewer.downloadFailed")
					: needed.length ? t.plural("modelViewer.cannotWithout", needed.length, { names: needed.slice(0, 4).join(", ") + (needed.length > 4 ? "…" : "") })
						: t("modelViewer.unreadable");
	return (
		<div role={failed ? "alert" : "status"} data-testid="model-notice" data-why={failed?.why} className="flex max-w-md flex-col items-center gap-3 text-center">
			<span className="font-mono text-xs text-fg-3">{name}</span>
			<p className="text-sm text-fg-2">{text}</p>
			{failed?.why === "read" && !failed.missing.length && failed.detail && <p className="line-clamp-3 break-words font-mono text-micro text-fg-muted">{failed.detail}</p>}
			<div className="flex flex-wrap justify-center gap-2">
				{failed?.why !== "webgl" && <button type="button" data-testid="model-retry" onClick={onRetry} className={button}>{t(failed ? "modelViewer.retry" : "modelViewer.load")}</button>}
				{failed && <button type="button" onClick={onOpenInApp} className={button}>{t(isRemote() ? "imageViewer.openInTab" : "imageViewer.open")}</button>}
			</div>
		</div>
	);
}

