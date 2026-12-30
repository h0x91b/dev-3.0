import { useEffect, useRef, type ReactNode } from "react";
import { OWN_AGENT_NAME } from "../../shared/own-agent-name";
import { contributesToHarness, EXTENSION_API_VERSION, type ExtensionManifest } from "../../shared/extensions";
import type { FolderEntry, FolderExtension, FolderListing } from "../../shared/types";
import { emptyFolderText } from "../folder-picker";
import { useT, type TFunction } from "../i18n";
import { FolderGlyph, Glyph, NF } from "./folder-picker-glyphs";

const PRESS = "transition-[color,background-color,border-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96]";

/** What the manifest says the extension brings. Its code is never run to find out. */
function whatItAdds(manifest: ExtensionManifest, t: TFunction): { glyph: string; title: string; detail?: string }[] {
	const { boardViews, commands = [] } = manifest.contributes;
	const agent = OWN_AGENT_NAME;
	return [
		...(manifest.agent ? [{ glyph: NF.wrench, title: t("extensions.card.agentTitle", { agent }), detail: t("extensions.card.agentBody", { agent }) }] : []),
		...(boardViews.length > 0 ? [{ glyph: NF.columns, title: t.plural("extensions.card.views", boardViews.length), detail: boardViews.map((view) => view.label).join(", ") }] : []),
		...(commands.length > 0 ? [{ glyph: NF.keyboard, title: t.plural("extensions.commands", commands.length) }] : []),
		...(contributesToHarness(manifest) ? [{ glyph: NF.comments, title: t("extensions.card.chatTitle", { agent }), detail: t("extensions.card.chatBody") }] : []),
	];
}

function installedText({ installed }: Extract<FolderExtension, { manifest: ExtensionManifest }>, t: TFunction): string {
	if (!installed) return t("extensions.card.notInstalled");
	return installed.sameCode ? t("extensions.card.sameInstalled") : t("extensions.card.otherInstalled", { version: installed.version });
}

