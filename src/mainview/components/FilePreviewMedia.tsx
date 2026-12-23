import { useEffect } from "react";
import { useT } from "../i18n";
import { api } from "../rpc";
import { formatBytes } from "../utils/formatBytes";
import { fileLinkExt } from "../../shared/file-link-types";
import { useStreamedMedia } from "../hooks/useStreamedMedia";

interface FilePreviewMediaProps {
	path: string;
	fileName: string;
	media: "audio" | "video";
	mime: string;
	size: number;
	/** The dialog fills the screen, so the video may fill the body instead of capping at a share of it. */
	expanded: boolean;
	/** Nothing will play (unsupported or failed), so the host can shrink back to a notice. */
	onUnplayable: () => void;
}

/**
 * Native `<audio>`/`<video>` controls over a Range-served capability URL, so a
 * long file streams instead of crossing RPC. Never autoplays; unmounting or a
 * new path stops playback and drops the connection.
 */
export default function FilePreviewMedia({ path, fileName, media, mime, size, expanded, onUnplayable }: FilePreviewMediaProps) {
	const t = useT();
	const { playback, noVideoTrack, element } = useStreamedMedia({ path, media, mime, mint: () => api.request.getFileMediaUrl({ path }).then((result) => result.url) });
	const unplayable = playback.phase === "unsupported" || playback.phase === "failed";

	useEffect(() => {
		if (unplayable) onUnplayable();
	}, [unplayable, onUnplayable]);

	const format = fileLinkExt(path).slice(1).toUpperCase();
	const meta = <p className="text-fg-muted text-xs tabular-nums">{format} · {formatBytes(size)}</p>;

	if (unplayable) {
		const message = playback.phase === "unsupported"
			? t("terminal.filePreviewMediaUnsupported", { format })
			: playback.error
				? t("terminal.filePreviewMediaStreamFailed", { error: playback.error })
				: t("terminal.filePreviewMediaFailed");
		return (
			<div className="p-6 flex flex-col gap-1" data-testid="file-preview-media-error" data-phase={playback.phase}>
				<p role="alert" className="text-fg-3 text-sm">{message}</p>
				{meta}
			</div>
		);
	}

	if (!element) {
		return <p className="text-fg-3 text-sm p-6" role="status">{t("terminal.filePreviewLoading")}</p>;
	}

	const { key, ...stream } = element;
	const common = {
		...stream,
		controls: true,
		preload: "metadata" as const,
		"aria-label": fileName,
		"data-testid": `file-preview-${media}`,
	};

	return (
		<div className={`min-h-0 flex-1 flex flex-col items-center justify-center gap-2 p-4${media === "video" ? " overflow-auto" : ""}`}>
			{media === "video" ? (
				<video
					key={key}
					{...common}
					playsInline
					className={`block rounded bg-black ring-1 ring-fg/10 ${expanded ? "h-full w-full object-contain" : "max-w-full max-h-[70dvh]"}`}
				/>
			) : (
				<audio key={key} {...common} className="w-full" />
			)}
			{noVideoTrack && <p role="status" className="text-fg-3 text-xs">{t("terminal.filePreviewMediaNoVideo")}</p>}
			{meta}
		</div>
	);
}
