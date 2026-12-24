import { useContext, useEffect, useReducer, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ReplyFilesContext } from "../../components/pr-review/reply-files";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { useStreamedMedia } from "../../hooks/useStreamedMedia";
import { useT, type TranslationKey } from "../../i18n";
import { isElectrobun } from "../../rpc";
import { openAttachmentPreview, type PreviewItem } from "../AttachmentPreview";
import { HarnessIcon, type HarnessIconName } from "../HarnessIcon";
import { frameIsolation, type MediaFailure, type MediaFrameEvent } from "./media-frame";
import { guessMediaKind, mediaMime, mediaSource, type MediaKind, type MediaRefusal, type MediaSource } from "./media-source";
import { RemoteMediaFrame } from "./RemoteMediaFrame";
import type { BlockMedia } from "./sanitize";

type Failure = MediaFailure | "offline" | "cookies" | "missing";

type TileState =
	/** A web address nobody asked for yet: nothing has been fetched. */
	| { phase: "idle" }
	| { phase: "loading"; attempt: number }
	| { phase: "ready"; attempt: number; kind: MediaKind; width: number; height: number; dataUrl?: string }
	| { phase: "failed"; attempt: number; reason: Failure };

type States = Record<string, TileState>;

const IDLE: TileState = { phase: "idle" };
/** Asked for already, before the finished reply was drawn anew over the streamed one. */
const RESUMED: TileState = { phase: "loading", attempt: 0 };
const ICONS: Record<MediaKind, HarnessIconName> = { image: "image", video: "video", audio: "music" };
const UNTITLED: Record<MediaKind | "file", TranslationKey> = {
	image: "harness.imageUntitled",
	video: "harness.mediaUntitledVideo",
	audio: "harness.mediaUntitledAudio",
	file: "harness.mediaUntitled",
};
const LOAD: Record<MediaKind | "file", TranslationKey> = {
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
}

/**
 * One or more neighbouring `<media>` elements. A file in the task's worktree shows at once; a web address is a card
 * naming its host until the reader loads it, and that choice lasts only while the reply is on screen. Phrasing
 * elements only, so it is valid wherever an agent puts it.
 */