function basename(path: string): string {
	return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

function Tile({ broken, large }: { broken: boolean; large?: boolean }) {
	return (
		<span className={`inline-flex flex-shrink-0 items-center justify-center ${large ? "h-16 w-16 rounded-2xl" : "h-12 w-12 rounded-xl"} ${broken ? "bg-warning/15 text-warning-strong" : "bg-accent/15 text-accent"}`}>
			<Glyph glyph={broken ? NF.warning : NF.puzzle} size={large ? "2rem" : "1.4rem"} />
		</span>
	);
}

/** One extension, whole: what it is, what it adds, what dev3 has of it, and the one button that leads to the consent. */
export function ExtensionCard({ extension, folderName, onReview }: { extension: FolderExtension; folderName: string; onReview: () => void }) {
	const t = useT();
	const { manifest } = extension;
	return (
		<section aria-labelledby="extension-card-name" data-testid="extension-card" className="mx-auto max-w-[36rem] overflow-hidden rounded-2xl border border-edge bg-raised">
			<div className={`flex items-center gap-5 px-6 py-6 ${manifest ? "bg-accent/10" : "bg-warning/10"}`}>
				<Tile broken={!manifest} large />
				<div className="min-w-0">
					<h3 id="extension-card-name" className="break-words text-xl font-semibold text-fg">{manifest?.name ?? folderName}</h3>
					<p className="mt-0.5 break-words text-sm text-fg-2">
						{manifest ? t("extensions.byPublisher", { publisher: manifest.publisher, version: manifest.version }) : t("extensions.card.brokenTitle")}
					</p>
				</div>
			</div>
			{extension.manifest ? (
				<div className="space-y-5 px-6 pb-6 pt-5">
					{extension.manifest.description && <p className="break-words text-sm text-fg">{extension.manifest.description}</p>}
					<div className="space-y-3">
						<h4 className="text-xs font-medium text-fg-3">{t("extensions.card.adds")}</h4>
						<ul className="space-y-3">
							{whatItAdds(extension.manifest, t).map(({ glyph, title, detail }) => (
								<li key={title} className="flex items-start gap-3">
									<Glyph glyph={glyph} size="1rem" className="mt-0.5 text-fg-3" />
									<div className="min-w-0">
										<p className="text-sm font-medium text-fg">{title}</p>
										{detail && <p className="break-words text-xs text-fg-3">{detail}</p>}
									</div>
								</li>
							))}
						</ul>
					</div>
					{!extension.compatible && (
						<p className="rounded-lg bg-warning/10 px-3 py-2 text-xs text-warning-strong">
							{t("extensions.consent.incompatible", { range: extension.manifest.engines.dev3, version: EXTENSION_API_VERSION })}
						</p>
					)}
					<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-t border-edge/60 pt-5">
						<span className="text-sm text-fg-2">{installedText(extension, t)}</span>
						<button type="button" onClick={onReview} data-testid="extension-card-review" className={`rounded-lg bg-accent-fill px-5 py-2 text-sm font-semibold text-white hover:bg-accent-fill-hover ${PRESS}`}>
							{t(extension.installed?.sameCode ? "extensions.card.again" : "extensions.card.review")}
						</button>
					</div>
				</div>
			) : (
				<div className="space-y-2 px-6 py-5">
					<p className="text-sm text-fg">{t("extensions.card.brokenBody")}</p>
					<p className="break-words text-xs text-fg-3">{t("extensions.card.brokenDetail", { error: extension.problem })}</p>
				</div>
			)}
		</section>
	);
}

/** The same extension in a folder of several: enough to tell it apart; a click opens its card. */
function ExtensionTile({ entry, extension, onOpen }: { entry: FolderEntry; extension: FolderExtension; onOpen: () => void }) {
	const t = useT();
	const { manifest } = extension;
	return (
		<button type="button" onClick={onOpen} data-testid="extension-tile" className="flex min-w-0 flex-col gap-3 rounded-xl border border-edge bg-raised p-4 text-start transition-[background-color,border-color] duration-150 hover:border-edge-active hover:bg-raised-hover">
			<span className="flex w-full min-w-0 items-center gap-3">
				<Tile broken={!manifest} />
				<span className="min-w-0">
					<span className="block truncate text-sm font-semibold text-fg">{manifest?.name ?? entry.name}</span>
					<span className={`block truncate text-xs ${manifest ? "text-fg-3" : "text-warning-strong"}`}>
						{manifest ? t("extensions.byPublisher", { publisher: manifest.publisher, version: manifest.version }) : t("extensions.card.brokenTitle")}
					</span>
				</span>
			</span>
			{extension.manifest && (
				<>
					{extension.manifest.description && <span className="line-clamp-2 text-xs text-fg-2">{extension.manifest.description}</span>}
					<span className="flex flex-col gap-1.5 text-xs text-fg-2">
						{whatItAdds(extension.manifest, t).map(({ glyph, title }) => (
							<span key={title} className="flex items-center gap-2">
								<Glyph glyph={glyph} size="0.8rem" className="text-fg-3" />
								{title}
							</span>
						))}
					</span>
					{extension.installed && <span className="mt-auto text-xs text-fg-3">{installedText(extension, t)}</span>}
				</>
			)}
		</button>
	);
}

function Folders({ title, folders, onOpen }: { title: ReactNode; folders: FolderEntry[]; onOpen: (path: string) => void }) {
	if (folders.length === 0) return null;
	return (
		<div className="space-y-2">
			{title}
			<ul className="-mx-2">
				{folders.map((folder) => (
					<li key={folder.path}>
						<button type="button" onClick={() => onOpen(folder.path)} className="flex min-h-8 w-full items-center gap-2.5 rounded-md px-2 py-1 text-start text-sm-plus text-fg-2 hover:bg-overlay-hover hover:text-fg">
							{folder.isDir ? <FolderGlyph open={false} /> : <Glyph glyph={NF.archive} size="1rem" className="text-fg-3" />}
							<span className="min-w-0 flex-1 truncate">{folder.name}</span>
							<Glyph glyph={NF.chevronRight} size="0.65rem" className="text-fg-muted" />
						</button>
					</li>
				))}
			</ul>
		</div>
	);
}

/**
 * The folder picker's main area when it looks for an extension: the current folder's own card, or a card for each
 * extension in it, with ordinary folders below. Picking is only the review button; the consent dialog comes after.
 */
export default function ExtensionBrowser({ listing, filterText, onOpen, onPick }: {
	listing: FolderListing;
	filterText: string;
	onOpen: (path: string) => void;
	onPick: (path: string) => void;
}) {
	const t = useT();
	const ref = useRef<HTMLDivElement>(null);
	// The row that was pressed is gone after it opened its folder. Focus goes here and not to the review button, so a
	// second Enter does nothing.
	useEffect(() => {
		if (document.activeElement === document.body) ref.current?.focus({ preventScroll: true });
	}, []);

	const filter = filterText.trim().toLowerCase();
	const entries = listing.entries.filter((entry) => `${entry.name} ${entry.extension?.manifest?.name ?? ""}`.toLowerCase().includes(filter));
	const own = listing.extension;
	const found = own ? [] : entries.flatMap((entry) => (entry.extension ? [{ entry, extension: entry.extension }] : []))
		.sort((a, b) => Number(!a.extension.manifest) - Number(!b.extension.manifest));
	// Ordinary folders, and zips: which of those holds an extension is known once it is opened.
	const folders = entries.filter((entry) => own || !entry.extension);
	const isZip = /\.zip$/i.test(listing.path);
	const heading = (text: string) => <h3 className="text-xs font-medium text-fg-3">{text}</h3>;

	let body: ReactNode;
	if (own) {
		body = (
			<>
				<ExtensionCard extension={own} folderName={basename(listing.path)} onReview={() => onPick(listing.path)} />
				<div className="mx-auto max-w-[36rem]"><Folders title={heading(t("extensions.card.foldersInside"))} folders={folders} onOpen={onOpen} /></div>
			</>
		);
	} else if (found.length > 0) {
		body = (
			<>
				<div className="space-y-3">
					{heading(t.plural("extensions.card.here", found.length))}
					<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
						{found.map(({ entry, extension }) => <ExtensionTile key={entry.path} entry={entry} extension={extension} onOpen={() => onOpen(entry.path)} />)}
					</div>
				</div>
				<Folders title={heading(t("extensions.card.folders"))} folders={folders} onOpen={onOpen} />
			</>
		);
	} else if (folders.length > 0) {
		body = <Folders title={<p className="pb-1 text-xs text-fg-3">{t("extensions.card.noneOpen")}</p>} folders={folders} onOpen={onOpen} />;
	} else {
		body = (
			<div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
				<span className="inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-raised text-fg-muted"><Glyph glyph={NF.puzzle} size="1.6rem" /></span>
				{filter ? (
					<p className="text-sm text-fg-2">{t("folderPicker.noMatches", { query: filterText })}</p>
				) : (
					<>
						<p className="text-sm font-medium text-fg">{t(isZip ? "extensions.card.noneInZip" : "extensions.card.noneTitle")}</p>
						<p className="max-w-[24rem] text-xs text-fg-3">{t("extensions.card.noneBody")}</p>
						{!isZip && <p className="text-xs text-fg-muted">{emptyFolderText(listing, t)}</p>}
					</>
				)}
			</div>
		);
	}
	return <div ref={ref} tabIndex={-1} className="space-y-6 p-4 outline-none sm:p-5">{body}</div>;
}
