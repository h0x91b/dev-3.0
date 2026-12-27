import { isSharedAudio, isSharedClip, isSharedModel, isStreamedMedia, taskSharedMedia, type SharedArtifact, type SharedImage, type Task } from "../../shared/types";
import { isLiveViewerEntry, liveViewerEntry } from "../../shared/live-artifact";
import { latestArtifactVersion } from "../../shared/artifact-versions";
import { useT, type TFunction } from "../i18n";
import { formatBytes } from "../utils/formatBytes";
import { useImageDataUrl } from "../utils/useImageDataUrl";
import { ArtifactsIcon, ImagesIcon } from "./TaskIcons";
import Tooltip from "./Tooltip";
import { useOlderClipsCleanup } from "../shared-media-delete";
import ModelThumb, { ModelGlyph } from "../model3d/ModelThumb";
import VideoFrameThumb, { ClipPlayBadge } from "./VideoFrameThumb";

interface SharedOutputsListProps {
	task: Task;
	projectId: string;
}

function formatStamp(ms: number): string {
	try {
		return new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
	} catch {
		return "";
	}
}

/**
 * Every dev3 artifact is named `index.html`, so the filename says nothing. Show
 * what actually distinguishes one from another instead.
 */
function artifactMeta(artifact: SharedArtifact, t: TFunction): string {
	const parts: string[] = [];
	const version = latestArtifactVersion(artifact);
	if (version > 1) parts.push(`v${version}`);
	parts.push(formatBytes(artifact.bundleBytes ?? artifact.bytes));
	// Records written before assets existed have none.
	const assets = artifact.assets?.length ?? 0;
	if (assets > 0) parts.push(t.plural("infoPanel.artifactAssets", assets));
	return parts.join(" · ");
}

const SECTION_HEADING = "flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-fg-2";
const CARD = "rounded-xl border border-edge bg-glass-card text-left transition-colors hover:bg-glass-card-hover hover:border-accent/50 group";

const CLIP_TILE = "flex h-full w-full items-center justify-center bg-black/80 text-lg text-white";
const CLIP_ICON_FONT = "'JetBrainsMono Nerd Font Mono'";

function SharedImageThumb({ path, t }: { path: string; t: TFunction }) {
	const { dataUrl, error } = useImageDataUrl(path);
	return dataUrl
		? <img src={dataUrl} alt="" className="img-edge h-full w-full rounded object-cover object-top" />
		: <span className={`flex h-full w-full items-center justify-center text-nano ${error ? "text-danger" : "text-fg-muted"}`}>
			{t(error ? "images.loadFailed" : "images.loading")}
		</span>;
}

function SharedImageCard({ image, target, onOpen, t }: { image: SharedImage; target: { projectId: string; taskId: string }; onOpen: () => void; t: TFunction }) {
	return (
		<button
			type="button"
			className={`${CARD} flex w-[10rem] flex-col p-2`}
			data-testid="shared-image-link"
			aria-label={t(isSharedModel(image) ? "infoPanel.openSharedModel" : isSharedAudio(image) ? "infoPanel.openSharedAudio" : isSharedClip(image) ? "infoPanel.openSharedVideo" : "infoPanel.openSharedImage", { name: image.name })}
			title={image.caption ? `${image.name} — ${image.caption}` : image.name}
			onClick={onOpen}
		>
			<span className="block h-[5.5rem] w-full overflow-hidden rounded bg-base">
				{image.removedAt
					? <span data-testid="shared-media-removed-card" className="flex h-full w-full items-center justify-center text-micro text-fg-muted">{t("sharedMedia.removedBadge")}</span>
					: isSharedModel(image)
					? <ModelThumb item={image} target={target} fallback={<span data-testid="shared-model-card" className="flex h-full w-full items-center justify-center text-fg-3"><ModelGlyph className="h-7 w-7" /></span>} />
					: isSharedAudio(image)
					// Audio bytes load only in the viewer; a video card streams just enough for its first frame.
					? <span data-testid="shared-audio-card" title={t("imageViewer.audio")} className={CLIP_TILE} style={{ fontFamily: CLIP_ICON_FONT }}>{"\uf001"}</span>
					: isSharedClip(image)
					? <VideoFrameThumb
						path={image.storedPath}
						fallback={<span data-testid="shared-video-card" title={t("imageViewer.video")} className={CLIP_TILE} style={{ fontFamily: CLIP_ICON_FONT }}>{"\uf04b"}</span>}
						badge={<ClipPlayBadge testId="shared-video-card" title={t("imageViewer.video")} size="md" />}
					/>
					: <SharedImageThumb path={image.storedPath} t={t} />}
			</span>
			<span className="mt-1.5 block truncate font-mono text-micro text-fg-2 group-hover:text-fg">{image.name}</span>
			{image.caption && <span className="mt-0.5 line-clamp-2 text-micro leading-snug text-fg-muted">{image.caption}</span>}
			<span className="mt-0.5 block text-nano tabular-nums text-fg-muted">{formatStamp(image.createdAt)}</span>
		</button>
	);
}