export function MediaGroup({ items }: { items: BlockMedia[] }) {
	const t = useT();
	const asked = useContext(ReplyFilesContext)?.asked;
	const [states, set] = useReducer((all: States, [key, next]: [string, (state: TileState) => TileState]): States => ({ ...all, [key]: next(all[key] ?? IDLE) }), {});
	const tiles = items.map((media, index): Tile => {
		const key = `${index}:${media.src}`;
		const source = mediaSource(media.src, isElectrobun ? undefined : window.location.host);
		const state = states[key] ?? (source.at === "web" && asked?.has(source.url) ? RESUMED : IDLE);
		const guess = guessMediaKind(media.src, media.type);
		const kind = state.phase === "ready" ? state.kind : guess;
		return { key, media, source, guess, state, label: media.alt || t(UNTITLED[kind ?? "file"]) };
	});
	const change = ({ key, source, state }: Tile, next: (state: TileState) => TileState) => {
		if (source.at === "web") {
			const { phase } = next(state);
			if (phase === "loading" || phase === "ready") asked?.add(source.url);
			else asked?.delete(source.url);
		}
		set([key, next]);
	};
	const waiting = tiles.filter((tile) => tile.source.at === "web" && tile.state.phase === "idle");

	const openImage = (tile: Tile, trigger: HTMLElement) => {
		const shown = tiles.filter((each) => each.state.phase === "ready" && each.state.kind === "image");
		openAttachmentPreview(shown.map(previewItem), shown.indexOf(tile), trigger);
	};

	return (
		<span className="dev3-media ph-no-capture" data-many={tiles.length > 1 || undefined} role={tiles.length > 1 ? "group" : undefined} aria-label={tiles.length > 1 ? t("harness.mediaGroup") : undefined} data-testid="harness-media-group">
			{tiles.map((tile) => (
				<MediaTile key={tile.key} tile={tile} many={tiles.length > 1} set={(next) => change(tile, next)} onOpen={(trigger) => openImage(tile, trigger)} />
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

function previewItem({ key, label, source, state }: Tile): PreviewItem {
	const dataUrl = state.phase === "ready" ? (state.dataUrl ?? null) : null;
	return {
		key: `media:${key}`,
		kind: "image",
		label,
		facts: source.at === "web" ? source.host : undefined,
		read: async () => dataUrl,
		...(source.at === "web" && { remote: { url: source.url, origin: source.origin, kind: "image" as const, picture: true } }),
	};
}

interface TileProps {
	tile: Tile;
	many: boolean;
	set: (next: (state: TileState) => TileState) => void;
	onOpen: (trigger: HTMLElement) => void;
}

function MediaTile(props: TileProps) {
	const { source, guess } = props.tile;
	if (source.at === "refused") return <MediaNotice tile={props.tile} text={REFUSED[source.reason]} href={source.href} host={source.host} />;
	if (source.at === "web") return <WebTile {...props} source={source} />;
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

function WebTile({ tile, many, set, onOpen, source }: TileProps & { source: Extract<MediaSource, { at: "web" }> }) {
	const t = useT();
	const { state, guess, label } = tile;
	const collapse = useRef<() => void>(() => {});
	const [pressed, setPressed] = useState(false);
	if (state.phase === "idle") {
		return (
			<MediaNotice
				tile={tile}
				host={source.host}
				action={
					<button type="button" onClick={() => { setPressed(true); set(load); }} aria-label={t("harness.mediaLoadNamed", { action: t(LOAD[guess ?? "file"]), label })} data-testid="harness-media-load">
						{t(LOAD[guess ?? "file"])}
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
		if (event.state === "escape") return collapse.current();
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
			collapse={collapse}
			focusOnMount={pressed}
			onOpen={onOpen}
			card={!ready && <MediaNotice tile={tile} host={source.host} busy action={<button type="button" onClick={() => set(() => IDLE)}>{t("harness.editCancel")}</button>} />}
		>
			<RemoteMediaFrame key={state.attempt} media={{ url: source.url, origin: source.origin, kind: guess, picture: guessMediaKind(source.url) === "image" }} label={label} passive={kind === "image"} onEvent={onEvent} />
		</MediaFigure>
	);
}

function WorktreePicture({ tile, many, set, onOpen, path }: TileProps & { path: string }) {
	const files = useContext(ReplyFilesContext);
	const { state, label } = tile;
	useEffect(() => {
		let live = true;
		void (files?.readImage(path) ?? Promise.resolve(null)).then((dataUrl) => {
			if (live) set(() => (dataUrl ? { phase: "ready", attempt: 0, kind: "image", width: 0, height: 0, dataUrl } : { phase: "failed", attempt: 0, reason: "missing" }));
		});
		return () => {
			live = false;
		};
	}, [files, path]);
	if (state.phase === "failed") return <MediaNotice tile={tile} text={FAILED.missing} />;
	if (state.phase !== "ready") return <MediaNotice tile={tile} busy />;
	return (
		<MediaFigure kind="image" many={many} label={label} named={!!tile.media.alt} style={fitted(state.width, state.height)} onOpen={onOpen}>
			<img src={state.dataUrl} alt="" draggable={false} onLoad={(event) => { const { naturalWidth: width, naturalHeight: height } = event.currentTarget; if (width !== state.width) set((now) => (now.phase === "ready" ? { ...now, width, height } : now)); }} data-testid="harness-media-image" />
		</MediaFigure>
	);
}

function WorktreePlayer({ tile, many, path, kind }: TileProps & { path: string; kind: "video" | "audio" }) {
	const files = useContext(ReplyFilesContext);
	const [size, setSize] = useState({ width: 16, height: 9 });
	const mint = () => files?.mediaUrl(path) ?? Promise.reject(new Error("no files"));
	const { playback, noVideoTrack, element } = useStreamedMedia({ path, media: kind, mime: mediaMime(path.replace(/[?#].*$/, "")), mint });
	if (playback.phase === "unsupported" || playback.phase === "failed") return <MediaNotice tile={tile} text={playback.phase === "unsupported" ? "harness.mediaUnsupported" : FAILED.missing} />;
	if (!element) return <MediaNotice tile={tile} busy />;
	const { key, onLoadedMetadata, ...stream } = element;
	const common = { ...stream, controls: true, preload: "metadata" as const, "aria-label": tile.label, "data-testid": `harness-media-${kind}` };
	return (
		<MediaFigure kind={kind} many={many} label={tile.label} named={!!tile.media.alt} style={kind === "video" ? fitted(size.width * 100, size.height * 100) : undefined} soundOnly={noVideoTrack}>
			{kind === "audio" ? (
				<audio key={key} {...common} onLoadedMetadata={onLoadedMetadata} className="media-controls" />
			) : (
				<video
					key={key}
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
	/** Filled with what folds an expanded video back, for an Escape pressed inside its frame. */
	collapse?: { current: () => void };
	focusOnMount?: boolean;
	onOpen?: (trigger: HTMLElement) => void;
	/** Shown instead of the file while it loads. */
	card?: ReactNode;
	children: ReactNode;
}

/**
 * The file itself. A picture is a button that opens the viewer. A video can fill the window without moving in the
 * page: its `<dialog>` goes to the top layer, so neither the frame nor the playhead starts over.
 */
function MediaFigure({ kind, many, label, named, style, soundOnly, collapse, focusOnMount, onOpen, card, children }: FigureProps) {
	const t = useT();
	const dialog = useRef<HTMLDialogElement>(null);
	const expander = useRef<HTMLButtonElement>(null);
	const picture = useRef<HTMLButtonElement>(null);
	const [expanded, setExpanded] = useState(false);
	const fold = () => {
		dialog.current?.close();
		setExpanded(false);
		expander.current?.focus({ preventScroll: true });
	};
	if (collapse) collapse.current = () => expanded && fold();
	useEscapeKey(fold, { enabled: expanded });
	useEffect(() => {
		if (!expanded) return;
		// The desktop app paints a terminal above the page: hidden while this covers the window (index.css).
		document.documentElement.setAttribute("data-chart-expanded", "open");
		return () => document.documentElement.removeAttribute("data-chart-expanded");
	}, [expanded]);
	useEffect(() => {
		// The Load button the reader pressed is gone: keep their place for the keyboard.
		if (focusOnMount && kind === "image" && document.activeElement === document.body) picture.current?.focus({ preventScroll: true });
	}, [kind]);
	const expand = () => {
		dialog.current?.showModal();
		setExpanded(true);
	};
	return (
		<span className="dev3-media-figure" data-kind={kind ?? "loading"} data-testid="harness-media-figure">
			{card}
			<dialog ref={dialog} className="dev3-media-stage" role={expanded ? undefined : "presentation"} aria-label={expanded ? label : undefined} onCancel={(event) => { event.preventDefault(); fold(); }} style={expanded || (many && kind === "image") ? undefined : style} data-testid="harness-media-stage">
				{expanded && (
					<span className="dev3-media-bar">
						<span className="dev3-media-name">{label}</span>
						<button type="button" autoFocus onClick={fold} aria-label={t("harness.mediaCollapse")} title={t("harness.mediaCollapse")} data-testid="harness-media-collapse">
							<HarnessIcon name="x" className="size-4" />
						</button>
					</span>
				)}
				{children}
				{kind === "image" && <button ref={picture} type="button" className="dev3-media-open" onClick={(event) => onOpen?.(event.currentTarget)} aria-label={t("harness.mediaOpenImage", { label })} data-testid="harness-media-open" />}
			</dialog>
			{kind && (named || kind === "video") && (
				<span className="dev3-media-caption" style={kind === "video" ? { width: style?.width } : undefined}>
					<span className="dev3-media-name" title={label}>{label}</span>
					{kind === "video" && (
						<button ref={expander} type="button" onClick={expand} aria-label={t("harness.mediaLoadNamed", { action: t("harness.mediaExpand"), label })} data-testid="harness-media-expand">
							<HarnessIcon name="maximize" className="size-3.5" />
							{t("harness.mediaExpand")}
						</button>
					)}
				</span>
			)}
			{soundOnly && <span role="status" className="dev3-media-why">{t("terminal.filePreviewMediaNoVideo")}</span>}
		</span>
	);
}
