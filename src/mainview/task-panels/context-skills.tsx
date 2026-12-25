import { useId, useMemo, useState } from "react";
import type { HarnessContextItem, HarnessContextSkill } from "../../shared/harness-context";
import { approxTokens } from "../../shared/harness-context";
import { formatTokens } from "../harness/composer-commands";
import type { TranslationKey } from "../i18n";
import { useLocale, useT } from "../i18n";
import { type ContextChoices, skillBody } from "./context-choices";
import { Act, Card, Filter, Note, PinGlyph, RING, RowToggle, SearchBox, Switch } from "./context-parts";
import { showFile } from "./context-rows";

/** Pinned texts together stay under this, as the worker enforces it (`skill-lifecycle.ts`). */
const MAX_PINNED_TOKENS = 16_000;
const MAX_PINNED_SHARE = 0.1;
const FIRST_ROWS = 6;
const COLUMNS = "grid grid-cols-[minmax(0,1fr)_2.5rem_minmax(5.25rem,auto)] items-center";

const SOURCE: Record<HarnessContextSkill["source"], TranslationKey> = {
	dev3: "contextPanel.source.dev3",
	project: "contextPanel.source.project",
	global: "contextPanel.source.global",
	extension: "contextPanel.source.extension",
};

/** What a row shows: the session's own state with the clicks that wait for the next message laid over it. */
interface SkillView {
	item: HarnessContextItem;
	listed: boolean;
	pinned: boolean;
	body: number;
	/** Its text is in the context now and counts there. */
	here: boolean;
	waits: "load" | "unload" | null;
}

const inContext = (item: HarnessContextItem) => !!item.skill && item.skill.text !== "none";

/** By what the context holds now, never by a waiting click: Load and Unload leave the row under the pointer. */
function loadedFirst(items: readonly HarnessContextItem[], locale: string): HarnessContextItem[] {
	const { compare } = new Intl.Collator(locale, { sensitivity: "accent" });
	return [...items].sort((a, b) => Number(inContext(b)) - Number(inContext(a)) || compare(a.name, b.name));
}

function viewOf(item: HarnessContextItem, { chosen, pending }: ContextChoices): SkillView {
	const click = pending.skills.find((each) => each.skill === item.name);
	return {
		item,
		listed: !item.skill?.userOnly && !chosen.hiddenSkills.includes(item.name),
		pinned: click?.pinned ?? !!item.skill?.pinned,
		body: skillBody(item),
		here: inContext(item),
		waits: click?.text === "loaded" ? "load" : click?.text === "unloaded" ? "unload" : null,
	};
}

const inText = (view: SkillView) => (view.here && view.waits !== "unload") || view.waits === "load";
const size = (tokens: number) => `≈${formatTokens(tokens)}`;

