import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ClipboardEvent as ReactClipboardEvent, FormEvent } from "react";
import {
	asyncDataLoaderFeature,
	hotkeysCoreFeature,
	selectionFeature,
	type ItemInstance,
} from "@headless-tree/core";
import { useTree } from "@headless-tree/react";
import type { FolderListing } from "../../shared/types";
import { api } from "../rpc";
import ExtensionBrowser from "./ExtensionBrowser";
import { FolderGlyph, Glyph, NF } from "./folder-picker-glyphs";
import { useT } from "../i18n";
import { useEscapeKey } from "../hooks/useEscapeKey";
import { useNarrowViewport } from "../hooks/useNarrowViewport";
import { CAROUSEL_MAX_WIDTH } from "./MobileBoardCarousel";
import { useFocusTrap } from "../utils/useFocusTrap";
import { registerOverlayLayer } from "../utils/overlay-layers";
import {
	emptyFolderText,
	relativeToRoot,
	subscribeFolderPicker,
	type FolderPickerRequest,
} from "../folder-picker";

interface FolderNode {
	path: string;
	name: string;
	isDir: boolean;
	isRoot: boolean;
}

function basename(p: string): string {
	if (p === "/") return "/";
	const idx = p.lastIndexOf("/");
	if (idx === -1) return p;
	const tail = p.slice(idx + 1);
	return tail || p;
}

/** Build crumbs. The root "/" crumb has no text label — rendered with a drive
 *  icon instead, so we never get a "/ / Users" double-slash artefact. */
interface Crumb { label: string | null; path: string; isRoot: boolean }
function buildBreadcrumbs(path: string, confineTo?: string | null): Crumb[] {
	if (!path) return [];
	// Confined: the trail starts at the confinement root, because a crumb the
	// picker refuses to open is worse than no crumb.
	if (confineTo) {
		const rel = relativeToRoot(confineTo, path);
		const crumbs: Crumb[] = [{ label: basename(confineTo), path: confineTo, isRoot: false }];
		if (rel === "" || rel === path) return crumbs;
		let acc = confineTo;
		for (const part of rel.split("/").filter(Boolean)) {
			acc += "/" + part;
			crumbs.push({ label: part, path: acc, isRoot: false });
		}
		return crumbs;
	}
	const root: Crumb = { label: null, path: "/", isRoot: true };
	if (path === "/") return [root];
	const parts = path.split("/").filter(Boolean);
	const crumbs: Crumb[] = [root];
	let acc = "";
	for (const part of parts) {
		acc += "/" + part;
		crumbs.push({ label: part, path: acc, isRoot: false });
	}
	return crumbs;
}

/** Is `candidate` the confinement root or inside it? */
function isInsideRoot(root: string, candidate: string): boolean {
	const rel = relativeToRoot(root, candidate);
	return rel === "" || rel !== candidate;
}

function ChevronGlyph({ expanded }: { expanded: boolean }) {
	return <Glyph glyph={expanded ? NF.chevronDown : NF.chevronRight} size="0.75rem" className="text-fg-muted" />;
}

function ChevronPlaceholder() {
	return <span aria-hidden="true" className="inline-block flex-shrink-0" style={{ width: "0.75rem", height: "0.75rem" }} />;
}

/** A path that loses its start, not its end, when it does not fit: the end is what tells two folders apart. */
function PathEnd({ path, className = "" }: { path: string; className?: string }) {
	return (
		<span dir="rtl" className={`truncate min-w-0 text-left streamer-private ${className}`}>
			<bdi dir="ltr">{path}</bdi>
		</span>
	);
}

// ── Recent paths (localStorage) ────────────────────────────────────
const RECENT_KEY = "dev3-folder-picker-recent";
const RECENT_LIMIT = 5;

function loadRecent(): string[] {
	try {
		const raw = localStorage.getItem(RECENT_KEY);
		if (!raw) return [];
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed.filter((x): x is string => typeof x === "string").slice(0, RECENT_LIMIT);
	} catch {
		return [];
	}
}

function pushRecent(path: string): string[] {
	try {
		const current = loadRecent();
		const next = [path, ...current.filter((p) => p !== path)].slice(0, RECENT_LIMIT);
		localStorage.setItem(RECENT_KEY, JSON.stringify(next));
		return next;
	} catch {
		return loadRecent();
	}
}

