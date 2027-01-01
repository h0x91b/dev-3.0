import { useId, useState } from "react";
import {
	approxTokens,
	HARNESS_CONTEXT_SKIPS,
	type HarnessContextItem,
	type HarnessContextScope,
	type HarnessContextSection,
	type HarnessContextSkip,
} from "../../shared/harness-context";
import type { TranslationKey } from "../i18n";
import { useT } from "../i18n";
import { formatTokens } from "../harness/composer-commands";
import { openFilePreview } from "../terminal-path-open";
import { DisclosureSection } from "./panel-cards";

export const SECTION_TITLE: Record<HarnessContextSection, TranslationKey> = {
	system: "contextPanel.section.system",
	instructions: "contextPanel.section.instructions",
	skills: "contextPanel.section.skills",
	tools: "contextPanel.section.tools",
	mcp: "contextPanel.section.mcp",
	extensions: "contextPanel.section.extensions",
	agents: "contextPanel.section.agents",
	memory: "contextPanel.section.memory",
};

const PART_LABEL: Record<NonNullable<HarnessContextItem["part"]>, TranslationKey> = {
	"pi-base": "contextPanel.part.piBase",
	protocol: "contextPanel.part.protocol",
	progress: "contextPanel.part.progress",
	profile: "contextPanel.part.profile",
	notes: "contextPanel.part.notes",
	"user-global": "contextPanel.part.userGlobal",
	"subagent-preamble": "contextPanel.part.subagentPreamble",
	"response-style": "contextPanel.part.responseStyle",
	"subagent-kinds": "contextPanel.part.subagentKinds",
	handoff: "contextPanel.part.handoff",
};

const ROLE_LABEL: Record<string, TranslationKey> = { worker: "contextPanel.role.worker", scout: "contextPanel.role.scout", vision: "subagentRoles.vision", reviewer: "subagentRoles.builtInReviewer" };

const SCOPE_TITLE: Record<HarnessContextScope, TranslationKey> = { user: "contextPanel.scope.user", parent: "contextPanel.scope.parent", project: "contextPanel.scope.project" };

/** Skips whose path is a link by definition: opening it would show the target under the path's own name. */
const LINK_SKIPS: ReadonlySet<string> = new Set<HarnessContextSkip>(["outside-checkout", "user-global-link"]);

const SKIP_REASON: Record<HarnessContextSkip, TranslationKey> = {
	"foreign-code": "contextPanel.skip.foreignCode",
	duplicate: "contextPanel.skip.duplicate",
	"outside-checkout": "contextPanel.skip.outsideCheckout",
	"user-global-link": "contextPanel.skip.userGlobalLink",
	"dev3-block-only": "contextPanel.skip.dev3BlockOnly",
};

const knownSkip = (reason: string | undefined): reason is HarnessContextSkip => HARNESS_CONTEXT_SKIPS.some((known) => known === reason);

/** Sections whose rows are instruction files: a click shows the file. */
const FILE_SECTIONS: ReadonlySet<HarnessContextSection> = new Set(["instructions", "memory"]);

export const sumTokens = (items: readonly HarnessContextItem[]) => approxTokens(items.reduce((total, item) => total + item.chars, 0));

type RowGroup = { key: string; title: string | null; items: HarnessContextItem[] };

