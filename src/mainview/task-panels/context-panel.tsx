import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { HarnessConversationEvent } from "../../shared/harness-conversation";
import { type HarnessContextItem, type HarnessContextManifest, type HarnessContextSection } from "../../shared/harness-context";
import { contextSummary, fullAt, liveContext } from "../harness/ComposerUsageMeter";
import { formatTokens } from "../harness/composer-commands";
import { HarnessIcon } from "../harness/HarnessIcon";
import { useNextHarnessModel } from "../harness/model-lists";
import { openContextLimits } from "../harness/open-composer-menu";
import { useHarnessSkills } from "../harness/skill-list";
import { useHarnessUsage } from "../harness/usage-live";
import { HARNESS_EVENT, runningRunIdOf, useHarnessConversation } from "../harness/useHarnessConversation";
import { useLocale, useT } from "../i18n";
import { api } from "../rpc";
import { type ContextChoices, useContextChoices } from "./context-choices";
import { ExtensionsCard } from "./context-extensions";
import { McpCard } from "./context-mcp";
import { Act, Card, jumpTo, RING } from "./context-parts";
import { PendingCard } from "./context-pending";
import { ItemsSection, sumTokens } from "./context-rows";
import { SkillsCard } from "./context-skills";
import { isFresh, NewMark } from "./context-tool-rows";
import { FailedLine, Section } from "./panel-cards";
import type { TaskPanelProps } from "./registry";

export const CONTEXT_PANEL_ID = "builtin:context-panel";

/** What the tab only shows; skills, extensions and MCP servers have cards of their own. */
const VIEW_ONLY = ["system", "instructions", "tools", "agents", "memory"] as const satisfies readonly HarnessContextSection[];

/**
 * A dev3 task's Context tab: what the newest turn put in the model's context, and what this chat's next message should
 * carry of its skills, MCP servers and tools. It changes nothing outside the chat, and loads only while it is on screen.
 */
export function ContextPanel({ taskId, task, presentation }: TaskPanelProps) {
	if (presentation !== "docked" || !task) return null;
	return <ContextBody projectId={task.projectId} taskId={taskId} worktreePath={task.worktreePath ?? null} foreignTask={!!task.foreignCode} />;
}

type Loaded = { status: "loading" } | { status: "failed" } | { status: "ready"; manifest: HarnessContextManifest | null };

/** The stored list, replaced live by the `context` push a starting turn sends. */
function useHarnessContext(projectId: string, taskId: string): { loaded: Loaded; reload: () => void } {
	const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
	const pushed = useRef(false);
	const reload = useCallback(() => {
		pushed.current = false;
		setLoaded((current) => (current.status === "ready" ? current : { status: "loading" }));
		api.request.getHarnessContext({ projectId, taskId }).then(
			(manifest) => !pushed.current && setLoaded({ status: "ready", manifest }),
			() => !pushed.current && setLoaded({ status: "failed" }),
		);
	}, [projectId, taskId]);
	useEffect(() => {
		reload();
		const onEvent = (e: Event) => {
			const event = (e as CustomEvent<HarnessConversationEvent>).detail;
			if (!event || event.projectId !== projectId || event.taskId !== taskId) return;
			if (event.kind === "restarted") {
				// A restart starts a new conversation with nothing loaded yet: the old list must not stay on screen.
				setLoaded({ status: "ready", manifest: null });
				reload();
				return;
			}
			if (event.kind !== "context") return;
			pushed.current = true;
			setLoaded({ status: "ready", manifest: event.context });
		};
		window.addEventListener(HARNESS_EVENT, onEvent);
		return () => window.removeEventListener(HARNESS_EVENT, onEvent);
	}, [projectId, taskId, reload]);
	return { loaded, reload };
}