/** A pasted path as the Finder or a shell hands it over: maybe quoted, maybe with a trailing newline. */
function cleanPath(text: string): string {
	const trimmed = text.trim();
	return /^(['"]).+\1$/.test(trimmed) ? trimmed.slice(1, -1) : trimmed;
}

/** Collapse $HOME prefix to ~ for display. */
function displayPath(full: string, home: string): string {
	if (home && full === home) return "~";
	// Windows mixes separators: `home` comes from os.homedir() with backslashes
	// while navigated paths may use either, so compare on a normalised copy.
	const norm = (p: string): string => p.replaceAll("\\", "/");
	if (home && norm(full).startsWith(norm(home) + "/")) return "~" + full.slice(home.length);
	return full;
}

// ──────────────────────────────────────────────────────────────────────
// Host — listens for picker requests, mounts the modal, persists recents
// ──────────────────────────────────────────────────────────────────────

export default function FolderPickerHost() {
	const [request, setRequest] = useState<FolderPickerRequest | null>(null);

	useEffect(() => {
		return subscribeFolderPicker(setRequest);
	}, []);

	const handleClose = useCallback((result: string[] | null) => {
		if (!request) return;
		// A confined pick is a folder inside one project — useless as a global
		// shortcut, and it would push the real recents out of the list.
		if (result && result.length > 0 && !request.options.confineTo) result.forEach(pushRecent);
		request.resolve(result);
		setRequest(null);
	}, [request]);

	if (!request) return null;

	return (
		<FolderPickerModal
			key={`${request.options.mode ?? "folder"}:${request.options.initialPath ?? "__root__"}`}
			options={request.options}
			onClose={handleClose}
		/>
	);
}

interface ModalProps {
	options: FolderPickerRequest["options"];
	onClose: (paths: string[] | null) => void;
}

function FolderPickerModal({ options, onClose }: ModalProps) {
	const t = useT();
	const trapRef = useFocusTrap<HTMLDivElement>();
	const narrow = useNarrowViewport(CAROUSEL_MAX_WIDTH);
	const [currentRoot, setCurrentRoot] = useState<string | null>(null);
	const [manualPath, setManualPath] = useState("");
	const [listingError, setListingError] = useState<string | null>(null);
	const [selectedPath, setSelectedPath] = useState<string[]>([]);
	const [filterText, setFilterText] = useState("");
	const [recentPaths] = useState<string[]>(() => (options.confineTo ? [] : loadRecent()));
	const [home, setHome] = useState<string>("");
	const [homeEntries, setHomeEntries] = useState<Set<string>>(new Set());
	const [driveRoots, setDriveRoots] = useState<string[]>([]);
	const [treeKey, setTreeKey] = useState(0);
	const fileMode = options.mode === "file";
	const confineTo = options.confineTo ?? null;
	const [showHidden, setShowHidden] = useState(options.showHidden === true);
	// A file the caller pointed at (or the user typed): the tree opens on its
	// folder with the file already selected, so Select is live immediately.
	const [pinnedFile, setPinnedFile] = useState<string | null>(null);
	const [newFolderInput, setNewFolderInput] = useState<string | null>(null);
	const [newFolderError, setNewFolderError] = useState<string | null>(null);
	const [creatingFolder, setCreatingFolder] = useState(false);
	// Going somewhere selects it: the tree starts with its "current folder" row picked, so Select is live at once.
	const [preselectRoot, setPreselectRoot] = useState(false);
	// Text typed but not opened yet: Select would answer with another folder than the one the field names.
	const [pathTyped, setPathTyped] = useState(false);
	const findExtension = options.find === "extension";
	const navigationRef = useRef(0);
	const pathInputRef = useRef<HTMLInputElement>(null);
	const justFocusedRef = useRef(false);
	const crumbsRef = useRef<HTMLDivElement>(null);
	const pathFieldId = useId();

	const listingsRef = useRef<Map<string, FolderListing>>(new Map());

	// Read through a ref so toggling "show hidden" does not change the identity
	// of `listDir` — the initial-load effect and the tree's data loader both
	// depend on it and must not re-run on a toggle.
	const showHiddenRef = useRef(showHidden);
	showHiddenRef.current = showHidden;
	const listDir = useCallback(
		(path: string | null): Promise<FolderListing> =>
			api.request.listDirectory({ path, includeFiles: fileMode, showHidden: showHiddenRef.current, ...(findExtension ? { markExtensions: true } : {}) }),
		[fileMode, findExtension],
	);

	const listingProblem = useCallback((listing: FolderListing): string | null => {
		if (listing.errorKind === "not-found") return t("folderPicker.notFound");
		if (listing.errorKind === "not-a-folder") return t("folderPicker.notAFolder");
		return listing.error ?? null;
	}, [t]);

	/** List `path`; in file mode a path that IS a file resolves to its folder, with the file picked. */
	const loadForPath = useCallback(async (path: string | null): Promise<{ listing: FolderListing; pick: string | null }> => {
		if (confineTo && path && !isInsideRoot(confineTo, path)) {
			const inside = await listDir(confineTo);
			return { listing: { ...inside, error: t("folderPicker.outsideRoot") }, pick: null };
		}
		const listing = await listDir(path);
		if (fileMode && listing.error && listing.parent) {
			const parent = await listDir(listing.parent);
			const hit = parent.entries.find((e) => !e.isDir && e.path === listing.path);
			if (hit) return { listing: parent, pick: hit.path };
		}
		return { listing, pick: null };
	}, [listDir, fileMode, confineTo, t]);

	// Initial load: open the picker at `initialPath` (or home) AND fetch the
	// home listing in parallel so we can populate sidebar shortcuts.
	useEffect(() => {
		let cancelled = false;
		(async () => {
			try {
				const { listing: initial, pick } = await loadForPath(options.initialPath ?? confineTo);
				if (cancelled) return;
				listingsRef.current.set(initial.path, initial);
				setCurrentRoot(initial.path);
				setManualPath(pick ?? initial.path);
				setPinnedFile(pick);
				setListingError(listingProblem(initial));
				setHome(initial.home);
				setDriveRoots(initial.roots ?? []);
				setTreeKey((k) => k + 1);

				// If the initial path IS home, reuse it; otherwise fetch home too.
				if (initial.path === initial.home) {
					setHomeEntries(new Set(initial.entries.filter((e) => e.isDir).map((e) => e.name)));
				} else {
					const homeListing = await listDir(initial.home);
					if (cancelled) return;
					listingsRef.current.set(homeListing.path, homeListing);
					setHomeEntries(new Set(homeListing.entries.filter((e) => e.isDir).map((e) => e.name)));
				}
			} catch (err) {
				if (cancelled) return;
				setListingError(String(err));
			}
		})();
		return () => { cancelled = true; };
	}, [options.initialPath, confineTo, loadForPath, listDir, listingProblem]);

	// Escape cancels the inline "new folder" input first, otherwise closes the modal.
	const dismiss = () => {
		if (newFolderInput !== null) {
			setNewFolderInput(null);
			setNewFolderError(null);
		} else {
			onClose(null);
		}
	};
	useEscapeKey(dismiss);
	// A layer, so Escape and Tab reach the picker before a dialog it was opened from (the harness sign-in is one).
	const dismissRef = useRef(dismiss);
	dismissRef.current = dismiss;
	useEffect(() => {
		const el = trapRef.current;
		return el ? registerOverlayLayer(el, () => dismissRef.current()) : undefined;
	}, [trapRef]);

	const navigateTo = useCallback(async (path: string, select = true) => {
		const navigation = ++navigationRef.current;
		setListingError(null);
		// The old folder stops being the answer now, not when the new listing lands.
		setSelectedPath([]);
		try {
			const { listing, pick } = await loadForPath(path);
			if (navigation !== navigationRef.current) return;
			// A listing with an error is not the folder that was asked for.
			setPreselectRoot(select && !fileMode && !listing.error && listing.path !== confineTo);
			setPathTyped(false);
			listingsRef.current.set(listing.path, listing);
			setCurrentRoot(listing.path);
			setManualPath(pick ?? listing.path);
			setPinnedFile(pick);
			setListingError(listingProblem(listing));
			setFilterText("");
			setTreeKey((k) => k + 1);
		} catch (err) {
			if (navigation === navigationRef.current) setListingError(String(err));
		}
	}, [loadForPath, listingProblem, fileMode, confineTo]);

	// Toggling dotfiles changes what every listing contains, so the cache goes
	// and the tree remounts on the folder the user is already looking at.
	const toggleHidden = useCallback(() => {
		// The ref has to flip BEFORE navigating: a state updater runs at render
		// time, which is after the listing request has already gone out.
		const next = !showHiddenRef.current;
		showHiddenRef.current = next;
		setShowHidden(next);
		listingsRef.current.clear();
		if (currentRoot) void navigateTo(currentRoot, selectedPath[0] === currentRoot);
	}, [currentRoot, navigateTo, selectedPath]);

	const handleManualSubmit = useCallback((e: FormEvent) => {
		e.preventDefault();
		const path = cleanPath(manualPath);
		if (path) void navigateTo(path);
	}, [manualPath, navigateTo]);

	/** A whole path pasted over the old one opens at once. It is only selected: Enter in this field never confirms. */
	const handlePathPaste = useCallback((e: ReactClipboardEvent<HTMLInputElement>) => {
		const { selectionStart, selectionEnd, value } = e.currentTarget;
		const path = cleanPath(e.clipboardData.getData("text"));
		if (selectionStart !== 0 || selectionEnd !== value.length || !/^(~|[\\/]|[A-Za-z]:[\\/])/.test(path) || path.includes("\n")) return;
		e.preventDefault();
		setManualPath(path);
		void navigateTo(path);
	}, [navigateTo]);

	// A long path is told apart by its end; the browser shows the start of an unfocused field.
	const showPathEnd = useCallback(() => {
		const input = pathInputRef.current;
		if (input) input.scrollLeft = input.scrollWidth;
	}, []);
	useLayoutEffect(() => {
		if (!pathTyped) showPathEnd();
		const crumbs = crumbsRef.current;
		if (crumbs) crumbs.scrollLeft = crumbs.scrollWidth;
	}, [manualPath, pathTyped, currentRoot, showPathEnd]);

	/** Picking a row by hand drops a path that was typed and never opened. */
	const handlePickRow = useCallback(() => {
		setPathTyped(false);
		setManualPath((typed) => (pathTyped ? currentRoot ?? typed : typed));
	}, [pathTyped, currentRoot]);

	const breadcrumbs = useMemo(() => buildBreadcrumbs(currentRoot ?? "", confineTo), [currentRoot, confineTo]);

	const canSelect = selectedPath.length > 0 && !pathTyped;

	const handleSelect = useCallback(() => {
		if (canSelect) onClose(selectedPath);
	}, [canSelect, selectedPath, onClose]);

	// A new folder goes inside whatever single folder is highlighted in the tree —
	// including the "current folder" row — and falls back to the folder the tree
	// is rooted at. Creating blindly in the root is what made nesting painful.
	const createTarget = selectedPath.length === 1 ? selectedPath[0] : currentRoot;

	const handleCreateFolder = useCallback(async () => {
		const name = (newFolderInput ?? "").trim();
		if (!name || !createTarget) return;
		setCreatingFolder(true);
		setNewFolderError(null);
		try {
			const result = await api.request.createDirectory({ parentPath: createTarget, name });
			if (!result.ok) {
				setNewFolderError(result.error);
				return;
			}
			// Invalidate the parent listing so the tree reloads with the new child,
			// then drill into the freshly created folder with its "current folder"
			// row preselected, so "Select" is live immediately.
			listingsRef.current.delete(createTarget);
			setNewFolderInput(null);
			await navigateTo(result.path);
		} catch (err) {
			setNewFolderError(String(err));
		} finally {
			setCreatingFolder(false);
		}
	}, [newFolderInput, createTarget, navigateTo]);

	// Build sidebar shortcuts — only those that actually exist under $HOME.
	const quickPlaces = useMemo(() => {
		const items: Array<{ label: string; path: string; glyph: string }> = [];
		// Confined: every shortcut out there is a place the picker will refuse to
		// open, so the root is the only one left standing.
		if (confineTo) {
			return [{ label: options.confineLabel ?? basename(confineTo), path: confineTo, glyph: NF.folderOpen }];
		}
		if (home) {
			items.push({ label: t("folderPicker.home"), path: home, glyph: NF.home });
			if (homeEntries.has("Desktop")) items.push({ label: "Desktop", path: `${home}/Desktop`, glyph: NF.desktop });
			if (homeEntries.has("Documents")) items.push({ label: "Documents", path: `${home}/Documents`, glyph: NF.documents });
			if (homeEntries.has("Downloads")) items.push({ label: "Downloads", path: `${home}/Downloads`, glyph: NF.downloads });
		}
		// Windows reports its drive roots because the picker cannot walk out of a
		// drive; elsewhere there is the single filesystem root.
		if (driveRoots.length > 0) {
			for (const root of driveRoots) items.push({ label: root.replace(/\\+$/, ""), path: root, glyph: NF.hardDrive });
		} else {
			items.push({ label: t("folderPicker.rootLabel"), path: "/", glyph: NF.hardDrive });
		}
		return items;
	}, [home, homeEntries, driveRoots, confineTo, options.confineLabel, t]);

	const currentListing = currentRoot ? listingsRef.current.get(currentRoot) : undefined;

	return (
		<div
			className="fixed inset-0 z-[85] flex items-center justify-center bg-black/50 glass-scrim"
			onMouseDown={(e) => {
				if (e.target === e.currentTarget) onClose(null);
			}}
			data-testid="folder-picker-backdrop"
		>
			<div
				ref={trapRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby="folder-picker-title"
				tabIndex={-1}
				className="glass-dialog border border-edge rounded-2xl shadow-[0_20px_60px_-15px_rgba(0,0,0,0.55)] w-[56rem] max-w-[94vw] max-h-[92dvh] flex flex-col overflow-hidden outline-none"
			>
				{/* Header */}
				<div className="px-5 py-3 border-b border-edge flex items-center justify-between gap-3">
					<h2 id="folder-picker-title" className="text-fg text-base font-semibold truncate">
						{options.title ?? t(fileMode ? "folderPicker.titleFile" : "folderPicker.title")}
					</h2>
					<button
						type="button"
						onClick={toggleHidden}
						aria-pressed={showHidden}
						data-testid="folder-picker-hidden-toggle"
						title={t("folderPicker.showHidden")}
						className={`ml-auto inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-xs transition-colors ${
							showHidden ? "text-fg bg-overlay-hover" : "text-fg-3 hover:text-fg hover:bg-overlay-hover"
						}`}
					>
						<Glyph glyph={showHidden ? NF.eye : NF.eyeSlash} size="0.85rem" />
						<span>{t("folderPicker.showHidden")}</span>
					</button>
					<button
						type="button"
						onClick={() => onClose(null)}
						aria-label={t("folderPicker.cancel")}
						className="inline-flex items-center justify-center w-7 h-7 rounded-md text-fg-3 hover:text-fg hover:bg-elevated transition-colors"
					>
						<Glyph glyph={NF.close} size="0.95rem" />
					</button>
				</div>

				{/* Body: sidebar + main. On narrow the vertical sidebar cannot fit
				     alongside the tree — Places collapse into a horizontal chip strip
				     above a full-width main column. */}
				{/* A fixed body height on desktop: the modal must not resize under the
				     cursor when a folder turns out to be empty or a filter narrows it. */}
				<div className={narrow
					? "flex flex-col flex-1 min-h-[18rem]"
					: "flex h-[min(36rem,80vh)] min-h-0"}>
					{narrow ? (
						<div data-testid="folder-picker-places-strip" data-wheel-x className="flex gap-1.5 px-3 py-2 border-b border-edge bg-raised/40 overflow-x-auto flex-shrink-0">
							{quickPlaces.map((place) => {
								const active = currentRoot === place.path;
								return (
									<button
										key={place.path}
										type="button"
										onClick={() => void navigateTo(place.path)}
										className={`flex items-center gap-1.5 px-3 min-h-[44px] rounded-full whitespace-nowrap text-sm-plus border transition-colors ${
											active ? "bg-accent/15 border-accent text-fg font-medium" : "bg-raised border-edge text-fg-2 hover:text-fg"
										}`}
									>
										<Glyph glyph={place.glyph} size="0.9rem" className={active ? "text-accent" : "text-fg-3"} />
										<span>{place.label}</span>
									</button>
								);
							})}
							{recentPaths.map((p) => {
								const active = currentRoot === p;
								return (
									<button
										key={p}
										type="button"
										onClick={() => void navigateTo(p)}
										title={displayPath(p, home)}
										className={`flex items-center gap-1.5 px-3 min-h-[44px] rounded-full whitespace-nowrap text-sm-plus border transition-colors ${
											active ? "bg-accent/15 border-accent text-fg font-medium" : "bg-raised border-edge text-fg-2 hover:text-fg"
										}`}
									>
										<Glyph glyph={NF.clock} size="0.8rem" className="text-fg-3" />
										<span>{basename(p)}</span>
									</button>
								);
							})}
						</div>
					) : (
					<aside data-testid="folder-picker-sidebar" className="w-[11.5rem] flex-shrink-0 border-r border-edge bg-raised/40 py-2 overflow-y-auto flex flex-col gap-3">
						<SidebarSection title={t("folderPicker.sectionPlaces")}>
							{quickPlaces.map((place) => (
								<SidebarItem
									key={place.path}
									glyph={place.glyph}
									label={place.label}
									path={place.path}
									active={currentRoot === place.path}
									onClick={() => void navigateTo(place.path)}
								/>
							))}
						</SidebarSection>
						{recentPaths.length > 0 && (
							<SidebarSection title={t("folderPicker.sectionRecent")}>
								{recentPaths.map((p) => (
									<SidebarItem
										key={p}
										glyph={NF.clock}
										label={basename(p)}
										subLabel={displayPath(p, home)}
										path={p}
										active={currentRoot === p}
										onClick={() => void navigateTo(p)}
									/>
								))}
							</SidebarSection>
						)}
					</aside>
					)}

					{/* Main */}
					<div className="flex-1 min-w-0 min-h-0 flex flex-col">
						<form onSubmit={handleManualSubmit} className="px-4 pt-2.5 pb-2 flex-shrink-0">
							<label htmlFor={pathFieldId} className="block pb-1 text-fg-2 text-xs font-medium">{t("folderPicker.pathLabel")}</label>
							<div className="flex gap-2">
								<input
									ref={pathInputRef}
									id={pathFieldId}
									type="text"
									value={manualPath}
									onChange={(e) => { setManualPath(e.target.value); setPathTyped(true); }}
									onPaste={handlePathPaste}
									// A click into the field takes the whole path, so a paste replaces it; the click's own mouseup would drop that.
									onFocus={(e) => { e.currentTarget.select(); justFocusedRef.current = true; }}
									onMouseUp={(e) => {
										const input = e.currentTarget;
										if (justFocusedRef.current && input.selectionStart === input.selectionEnd) input.select();
										justFocusedRef.current = false;
									}}
									onBlur={() => requestAnimationFrame(showPathEnd)}
									placeholder={t("folderPicker.pathPlaceholder")}
									spellCheck={false}
									autoCorrect="off"
									autoCapitalize="off"
									className={`flex-1 min-w-0 px-3 bg-raised border border-edge rounded-lg text-fg text-sm-plus font-mono outline-none focus:border-accent/50 transition-colors streamer-private ${narrow ? "min-h-[44px]" : "py-1.5"}`}
								/>
								<button
									type="submit"
									disabled={!manualPath.trim()}
									className={`px-3.5 text-sm rounded-lg border transition-[color,background-color,border-color,transform] duration-150 motion-safe:active:scale-[0.96] disabled:opacity-40 ${narrow ? "min-h-[44px]" : ""} ${
										pathTyped ? "border-accent text-accent font-medium hover:bg-accent/10" : "border-edge text-fg-2 hover:text-fg hover:bg-overlay-hover"
									}`}
								>
									{t("folderPicker.go")}
								</button>
							</div>
							{listingError && <p role="alert" className="pt-1.5 text-danger text-xs break-words">{listingError}</p>}
						</form>

						{/* Breadcrumbs + filter. The fixed 14rem filter overflows a phone width, so the two stack there. */}
						<div className={`px-4 pb-2 border-b border-edge gap-2 flex-shrink-0 ${narrow || findExtension ? "flex flex-col" : "grid grid-cols-[minmax(0,1fr)_14rem] items-center"}`}>
						<div ref={crumbsRef} className="flex items-center gap-0.5 overflow-x-auto text-xs streamer-private">
							{breadcrumbs.map((crumb, idx) => (
								<div key={crumb.path} className="flex items-center gap-0.5 flex-shrink-0">
									{idx > 0 && <span className="text-fg-muted px-0.5 select-none">/</span>}
									<button
										type="button"
										onClick={() => void navigateTo(crumb.path)}
										title={crumb.path}
										className={`px-1.5 py-0.5 rounded inline-flex items-center gap-1 hover:bg-overlay-hover transition-colors ${
											idx === breadcrumbs.length - 1 ? "text-fg font-medium" : "text-fg-3 hover:text-fg"
										}`}
									>
										{crumb.isRoot ? <Glyph glyph={NF.hardDrive} size="0.85rem" /> : crumb.label}
									</button>
								</div>
							))}
						</div>

							<div className={`relative items-center ${findExtension && (currentListing?.entries.length ?? 0) < 8 ? "hidden" : "flex"}`}>
								<span className="absolute left-2.5 pointer-events-none">
									<Glyph glyph={NF.filter} size="0.8rem" className="text-fg-muted" />
								</span>
								<input
									type="text"
									aria-label={t(fileMode ? "folderPicker.filterFilesAriaLabel" : "folderPicker.filterAriaLabel")}
									value={filterText}
									onChange={(e) => setFilterText(e.target.value)}
									placeholder={t(fileMode ? "folderPicker.filterFilesPlaceholder" : "folderPicker.filterPlaceholder")}
									spellCheck={false}
									autoCorrect="off"
									autoCapitalize="off"
									className="w-full pl-7 pr-2 py-1.5 bg-raised border border-edge rounded-lg text-fg text-sm-plus outline-none focus:border-accent/50 transition-colors"
								/>
							</div>
						</div>

						{/* New folder toolbar (only when enabled by caller). The destination
						     is spelled out on both the button and the form — the folder the
						     user highlighted, not always the one the tree is rooted at. */}
						{options.allowCreateFolder && !fileMode && createTarget && (
							<div className="px-4 py-1.5 border-b border-edge flex flex-col gap-1 flex-shrink-0 bg-raised/20">
								{newFolderInput === null ? (
									<button
										type="button"
										onClick={() => { setNewFolderInput(""); setNewFolderError(null); }}
										className="self-start inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-fg-2 text-xs hover:bg-overlay-hover hover:text-fg transition-colors"
										title={t("folderPicker.newFolderTitle", { path: createTarget })}
									>
										<Glyph glyph={NF.plus} size="0.7rem" className="text-fg-3" />
										<span>{t("folderPicker.newFolderIn", {
											// basename($HOME) is the account name — "~" reads better.
											name: createTarget === home ? "~" : basename(createTarget),
										})}</span>
									</button>
								) : (
									<form
										onSubmit={(e) => { e.preventDefault(); void handleCreateFolder(); }}
										className="flex items-center gap-2 flex-1 min-w-0"
									>
										<span className="text-fg-muted text-xs flex-shrink-0">{t("folderPicker.createIn")}</span>
										<span
											className="text-fg-2 text-xs font-mono truncate max-w-[14rem] flex-shrink-0 streamer-private"
											title={createTarget}
										>
											{displayPath(createTarget, home)}
										</span>
										<span className="text-fg-muted text-xs flex-shrink-0">/</span>
										<Glyph glyph={NF.folderClosed} size="0.85rem" color="#f6c653" />
										<input
											autoFocus
											type="text"
											value={newFolderInput}
											onChange={(e) => { setNewFolderInput(e.target.value); setNewFolderError(null); }}
											onKeyDown={(e) => {
												if (e.key === "Escape") {
													e.stopPropagation();
													setNewFolderInput(null);
													setNewFolderError(null);
												}
											}}
											placeholder={t("folderPicker.newFolderPlaceholder")}
											spellCheck={false}
											autoCorrect="off"
											autoCapitalize="off"
											disabled={creatingFolder}
											className="flex-1 min-w-0 px-2 py-1 bg-elevated border border-edge-active rounded-md text-fg text-sm-plus font-mono outline-none focus:border-accent/50 transition-colors disabled:opacity-60"
										/>
										<button
											type="submit"
											disabled={creatingFolder || !newFolderInput.trim()}
											className="px-2.5 py-1 text-xs font-semibold rounded-md bg-accent-fill text-white hover:bg-accent-fill-hover transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
										>
											{creatingFolder ? t("folderPicker.creating") : t("folderPicker.create")}
										</button>
										<button
											type="button"
											onClick={() => { setNewFolderInput(null); setNewFolderError(null); }}
											disabled={creatingFolder}
											className="px-2 py-1 text-xs text-fg-3 hover:text-fg rounded-md hover:bg-overlay-hover transition-colors disabled:opacity-40"
										>
											{t("folderPicker.cancel")}
										</button>
									</form>
								)}
								{newFolderError && (
									<span role="alert" className="text-danger text-xs pl-1 break-words">
										{newFolderError}
									</span>
								)}
							</div>
						)}

						{/* Tree */}
						<div className="flex-1 overflow-auto px-1 py-1 bg-raised/30">
							{currentRoot && findExtension ? (
								currentListing && !listingError && (
									<ExtensionBrowser key={treeKey} listing={currentListing} filterText={filterText} onOpen={(path) => void navigateTo(path)} onPick={(path) => onClose([path])} />
								)
							) : currentRoot ? (
								<FolderTree
									key={treeKey}
									rootPath={currentRoot}
									listingsRef={listingsRef}
									listDir={listDir}
									filterText={filterText}
									multi={options.multi}
									fileMode={fileMode}
									hideCurrentRow={fileMode || (!!confineTo && currentRoot === confineTo)}
									home={home}
									preselectRoot={preselectRoot}
									preselectPath={pinnedFile}
									problem={listingError !== null}
									canCreate={options.allowCreateFolder === true}
									onPickRow={handlePickRow}
									onSelect={setSelectedPath}
									onNavigate={(p) => void navigateTo(p)}
								/>
							) : (
								<div className="text-fg-3 text-sm px-3 py-2">{t("folderPicker.loading")}</div>
							)}
						</div>
					</div>
				</div>

				{/* Footer. An extension has its own button on its card, so there is nothing to confirm down here. */}
				{!findExtension && (
				<div className={`px-5 py-3 border-t border-edge flex items-center gap-3 ${narrow ? "flex-wrap justify-end" : ""}`}>
					<div className={narrow ? "basis-full min-w-0" : "flex-1 min-w-0"}>
						<div className="text-fg-muted text-dense uppercase tracking-wide mb-0.5">
							{t("folderPicker.selected")}
						</div>
						<div className="text-fg text-xs font-mono flex min-w-0" title={selectedPath[0] ?? ""}>
							{selectedPath.length === 0
								? <span className="text-fg-muted">—</span>
								: options.multi && selectedPath.length > 1
									? t.plural("folderPicker.selectedCountLabel", selectedPath.length)
									: <PathEnd path={displayPath(selectedPath[0], home)} />
							}
						</div>
						{/* Stays mounted so the change is announced. */}
						<p role="status" className={`text-fg-3 text-xs ${pathTyped ? "mt-1" : ""}`}>{pathTyped ? t("folderPicker.pathNotOpened") : ""}</p>
					</div>
					<button
						type="button"
						onClick={() => onClose(null)}
						className="px-4 py-1.5 text-sm rounded-lg text-fg-2 hover:text-fg hover:bg-overlay-hover transition-colors flex-shrink-0"
					>
						{t("folderPicker.cancel")}
					</button>
					<button
						type="button"
						onClick={handleSelect}
						disabled={!canSelect}
						className="px-4 py-1.5 text-sm font-semibold rounded-lg bg-accent-fill text-white hover:bg-accent-fill-hover transition-colors disabled:opacity-40 disabled:cursor-not-allowed flex-shrink-0"
					>
						{t("folderPicker.select")}
					</button>
				</div>
				)}
			</div>
		</div>
	);
}

// ── Sidebar ────────────────────────────────────────────────────────

function SidebarSection({ title, children }: { title: string; children: React.ReactNode }) {
	return (
		<div>
			<div className="px-3 pb-1 text-fg-muted text-dense uppercase tracking-wider font-medium">
				{title}
			</div>
			<div className="flex flex-col">{children}</div>
		</div>
	);
}

interface SidebarItemProps {
	glyph: string;
	label: string;
	subLabel?: string;
	path: string;
	active: boolean;
	onClick: () => void;
}

function SidebarItem({ glyph, label, subLabel, path, active, onClick }: SidebarItemProps) {
	return (
		<button
			type="button"
			onClick={onClick}
			title={subLabel ?? path}
			className={`w-full flex items-center gap-2 pl-3 pr-2 py-1.5 text-left text-sm-plus transition-colors border-l-2 ${
				active
					? "bg-accent/15 text-fg border-accent font-medium"
					: "text-fg-2 hover:bg-overlay-hover hover:text-fg border-transparent"
			}`}
		>
			<Glyph glyph={glyph} size="0.9rem" className={active ? "text-accent" : "text-fg-3"} />
			<span className="truncate flex-1 min-w-0">{label}</span>
		</button>
	);
}

// ── Tree ───────────────────────────────────────────────────────────

interface FolderTreeProps {
	rootPath: string;
	listingsRef: React.MutableRefObject<Map<string, FolderListing>>;
	listDir: (path: string | null) => Promise<FolderListing>;
	filterText: string;
	multi: boolean;
	/** Files are listed and are the only selectable rows. */
	fileMode: boolean;
	/** Drop the "current folder" row — it is meaningless for a file pick, and empty for a confinement root. */
	hideCurrentRow: boolean;
	home: string;
	/** Start with the "current folder" row selected (used right after creating one). */
	preselectRoot: boolean;
	/** Start with this file row selected (the caller's current value). */
	preselectPath: string | null;
	/** The folder could not be opened, so nothing true can be said about what is in it. */
	problem: boolean;
	canCreate: boolean;
	/** The user picked a row by hand. */
	onPickRow: () => void;
	onSelect: (paths: string[]) => void;
	onNavigate: (path: string) => void;
}

function FolderTree({ rootPath, listingsRef, listDir, filterText, multi, fileMode, hideCurrentRow, home, preselectRoot, preselectPath, problem, canCreate, onPickRow, onSelect, onNavigate }: FolderTreeProps) {
	const t = useT();
	// The folder the tree is rooted at is a legitimate answer, so it gets its own
	// row. Without it the only way to pick the folder you navigated into was to
	// go back out to its parent and find it there.
	const [rootSelected, setRootSelected] = useState(preselectRoot);
	const [pinned, setPinned] = useState<string | null>(preselectPath);
	/** Paths seen as files in a parent listing — see getItem below. */
	const filesRef = useRef<Set<string>>(new Set());
	const dataLoader = useMemo(() => ({
		async getItem(itemId: string): Promise<FolderNode> {
			if (itemId === rootPath) {
				return { path: rootPath, name: basename(rootPath), isDir: true, isRoot: true };
			}
			// A child's kind is known from its parent listing; only a directly
			// requested item can miss the cache, and those are folders we walked into.
			const isDir = !fileMode || !filesRef.current.has(itemId);
			return { path: itemId, name: basename(itemId), isDir, isRoot: false };
		},
		async getChildrenWithData(parentId: string): Promise<Array<{ id: string; data: FolderNode }>> {
			const cached = listingsRef.current.get(parentId);
			const listing = cached ?? await listDir(parentId);
			if (!cached) listingsRef.current.set(listing.path, listing);
			return listing.entries
				.filter((e) => fileMode || e.isDir)
				.map((e) => {
					if (!e.isDir) filesRef.current.add(e.path);
					return { id: e.path, data: { path: e.path, name: e.name, isDir: e.isDir, isRoot: false } };
				});
		},
	}), [rootPath, listingsRef, listDir, fileMode]);

	// hotkeysCoreFeature is what gives the tree arrow-key navigation, so it is
	// not optional — a single-select picker has to be keyboard-operable too.
	const features = useMemo(() => [asyncDataLoaderFeature, selectionFeature, hotkeysCoreFeature], []);

	const tree = useTree<FolderNode>({
		rootItemId: rootPath,
		getItemName: (item) => item.getItemData().name,
		isItemFolder: (item) => item.getItemData().isDir,
		dataLoader,
		initialState: { expandedItems: [rootPath] },
		features,
	});

	const selectedItems = tree.getSelectedItems();
	const selectionKey = selectedItems.map((i) => i.getId()).sort().join(",");
	useEffect(() => {
		if (pinned) {
			onSelect([pinned]);
			return;
		}
		if (rootSelected) {
			onSelect([rootPath]);
			return;
		}
		const allPaths = selectedItems
			.map((i) => i.getItemData())
			// In file mode a folder row is only a way to walk deeper — the caller
			// asked for a file, so a highlighted folder must not arm "Select".
			.filter((d): d is FolderNode => d !== undefined && (!fileMode || !d.isDir))
			.map((d) => d.path)
			.sort();
		const topLevel = allPaths.filter(
			(p) => !allPaths.some((ancestor) => ancestor !== p && p.startsWith(ancestor + "/")),
		);
		onSelect(topLevel);
	}, [selectionKey, rootSelected, pinned, rootPath, fileMode, onSelect]);

	const selectRootRow = useCallback(() => {
		tree.setSelectedItems([]);
		setPinned(null);
		setRootSelected(true);
		onPickRow();
	}, [tree, onPickRow]);

	const handleDoubleClick = useCallback((item: ItemInstance<FolderNode>) => {
		const data = item.getItemData();
		if (!data.isDir) return;
		onNavigate(data.path);
	}, [onNavigate]);

	const allItems = tree.getItems();

	// Filter: keep items whose name matches, plus all their ancestors so the
	// hierarchy stays intact. Filtering only applies to already-loaded items
	// (we don't greedy-expand the whole tree — that would be a storm of IPC).
	const filter = filterText.trim().toLowerCase();
	const visibleItems = useMemo(() => {
		if (!filter) return allItems;
		const byId = new Map(allItems.map((it) => [it.getId(), it] as const));
		const keep = new Set<string>();
		for (const item of allItems) {
			if (item.getItemData().name.toLowerCase().includes(filter)) {
				keep.add(item.getId());
				let parentId: string | null = item.getItemMeta().parentId;
				while (parentId) {
					if (keep.has(parentId)) break;
					keep.add(parentId);
					const parent = byId.get(parentId);
					parentId = parent ? parent.getItemMeta().parentId : null;
				}
			}
		}
		return allItems.filter((it) => keep.has(it.getId()));
	}, [allItems, filter]);

	const empty = visibleItems.length === 0;
	const listing = listingsRef.current.get(rootPath);
	const emptyText = emptyFolderText(listing, t);

	if (problem && empty) return null;

	return (
		<div {...tree.getContainerProps()} className="outline-none flex flex-col" role="tree">
			{/* The current folder, as a pickable row — meaningless when the caller wants a file. */}
			{!hideCurrentRow && (
			<button
				type="button"
				data-testid="folder-picker-current-row"
				role="treeitem"
				aria-selected={rootSelected}
				onClick={selectRootRow}
				title={rootPath}
				style={{ paddingLeft: "0.25rem" }}
				className={`w-full flex items-center gap-2 text-left pr-2 py-1 text-sm-plus transition-colors border-l-2 ${
					rootSelected
						? "bg-accent/10 border-accent text-fg font-medium"
						: "text-fg-2 border-transparent hover:bg-overlay-hover hover:text-fg"
				}`}
			>
				<ChevronPlaceholder />
				<FolderGlyph open />
				<PathEnd path={displayPath(rootPath, home)} />
				<span className="text-fg-muted text-dense uppercase tracking-wide flex-shrink-0">
					{t("folderPicker.currentFolder")}
				</span>
			</button>
			)}
			{empty && !filter && (
				<div className="px-3 py-6 text-center">
					<div className="text-fg-3 text-xs">{emptyText}</div>
					{/* "Select it as it is" is only true while that row exists. */}
					{!hideCurrentRow && (
						<div className="text-fg-muted text-xs mt-1">{t(canCreate ? "folderPicker.emptyFolderHint" : "folderPicker.selectAsIs")}</div>
					)}
				</div>
			)}
			{empty && filter && (
				<div className="px-3 py-4 text-fg-muted text-xs text-center">
					{t("folderPicker.noMatches", { query: filterText })}
				</div>
			)}
			{visibleItems.map((item) => {
				const data = item.getItemData();
				const level = item.getItemMeta().level;
				const expanded = item.isExpanded();
				const loading = item.isLoading?.() ?? false;
				const selected = item.isSelected() || pinned === data.path;
				const itemProps = item.getProps();
				return (
					<button
						key={item.getId()}
						{...itemProps}
						type="button"
						onClick={(e) => {
							itemProps.onClick?.(e);
							setRootSelected(false);
							setPinned(null);
							onPickRow();
							// Single-select callers expect exactly one folder, but
							// headless-tree's selectionFeature still honors
							// Cmd/Ctrl/Shift+click to accumulate selection. Collapse
							// back to the clicked item so extra picks can't be silently
							// dropped by openFolderPicker (which keeps only [0]).
							if (!multi) tree.setSelectedItems([item.getId()]);
						}}
						onDoubleClick={() => handleDoubleClick(item)}
						style={{ paddingLeft: `${0.25 + (level + 1) * 0.9}rem` }}
						className={`w-full flex items-center gap-2 text-left pr-2 py-1 text-sm-plus transition-colors border-l-2 ${
							selected
								? "bg-accent/10 border-accent text-fg font-medium"
								: "text-fg-2 border-transparent hover:bg-overlay-hover hover:text-fg"
						}`}
					>
						{data.isDir ? <ChevronGlyph expanded={expanded} /> : <ChevronPlaceholder />}
						{data.isDir
							? <FolderGlyph open={expanded} />
							: <Glyph glyph={NF.file} size="0.95rem" className="text-fg-3" />}
						<span className="truncate flex-1 min-w-0">{data.name}</span>
						{loading && <Glyph glyph={NF.loading} size="0.8rem" className="text-fg-muted ml-1" spin />}
					</button>
				);
			})}
		</div>
	);
}