export function SkillsCard({ id, items, choices, contextWindow, foreign, cacheNote, taskId }: { id: string; items: HarnessContextItem[]; choices: ContextChoices; contextWindow: number | undefined; foreign: boolean; cacheNote: string | null; taskId: string }) {
	const t = useT();
	const [locale] = useLocale();
	const [filter, setFilter] = useState<"all" | "loaded" | "hidden">("all");
	const [query, setQuery] = useState("");
	const [all, setAll] = useState(false);
	const sorted = useMemo(() => loadedFirst(items, locale), [items, locale]);
	const views = sorted.map((item) => viewOf(item, choices));
	const loaded = views.filter((view) => view.here);
	const hidden = views.filter((view) => !view.listed && !view.item.skill?.userOnly);
	const pinned = views.filter((view) => view.pinned).reduce((total, view) => total + view.body, 0);
	const room = contextWindow ? Math.min(MAX_PINNED_TOKENS, Math.floor(contextWindow * MAX_PINNED_SHARE)) : MAX_PINNED_TOKENS;
	const needle = query.trim().toLowerCase();
	const hits = (filter === "loaded" ? loaded : filter === "hidden" ? hidden : views).filter((view) => `${view.item.name} ${view.item.detail ?? ""}`.toLowerCase().includes(needle));
	const shown = all || needle || filter !== "all" ? hits : hits.slice(0, Math.max(FIRST_ROWS, loaded.length));
	const nowTokens = items.reduce((total, item) => total + (item.skill?.present ?? 0), 0);
	return (
		<Card id={id} title={t("contextPanel.section.skills")} meta={t("contextPanel.skills.meta", { loaded: loaded.length, tokens: formatTokens(nowTokens) })} testId="context-section-skills">
			{foreign && <Note testId="context-skills-foreign">{t("contextPanel.skills.foreign")}</Note>}
			{cacheNote && <Note tone="plain" testId="context-cache-note">{cacheNote}</Note>}
			<div className="flex flex-col gap-1.5 pb-2">
				<SearchBox value={query} onChange={setQuery} label={t("contextPanel.skills.search")} />
				<Filter
					label={t("contextPanel.skills.filter")}
					value={filter}
					onChange={setFilter}
					options={[["all", t("contextPanel.filter.all"), views.length], ["loaded", t("contextPanel.filter.loaded"), loaded.length], ["hidden", t("contextPanel.filter.hidden"), hidden.length]]}
				/>
			</div>
			<div aria-hidden="true" className={`${COLUMNS} border-b border-edge/60 pb-1 text-micro text-fg-3`}>
				<span>{t("contextPanel.column.skill")}</span>
				<span className="-mx-2 text-center">{t("contextPanel.column.listed")}</span>
				<span className="pr-1.5 text-end">{t("contextPanel.column.text")}</span>
			</div>
			<ul>{shown.map((view) => <SkillRow key={view.item.name} view={view} room={room - pinned} choices={choices} taskId={taskId} />)}</ul>
			{hits.length === 0 && <p className="py-3 text-xs text-fg-3">{t(needle ? "contextPanel.skills.noMatch" : "contextPanel.skills.empty")}</p>}
			{hits.length > shown.length && (
				<button type="button" onClick={() => setAll(true)} className={`self-start rounded py-1 text-xs text-accent hover:text-accent-emphasis ${RING}`} data-testid="context-skills-more">
					{t("contextPanel.showMore", { more: hits.length - shown.length })}
				</button>
			)}
			<dl className="mt-1.5 flex flex-col gap-0.5 border-t border-edge/60 pt-2 text-xs text-fg-3 text-pretty">
				<div><dt className="inline font-medium text-fg-2">{t("contextPanel.column.listed")}: </dt><dd className="inline">{t("contextPanel.skills.listedHelp")}</dd></div>
				<div><dt className="inline font-medium text-fg-2">{t("contextPanel.column.text")}: </dt><dd className="inline">{t("contextPanel.skills.textHelp")}</dd></div>
			</dl>
			<p className="pt-0.5 text-xs tabular-nums text-fg-3 text-pretty">{t("contextPanel.skills.scope", { used: formatTokens(pinned), room: formatTokens(room) })}</p>
		</Card>
	);
}

