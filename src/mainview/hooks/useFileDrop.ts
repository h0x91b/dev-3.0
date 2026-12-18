import { useState, useCallback, useEffect, useRef } from "react";
import { useT } from "../i18n";
import { toast } from "../toast";
import { uploadDroppedFile } from "../utils/uploadDroppedFile";
import { oversizedDropPath } from "../utils/droppedFiles";

export function useFileDrop(
	projectId: string,
	onFileDropped: (path: string) => void,
	taskId?: string,
): {
	handleDragOver: (e: React.DragEvent) => void;
	handleDragEnter: (e: React.DragEvent) => void;
	handleDragLeave: (e: React.DragEvent) => void;
	handleDrop: (e: React.DragEvent) => void;
	isDragging: boolean;
	/** True from drag-enter until every dropped file is inserted; read at event time, not render time. */
	isDropBusy: () => boolean;
} {
	const t = useT();
	const [isDragging, setIsDragging] = useState(false);
	const dragCounter = useRef(0);
	const uploadsInFlight = useRef(0);
	const isDropBusy = useCallback(() => dragCounter.current > 0 || uploadsInFlight.current > 0, []);

	// WebKit can skip the last dragleave (a drag cancelled outside the window); any drag's end
	// or drop anywhere means nothing is being dragged over this zone any more.
	useEffect(() => {
		const reset = () => {
			dragCounter.current = 0;
			setIsDragging(false);
		};
		window.addEventListener("dragend", reset);
		window.addEventListener("drop", reset);
		return () => {
			window.removeEventListener("dragend", reset);
			window.removeEventListener("drop", reset);
		};
	}, []);

	const handleDragOver = useCallback((e: React.DragEvent) => {
		e.preventDefault();
		e.dataTransfer.dropEffect = "copy";
	}, []);

	const handleDragEnter = useCallback((e: React.DragEvent) => {
		e.preventDefault();
		dragCounter.current++;
		setIsDragging(true);
	}, []);

	const handleDragLeave = useCallback((e: React.DragEvent) => {
		e.preventDefault();
		dragCounter.current--;
		if (dragCounter.current <= 0) {
			dragCounter.current = 0;
			setIsDragging(false);
		}
	}, []);

	const handleDrop = useCallback(
		(e: React.DragEvent) => {
			e.preventDefault();
			dragCounter.current = 0;
			setIsDragging(false);
			const files = Array.from(e.dataTransfer.files);
			if (!files.length) return;

			// Native file drops can blur the editor before this event arrives. Restore
			// focus before the asynchronous upload so the composer stays ready for the
			// next keystroke while the attachment is being saved.
			const dropZone = e.currentTarget as HTMLElement;
			const editor = dropZone.matches("textarea, input, [contenteditable='true']")
				? dropZone
				: dropZone.querySelector<HTMLElement>("textarea, input, [contenteditable='true']");
			editor?.focus();

			uploadsInFlight.current += files.length;
			void Promise.all(files.map(async (file) => {
				try {
					const uploadedPath = await uploadDroppedFile(projectId, file);
					if (uploadedPath) {
						onFileDropped(uploadedPath);
					}
				} catch (err) {
					console.error(`[useFileDrop] file upload failed for "${file.name}":`, err);
					const hostPath = await oversizedDropPath(file);
					if (hostPath) onFileDropped(hostPath);
					toast.error(hostPath
						? t("fileDrop.tooLargePathInserted", { name: file.name })
						: t("fileDrop.uploadFailed", { error: String(err instanceof Error ? err.message : err) }), { taskId });
				} finally {
					uploadsInFlight.current--;
				}
			}));
		},
		[onFileDropped, projectId, taskId, t],
	);

	return { handleDragOver, handleDragEnter, handleDragLeave, handleDrop, isDragging, isDropBusy };
}