/** One read-only section of what the newest turn loaded. */
export function ItemsSection({
	section,
	items,
	open,
	onToggle,
	worktreePath,
	taskId,
}: {
	section: HarnessContextSection;
	items: HarnessContextItem[];
	open: boolean;
	onToggle: () => void;
	worktreePath: string | null;
	taskId: string;
}) {
	const t = useT();
	const loaded = items.filter((item) => !item.skipped);
	const tokens = sumTokens(loaded);
	const count = t.plural("contextPanel.items", loaded.length);
	const meta = loaded.length === 0 ? t("contextPanel.none") : tokens > 0 ? `${count} · ≈${formatTokens(tokens)}` : count;
	const groups: RowGroup[] =
		FILE_SECTIONS.has(section)
			? groupByScope(items).map(({ scope, items: rows }) => ({ key: scope ?? "", title: scope ? t(SCOPE_TITLE[scope]) : null, items: rows }))
			: [{ key: "", title: null, items }];
	return (
		<DisclosureSection title={t(SECTION_TITLE[section])} meta={meta} testId={`context-section-${section}`} open={open} onToggle={onToggle}>
			{items.length === 0 && <p className="py-[3px] text-fg-3">{section === "memory" ? t("contextPanel.noMemory") : t("contextPanel.none")}</p>}
			{groups.map(({ key, title, items: rows }) => (
				<div key={key} className="flex flex-col">
					{title && <p className="pb-0.5 pt-1.5 text-xs text-fg-2 first:pt-0" data-testid="context-scope">{title}</p>}
					{rows.map((item, index) => <ItemRow key={`${item.name}\u0000${item.path ?? ""}\u0000${index}`} item={item} worktreePath={worktreePath} taskId={taskId} />)}
				</div>
			))}
		</DisclosureSection>
	);
}

/** In load order: the user's own files, folders above the task's, then the project's; an unscoped list stays one group. */
function groupByScope(items: HarnessContextItem[]): { scope: HarnessContextScope | null; items: HarnessContextItem[] }[] {
	const order: (HarnessContextScope | null)[] = ["user", "parent", "project", null];
	return order.map((scope) => ({ scope, items: items.filter((item) => (item.scope ?? null) === scope) })).filter((group) => group.items.length > 0);
}