function SkillRow({ view, room, choices, taskId }: { view: SkillView; room: number; choices: ContextChoices; taskId: string }) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const detailId = useId();
	const { item, listed, pinned, body, here, waits } = view;
	const { name, skill } = item;
	/** dev3 keeps it here by itself: a pin would add nothing. */
	const always = !!skill?.always && here && waits !== "unload";
	const change = choices.change;
	const setText = (text: "loaded" | "unloaded" | null) => change({ kind: "skill-text", skill: name, text });
	const label = (action: TranslationKey) => t("contextPanel.actOn", { action: t(action), name });
	const text = inText(view);
	const tooBig = !pinned && body > room;
	const frozen = !choices.ready;
	const held = !here && !waits && skill?.present ? skill.present : 0;
	const state: [TranslationKey, string] | null =
		waits === "load" ? ["contextPanel.skillState.willLoad", "text-accent"]
		: waits === "unload" ? ["contextPanel.skillState.willLeave", "text-accent"]
		: here ? ["contextPanel.skillState.here", "text-success-strong"]
		: null;
	const act = (action: TranslationKey, run: () => void, tone: "accent" | "quiet" = "accent", disabled = false) => (
		<Act label={label(action)} tone={tone} disabled={frozen || disabled} onClick={run} testId="context-skill-text">{t(action)}</Act>
	);
	return (
		<li className="border-t border-edge/40 py-1 first:border-t-0" data-testid="context-skill">
			<div className={COLUMNS}>
				<RowToggle open={open} onToggle={() => setOpen(!open)} controls={detailId}>
					<span className="flex min-w-0 items-center gap-1">
						<span className={`truncate ${!listed && !text ? "text-fg-2" : ""}`}>{name}</span>
						{pinned && <span className="shrink-0 text-accent" role="img" aria-label={t("contextPanel.skillState.pinned")} title={t("contextPanel.skillState.pinned")}><PinGlyph on /></span>}
					</span>
					<span className="block text-micro tabular-nums text-fg-3">
						{[skill && t(SOURCE[skill.source]), body > 0 && size(body)].filter(Boolean).join(" · ")}
						{state && <span className={state[1]}>{` · ${t(always && here ? "contextPanel.skillState.always" : state[0])}`}</span>}
					</span>
				</RowToggle>
				<Switch
					on={listed}
					disabled={frozen || !!skill?.userOnly}
					label={t(skill?.userOnly ? "contextPanel.skills.userOnly" : "contextPanel.skills.listSwitch", { name })}
					onToggle={() => change({ kind: "skill-listed", skill: name, listed: !listed })}
					testId="context-skill-listed"
				/>
				<span className="flex justify-end">
					{waits === "load" ? act("contextPanel.act.cancel", () => setText(null), "quiet")
						: waits === "unload" ? act("contextPanel.act.keep", () => setText(null))
						: here ? act("contextPanel.act.unload", () => setText("unloaded"), "quiet")
						: act("contextPanel.act.load", () => setText("loaded"), "accent", !!skill?.gone)}
				</span>
			</div>
			{waits === "unload" && !!skill?.present && <RowNote>{t("contextPanel.skills.leaving", { tokens: formatTokens(skill.present) })}</RowNote>}
			{skill?.gone && <RowNote>{t("contextPanel.skills.gone")}</RowNote>}
			{skill?.problem && !waits && <RowNote tone="danger">{t("contextPanel.skippedReason", { reason: skill.problem })}</RowNote>}
			{skill?.text === "older" && !waits && !skill.gone && (
				<div className="flex items-center gap-1 pl-[18px] text-xs text-warning-strong">
					<span className="flex-1">{t("contextPanel.skills.older")}</span>
					{act("contextPanel.act.refresh", () => setText("loaded"))}
				</div>
			)}
			{open && (
				<div id={detailId} className="flex flex-col gap-1.5 pb-2 pl-[18px] pt-0.5 text-xs text-fg-2" data-testid="context-item-detail">
					{item.detail && <p className="text-pretty">{item.detail}</p>}
					<dl className="grid grid-cols-[auto_1fr] gap-x-3 tabular-nums">
						<dt className="text-fg-3">{t("contextPanel.skills.line")}</dt>
						<dd>{item.chars ? t("contextPanel.skills.lineCost", { tokens: formatTokens(approxTokens(item.chars)) }) : t("contextPanel.skills.notListed")}</dd>
						{body > 0 && <><dt className="text-fg-3">{t("contextPanel.skills.body")}</dt><dd>{size(body)}</dd></>}
						{!!skill?.present && !!skill.after && <><dt className="text-fg-3">{t("contextPanel.skills.after")}</dt><dd>{size(skill.after)}</dd></>}
					</dl>
					{held > 0 && (
						<div className="flex items-center gap-1">
							<p className="flex-1 text-pretty">{t("contextPanel.skills.held", { tokens: formatTokens(held) })}</p>
							<Act label={label("contextPanel.act.removeNow")} disabled={frozen} onClick={() => setText("unloaded")}>{t("contextPanel.act.removeNow")}</Act>
						</div>
					)}
					{item.path && <p className="streamer-private break-all font-mono text-micro text-fg-3">{item.path}</p>}
					<div className="-ml-1.5 flex flex-wrap items-center">
						{!always && <Act
							pressed={pinned}
							disabled={frozen || tooBig || !!skill?.gone}
							onClick={() => change(...(pinned || text ? [] : [{ kind: "skill-text" as const, skill: name, text: "loaded" as const }]), { kind: "skill-pin", skill: name, pinned: !pinned })}
							testId="context-skill-pin"
						>
							<PinGlyph on={pinned} />
							{t(pinned ? "contextPanel.act.unpin" : text ? "contextPanel.act.pin" : "contextPanel.act.loadAndPin")}
						</Act>}
						{item.path && !skill?.gone && (
							<button type="button" onClick={() => showFile(t, item.path!, taskId)} aria-haspopup="dialog" className={`h-7 rounded-md px-1.5 text-xs font-medium text-accent hover:bg-raised-hover hover:text-accent-emphasis ${RING}`} data-testid="context-open-file">
								{t("contextPanel.openFile")}
							</button>
						)}
					</div>
					<p className="text-fg-3 text-pretty">{always ? t("contextPanel.skills.alwaysHelp") : tooBig ? t("contextPanel.skills.pinTooBig", { needs: formatTokens(body), left: formatTokens(Math.max(0, room)) }) : t("contextPanel.skills.pinHelp")}</p>
				</div>
			)}
		</li>
	);
}

function RowNote({ children, tone }: { children: string; tone?: "danger" }) {
	return <p className={`break-words pb-1 pl-[18px] text-xs text-pretty ${tone === "danger" ? "text-danger" : "text-fg-2"}`}>{children}</p>;
}
