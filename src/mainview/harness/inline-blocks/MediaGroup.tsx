import { useContext, useEffect, useReducer, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { harnessOwnerTaskId } from "../../../shared/harness-chats";
import { type ReplyMediaRequest, storedReplyMedia } from "../../../shared/reply-media";
import { ReplyFilesContext } from "../../components/pr-review/reply-files";
import { useStreamedMedia } from "../../hooks/useStreamedMedia";
import { useT, type TranslationKey } from "../../i18n";
import { isElectrobun } from "../../rpc";
import { toast } from "../../toast";
import { HarnessIcon, type HarnessIconName } from "../HarnessIcon";
import { frameIsolation, type MediaFailure, type MediaFrameEvent } from "./media-frame";
import { guessMediaKind, mediaMime, mediaSource, type MediaKind, type MediaRefusal, type MediaSource } from "../../../shared/inline-media-source";
import { openMediaComments, openReplyMedia, TaskMediaContext } from "../reply-media";
import { type MediaFrameHandle, RemoteMediaFrame } from "./RemoteMediaFrame";
import type { BlockMedia } from "./sanitize";
import ModelThumb, { ModelGlyph } from "../../model3d/ModelThumb";

type Failure = MediaFailure | "offline" | "cookies" | "missing";

type TileState =
	/** A web address nobody asked for yet: nothing has been fetched. */
	| { phase: "idle" }
	| { phase: "loading"; attempt: number }
	| { phase: "ready"; attempt: number; kind: MediaKind; width: number; height: number; dataUrl?: string; version?: string }
	| { phase: "failed"; attempt: number; reason: Failure };

type States = Record<string, TileState>;

const IDLE: TileState = { phase: "idle" };
/** Asked for already, before the finished reply was drawn anew over the streamed one. */
const RESUMED: TileState = { phase: "loading", attempt: 0 };
const ICONS: Record<MediaKind, HarnessIconName> = { image: "image", video: "video", audio: "music", model: "box" };
const UNTITLED: Record<MediaKind | "file", TranslationKey> = {
	image: "harness.imageUntitled",
	video: "harness.mediaUntitledVideo",
	audio: "harness.mediaUntitledAudio",
	model: "harness.mediaUntitledModel",
	file: "harness.mediaUntitled",
};
const LOAD: Record<Exclude<MediaKind, "model"> | "file", TranslationKey> = {
	image: "harness.loadImage",
	video: "harness.mediaLoadVideo",
	audio: "harness.mediaLoadAudio",
	file: "harness.mediaLoad",
};
const REFUSED: Record<MediaRefusal, TranslationKey> = {
	insecure: "harness.mediaInsecure",
	local: "harness.mediaLocal",
	dev3: "harness.mediaDev3",
	address: "harness.mediaAddress",
};
const FAILED: Record<Failure, TranslationKey> = {
	unavailable: "harness.mediaUnavailable",
	redirect: "harness.mediaRedirect",
	playback: "harness.mediaPlayback",
	offline: "harness.mediaOffline",
	cookies: "harness.mediaCookies",
	missing: "harness.mediaMissing",
};

const attemptOf = (state: TileState) => ("attempt" in state ? state.attempt : 0);
const load = (state: TileState): TileState =>
	navigator.onLine === false ? { phase: "failed", attempt: attemptOf(state), reason: "offline" } : { phase: "loading", attempt: attemptOf(state) + 1 };

interface Tile {
	key: string;
	media: BlockMedia;
	source: MediaSource;
	guess?: MediaKind;
	label: string;
	state: TileState;
	/** Its stored copy in the task's Media, once there is one. */
	mediaId?: string;
	/** A copy is on its way: the viewer opens when it is there. */
	opening: boolean;
	uncopied: boolean;
}

/** What the host needs to find or make a tile's copy; null for one that shows nothing yet. */
const requestOf = ({ media, source, state, mediaId }: Tile): ReplyMediaRequest | null =>
	state.phase !== "ready" || source.at === "refused" ? null : { src: source.at === "web" ? source.url : source.path, alt: media.alt, version: state.version, id: mediaId };

/**
 * One or more neighbouring `<media>` elements. A file in the task's worktree shows at once; a web address is a card
 * naming its host until the reader loads it, and that choice lasts only while the reply is on screen. Phrasing
 * elements only, so it is valid wherever an agent puts it.
 */
export function MediaGroup({ items }: { items: BlockMedia[] }) {
	const t = useT();
	const files = useContext(ReplyFilesContext);
	const asked = files?.asked;
	const { media: stored, review } = useContext(TaskMediaContext);
	/** Copies this view asked for, by tile: a web file has no version to be found by. */
	const [copies, setCopies] = useState<Record<string, string>>({});
	const [opening, setOpening] = useState<string | null>(null);
	/** The web file no copy could be made of: its card says so, beside its link. */
	const [uncopied, setUncopied] = useState<string | null>(null);
	const [states, set] = useReducer((all: States, [key, next]: [string, (state: TileState) => TileState]): States => ({ ...all, [key]: next(all[key] ?? IDLE) }), {});
	const tiles = items.map((media, index): Tile => {
		const key = `${index}:${media.src}`;
		const source = mediaSource(media.src, isElectrobun ? undefined : window.location.host);
		const state = states[key] ?? (source.at === "web" && asked?.has(source.url) ? RESUMED : IDLE);
		const guess = guessMediaKind(media.src, media.type);
		const kind = state.phase === "ready" ? state.kind : guess;
		const mediaId = storedReplyMedia(stored, state.phase === "ready" ? state.version : undefined)?.id ?? copies[key];
		return { key, media, source, guess, state, mediaId, opening: opening === key, uncopied: uncopied === key, label: media.alt || t(UNTITLED[kind ?? "file"]) };
	});
	const change = ({ key, source, state }: Tile, next: (state: TileState) => TileState) => {
		if (source.at === "web") {
			const { phase } = next(state);
			if (phase === "loading" || phase === "ready") asked?.add(source.url);
			else asked?.delete(source.url);
		}
		set([key, next]);
	};
	const waiting = tiles.filter((tile) => tile.source.at === "web" && tile.guess !== "model" && tile.state.phase === "idle");

	/** The task's media viewer, on this file, with the block's others beside it. Web pictures the reader loaded follow once downloaded; a web clip only on its own click. */
	const open = async (tile: Tile, trigger: HTMLElement, hold?: () => number | Promise<number>) => {
		if (!files || opening) return;
		setOpening(tile.key);
		setUncopied(null);
		const known: Record<string, string> = {};
		const keep = async (takes: (each: Tile) => boolean, options: { time?: number; late?: true } = {}) => {
			const block = tiles.flatMap((each) => {
				const request = each === tile || takes(each) ? requestOf(each) : null;
				return request ? [{ tile: each, request: { ...request, id: known[each.key] ?? request.id } }] : [];
			});
			const at = block.findIndex((each) => each.tile === tile);
			const ids = await openReplyMedia({ projectId: files.projectId, taskId: files.taskId, files: block.map((each) => each.request), at, trigger, ...options });
			block.forEach((each, index) => { if (ids[index]) known[each.tile.key] = ids[index]; });
			setCopies((all) => ({ ...all, ...known }));
			return !!ids[at];
		};
		const latePicture = (each: Tile) => each.source.at === "web" && !each.mediaId && each.state.phase === "ready" && each.state.kind === "image";
		try {
			const opened = await keep((each) => each.source.at === "worktree" || !!each.mediaId, { time: await hold?.() });
			if (!opened && tile.source.at === "web") return setUncopied(tile.key);
			if (!opened) return void toast.error(t("harness.mediaCopyFailed"));
			if (tiles.some((each) => each !== tile && latePicture(each))) void keep((each) => each.source.at === "worktree" || !!each.mediaId || latePicture(each), { late: true }).catch(() => {});
		} catch {
			toast.error(t("harness.mediaCopyFailed"));
		} finally {
			setOpening(null);
		}
	};

	return (
		<span className="dev3-media ph-no-capture" data-many={tiles.length > 1 || undefined} role={tiles.length > 1 ? "group" : undefined} aria-label={tiles.length > 1 ? t("harness.mediaGroup") : undefined} data-testid="harness-media-group">
			{tiles.map((tile) => (
				<MediaTile key={tile.key} tile={tile} many={tiles.length > 1} comments={openMediaComments(review, tile.mediaId)} set={(next) => change(tile, next)} onOpen={(trigger, hold) => void open(tile, trigger, hold)} />
			))}
			{waiting.length > 1 && (
				<span className="dev3-media-all">
					<button type="button" onClick={() => waiting.forEach((tile) => change(tile, load))} data-testid="harness-media-load-all">
						{t.plural("harness.mediaLoadAll", waiting.length)}
					</button>
				</span>
			)}
		</span>
	);
}

interface TileProps {
	tile: Tile;
	many: boolean;
	set: (next: (state: TileState) => TileState) => void;
	/** `hold` pauses a clip and says where it was, so it never plays in both places. */
	onOpen: (trigger: HTMLElement, hold?: () => number | Promise<number>) => void;
	/** Comments on it that are still open. */
	comments: number;
}

function MediaTile(props: TileProps) {
	const { source, guess } = props.tile;
	if (source.at === "refused") return <MediaNotice tile={props.tile} text={REFUSED[source.reason]} href={source.href} host={source.host} />;
	if (source.at === "web" && guess === "model") return <MediaNotice tile={props.tile} text="harness.mediaModelWeb" href={source.url} host={source.host} />;
	if (source.at === "web") return <WebTile {...props} source={source} />;
	if (guess === "model") return <WorktreeModel {...props} path={source.path} />;
	return guess === "video" || guess === "audio" ? <WorktreePlayer {...props} path={source.path} kind={guess} /> : <WorktreePicture {...props} path={source.path} />;
}

/** A card with no file in it: its name, why, and what the reader can do about it. */
function MediaNotice({ tile, text, href, host, action, busy }: { tile: Tile; text?: TranslationKey; href?: string; host?: string; action?: ReactNode; busy?: boolean }) {
	const t = useT();
	return (
		<span className="dev3-media-card" data-testid="harness-media-card" data-phase={tile.source.at === "refused" ? tile.source.reason : tile.state.phase}>
			<HarnessIcon name={tile.guess ? ICONS[tile.guess] : "globe"} className="dev3-media-icon" />
			<span className="dev3-media-about">
				<span className="dev3-media-name">{tile.label}</span>
				{host && <span className="dev3-media-host" translate="no">{host}</span>}
				{text && <span role="status" className="dev3-media-why">{t(text)}</span>}
			</span>
			<span className="dev3-media-actions">
				{busy && <span role="status">{t("images.loading")}</span>}
				{action}
				{href && (
					<a href={href} target="_blank" rel="noopener noreferrer">
						{t("harness.mediaOpenLink")}
					</a>
				)}
			</span>
		</span>
	);
}

/** Width and height a lone file takes: its own size, inside the column and the height cap. */
const fitted = (width: number, height: number): CSSProperties =>
	width > 0 && height > 0 ? ({ aspectRatio: `${width} / ${height}`, width: `min(100%, ${width}px, calc(24rem * ${(width / height).toFixed(4)}))` } as CSSProperties) : {};

function WebTile({ tile, many, set, onOpen, comments, source }: TileProps & { source: Extract<MediaSource, { at: "web" }> }) {
	const t = useT();
	const { state, guess, label } = tile;
	const loadable = guess && guess !== "model" ? guess : "file";
	const frame = useRef<MediaFrameHandle>(null);
	const [pressed, setPressed] = useState(false);
	if (state.phase === "idle") {
		return (
			<MediaNotice
				tile={tile}
				host={source.host}
				action={
					<button type="button" onClick={() => { setPressed(true); set(load); }} aria-label={t("harness.mediaLoadNamed", { action: t(LOAD[loadable]), label })} data-testid="harness-media-load">
						{t(LOAD[loadable])}
					</button>
				}
			/>
		);
	}
	if (state.phase === "failed") {
		return (
			<MediaNotice
				tile={tile}
				host={source.host}
				text={FAILED[state.reason]}
				href={source.url}
				action={state.reason !== "redirect" && state.reason !== "cookies" && <button type="button" onClick={() => set(load)}>{t("harness.retry")}</button>}
			/>
		);
	}
	const onEvent = (event: MediaFrameEvent) => {
		if (event.state === "loaded") return set((now) => ({ phase: "ready", attempt: attemptOf(now), kind: event.kind, width: event.width, height: event.height }));
		if (event.state !== "failed") return;
		const reason = navigator.onLine === false ? "offline" : event.reason === "unavailable" && frameIsolation() === "cors" ? "cookies" : event.reason;
		set((now) => ({ phase: "failed", attempt: attemptOf(now), reason }));
	};
	const ready = state.phase === "ready" ? state : null;
	const kind = ready?.kind;
	return (
		<MediaFigure
			kind={kind}
			many={many}
			label={label}
			named={!!tile.media.alt}
			style={ready ? fitted(ready.width, ready.height) : undefined}
			soundOnly={kind === "audio" && guess === "video"}
			focusOnMount={pressed}
			comments={comments}
			opening={tile.opening}
			note={tile.uncopied && (
				<span role="status" className="dev3-media-why" data-testid="harness-media-uncopied">
					{t("harness.mediaCopyFailedWeb")}{" "}
					<a href={source.url} target="_blank" rel="noopener noreferrer">{t("harness.mediaOpenLink")}</a>
				</span>
			)}
			onOpen={(trigger) => onOpen(trigger, kind === "video" ? () => frame.current?.hold() ?? 0 : undefined)}
			card={!ready && <MediaNotice tile={tile} host={source.host} busy action={<button type="button" onClick={() => set(() => IDLE)}>{t("harness.editCancel")}</button>} />}
		>
			<RemoteMediaFrame key={state.attempt} handle={frame} media={{ url: source.url, origin: source.origin, kind: guess === "model" ? undefined : guess, picture: guessMediaKind(source.url) === "image" }} label={label} passive={kind === "image"} onEvent={onEvent} />
		</MediaFigure>
	);
}

/** Pictures seen before, by task and path: one that comes back as the chat scrolls takes its room at once. */
const knownSizes = new Map<string, { width: number; height: number }>();
const MAX_KNOWN_SIZES = 2_000;

function rememberSize(key: string, size: { width: number; height: number }): void {
	knownSizes.delete(key);
	knownSizes.set(key, size);
	if (knownSizes.size > MAX_KNOWN_SIZES) knownSizes.delete(knownSizes.keys().next().value as string);
}

/** Read before the picture is placed, so the text below it moves once at most. */
async function sizeOf(dataUrl: string): Promise<{ width: number; height: number }> {
	const image = new Image();
	image.src = dataUrl;
	try {
		await image.decode?.();
	} catch {
		// The picture itself says so when it is placed.
	}
	return { width: image.naturalWidth, height: image.naturalHeight };
}

function WorktreePicture({ tile, many, set, onOpen, comments, path }: TileProps & { path: string }) {
	const files = useContext(ReplyFilesContext);
	const { state, label } = tile;
	const sizeKey = `${files?.taskId}\n${path}`;
	useEffect(() => {
		let live = true;
		void (files?.readImage(path) ?? Promise.resolve(null)).then(async (image) => {
			const size = image ? await sizeOf(image.dataUrl) : null;
			if (size && size.width > 0) rememberSize(sizeKey, size);
			if (live) set(() => (image ? { phase: "ready", attempt: 0, kind: "image", width: size?.width ?? 0, height: size?.height ?? 0, ...image } : { phase: "failed", attempt: 0, reason: "missing" }));
		});
		return () => {
			live = false;
		};
	}, [files, path]);
	if (state.phase === "failed") return <MediaNotice tile={tile} text={FAILED.missing} />;
	if (state.phase !== "ready") {
		const known = knownSizes.get(sizeKey);
		if (!known) return <MediaNotice tile={tile} busy />;
		return (
			<span className="dev3-media-figure" data-kind="image" aria-busy="true" data-testid="harness-media-reserved">
				<span className="dev3-media-stage" style={many ? undefined : fitted(known.width, known.height)} />
				{!!tile.media.alt && <span className="dev3-media-caption"><span className="dev3-media-name">{label}</span></span>}
			</span>
		);
	}
	return (
		<MediaFigure kind="image" many={many} label={label} named={!!tile.media.alt} style={fitted(state.width, state.height)} comments={comments} opening={tile.opening} onOpen={onOpen}>
			<img src={state.dataUrl} alt="" draggable={false} onLoad={(event) => { const { naturalWidth: width, naturalHeight: height } = event.currentTarget; if (width !== state.width) set((now) => (now.phase === "ready" ? { ...now, width, height } : now)); }} data-testid="harness-media-image" />
		</MediaFigure>
	);
}

/** A 3D model is not drawn in the reply: its picture stands for it, and opens it in the media viewer. */
function WorktreeModel({ tile, many, set, onOpen, comments, path }: TileProps & { path: string }) {
	const files = useContext(ReplyFilesContext);
	const { media } = useContext(TaskMediaContext);
	const { state, label, mediaId } = tile;
	useEffect(() => {
		let live = true;
		void (files?.findModel(path) ?? Promise.resolve(null)).then((found) => {
			if (live) set(() => (found ? { phase: "ready", attempt: 0, kind: "model", width: 4, height: 3, version: found.version } : { phase: "failed", attempt: 0, reason: "missing" }));
		});
		return () => {
			live = false;
		};
	}, [files, path]);
	if (state.phase === "failed") return <MediaNotice tile={tile} text={FAILED.missing} />;
	if (state.phase !== "ready") return <MediaNotice tile={tile} busy />;
	return (
		<MediaFigure kind="model" many={many} label={label} named style={fitted(360, 270)} comments={comments} opening={tile.opening} onOpen={onOpen}>
			<ModelThumb item={media.find((item) => item.id === mediaId)} target={files && { projectId: files.projectId, taskId: harnessOwnerTaskId(files.taskId) }} className="object-contain" fallback={<span className="dev3-media-model"><ModelGlyph className="size-10" /></span>} />
		</MediaFigure>
	);
}

function WorktreePlayer({ tile, many, set, onOpen, comments, path, kind }: TileProps & { path: string; kind: "video" | "audio" }) {
	const files = useContext(ReplyFilesContext);
	const [size, setSize] = useState({ width: 16, height: 9 });
	const player = useRef<HTMLVideoElement>(null);
	const mint = async () => {
		if (!files) throw new Error("no files");
		const { url, version } = await files.mediaUrl(path);
		set(() => ({ phase: "ready", attempt: 0, kind, width: 0, height: 0, version }));
		return url;
	};
	const { playback, noVideoTrack, element } = useStreamedMedia({ path, media: kind, mime: mediaMime(path.replace(/[?#].*$/, "")), mint });
	if (playback.phase === "unsupported" || playback.phase === "failed") return <MediaNotice tile={tile} text={playback.phase === "unsupported" ? "harness.mediaUnsupported" : FAILED.missing} />;
	if (!element) return <MediaNotice tile={tile} busy />;
	const { key, onLoadedMetadata, ref, ...stream } = element;
	const common = { ...stream, controls: true, preload: "metadata" as const, "aria-label": tile.label, "data-testid": `harness-media-${kind}` };
	const hold = () => {
		player.current?.pause();
		return player.current?.currentTime ?? 0;
	};
	return (
		<MediaFigure kind={kind} many={many} label={tile.label} named={!!tile.media.alt} style={kind === "video" ? fitted(size.width * 100, size.height * 100) : undefined} soundOnly={noVideoTrack} comments={comments} opening={tile.opening} onOpen={(trigger) => onOpen(trigger, hold)}>
			{kind === "audio" ? (
				<audio key={key} ref={ref} {...common} onLoadedMetadata={onLoadedMetadata} className="media-controls" />
			) : (
				<video
					key={key}
					ref={(node) => { ref(node); player.current = node; }}
					{...common}
					playsInline
					onLoadedMetadata={(event) => {
						const { videoWidth: width, videoHeight: height } = event.currentTarget;
						if (width && height) setSize({ width, height });
						onLoadedMetadata(event);
					}}
				/>
			)}
		</MediaFigure>
	);
}

interface FigureProps {
	/** Unknown until the file has loaded. */
	kind?: MediaKind;
	many: boolean;
	label: string;
	named: boolean;
	style?: CSSProperties;
	soundOnly?: boolean;
	focusOnMount?: boolean;
	onOpen: (trigger: HTMLElement) => void;
	comments: number;
	opening: boolean;
	/** Under the file: why it did not open. */
	note?: ReactNode;
	/** Shown instead of the file while it loads. */
	card?: ReactNode;
	children: ReactNode;
}

/** The file itself. A picture is a button that opens it in the task's media viewer; a video has one beside its name. */
function MediaFigure({ kind, many, label, named, style, soundOnly, focusOnMount, onOpen, comments, opening, note, card, children }: FigureProps) {
	const t = useT();
	const picture = useRef<HTMLButtonElement>(null);
	useEffect(() => {
		// The Load button the reader pressed is gone: keep their place for the keyboard.
		if (focusOnMount && kind === "image" && document.activeElement === document.body) picture.current?.focus({ preventScroll: true });
	}, [kind]);
	const open = { type: "button" as const, onClick: (event: { currentTarget: HTMLElement }) => onOpen(event.currentTarget), "aria-busy": opening || undefined };
	return (
		<span className="dev3-media-figure" data-kind={kind ?? "loading"} data-testid="harness-media-figure">
			{card}
			<span className="dev3-media-stage" style={many && (kind === "image" || kind === "model") ? undefined : style} data-testid="harness-media-stage">
				{children}
				{(kind === "image" || kind === "model") && <button ref={picture} {...open} className="dev3-media-open" aria-label={t(kind === "model" ? "harness.mediaOpenModel" : "harness.mediaOpenImage", { label })} data-testid="harness-media-open" />}
				{comments > 0 && (
					<span className="dev3-media-comments" role="img" aria-label={t.plural("harness.mediaOpenComments", comments)} title={t.plural("harness.mediaOpenComments", comments)} data-testid="harness-media-comments">
						<HarnessIcon name="message-square-text" className="size-3.5" />
						{comments}
					</span>
				)}
				{opening && (kind === "image" || kind === "model") && <span role="status" className="dev3-media-opening">{t("images.loading")}</span>}
			</span>
			{kind && (named || kind === "video") && (
				<span className="dev3-media-caption" style={kind === "video" ? { width: style?.width } : undefined}>
					<span className="dev3-media-name" title={label}>{label}</span>
					{kind === "video" && (
						<button {...open} aria-label={t("harness.mediaLoadNamed", { action: t("harness.mediaExpand"), label })} data-testid="harness-media-expand">
							<HarnessIcon name="maximize" className="size-3.5" />
							{t(opening ? "images.loading" : "harness.mediaExpand")}
						</button>
					)}
				</span>
			)}
			{note}
			{soundOnly && <span role="status" className="dev3-media-why">{t("terminal.filePreviewMediaNoVideo")}</span>}
		</span>
	);
}
