import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EXTENSION_FILES, EXTENSION_MAX_BUNDLE_BYTES, EXTENSION_MAX_ZIP_BYTES, type ExtensionSource } from "../../../shared/extensions";
import { hasFiles } from "../../harness/composer-images";
import { useT, type TranslationKey } from "../../i18n";
import { fileToBase64 } from "../../utils/uploadDroppedFile";

export type DroppedExtension = { source: ExtensionSource } | { refusal: TranslationKey; name?: string };

function filesOf(folder: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
	const reader = folder.createReader();
	const all: FileSystemEntry[] = [];
	// A reader hands out a folder in parts and ends with an empty one.
	return new Promise((resolve, reject) => {
		const next = () => reader.readEntries((part) => {
			if (part.length === 0) return resolve(all);
			all.push(...part);
			next();
		}, reject);
		next();
	});
}

/** Only the files dev3 reads from an extension leave the folder; one over the limit is refused before it is read. */
async function readFolder(folder: FileSystemDirectoryEntry): Promise<DroppedExtension> {
	const files: { name: string; base64: string }[] = [];
	for (const entry of await filesOf(folder)) {
		if (!entry.isFile || !(EXTENSION_FILES as readonly string[]).includes(entry.name)) continue;
		const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
		if (file.size > EXTENSION_MAX_BUNDLE_BYTES) return { refusal: "extensions.drop.fileTooBig", name: entry.name };
		files.push({ name: entry.name, base64: await fileToBase64(file) });
	}
	return { source: { droppedFolder: { name: folder.name, files } } };
}

/** What was dropped, as an install source. Call it inside the drop event: the browser empties the transfer right after. */
export function readDroppedExtension(transfer: DataTransfer): Promise<DroppedExtension> {
	const items = Array.from(transfer.items).filter((item) => item.kind === "file");
	if (items.length !== 1) return Promise.resolve({ refusal: "extensions.drop.onlyOne" });
	const entry = items[0].webkitGetAsEntry?.() ?? null;
	const file = items[0].getAsFile();
	if (entry?.isDirectory) return readFolder(entry as FileSystemDirectoryEntry);
	if (!file || !/\.zip$/i.test(file.name)) return Promise.resolve({ refusal: "extensions.drop.notExtension", name: file?.name });
	if (file.size > EXTENSION_MAX_ZIP_BYTES) return Promise.resolve({ refusal: "extensions.drop.zipTooBig", name: file.name });
	return fileToBase64(file).then((base64) => ({ source: { droppedZip: { name: file.name, base64 } } }));
}

/**
 * While Settings → Extensions is open, the whole window takes a dropped extension, and a panel over it says so for as
 * long as something is dragged in. `readOnly` (dev3 remote) shows why it cannot be installed there and takes nothing.
 */
export default function ExtensionDropArea({ readOnly, disabled, onDrop }: {
	readOnly: boolean;
	/** A dialog is open or an install runs: files are kept from opening in the window, and nothing else happens. */
	disabled: boolean;
	onDrop: (dropped: Promise<DroppedExtension>) => void;
}) {
	const t = useT();
	const [dragging, setDragging] = useState(false);
	const latest = useRef({ readOnly, disabled, onDrop });
	latest.current = { readOnly, disabled, onDrop };

	useEffect(() => {
		// `relatedTarget` is null only when the drag leaves the window; WebKit may skip that event, so a pause also ends it.
		let quiet: ReturnType<typeof setTimeout> | undefined;
		const stop = () => {
			clearTimeout(quiet);
			setDragging(false);
		};
		const over = (event: DragEvent) => {
			if (!hasFiles(event.dataTransfer)) return;
			event.preventDefault();
			const { readOnly, disabled } = latest.current;
			event.dataTransfer!.dropEffect = readOnly || disabled ? "none" : "copy";
			if (disabled) return;
			setDragging(true);
			clearTimeout(quiet);
			quiet = setTimeout(stop, 500);
		};
		const leave = (event: DragEvent) => {
			if (event.relatedTarget === null) stop();
		};
		const drop = (event: DragEvent) => {
			if (!hasFiles(event.dataTransfer)) return;
			event.preventDefault();
			stop();
			const { readOnly, disabled, onDrop } = latest.current;
			if (!readOnly && !disabled) onDrop(readDroppedExtension(event.dataTransfer!));
		};
		window.addEventListener("dragenter", over);
		window.addEventListener("dragover", over);
		window.addEventListener("dragleave", leave);
		window.addEventListener("drop", drop);
		return () => {
			clearTimeout(quiet);
			window.removeEventListener("dragenter", over);
			window.removeEventListener("dragover", over);
			window.removeEventListener("dragleave", leave);
			window.removeEventListener("drop", drop);
		};
	}, []);

	if (!dragging) return null;
	return createPortal(
		<div className="pointer-events-none fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-6 glass-scrim" data-testid="extension-drop-area">
			<div role="status" className={`flex w-[34rem] max-w-full flex-col items-center gap-4 rounded-2xl border-2 border-dashed px-8 py-12 text-center glass-dialog ${readOnly ? "border-edge-active" : "border-accent"}`}>
				<span aria-hidden="true" className={`inline-flex h-16 w-16 items-center justify-center rounded-2xl ${readOnly ? "bg-raised text-fg-3" : "bg-accent/15 text-accent"}`}>
					<PuzzleGlyph />
				</span>
				<p className="text-lg font-semibold text-fg">{t(readOnly ? "extensions.drop.remoteTitle" : "extensions.drop.title")}</p>
				<p className="max-w-[26rem] text-sm text-fg-2">{t(readOnly ? "extensions.drop.remoteBody" : "extensions.drop.body")}</p>
			</div>
		</div>,
		document.body,
	);
}

function PuzzleGlyph() {
	return <span className="leading-none" style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'", fontSize: "2rem" }}>{"\uF12E"}</span>;
}