function ContextBody({ projectId, taskId, worktreePath, foreignTask }: { projectId: string; taskId: string; worktreePath: string | null; foreignTask: boolean }) {
	const t = useT();
	const ids = useId();
	const { loaded, reload } = useHarnessContext(projectId, taskId);
	const { state, live } = useHarnessConversation(projectId, taskId);
	const choices = useContextChoices(projectId, taskId);
	const catalog = useHarnessSkills(projectId, taskId);
	const composer = state.status === "ready" ? state.conversation.composer : null;
	const { usage } = useHarnessUsage(projectId, taskId, composer?.choice?.accountId ?? null);
	const model = useNextHarnessModel(composer?.choice ?? null, composer?.contextBudgets, composer?.accounts);
	const [open, setOpen] = useState<ReadonlySet<HarnessContextSection>>(new Set());
	const toggle = (section: HarnessContextSection) =>
		setOpen((current) => {
			const next = new Set(current);
			if (!next.delete(section)) next.add(section);
			return next;
		});
	const manifest = loaded.status === "ready" ? loaded.manifest : null;
	const foreign = foreignTask;
	// Before the first turn nothing is loaded yet, but the skills the chat will offer are known.
	const skills = useMemo(
		(): HarnessContextItem[] =>
			manifest
				? manifest.items.filter((item) => item.section === "skills")
				: catalog.filter((skill) => !skill.shadowed).map((skill) => ({ section: "skills", name: skill.name, detail: skill.description, chars: 0, onDemand: true, skill: { source: skill.source, text: "none" } })),
		[manifest, catalog],
	);
	const total = liveContext(usage)?.tokens ?? null;
	const cacheNote = !manifest ? null : total === null ? t("contextPanel.cacheNoteUnknown") : t("contextPanel.cacheNote", { tokens: formatTokens(total) });
	const running = state.status === "ready" && runningRunIdOf(state.conversation, live) !== null;
	const anchors = { skills: `${ids}-skills`, extensions: `${ids}-extensions`, mcp: `${ids}-mcp`, rest: `${ids}-rest` };

	if (loaded.status !== "ready") {
		return (
			<div className="harness-session h-full min-h-0 overflow-y-auto p-4" data-testid="context-panel">
				{loaded.status === "failed" ? (
					<FailedLine message={t("contextPanel.loadFailed")} onRetry={reload} />
				) : (
					<Section title={t("contextPanel.summary")} testId="context-summary">
						<p className="text-fg-3">{t("sessionPanel.loading")}</p>
					</Section>
				)}
			</div>
		);
	}
	return (
		<div className="harness-session h-full min-h-0 overflow-y-auto p-4 [container-type:inline-size]" data-testid="context-panel">
			<div className="flex flex-col gap-3">
				<PendingCard choices={choices} manifest={manifest} total={total} running={running} />
				<div className="grid grid-cols-1 items-start gap-3 [@container(min-width:42rem)]:grid-cols-2">
					<div className="flex min-w-0 flex-col gap-3">
						{manifest ? (
							<SummaryCard
								id={`${ids}-summary`}
								manifest={manifest}
								headline={usage && usage.replies > 0 ? contextSummary(t, usage, model) : null}
								total={total}
								full={fullAt(model)?.tokens ?? null}
								anchors={anchors}
								onLimits={model?.context && composer?.contextBudgets ? () => openContextLimits(taskId) : null}
							/>
						) : (
							<Section title={t("contextPanel.summary")} testId="context-summary">
								<p className="text-fg-3" data-testid="context-empty">{t("contextPanel.notYet")}</p>
							</Section>
						)}
						<InheritCard choices={choices} />
						<SkillsCard id={anchors.skills} items={skills} choices={choices} contextWindow={fullAt(model)?.tokens} foreign={foreign} cacheNote={cacheNote} taskId={taskId} />
					</div>
					<div className="flex min-w-0 flex-col gap-3">
						{manifest && <ExtensionsCard id={anchors.extensions} items={manifest.items.filter(fromExtension)} choices={choices} foreign={foreign} cacheNote={cacheNote} />}
						<McpCard id={anchors.mcp} projectId={projectId} taskId={taskId} running={running} manifestAt={manifest ? Date.parse(manifest.at) : 0} items={(manifest?.items ?? []).filter((item) => item.section === "mcp")} choices={choices} foreign={foreign} readKey={manifest?.runId ?? ""} />
						{manifest && (
							<div id={anchors.rest} tabIndex={-1} className="flex scroll-mt-3 flex-col gap-3 outline-none">
								<h3 className="px-1 pt-1 text-xs font-medium text-fg-2">{t("contextPanel.rest")}</h3>
								{VIEW_ONLY.map((section) => (
									<ItemsSection
										key={section}
										section={section}
										items={manifest.items.filter((item) => item.section === section && !fromExtension(item))}
										open={open.has(section)}
										onToggle={() => toggle(section)}
										worktreePath={worktreePath}
										taskId={taskId}
									/>
								))}
							</div>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}

/** An extension, or a tool that comes from one. */
const fromExtension = (item: HarnessContextItem) => item.section === "extensions" || !!item.extension;

/** Said only while this chat differs from the shared settings, with the one click back to them. */
function InheritCard({ choices }: { choices: ContextChoices }) {
	const t = useT();
	const { hiddenSkills, serversOff, toolsOff, extensionsOff } = choices.chosen;
	const parts = [
		hiddenSkills.length > 0 && t.plural("contextPanel.inherit.skills", hiddenSkills.length),
		serversOff.length > 0 && t.plural("contextPanel.inherit.servers", serversOff.length),
		extensionsOff.length > 0 && t.plural("contextPanel.inherit.extensions", extensionsOff.length),
		toolsOff.length > 0 && t.plural("contextPanel.inherit.tools", toolsOff.length),
	].filter(Boolean);
	if (parts.length === 0) return null;
	return (
		<div className="flex items-center gap-2 rounded-xl bg-glass-card px-3.5 py-2 text-xs text-fg-2 shadow-[0_0_0_1px_rgb(var(--border-default)/0.55)]" data-testid="context-inherit">
			<p className="min-w-0 flex-1 text-pretty">{t("contextPanel.inherit.differs", { what: parts.join(", ") })}</p>
			<Act onClick={() => choices.change({ kind: "inherit" })} testId="context-inherit-reset">{t("contextPanel.inherit.reset")}</Act>
		</div>
	);
}

/** How full the context is and what fills it; each part leads to its card. */
function SummaryCard({ id, manifest, headline, total, full, anchors, onLimits }: { id: string; manifest: HarnessContextManifest; headline: string | null; total: number | null; full: number | null; anchors: { skills: string; extensions: string; mcp: string; rest: string }; onLimits: (() => void) | null }) {
	const t = useT();
	const [locale] = useLocale();
	const at = new Date(manifest.at);
	const time = Number.isNaN(at.getTime()) ? "" : new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
	const skillItems = manifest.items.filter((item) => item.section === "skills");
	const skills = sumTokens(skillItems) + skillItems.reduce((sum, item) => sum + (item.skill?.present ?? 0), 0);
	const mcp = sumTokens(manifest.items.filter((item) => item.section === "mcp"));
	const extensionItems = manifest.items.filter(fromExtension);
	const extensions = sumTokens(extensionItems);
	const base = sumTokens(manifest.items.filter((item) => item.section !== "skills" && item.section !== "mcp" && !fromExtension(item)));
	const parts = [
		...(total === null ? [] : [{ key: "chat", label: t("contextPanel.sum.chat"), tokens: Math.max(0, total - base - skills - extensions - mcp), fill: "bg-fg-3/60", to: null, fresh: false }]),
		{ key: "base", label: t("contextPanel.sum.base"), tokens: base, fill: "bg-fg-3", to: anchors.rest, fresh: false },
		{ key: "skills", label: t("contextPanel.section.skills"), tokens: skills, fill: "bg-accent", to: anchors.skills, fresh: false },
		...(extensionItems.length ? [{ key: "extensions", label: t("contextPanel.section.extensions"), tokens: extensions, fill: "bg-success/50", to: anchors.extensions, fresh: extensionItems.some((item) => !item.off && isFresh(item)) }] : []),
		{ key: "mcp", label: t("contextPanel.section.mcp"), tokens: mcp, fill: "bg-success", to: anchors.mcp, fresh: manifest.items.some((item) => item.section === "mcp" && !item.off && isFresh(item)) },
	];
	const scale = Math.max(full ?? 0, parts.reduce((sum, part) => sum + part.tokens, 0), 1);
	return (
		<Card id={id} title={t("contextPanel.summary")} meta={time ? t("contextPanel.asOf", { time }) : undefined} testId="context-summary">
			{headline && <p className="font-medium tabular-nums text-pretty">{headline}</p>}
			<div className="my-2 flex h-1.5 gap-px overflow-hidden rounded-full bg-raised-hover" aria-hidden="true">
				{parts.map((part) => <span key={part.key} className={`h-full ${part.fill}`} style={{ width: `${(part.tokens / scale) * 100}%`, minWidth: part.tokens ? 3 : 0 }} />)}
			</div>
			<ul className="flex flex-col">
				{parts.map(({ key, label, tokens, fill, to, fresh }) => {
					const body = (
						<>
							<span className={`size-2 shrink-0 rounded-sm ${fill}`} />
							<span className="min-w-0 flex-1 truncate text-start text-fg-2">{label}</span>
							{fresh && <NewMark />}
							<span className="tabular-nums">≈{formatTokens(tokens)}</span>
						</>
					);
					return (
						<li key={key} data-testid={`context-part-${key}`}>
							{to ? (
								<button type="button" onClick={() => jumpTo(to)} className={`-mx-1.5 flex w-[calc(100%+0.75rem)] items-center gap-2 rounded-md px-1.5 py-1 hover:bg-raised-hover ${RING}`}>{body}</button>
							) : (
								<div className="flex items-center gap-2 py-1">{body}</div>
							)}
						</li>
					);
				})}
			</ul>
			{(onLimits || manifest.model) && <hr className="my-1.5 border-edge/50" />}
			{manifest.model && (
				<p className="flex items-baseline justify-between gap-3 py-1">
					<span className="shrink-0 text-fg-2">{t("contextPanel.model")}</span>
					<span className="min-w-0 break-words text-end">{manifest.model}</span>
				</p>
			)}
			{onLimits && (
				<button type="button" onClick={onLimits} className={`-mx-1.5 flex items-center gap-2 rounded-md px-1.5 py-1 text-start hover:bg-raised-hover ${RING}`} data-testid="context-limits">
					<span className="flex-1 text-fg-2">{t("harness.limits")}</span>
					<span className="text-xs text-fg-3">{t("contextPanel.limitsWhere")}</span>
					<HarnessIcon name="chevron-right" className="size-3 text-fg-3" />
				</button>
			)}
			{manifest.foreignCode && <p className="pt-1.5 text-xs text-fg-3 text-pretty" data-testid="context-foreign">{t("contextPanel.foreign")}</p>}
			<p className="pt-1.5 text-xs text-fg-3 text-pretty">{t("contextPanel.estimate")}</p>
		</Card>
	);
}