/** A path relative to the task's folder when it is inside it, else with the home folder as `~`. */
export function displayPath(path: string, worktreePath: string | null): string {
	if (worktreePath && path.startsWith(`${worktreePath}/`)) return path.slice(worktreePath.length + 1);
	return path.replace(/^(\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(?=[/\\])/, "~");
}

function itemLabel(t: ReturnType<typeof useT>, item: HarnessContextItem): string {
	if (item.part) return t(PART_LABEL[item.part]);
	if (item.section === "agents" && ROLE_LABEL[item.name]) return t(ROLE_LABEL[item.name]);
	return item.name;
}

function itemSize(t: ReturnType<typeof useT>, item: HarnessContextItem): string {
	if (item.skipped) return t("contextPanel.skipped");
	if (item.onDemand && item.chars === 0) return t("contextPanel.onUse");
	if (item.chars === 0) return "";
	return `≈${formatTokens(approxTokens(item.chars))}`;
}

function skipText(t: ReturnType<typeof useT>, reason: string): string {
	return knownSkip(reason) ? t(SKIP_REASON[reason]) : t("contextPanel.skippedReason", { reason });
}

export function showFile(t: ReturnType<typeof useT>, path: string, taskId: string) {
	openFilePreview(path, undefined, taskId, "opener", t("contextPanel.diskNote"));
}

/**
 * An instruction file: its name, path and size, with why it was left out or shortened. A click shows the file as it
 * is on disk now, in the app's file preview; a skipped link only says where it leads, and never opens.
 */
function FileRow({ item, path, taskId, worktreePath }: { item: HarnessContextItem & { path: string }; path: string; taskId: string; worktreePath: string | null }) {
	const t = useT();
	const size = itemSize(t, item);
	const deliberate = knownSkip(item.skipped);
	const note = item.skipped ? skipText(t, item.skipped) : item.cutDev3Block ? t("contextPanel.cutDev3Block") : null;
	const isLink = !!item.skipped && (!!item.linkTarget || LINK_SKIPS.has(item.skipped));
	const body = (
		<>
			<span className="flex min-w-0 flex-1 flex-col">
				<span className={`min-w-0 truncate ${item.skipped ? "text-fg-3" : ""}`}>{item.name}</span>
				<span className="streamer-private min-w-0 truncate font-mono text-micro text-fg-3">{path}</span>
				{note && <span className={`min-w-0 text-xs text-pretty ${item.skipped && !deliberate ? "text-danger" : "text-fg-3"}`} data-testid="context-item-note">{note}</span>}
				{isLink && item.linkTarget && (
					<span className="flex min-w-0 gap-1 text-xs text-fg-3" data-testid="context-item-link">
						<span className="flex-shrink-0">{t("contextPanel.linksTo")}</span>
						<span className="streamer-private min-w-0 truncate font-mono text-micro leading-4" title={item.linkTarget}>{displayPath(item.linkTarget, worktreePath)}</span>
					</span>
				)}
			</span>
			{size && <span className={`flex-shrink-0 self-start text-xs tabular-nums ${item.skipped && !deliberate ? "text-danger" : "text-fg-3"}`}>{size}</span>}
		</>
	);
	if (isLink) return <div className="flex min-w-0 items-center gap-2 py-[3px]" data-testid="context-item">{body}</div>;
	return (
		<button
			type="button"
			onClick={() => showFile(t, item.path, taskId)}
			aria-haspopup="dialog"
			title={t("contextPanel.openFile")}
			data-testid="context-item"
			className="-mx-1.5 flex min-w-0 items-center gap-2 rounded-md px-1.5 py-[3px] text-left hover:bg-raised-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 motion-safe:active:scale-[0.99]"
		>
			{body}
		</button>
	);
}

/** One loaded thing: its name and size; open, its description, full path and what loads on use. */
export function ItemRow({ item, worktreePath, taskId }: { item: HarnessContextItem; worktreePath: string | null; taskId: string }) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const detailId = useId();
	const label = itemLabel(t, item);
	const size = itemSize(t, item);
	const path = item.path ? displayPath(item.path, worktreePath) : null;
	if (path && item.path && FILE_SECTIONS.has(item.section)) return <FileRow item={{ ...item, path: item.path }} path={path} taskId={taskId} worktreePath={worktreePath} />;
	const hasMore = !!(item.detail || item.path || item.skipped || item.onDemandChars);
	const head = (
		<>
			<span className="flex min-w-0 flex-1 flex-col">
				<span className={`min-w-0 truncate ${item.section === "tools" ? "font-mono text-xs" : ""} ${item.skipped ? "text-fg-3" : ""}`}>{label}</span>
				{path && !open && <span className="streamer-private min-w-0 truncate font-mono text-micro text-fg-3">{path}</span>}
			</span>
			{size && <span className={`flex-shrink-0 self-start text-xs tabular-nums ${item.skipped && !knownSkip(item.skipped) ? "text-danger" : "text-fg-3"}`}>{size}</span>}
		</>
	);
	if (!hasMore) return <div className="flex min-w-0 items-center gap-2 py-[3px]" data-testid="context-item">{head}</div>;
	return (
		<div className="flex flex-col" data-testid="context-item">
			<button
				type="button"
				onClick={() => setOpen((value) => !value)}
				aria-expanded={open}
				aria-controls={detailId}
				className="-mx-1.5 flex min-w-0 items-center gap-2 rounded-md px-1.5 py-[3px] text-left hover:bg-raised-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
			>
				{head}
			</button>
			{open && (
				<div id={detailId} className="flex flex-col gap-1 pb-1.5 pl-1.5 pt-0.5 text-xs text-fg-2" data-testid="context-item-detail">
					{item.skipped && <p className={knownSkip(item.skipped) ? "text-fg-3" : "text-danger"}>{skipText(t, item.skipped)}</p>}
					{item.detail && <p className="text-pretty">{item.detail}</p>}
					{item.onDemandChars ? <p className="text-fg-3">{t("contextPanel.onUseSize", { tokens: formatTokens(approxTokens(item.onDemandChars)) })}</p> : null}
					{path && <p className="streamer-private break-all font-mono text-micro text-fg-3" title={item.path}>{item.path}</p>}
				</div>
			)}
		</div>
	);
}