/** Bulk disk cleanup: shown only while there are older large clips to delete. */
function DeleteOlderClipsButton({ images, taskId, projectId, t }: { images: SharedImage[]; taskId: string; projectId: string; t: TFunction }) {
	const cleanup = useOlderClipsCleanup({ projectId, taskId, media: images, t });
	if (!cleanup.available) return null;
	return (
		<Tooltip content={cleanup.label} detail={t("sharedMedia.deleteOlderHint")}>
			<button
				type="button"
				data-testid="shared-media-delete-older"
				onClick={() => void cleanup.run()}
				className="flex-shrink-0 rounded-md border border-danger/30 px-2 py-0.5 text-micro font-medium text-danger transition-colors hover:bg-danger/10"
			>
				{cleanup.label}
			</button>
		</Tooltip>
	);
}

/**
 * Everything an agent surfaced for this task via `dev3 show-image` /
 * `dev3 show-artifact`. The live task reaches those viewers through the
 * Runtime-bar count badges; an archived task has no Runtime bar, so this list is
 * its entry point — and the single most common reason to reopen a finished task,
 * which is why it sits above the description rather than below it.
 *
 * Artifacts lead: they are the deliverable. Images render as a thumbnail grid,
 * because a list of filenames is the one thing an eye scrolling past a long
 * description cannot distinguish from more text. Renders nothing when the task
 * produced neither kind.
 */
export default function SharedOutputsList({ task, projectId }: SharedOutputsListProps) {
	const t = useT();
	const images: SharedImage[] = taskSharedMedia(task);
	const shared: SharedArtifact[] = task.sharedArtifacts ?? [];
	// The live page rides as the last row, the same order the viewer lists it in.
	const artifacts: SharedArtifact[] = task.liveArtifact ? [...shared, liveViewerEntry(task.id, task.liveArtifact)] : shared;
	if (images.length === 0 && artifacts.length === 0) return null;

	return (
		<div className="mb-6 flex flex-col gap-5" data-testid="shared-outputs-list">
			{artifacts.length > 0 && (
				<section aria-labelledby="shared-artifacts-heading">
					<h3 id="shared-artifacts-heading" className={SECTION_HEADING}>
						<ArtifactsIcon className="h-3.5 w-3.5 text-accent" />
						{t("infoPanel.artifactsLabel")}
						<span className="tabular-nums text-accent">{artifacts.length}</span>
					</h3>
					<div className="mt-2 flex flex-col gap-2">
						{artifacts.map((artifact, i) => (
							<button
								key={artifact.id}
								type="button"
								className={`${CARD} task-anim flex w-full items-center gap-3 px-3 py-2.5`}
								data-testid="shared-artifact-link"
								aria-label={t("infoPanel.openSharedArtifact", { name: artifact.title || artifact.name })}
								onClick={() => window.dispatchEvent(new CustomEvent("dev3:openArtifactViewer", {
									// paneless: this list lives in the task detail modal, which has no
									// workspace pane to dock into — the viewer stays a popup.
									detail: { taskId: task.id, taskStatus: task.status, projectId, artifacts: shared, index: i, paneless: true, live: task.liveArtifact },
								}))}
							>
								<span className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg bg-accent/12 text-accent">
									<ArtifactsIcon className="h-[1.125rem] w-[1.125rem]" />
								</span>
								<span className="min-w-0 flex-1">
									<span className="flex min-w-0 items-center gap-2">
										{isLiveViewerEntry(artifact) && (
											<span className="flex-shrink-0 rounded-full bg-success/15 px-1.5 text-micro font-semibold uppercase text-success">{t("artifactViewer.liveBadge")}</span>
										)}
										<span className="block truncate text-sm font-medium text-fg-2 group-hover:text-fg">{artifact.title || artifact.name}</span>
									</span>
									<span className="mt-0.5 block truncate text-micro tabular-nums text-fg-muted">{artifactMeta(artifact, t)}</span>
								</span>
								<span className="flex-shrink-0 text-micro tabular-nums text-fg-muted">{formatStamp(artifact.createdAt)}</span>
							</button>
						))}
					</div>
				</section>
			)}

			{images.length > 0 && (
				<section aria-labelledby="shared-images-heading">
					<div className="flex items-center justify-between gap-2">
						<h3 id="shared-images-heading" className={SECTION_HEADING}>
							<ImagesIcon className="h-3.5 w-3.5 text-accent" />
							{t(images.some(isStreamedMedia) ? "infoPanel.mediaLabel" : "infoPanel.imagesLabel")}
							<span className="tabular-nums text-accent">{images.filter((item) => !item.removedAt).length}</span>
						</h3>
						<DeleteOlderClipsButton images={images} taskId={task.id} projectId={projectId} t={t} />
					</div>
					<div className="mt-2 flex flex-wrap items-stretch gap-2">
						{images.map((image, i) => (
							<SharedImageCard
								target={{ projectId, taskId: task.id }}
								key={image.id}
								image={image}
								t={t}
								onOpen={() => window.dispatchEvent(new CustomEvent("dev3:openImageViewer", {
									detail: { taskId: task.id, projectId, images, index: i },
								}))}
							/>
						))}
					</div>
				</section>
			)}
		</div>
	);
}
